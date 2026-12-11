/**
 * The first copy of a pharmacy's data on a new branch's PC (roadmap section
 * 8, cloud phase 3 step 5, second part; services/branchPcSetup.js uses it).
 * The cloud writes it (services/firstCopy.js, GET /api/v1/sync/first-copy):
 * gzipped JSON lines, a start record, pages of rows per table and an end
 * record that counts them.
 *
 * downloadFirstCopy fetches it whole into a temporary file, checking each
 * record as it comes and the counts at the end, so a copy cut short (the
 * connection dropped, the cloud cut it after an error) is never saved.
 * saveFirstCopy then saves it into this PC's empty database in ONE
 * transaction, without recording it (it came from the cloud), and in the
 * same transaction turns sync's record of changes on, with the copy's join
 * id and where fetching the cloud's changes starts (the start's cursor):
 * from that moment every change made here is recorded and sent up.
 *
 * As fetching does (services/cloudFetch.js): a table or column this PC
 * doesn't have (a cloud newer than this PC) is left out, and so are the
 * settings and columns each PC keeps for itself. Supplier balances
 * (supplier_accounts, each database's own) are worked out from the invoices
 * and payments copied.
 *
 * replaceWithCloudCopy puts the copy in place of a set-up PC's data instead:
 * a PC that stopped syncing starting again (phase 5 step 3,
 * services/cloudCopy.js).
 */
import fs from 'fs';
import { once } from 'events';
import { Readable } from 'stream';
import { finished } from 'stream/promises';
import { StringDecoder } from 'string_decoder';
import { SYNC_TABLES, SYNC_WRITERS, isLocalColumn } from '../sync/syncTables.js';
import { isSqlite } from '../db/dialect.js';
import { tableColumns } from '../sync/changeCapture.js';
import { recomputeSupplierAccounts } from './supplierAccounts.js';
import { cloudError } from './cloudLink.js';
import { ApiError, now } from '../utils/helpers.js';

// The format this PC reads (the cloud's FIRST_COPY_FORMAT)
export const FIRST_COPY_FORMAT = 1;
const COPY_MS = 30 * 60 * 1000;
// Rows per insert: under SQLite's limits on a statement's values
const INSERT_VALUES = 900;
const INSERT_ROWS = 200;

// Tables a copy may hold, as this PC knows them: every synced table (shared
// ones, and its branch's own) and its branch's document counters
const savable = (table) => table === 'document_counters' || (Boolean(SYNC_TABLES[table]) && SYNC_TABLES[table].writer !== SYNC_WRITERS.LOCAL);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const unreachable = () =>
  new ApiError(502, 'CLOUD_UNREACHABLE', "Adurofie couldn't reach the cloud. Check this PC's internet connection and try again.");

export const unreadable = (what) =>
  new ApiError(502, 'FIRST_COPY_UNREADABLE', `The pharmacy's data from the cloud couldn't be read (${what}). Try again; if it goes on, contact Adurofie support.`);

const cutShort = () =>
  new ApiError(502, 'FIRST_COPY_CUT_SHORT', "The pharmacy's data from the cloud stopped before its end. Check this PC's internet connection and try again.");

/**
 * A stream's lines, one at a time: the stream waits while a line is being
 * dealt with (a page of rows being saved)
 */
async function* linesOf(stream) {
  const decoder = new StringDecoder('utf8');
  let rest = '';
  for await (const chunk of stream) {
    const parts = (rest + (typeof chunk === 'string' ? chunk : decoder.write(chunk))).split('\n');
    rest = parts.pop();
    for (const line of parts) yield line;
  }
  rest += decoder.end();
  if (rest) yield rest;
}

const sameIds = (a, b) => JSON.stringify([...a].map(String).sort()) === JSON.stringify([...b].map(String).sort());

