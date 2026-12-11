/**
 * The first copy of a pharmacy's data for a PC that joined from the cloud: a
 * new branch's PC (roadmap section 8, phase 3 step 5; services/branchJoin.js).
 * The main PC needs none: the cloud started from its data. A PC that stopped
 * syncing takes it too, in place of its own data (phase 5 step 3: restored
 * from a backup, or joined again after it was freed; the PC's
 * services/cloudCopy.js). A joined PC asks
 * GET /api/v1/sync/first-copy with its device token and gets, gzipped, one
 * JSON record per line:
 *
 *   { type: 'start', format, schema, cursor, upTo, pharmacy, organizationId, branchIds, lastSeq, serverTime }
 *   { type: 'rows', table, rows: [...] }        up to COPY_PAGE_ROWS each
 *   { type: 'end', counts: { table: rows }, rows }
 *
 * What it holds:
 * - every row of the shared records (what comes down: customers, suppliers,
 *   staff, store credit, products, packs, categories, branches, recalls, the
 *   pharmacy's details and settings: sync/syncTables.js comesDown), less the
 *   settings each PC keeps for itself and a PC's own columns, as fetching
 *   sends them (services/syncPull.js);
 * - the PC's branches' own records (sales, stock, cash, their audit log...):
 *   a branch that worked on the cloud before it had a PC brings its stock;
 * - the document counters of the PC's branches (document_counters: the
 *   branch's own and the pharmacy's series carrying the branch's code), so a
 *   number already given, even of a document since removed, is never given
 *   again. Recalls are numbered by the cloud only.
 * lastSeq: the last of this PC's changes the cloud took (sync_devices), so a
 * PC starting again numbers its next changes after it (a lower number would
 * be taken for a batch sent twice).
 * cursor: where the PC's fetching starts (sync_state.pull_cursor). The copy is
 * read in one snapshot that holds every change of the transactions below its
 * xmin; the cursor is the last outbox entry of those, so fetching goes on
 * from there (a change also in the copy may come again: it is saved as it is).
 *
 * The branch's records come down this once and never again: from the moment
 * the PC joined, the cloud's own pages can't change them (its guards read the
 * PC's sync_devices row). A page that passed that guard just before the PC
 * joined may still be saving, so the copy waits until every transaction older
 * than its start has ended (the snapshot's xmin past a transaction id taken
 * after the join): up to COPY_WAIT_MS, then 503 CLOUD_BUSY and the PC tries
 * again. The snapshot's xmin is the whole server's, so a long copy holds back
 * every pharmacy's fetching until it ends, as a join's upload does.
 */
import { SYNC_TABLES, SYNC_WRITERS, comesDown, keyColumns, isLocalColumn } from '../sync/syncTables.js';
import { lastMigrationName } from '../sync/schemaVersion.js';
import { formatCursor } from './syncPull.js';
import { DOCUMENT_TYPES, counterType, ApiError } from '../utils/helpers.js';

export const FIRST_COPY_FORMAT = 1;
export const COPY_PAGE_ROWS = 1000;
export const COPY_WAIT_MS = 60 * 1000;
const COPY_POLL_MS = 250;

const { BRANCH } = SYNC_WRITERS;

