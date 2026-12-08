/**
 * Pruning the cloud's record of changes (cloud phase 3; roadmap section 8).
 *
 * On the cloud every change is recorded in sync_outbox (sync/changeCapture.js)
 * and nothing else removes its entries, so it would grow with every sale the
 * pharmacy's PCs send up. Two things read it, and pruning keeps what each
 * needs, for every PC:
 *
 * - Fetching (services/syncPull.js) hands a PC the rows of the tables that
 *   come down (comesDown in sync/syncTables.js) that have an entry after its
 *   cursor, in (tx, seq) order, from anyone but that PC (origin), each row as
 *   it is now. It needs, for each row and each PC, the latest entry in that
 *   order from anyone but the PC: kept by keeping each row's latest entry in
 *   (tx, seq) order of each origin (null: the cloud's own pages).
 * - Taking a PC's changes (services/syncPush.js, later change wins) skips a
 *   change older than that row's newest changed_at from anyone but that PC:
 *   kept by keeping each row's newest entry by changed_at of each origin.
 *
 * So of a table that comes down, a row keeps at most two entries per origin
 * and the others go; the entries of a branch's records all go (they never come
 * down, and the cloud never compares their times). Only entries of
 * transactions that have all ended (tx below the snapshot's xmin, as fetching
 * reads) are looked at: one still being written neither goes nor counts as a
 * newer one. A PC's own outbox is not pruned: it removes what the cloud took
 * (services/cloudSync.js).
 *
 * In batches, each its own short transaction (a long one would hold back
 * every pharmacy's fetching: the xmin is the whole server's), under an
 * advisory lock, so two prunings of one database never run at once. The cloud
 * server prunes every pharmacy's record 10 minutes after it starts, then
 * every hour (startOutboxPruning, src/cloud.js).
 */
import { listPharmacies } from '../db/directory/directory.js';
import { preparePharmacyDatabase, borrowDatabase, openDatabaseNames, closeDatabaseIfUnused } from '../db/pharmacyDatabases.js';
import { dialectOf } from '../db/dialect.js';
import { SYNC_TABLES, comesDown } from '../sync/syncTables.js';

export const PRUNE_BATCH = 5000;
export const PRUNE_FIRST_AFTER_MS = 10 * 60 * 1000;
export const PRUNE_EVERY_MS = 60 * 60 * 1000;

// pg_try_advisory_xact_lock's key in each pharmacy's database
export const PRUNE_LOCK = 52_000_001;

const DOWN_TABLES = Object.keys(SYNC_TABLES).filter(comesDown);

// Entries of a branch's records
function branchEntries(trx, xmin, batch) {
  return trx('sync_outbox').select('seq').where('tx', '<', xmin).whereNotIn('table_name', DOWN_TABLES).orderBy('seq').limit(batch);
}

// Entries of the tables that come down that are neither the latest in
// (tx, seq) order nor the newest by changed_at of their row and origin
function supersededEntries(trx, xmin, batch) {
  const tables = DOWN_TABLES.map(() => '?').join(', ');
  return trx.raw(
    `SELECT seq FROM (
       SELECT seq,
         row_number() OVER (PARTITION BY table_name, row_key, origin ORDER BY tx DESC, seq DESC) AS latest_in_order,
         row_number() OVER (PARTITION BY table_name, row_key, origin ORDER BY changed_at DESC, tx DESC, seq DESC) AS newest_in_time
       FROM sync_outbox
       WHERE tx < ? AND table_name IN (${tables})
     ) ranked
     WHERE latest_in_order > 1 AND newest_in_time > 1
     ORDER BY seq
     LIMIT ?`,
    [xmin, ...DOWN_TABLES, batch]
  );
}

// One batch in its own transaction: the number removed, or null while
// another pruning of this database holds the lock
function pruneBatch(conn, entries, batch) {
  return conn.transaction(async (trx) => {
    const [{ locked }] = await trx.raw('SELECT pg_try_advisory_xact_lock(?::bigint) AS locked', [PRUNE_LOCK]);
    if (!locked) return null;
    const [{ xmin }] = await trx.raw('SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS xmin');
    return trx('sync_outbox').whereIn('seq', entries(trx, xmin, batch)).del();
  });
}