function readStart(record, expect) {
  if (record?.type !== 'start') throw unreadable('it has no start');
  if (record.format !== FIRST_COPY_FORMAT) {
    throw new ApiError(409, 'APP_UPDATE_NEEDED', "This version of Adurofie can't read the cloud's data. Update Adurofie on this PC, then try again.");
  }
  if (typeof record.organizationId !== 'string' || !record.organizationId) throw unreadable('it names no pharmacy');
  if (!Array.isArray(record.branchIds) || !record.branchIds.length) throw unreadable('it names no branch');
  if (expect.branchIds && !sameIds(record.branchIds, expect.branchIds)) throw unreadable("its branch isn't this PC's");
  if (typeof record.cursor !== 'string') throw unreadable('it has no cursor');
  return record;
}

/**
 * Fetch the first copy with this PC's device token into `file` (the JSON
 * lines as they came), checking it: { start, end, counts }. expect.branchIds:
 * the branches the cloud gave this PC. Throws the cloud's refusals (503
 * CLOUD_BUSY: try again later; 401: the token isn't known), 502
 * CLOUD_UNREACHABLE, FIRST_COPY_CUT_SHORT or FIRST_COPY_UNREADABLE, and 409
 * APP_UPDATE_NEEDED for a format this PC can't read.
 */