// Shared records first (what the branch's records refer to), each in the
// order sync/syncTables.js lists them
export const COPY_TABLES = Object.freeze([
  ...Object.keys(SYNC_TABLES).filter(comesDown),
  ...Object.keys(SYNC_TABLES).filter((table) => SYNC_TABLES[table].writer === BRANCH),
]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const parseIds = (text) => {
  try {
    const ids = JSON.parse(text);
    return Array.isArray(ids) ? ids.map(String) : [];
  } catch {
    return [];
  }
};

// The rows of a table that go into the copy for these branches
function rowsOf(trx, table, branchIds) {
  const rules = SYNC_TABLES[table];
  const query = trx(table);
  if (rules.writer === BRANCH) {
    const of = rules.branchOf;
    if (of.parent) query.whereIn(of.column, trx(of.parent).select('id').whereIn('branch_id', branchIds));
    else query.whereIn(of.column, branchIds);
  }
  if (rules.localKeys) query.whereNotIn(rules.localKeys.column, rules.localKeys.values);
  return query;
}

function sendable(table, row) {
  const values = {};
  for (const [column, value] of Object.entries(row)) {
    if (!isLocalColumn(table, column)) values[column] = value;
  }
  return values;
}

// A table's rows page by page, in key order (one snapshot: no row twice or missed)
async function* pagesOf(query, keys, pageRows) {
  let after = null;
  for (;;) {
    const page = query().orderBy(keys.map((column) => ({ column }))).limit(pageRows);
    if (after) {
      if (keys.length === 1) page.where(keys[0], '>', after[0]);
      else page.whereRaw(`(${keys.map(() => '??').join(', ')}) > (${keys.map(() => '?').join(', ')})`, [...keys, ...after]);
    }
    const rows = await page.select('*');
    if (rows.length) yield rows;
    if (rows.length < pageRows) return;
    const last = rows[rows.length - 1];
    after = keys.map((column) => last[column]);
  }
}

// The counters of these branches: their own series (sales, returns, tills,
// stock takes) and the pharmacy's series that carry their codes
function countersOf(trx, organizationId, branches) {
  const ids = branches.map((branch) => branch.id);
  const codes = branches.map((branch) => branch.code).filter(Boolean);
  const types = Object.entries(DOCUMENT_TYPES)
    .filter(([, spec]) => spec.scope === 'organization_id' && SYNC_TABLES[spec.table]?.writer === BRANCH)
    .flatMap(([type]) => codes.map((code) => counterType(type, code)));
  return trx('document_counters').where((query) => {
    query.whereIn('scope_id', ids);
    if (types.length) query.orWhere((pharmacy) => pharmacy.where('scope_id', organizationId).whereIn('document_type', types));
  });
}

/**
 * Write the first copy for a joined PC (device: the directory's devices row)
 * from the pharmacy's database (conn, PostgreSQL), each record through
 * write(record), which may wait (the PC reading slowly) and throws to stop.
 * Nothing is written before the snapshot is taken, so an error thrown before
 * the first record can still be the answer. Returns { cursor, counts, rows }.
 */
export async function writeFirstCopy(
  conn,
  { device, pharmacy, organizationId, write, waitMs = COPY_WAIT_MS, pollMs = COPY_POLL_MS, pageRows = COPY_PAGE_ROWS, at = () => new Date() }
) {
  const branchIds = parseIds(device.branch_ids);
  // A transaction id taken now, after the PC joined: every transaction that
  // could have passed the guard before it has a lower one
  const [{ mark }] = await conn.raw('SELECT pg_current_xact_id()::text AS mark');
  const deadline = Date.now() + waitMs;
  for (;;) {
    const copied = await conn.transaction(async (trx) => {
      await trx.raw('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      const [{ xmin }] = await trx.raw('SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS xmin');
      if (BigInt(xmin) <= BigInt(mark)) return null;

      const newest = await trx('sync_outbox')
        .where('tx', '<', xmin)
        .orderBy([{ column: 'tx', order: 'desc' }, { column: 'seq', order: 'desc' }])
        .first('tx', 'seq');
      const cursor = newest ? formatCursor({ tx: Number(newest.tx), seq: Number(newest.seq) }) : '';
      const branches = branchIds.length ? await trx('branches').whereIn('id', branchIds).select('id', 'code') : [];
      const taken = await trx('sync_devices').where('device_id', String(device.device_id)).first('last_seq');
      await write({
        type: 'start',
        format: FIRST_COPY_FORMAT,
        schema: lastMigrationName(),
        cursor,
        upTo: String(xmin),
        pharmacy: { code: pharmacy.code, name: pharmacy.name },
        organizationId,
        branchIds,
        lastSeq: Number(taken?.last_seq) || 0,
        serverTime: at().toISOString(),
      });

      const counts = {};
      let rows = 0;
      const send = async (table, query, keys) => {
        counts[table] = 0;
        for await (const page of pagesOf(query, keys, pageRows)) {
          await write({ type: 'rows', table, rows: page.map((row) => sendable(table, row)) });
          counts[table] += page.length;
          rows += page.length;
        }
      };
      for (const table of COPY_TABLES) {
        if (SYNC_TABLES[table].writer === BRANCH && !branchIds.length) continue;
        await send(table, () => rowsOf(trx, table, branchIds), keyColumns(table));
      }
      await send('document_counters', () => countersOf(trx, organizationId, branches), ['document_type', 'scope_id', 'year']);
      await write({ type: 'end', counts, rows });
      return { cursor, counts, rows };
    });
    if (copied) return copied;
    if (Date.now() >= deadline) {
      throw new ApiError(503, 'CLOUD_BUSY', 'The cloud is busy saving other changes. Try again in a few minutes.');
    }
    await sleep(pollMs);
  }
}