/**
 * Prune one pharmacy's record of changes on the cloud (its database's knex).
 * keepGoing() is asked between batches (the server stopping).
 * Returns { branchRecords, superseded, busy } (busy: another pruning of this
 * database was running, so this one stopped).
 */
export async function pruneOutbox(conn, { batch = PRUNE_BATCH, keepGoing = () => true } = {}) {
  if (dialectOf(conn) !== 'postgres') {
    throw new Error("Only the cloud prunes its record of changes: a PC removes what the cloud took");
  }
  const result = { branchRecords: 0, superseded: 0, busy: false };
  for (const [field, entries] of [
    ['branchRecords', branchEntries],
    ['superseded', supersededEntries],
  ]) {
    while (keepGoing()) {
      const removed = await pruneBatch(conn, entries, batch);
      if (removed === null) return { ...result, busy: true };
      result[field] += removed;
      if (removed < batch) break;
    }
  }
  return result;
}

/**
 * Prune every pharmacy's record of changes, one after another, each database
 * brought up to this version first (once per process). A pharmacy that fails
 * is reported (onPharmacy) and the others go on.
 * Returns [{ code, ok, branchRecords, superseded, busy } | { code, ok: false, error }].
 */
export async function pruneEveryPharmacy({ batch, keepGoing = () => true, onPharmacy = () => {} } = {}) {
  const results = [];
  for (const pharmacy of await listPharmacies()) {
    if (!keepGoing()) break;
    const wasOpen = openDatabaseNames().includes(pharmacy.database_name);
    let result;
    try {
      await preparePharmacyDatabase(pharmacy);
      const borrowed = borrowDatabase(pharmacy);
      try {
        result = { code: pharmacy.code, ok: true, ...(await pruneOutbox(borrowed.database, { batch, keepGoing })) };
      } finally {
        borrowed.release();
      }
    } catch (error) {
      result = { code: pharmacy.code, ok: false, error: { code: error.code || 'ERROR', message: error.message } };
    } finally {
      // Hundreds of pharmacies: keep open only those working now
      if (!wasOpen) await closeDatabaseIfUnused(pharmacy.database_name).catch(() => {});
    }
    results.push(result);
    onPharmacy(result);
  }
  return results;
}

/**
 * The cloud server's pruning: every pharmacy firstAfterMs after the start,
 * then everyMs after each run ends (never two at once). Returns stop(), which
 * ends the schedule and waits for a run under way to finish its batch.
 */
export function startOutboxPruning({ firstAfterMs = PRUNE_FIRST_AFTER_MS, everyMs = PRUNE_EVERY_MS, log } = {}) {
  let timer = null;
  let running = null;
  let stopped = false;
  const keepGoing = () => !stopped;

  const run = async () => {
    timer = null;
    try {
      const results = await pruneEveryPharmacy({
        keepGoing,
        onPharmacy: (result) => {
          if (!result.ok) log?.error({ pharmacy: result.code, error: result.error }, "A pharmacy's record of changes could not be pruned");
        },
      });
      const removed = results.reduce((total, result) => total + (result.branchRecords || 0) + (result.superseded || 0), 0);
      log?.info(
        { pharmacies: results.length, removed, failed: results.filter((result) => !result.ok).length, busy: results.filter((result) => result.busy).length },
        'Pruned the record of changes'
      );
    } catch (error) {
      log?.error({ err: error }, 'Could not prune the record of changes');
    }
  };

  const schedule = (ms) => {
    if (stopped) return;
    timer = setTimeout(() => {
      running = run().finally(() => {
        running = null;
        schedule(everyMs);
      });
    }, ms);
    timer.unref?.();
  };
  schedule(firstAfterMs);

  return async function stop() {
    stopped = true;
    if (timer) clearTimeout(timer);
    timer = null;
    if (running) await running;
  };
}
