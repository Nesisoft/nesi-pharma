/**
 * The cloud handing a PC the changes made elsewhere (cloud phase 3 step 4;
 * roadmap section 8). A joined PC asks GET /api/v1/sync/pull?after=<cursor>
 * with its device token (services/cloudFetch.js on the PC) and gets:
 *
 *   { cursor, full, changes: [{ table, key: [...], op, changedAt, row }], serverTime, upTo }
 *
 * What comes down: the shared records (customers, suppliers, staff, store
 * credit, and products, packs, categories, the pharmacy's details and
 * settings: sync/syncTables.js comesDown), changed on the cloud's web pages
 * or by another PC; never a branch's own records (its PC writes them), never
 * the PC's own changes back (their origin is that PC), and never the
 * settings each PC keeps for itself or a PC's own columns. Each row once, as
 * it is now (a row gone is a delete), with the time of its last change.
 *
 * In order and never skipping one: several transactions save side by side
 * on PostgreSQL, so a transaction can commit a lower outbox seq after a
 * higher one was handed out. Each outbox row carries its transaction's id
 * (sync_outbox.tx, written by the capture trigger), and only rows of
 * transactions that have all ended (tx below the snapshot's xmin) are handed
 * out, in (tx, seq) order. A transaction still running gets a tx at least
 * that xmin, so it comes after the cursor. The snapshot's xmin is the whole
 * server's: a long transaction of any pharmacy (a join copying its data)
 * holds the changes back until it ends, never loses them.
 *
 * upTo is that xmin: an answer that isn't full holds every change of the
 * transactions with a lower id (a change a PC passed on is here once upTo
 * reaches its X-Committed-Before: routes/pcChanges.js).
 *
 * The cursor is "tx:seq", the last outbox row the PC has been handed (rows
 * it doesn't get count as handed); it starts empty, from the beginning: the
 * main PC's data is the copy the cloud started from. A PC that joined from
 * the cloud (a new branch's) starts from its first copy's cursor
 * (services/firstCopy.js).
 *
 * Pruning keeps what this reads: each row's latest entry in (tx, seq) order of
 * each origin (services/outboxPruning.js).
 */
import { SYNC_TABLES, isLocalColumn, comesDown } from '../sync/syncTables.js';
import { readRowsByKey } from '../sync/rowsByKey.js';
import { ApiError } from '../utils/helpers.js';

export const PULL_ROWS = 500;
export const MAX_PULL_ROWS = 1000;
// Under the PC's limit on an answer
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;

const DOWN_TABLES = Object.keys(SYNC_TABLES).filter(comesDown);

/** The cursor { tx, seq } from its text ('' or none: the beginning) */
export function parseCursor(text) {
  if (text === undefined || text === null || text === '') return { tx: 0, seq: 0 };
  const match = /^(\d{1,19}):(\d{1,19})$/.exec(String(text));
  const tx = match ? Number(match[1]) : NaN;
  const seq = match ? Number(match[2]) : NaN;
  if (!Number.isSafeInteger(tx) || !Number.isSafeInteger(seq)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'after must be the cursor the cloud gave (tx:seq)');
  }
  return { tx, seq };
}

export const formatCursor = ({ tx, seq }) => `${tx}:${seq}`;

const isAfter = (a, b) => a.tx > b.tx || (a.tx === b.tx && a.seq > b.seq);

function parseKey(text) {
  try {
    const key = JSON.parse(text);
    return Array.isArray(key) && key.length && key.every((part) => part !== null && part !== undefined) ? key.map(String) : null;
  } catch {
    return null;
  }
}

const isLocalSetting = (rules, row) => Boolean(rules.localKeys && row && rules.localKeys.values.includes(row[rules.localKeys.column]));

function sendable(table, row) {
  const values = {};
  for (const [column, value] of Object.entries(row)) {
    if (!isLocalColumn(table, column)) values[column] = value;
  }
  return values;
}

async function readPage(trx, { origin, after, limit, xmin }) {
  const entries = await trx('sync_outbox')
    .where('tx', '<', xmin)
    .whereRaw('(tx, seq) > (?, ?)', [after.tx, after.seq])
    .where((query) => query.whereNull('origin').orWhereNot('origin', origin))
    .whereIn('table_name', DOWN_TABLES)
    .orderBy([{ column: 'tx' }, { column: 'seq' }])
    .limit(limit)
    .select('seq', 'tx', 'table_name', 'row_key', 'changed_at');

  const full = entries.length === limit;
  let cursor = after;
  if (full) {
    const last = entries[entries.length - 1];
    cursor = { tx: Number(last.tx), seq: Number(last.seq) };
  } else {
    // Caught up: past every row of the ended transactions, the PC's own too
    const newest = await trx('sync_outbox').where('tx', '<', xmin).orderBy([{ column: 'tx', order: 'desc' }, { column: 'seq', order: 'desc' }]).first('tx', 'seq');
    const end = newest ? { tx: Number(newest.tx), seq: Number(newest.seq) } : after;
    if (isAfter(end, after)) cursor = end;
  }

  // Each row once: its last change
  const lastOf = new Map();
  for (const entry of entries) lastOf.set(`${entry.table_name}\u0000${entry.row_key}`, entry);
  const chosen = [...lastOf.values()]
    .map((entry) => ({ ...entry, key: parseKey(entry.row_key), rules: SYNC_TABLES[entry.table_name] }))
    .filter((entry) => entry.key && entry.rules)
    .sort((a, b) => Number(a.tx) - Number(b.tx) || Number(a.seq) - Number(b.seq));

  const found = new Map();
  for (const table of new Set(chosen.map((entry) => entry.table_name))) {
    found.set(table, await readRowsByKey(trx, table, chosen.filter((entry) => entry.table_name === table).map((entry) => entry.key)));
  }
  const changes = [];
  for (const entry of chosen) {
    const row = found.get(entry.table_name).get(JSON.stringify(entry.key)) || null;
    if (isLocalSetting(entry.rules, row)) continue;
    const change = { table: entry.table_name, key: entry.key, op: row ? 'upsert' : 'delete', changedAt: entry.changed_at };
    if (row) change.row = sendable(entry.table_name, row);
    changes.push(change);
  }
  return { cursor, full, changes };
}

/**
 * The changes for this PC after its cursor, read from the pharmacy's
 * database (conn, PostgreSQL) in one snapshot. device: the directory's
 * devices row. { cursor, full, changes, serverTime, upTo }
 */
export async function changesForPc(conn, { device, after, limit = PULL_ROWS, at = new Date() }) {
  const start = parseCursor(after);
  let rows = Math.min(MAX_PULL_ROWS, Math.max(1, Number.isSafeInteger(Number(limit)) ? Number(limit) : PULL_ROWS));
  const origin = String(device.device_id);
  return conn.transaction(async (trx) => {
    await trx.raw('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const [{ xmin }] = await trx.raw('SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS xmin');
    for (;;) {
      const page = await readPage(trx, { origin, after: start, limit: rows, xmin: Number(xmin) });
      const answer = { cursor: formatCursor(page.cursor), full: page.full, changes: page.changes, serverTime: at.toISOString(), upTo: String(xmin) };
      // Smaller when its rows are big
      if (rows === 1 || Buffer.byteLength(JSON.stringify(answer)) <= MAX_ANSWER_BYTES) return answer;
      rows = Math.max(1, Math.floor(rows / 2));
    }
  });
}