export async function downloadFirstCopy({ url, token, file, expect = {}, timeoutMs = COPY_MS }) {
  let response;
  try {
    response = await fetch(`${url}/api/v1/sync/first-copy`, {
      headers: { Accept: 'application/x-ndjson', Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw unreachable();
  }
  if (!response.ok) {
    let body = null;
    try {
      body = JSON.parse(await response.text());
    } catch {
      // A proxy's error page, say
    }
    throw cloudError(response.status, body);
  }
  if (!response.body) throw cutShort();

  const out = fs.createWriteStream(file, { mode: 0o600 });
  let start = null;
  let end = null;
  const counts = {};
  try {
    // fetch has undone the gzip already (Content-Encoding)
    for await (const line of linesOf(Readable.fromWeb(response.body))) {
      if (!line.trim()) continue;
      if (end) throw unreadable('it goes on after its end');
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        throw unreadable('a line of it is not JSON');
      }
      if (!start) {
        start = readStart(record, expect);
      } else if (record?.type === 'rows') {
        if (typeof record.table !== 'string' || !Array.isArray(record.rows)) throw unreadable('a page names no table');
        counts[record.table] = (counts[record.table] || 0) + record.rows.length;
      } else if (record?.type === 'end') {
        if (!isObject(record.counts)) throw unreadable('its end has no counts');
        end = record;
      } else {
        throw unreadable('it holds a record of an unknown kind');
      }
      if (!out.write(`${line}\n`)) await once(out, 'drain');
    }
  } catch (error) {
    // Closed before the caller removes the file
    out.destroy();
    await finished(out).catch(() => {});
    if (error instanceof ApiError) throw error;
    // The connection dropped, or the cloud cut it after an error
    throw cutShort();
  }
  out.end();
  await finished(out);
  if (!start || !end) throw cutShort();

  for (const table of new Set([...Object.keys(end.counts), ...Object.keys(counts)])) {
    if ((Number(end.counts[table]) || 0) !== (counts[table] || 0)) throw unreadable(`${table} has ${counts[table] || 0} rows, not ${end.counts[table]}`);
  }
  const rows = Object.values(counts).reduce((sum, count) => sum + count, 0);
  if (Number(end.rows) !== rows) throw unreadable(`it has ${rows} rows, not ${end.rows}`);
  return { start, end, counts };
}

// A value as SQLite takes it
function storable(value) {
  if (value === true) return 1;
  if (value === false) return 0;
  if (value !== null && typeof value === 'object') return JSON.stringify(value);
  return value;
}

// A document counter from the copy that never lowers this PC's: a number
// given here, even of a document the copy doesn't hold, is never given again
async function keepHigherCounter(trx, row) {
  const key = { document_type: row.document_type, scope_id: row.scope_id, year: row.year };
  const here = await trx('document_counters').where(key).first('last_number');
  if (!here) await trx('document_counters').insert(row);
  else if (Number(row.last_number) > Number(here.last_number)) await trx('document_counters').where(key).update(row);
}

/**
 * Save the copy's pages of rows (file) into the tables, without what this PC
 * doesn't have or keeps for itself: { rows, leftOut: { tables, columns } }.
 * keepHigherCounters: document counters never go down (a PC that had data).
 */
async function saveCopyRows(trx, file, { keepHigherCounters = false } = {}) {
  const columnsOf = new Map();
  const leftOut = { tables: new Set(), columns: new Set() };
  let rows = 0;
  for await (const line of linesOf(fs.createReadStream(file))) {
    if (!line.trim()) continue;
    const record = JSON.parse(line);
    if (record.type !== 'rows' || !record.rows.length) continue;
    const { table } = record;
    if (!savable(table)) {
      leftOut.tables.add(table);
      continue;
    }
    if (!columnsOf.has(table)) columnsOf.set(table, new Set(await tableColumns(trx, table)));
    const columns = columnsOf.get(table);
    if (!columns.size) {
      leftOut.tables.add(table);
      continue;
    }
    const localKeys = SYNC_TABLES[table]?.localKeys;
    const values = [];
    for (const row of record.rows) {
      if (!isObject(row)) throw unreadable(`a row of ${table} is not a row`);
      if (localKeys && localKeys.values.includes(row[localKeys.column])) continue;
      const kept = {};
      for (const [column, value] of Object.entries(row)) {
        if (!columns.has(column)) leftOut.columns.add(`${table}.${column}`);
        else if (!isLocalColumn(table, column)) kept[column] = storable(value);
      }
      if (Object.keys(kept).length) values.push(kept);
    }
    if (keepHigherCounters && table === 'document_counters') {
      for (const row of values) await keepHigherCounter(trx, row);
    } else {
      const perInsert = Math.max(1, Math.min(INSERT_ROWS, Math.floor(INSERT_VALUES / columns.size)));
      for (let i = 0; i < values.length; i += perInsert) await trx(table).insert(values.slice(i, i + perInsert));
    }
    rows += values.length;
  }
  return { rows, leftOut: { tables: [...leftOut.tables].sort(), columns: [...leftOut.columns].sort() } };
}

// One pharmacy, the one the cloud named, with this PC's branches and a user
// to sign in with; then its supplier balances, from the invoices and
// payments here
async function checkSavedCopy(trx, start) {
  const organizationId = start.organizationId;
  const organizations = await trx('organizations').pluck('id');
  if (organizations.length !== 1 || organizations[0] !== organizationId) throw unreadable("it doesn't hold the one pharmacy it names");
  const branches = await trx('branches').where('organization_id', organizationId).whereIn('id', start.branchIds.map(String)).pluck('id');
  if (branches.length !== start.branchIds.length) throw unreadable("it doesn't hold this PC's branch");
  if (!(await trx('users').where({ organization_id: organizationId, is_active: 1 }).first('id'))) throw unreadable('it has no user to sign in with');
  await trx('supplier_accounts').where('organization_id', organizationId).del();
  await recomputeSupplierAccounts(trx, organizationId, await trx('suppliers').where('organization_id', organizationId).pluck('id'));
}

/**
 * Save a copy downloadFirstCopy fetched (file, its start) into this PC's
 * empty database, with joinId: the id this PC's link and data share
 * (sync_state.join_id). One transaction: all of it or nothing. Returns
 * { organizationId, rows, leftOut: { tables, columns } }. Throws 403
 * ALREADY_INITIALIZED when the database isn't empty, and
 * FIRST_COPY_UNREADABLE when the copy doesn't hold the pharmacy and branch
 * it said, or a user to sign in with.
 */
export async function saveFirstCopy(conn, { file, start, joinId, at = now() }) {
  return conn.transaction(async (trx) => {
    if ((await trx('users').first('id')) || (await trx('organizations').first('id'))) {
      throw new ApiError(403, 'ALREADY_INITIALIZED', 'This PC is already set up, so it can\'t take a pharmacy\'s data from the cloud.');
    }
    // What the copy saves isn't recorded: it came from the cloud
    await trx('sync_state').where('id', 1).update({ applying: 1 });
    const saved = await saveCopyRows(trx, file);
    await checkSavedCopy(trx, start);

    // From here every change is recorded and sent up, and fetching the
    // cloud's changes goes on from where the copy ends
    await trx('sync_state')
      .where('id', 1)
      .update({ capture: 1, applying: 0, join_id: joinId, pushed_seq: 0, pull_cursor: start.cursor || null, updated_at: at });
    return { organizationId: start.organizationId, ...saved };
  });
}

// This PC's next change is numbered after seq (sync_outbox.seq; the cloud
// takes a batch numbered at or below the last it took for a batch sent twice)
async function numberChangesAfter(trx, seq) {
  if (isSqlite(trx)) {
    const row = await trx('sqlite_sequence').where('name', 'sync_outbox').first('seq');
    if (!row) await trx('sqlite_sequence').insert({ name: 'sync_outbox', seq });
    else if (Number(row.seq) < seq) await trx('sqlite_sequence').where('name', 'sync_outbox').update({ seq });
    return;
  }
  await trx.raw("SELECT setval(pg_get_serial_sequence('sync_outbox', 'seq'), GREATEST(?::bigint, nextval(pg_get_serial_sequence('sync_outbox', 'seq'))))", [seq]);
}

/**
 * Put a copy downloadFirstCopy fetched (file, its start and end) in place of
 * this PC's data, in ONE transaction: a PC that stopped syncing starts again
 * (services/cloudCopy.js; phase 5 step 3, owner's decisions 2026-12-10).
 * Every table the copy holds is emptied and filled from it, but for what each
 * PC keeps for itself: the settings each PC keeps, the users' sign-in
 * counters (for the users still there) and every local table (its licence,
 * its shop network PCs, sessions, backups' records...). Document counters
 * only go up. Tables the copy doesn't hold stay as they are. The changes
 * not sent yet are dropped (they are in the safety copy taken before); the
 * next ones are numbered after seq (the last the cloud took from this PC),
 * and fetching goes on from the copy's cursor, with joinId. Returns { rows,
 * leftOut }. Throws 409 OTHER_PHARMACY for another pharmacy's copy (before
 * anything changes), FIRST_COPY_UNREADABLE as saveFirstCopy does.
 */
export async function replaceWithCloudCopy(conn, { file, start, end, joinId, seq = 0, at = now() }) {
  return conn.transaction(async (trx) => {
    const organizations = await trx('organizations').pluck('id');
    if (organizations.length !== 1 || organizations[0] !== start.organizationId) {
      throw new ApiError(409, 'OTHER_PHARMACY', "The cloud's copy is of another pharmacy, so it can't replace this PC's data.");
    }
    // Neither what goes nor what comes is recorded: it is the cloud's
    await trx('sync_state').where('id', 1).update({ applying: 1 });

    const userColumns = await tableColumns(trx, 'users');
    const signIns = (SYNC_TABLES.users.localColumns || []).filter((column) => userColumns.includes(column));
    const counters = signIns.length ? await trx('users').select('id', ...signIns) : [];
    for (const table of Object.keys(end?.counts || {})) {
      if (!savable(table) || table === 'document_counters' || !(await tableColumns(trx, table)).length) continue;
      const rows = trx(table);
      const localKeys = SYNC_TABLES[table]?.localKeys;
      if (localKeys) rows.whereNotIn(localKeys.column, localKeys.values);
      await rows.del();
    }
    const saved = await saveCopyRows(trx, file, { keepHigherCounters: true });
    for (const user of counters) {
      const { id, ...values } = user;
      if (Object.values(values).some((value) => value !== null && value !== 0)) await trx('users').where('id', id).update(values);
    }
    await checkSavedCopy(trx, start);

    await trx('sync_outbox').del();
    await numberChangesAfter(trx, seq);
    await trx('sync_state')
      .where('id', 1)
      .update({ capture: 1, applying: 0, join_id: joinId, pushed_seq: seq, pull_cursor: start.cursor || null, updated_at: at });
    return saved;
  });
}
