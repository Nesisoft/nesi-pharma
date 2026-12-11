/**
 * Sending a joined PC's changes to the cloud (cloud phase 3 step 3; roadmap
 * section 8; owner's decisions of 2026-12-08). The cloud's side is
 * services/syncPush.js.
 *
 * Every 15 seconds while the outbox (sync/changeCapture.js) has changes, the
 * PC reads up to 500 of them, each row as it is now (a row gone is a delete;
 * a row changed several times goes once), and sends them with its device
 * token, its signed licence (the cloud's copy of the plan is renewed from it)
 * and the name of its last migration. With no changes it still sends once an
 * hour, so the cloud's licence stays current. The cloud answers up to which
 * seq it has them; those outbox rows go and sync_state.pushed_seq moves on, in
 * one transaction, then cloud-link.json notes the same pushed seq. A full
 * batch is followed by the next at once; no answer (or the cloud's error)
 * keeps the outbox as it is and tries again after 30 s, 1, 2, then 5 minutes.
 *
 * It stops (until the pharmacy's admin starts it again from Settings > Cloud:
 * services/cloudCopy.js takes the cloud's copy, after joining again with a
 * new PC code for DEVICE_NOT_LINKED) when:
 * - the data no longer matches what the cloud has: restored from a backup
 *   (sync_state.join_id isn't the link's, or its pushed_seq is behind the
 *   link's). Restores are refused on a joined PC (services/backups.js), but
 *   the restore when the app can't start (electron/startupRestore.js) remains;
 * - the cloud no longer knows this PC's token (DEVICE_NOT_LINKED): support
 *   freed it (phase 5 step 3), or it joined again elsewhere.
 * Stopped for its data, it still tells the cloud why when it stops and every
 * hour after (POST /sync/stopped; owner's decisions 2026-12-10), so the
 * admin platform shows it; a 401 there turns the stop into DEVICE_NOT_LINKED.
 *
 * Nothing is sent during a restore, nor while this PC's own plan doesn't
 * include Cloud Sync. Changes the cloud refused are counted in Settings >
 * Cloud (the cloud keeps them for Adurofie support).
 *
 * After each send (step 4), the PC fetches the changes made elsewhere
 * (GET /sync/pull after sync_state.pull_cursor, services/syncPull.js on the
 * cloud) and saves them (services/cloudFetch.js), up to 500 at a time; a full
 * answer is followed by the next at once. Fetch problems are noted apart
 * (link.sync.fetchError); a 401 stops both, as for sending.
 *
 * Photos and scans go apart (services/cloudFiles.js): a batch's files before
 * the batch, and after each sync a few of the photos the PC had when it
 * joined, and the cloud's files of the records on this PC.
 *
 * A change this PC passed to the cloud first (services/cloudFirst.js) is
 * fetched back at once: waitForCloudChanges fetches until the cloud's answers
 * reach the transaction mark the cloud gave with it.
 */
import db from '../config/database.js';
import { readLink, writeLink, cloudRequest, cloudError } from './cloudLink.js';
import { getCurrentJob } from './backups.js';
import { activeLicence } from './entitlement.js';
import { planIncludes, featureName } from '../middleware/features.js';
import { FEATURE_MODULES } from '../constants/features.js';
import { SYNC_TABLES, SYNC_WRITERS, isLocalColumn } from '../sync/syncTables.js';
import { readRowsByKey } from '../sync/rowsByKey.js';
import { lastMigrationName } from '../sync/schemaVersion.js';
import { applyCloudChanges } from './cloudFetch.js';
import { sendFiles, filesOfChanges, moveFiles, noteAttachmentsFetched } from './cloudFiles.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('cloud-sync');
const MINUTE = 60 * 1000;

const DEFAULTS = Object.freeze({
  intervalMs: 15 * 1000,
  firstDelayMs: 20 * 1000,
  // The next batch after a full one
  followUpMs: 1000,
  idleMs: 60 * MINUTE,
  backoffMs: [30 * 1000, MINUTE, 2 * MINUTE, 5 * MINUTE],
  batchRows: 500,
  // Under the cloud's 10 MB limit on a request
  maxBatchBytes: 4 * 1024 * 1024,
  requestMs: 60 * 1000,
  // Fetching back a change passed to the cloud: at most this long, a fetch
  // every catchUpPollMs while the cloud's answers don't reach it yet
  catchUpMs: 10 * 1000,
  catchUpPollMs: 250,
  // A PC stopped for its data tells the cloud why this often (after a failed
  // try: stoppedRetryMs)
  stoppedReportMs: 60 * MINUTE,
  stoppedRetryMs: 5 * MINUTE,
  clock: () => new Date(),
});

let settings = { ...DEFAULTS };
let running = null;
let timer = null;
let schedulerOn = false;
let failures = 0;
let lastLoggedError = null;

/** Tests: shorter waits, smaller batches, another clock */
export function configureCloudSync(overrides = {}) {
  settings = { ...settings, ...overrides };
}

export function resetCloudSyncForTests() {
  stopCloudSync();
  settings = { ...DEFAULTS };
  running = null;
  failures = 0;
  lastLoggedError = null;
}

// --- Reading what to send ---------------------------------------------------

const isLocalSetting = (rules, row) => Boolean(rules.localKeys && row && rules.localKeys.values.includes(row[rules.localKeys.column]));

function parseKey(text) {
  try {
    const key = JSON.parse(text);
    return Array.isArray(key) && key.length && key.every((part) => part !== null && part !== undefined) ? key.map(String) : null;
  } catch {
    return null;
  }
}

// The row as the cloud gets it: without the PC's own columns
function sendable(table, row) {
  const values = {};
  for (const [column, value] of Object.entries(row)) {
    if (!isLocalColumn(table, column)) values[column] = value;
  }
  return values;
}

/**
 * The next batch: the outbox's first `rows` changes after `after`, each row
 * once (its last change) as it is now, read in one transaction.
 * { fromSeq, toSeq, changes, full } (changes may be empty when every change
 * was to a row that stays on this PC: they are still acknowledged).
 */
export async function readBatch(conn, { after = 0, rows = settings.batchRows } = {}) {
  return conn.transaction(async (trx) => {
    const entries = await trx('sync_outbox').where('seq', '>', after).orderBy('seq').limit(rows);
    if (!entries.length) return { fromSeq: after, toSeq: after, changes: [], full: false };

    const lastOf = new Map();
    for (const entry of entries) lastOf.set(`${entry.table_name}\u0000${entry.row_key}`, entry);
    const chosen = [...lastOf.values()]
      .map((entry) => ({ ...entry, key: parseKey(entry.row_key), rules: SYNC_TABLES[entry.table_name] }))
      .filter((entry) => entry.key && entry.rules && entry.rules.writer !== SYNC_WRITERS.LOCAL)
      .sort((a, b) => Number(a.seq) - Number(b.seq));

    const found = new Map();
    for (const table of new Set(chosen.map((entry) => entry.table_name))) {
      const keys = chosen.filter((entry) => entry.table_name === table).map((entry) => entry.key);
      found.set(table, await readRowsByKey(trx, table, keys));
    }

    const changes = [];
    for (const entry of chosen) {
      const row = found.get(entry.table_name).get(JSON.stringify(entry.key)) || null;
      if (isLocalSetting(entry.rules, row)) continue;
      const change = { table: entry.table_name, key: entry.key, op: row ? 'upsert' : 'delete', changedAt: entry.changed_at };
      if (row) change.row = sendable(entry.table_name, row);
      changes.push(change);
    }
    return {
      fromSeq: Number(entries[0].seq),
      toSeq: Number(entries[entries.length - 1].seq),
      changes,
      full: entries.length === rows,
    };
  });
}

// --- Sending -------------------------------------------------------------------

async function organizationId(conn) {
  const row = await conn('organizations').orderBy('created_at').first('id');
  return row?.id || null;
}

async function syncState(conn) {
  return conn('sync_state').where('id', 1).first('join_id', 'pushed_seq', 'pull_cursor');
}

// Still the data the cloud got? (not restored from a backup since)
const dataMatches = (link, state) =>
  Boolean(state) && !(link.joinId && state.join_id !== link.joinId) && Number(state.pushed_seq) >= (Number(link.pushedSeq) || 0);

// The link's sync notes, changed (the link read again: it may have changed)
function noteSync(change) {
  const link = readLink();
  if (link?.state !== 'joined') return null;
  const next = { ...link, ...(change.link || {}), sync: { ...(link.sync || {}), ...(change.sync || {}) } };
  writeLink(next);
  return next;
}

function stopSending(code, message, at) {
  log.error({ code }, 'Stopped sending changes to the cloud');
  noteSync({ sync: { stopped: { code, message, at }, lastError: null } });
  return { outcome: 'stopped', stopped: { code, message, at } };
}

function failed(code, message, at) {
  if (lastLoggedError !== code) {
    log.warn({ code, message }, "Couldn't send changes to the cloud");
    lastLoggedError = code;
  }
  noteSync({ sync: { lastError: { code, message, at } } });
  return { outcome: 'failed', error: { code, message } };
}

const DATA_RESTORED_MESSAGE =
  "This PC's data was restored from a backup, so it no longer matches the cloud's. It has stopped sending its changes to the cloud: take the cloud's copy below to start again.";

async function sendOnce(conn, { force = false } = {}) {
  const link = readLink();
  if (link?.state !== 'joined') return { outcome: 'not_joined' };
  if (link.sync?.stopped) return { outcome: 'stopped', stopped: link.sync.stopped };
  if (getCurrentJob() === 'restore') return { outcome: 'busy' };
  const at = settings.clock().toISOString();

  // Still the data the cloud got?
  const state = await syncState(conn);
  if (!dataMatches(link, state)) return stopSending('DATA_RESTORED', DATA_RESTORED_MESSAGE, at);

  const orgId = await organizationId(conn);
  if (!orgId || !(await planIncludes(conn, orgId, [FEATURE_MODULES.CLOUD_SYNC]))) {
    return failed(
      'CLOUD_NOT_IN_PLAN',
      `${featureName(FEATURE_MODULES.CLOUD_SYNC)} isn't included in this PC's plan, so its changes wait here. Settings > License shows the plans that include it.`,
      at
    );
  }

  const pushedSeq = Number(state.pushed_seq) || 0;
  const waiting = await conn('sync_outbox').where('seq', '>', pushedSeq).first(conn.raw('1 AS one'));
  const lastPush = Date.parse(link.sync?.lastPushAt || '');
  const idleDue = !Number.isFinite(lastPush) || settings.clock().getTime() - lastPush >= settings.idleMs;
  if (!force && !waiting && !idleDue) return { outcome: 'nothing' };

  // The batch, smaller when its rows are big
  const licence = await activeLicence(conn, orgId);
  let rows = settings.batchRows;
  let batch;
  let body;
  for (;;) {
    batch = await readBatch(conn, { after: pushedSeq, rows });
    body = {
      fromSeq: batch.fromSeq,
      toSeq: batch.toSeq,
      sentAt: settings.clock().toISOString(),
      schema: lastMigrationName(),
      licence: licence?.licence_token ? { token: licence.licence_token } : null,
      changes: batch.changes,
    };
    if (rows === 1 || Buffer.byteLength(JSON.stringify(body)) <= settings.maxBatchBytes) break;
    rows = Math.max(1, Math.floor(rows / 2));
  }

  // The photos and scans these rows name go first (services/cloudFiles.js)
  const files = await sendFiles(link, filesOfChanges(batch.changes));
  if (files.outcome === 'failed') {
    if (files.status === 401) return stopSending('DEVICE_NOT_LINKED', files.error.message, at);
    return failed(files.error.code, files.error.message, at);
  }

  const result = await cloudRequest(link.cloudUrl, '/sync/push', {
    method: 'POST',
    json: body,
    headers: { Authorization: `Bearer ${link.token}` },
    timeoutMs: settings.requestMs,
  });
  if (result.error) return failed('CLOUD_UNREACHABLE', "Can't reach the cloud from this PC at the moment. Its changes wait here.", at);
  if (result.status === 401) {
    const error = cloudError(result.status, result.body);
    return stopSending('DEVICE_NOT_LINKED', error.message, at);
  }
  if (!(result.status >= 200 && result.status < 300 && result.body?.success)) {
    const error = cloudError(result.status, result.body);
    return failed(error.code, error.message, at);
  }

  const answer = result.body.data || {};
  const told = Number(answer.acked);
  if (!Number.isSafeInteger(told) || told < 0) return failed('CLOUD_ERROR', "The cloud's answer didn't say which changes it has.", at);
  // Never more than this batch covered
  const acked = Math.max(pushedSeq, Math.min(told, batch.toSeq));
  await conn.transaction(async (trx) => {
    await trx('sync_outbox').where('seq', '<=', acked).del();
    await trx('sync_state').where('id', 1).where('pushed_seq', '<', acked).update({ pushed_seq: acked });
  });
  failures = 0;
  lastLoggedError = null;
  const refusedCount = Number(answer.refusedCount) || 0;
  if (refusedCount) log.warn({ refused: refusedCount, reasons: [...new Set((answer.refused || []).map((r) => r.reason))] }, 'The cloud refused some changes');
  noteSync({
    link: { pushedSeq: acked },
    sync: {
      lastPushAt: answer.serverTime || at,
      lastError: null,
      refusedTotal: Number(answer.refusedTotal) || 0,
      ...(refusedCount ? { lastRefusedAt: at } : {}),
    },
  });
  return {
    outcome: 'sent',
    sent: batch.changes.length,
    acked,
    full: batch.full,
    applied: Number(answer.applied) || 0,
    older: Number(answer.older) || 0,
    ignored: Number(answer.ignored) || 0,
    refusedCount,
    licence: answer.licence?.outcome || null,
  };
}

// --- Fetching ------------------------------------------------------------------

function fetchFailed(code, message, at) {
  if (lastLoggedError !== `fetch:${code}`) {
    log.warn({ code, message }, "Couldn't fetch the cloud's changes");
    lastLoggedError = `fetch:${code}`;
  }
  noteSync({ sync: { fetchError: { code, message, at } } });
  return { outcome: 'failed', error: { code, message } };
}

async function fetchOnce(conn) {
  const link = readLink();
  if (link?.state !== 'joined') return { outcome: 'not_joined' };
  if (link.sync?.stopped) return { outcome: 'stopped', stopped: link.sync.stopped };
  if (getCurrentJob() === 'restore') return { outcome: 'busy' };
  const asked = settings.clock();
  const at = asked.toISOString();
  const state = await syncState(conn);
  if (!dataMatches(link, state)) return stopSending('DATA_RESTORED', DATA_RESTORED_MESSAGE, at);

  const sentCursor = state.pull_cursor || '';
  const query = new URLSearchParams({ after: sentCursor, limit: String(settings.batchRows) });
  const result = await cloudRequest(link.cloudUrl, `/sync/pull?${query}`, {
    headers: { Authorization: `Bearer ${link.token}` },
    timeoutMs: settings.requestMs,
  });
  if (result.error) return fetchFailed('CLOUD_UNREACHABLE', "Can't reach the cloud from this PC at the moment. It fetches the cloud's changes once it can.", at);
  if (result.status === 401) {
    const error = cloudError(result.status, result.body);
    return stopSending('DEVICE_NOT_LINKED', error.message, at);
  }
  if (!(result.status >= 200 && result.status < 300 && result.body?.success)) {
    const error = cloudError(result.status, result.body);
    return fetchFailed(error.code, error.message, at);
  }
  const answer = result.body.data || {};
  if (typeof answer.cursor !== 'string' || !answer.cursor || !Array.isArray(answer.changes)) {
    return fetchFailed('CLOUD_ERROR', "The cloud's answer didn't hold its changes.", at);
  }

  const saved = await applyCloudChanges(conn, {
    changes: answer.changes,
    cursor: answer.cursor,
    sentCursor,
    serverTime: answer.serverTime,
    at: asked,
    branchIds: link.device?.branchIds || [],
    joinId: link.joinId || null,
  });
  if (saved.outcome === 'restored') return stopSending('DATA_RESTORED', DATA_RESTORED_MESSAGE, at);
  if (saved.outcome !== 'saved') return { outcome: 'nothing' };
  noteAttachmentsFetched(answer.changes);
  const refusedCount = saved.refused.length;
  if (refusedCount) log.warn({ refused: refusedCount, reasons: [...new Set(saved.refused.map((r) => r.reason))] }, "This PC couldn't save some of the cloud's changes");
  const before = readLink();
  noteSync({
    sync: {
      lastFetchAt: answer.serverTime || at,
      fetchError: null,
      fetchRefusedTotal: (Number(before?.sync?.fetchRefusedTotal) || 0) + refusedCount,
    },
  });
  return {
    outcome: 'fetched',
    fetched: answer.changes.length,
    full: Boolean(answer.full),
    applied: saved.applied,
    older: saved.older,
    ignored: saved.ignored,
    refusedCount,
    held: saved.held,
    released: saved.released,
    upTo: typeof answer.upTo === 'string' ? answer.upTo : null,
  };
}

/**
 * A PC stopped for its data (DATA_RESTORED) tells the cloud why, at most every
 * stoppedReportMs (stoppedRetryMs after a failed try): the cloud's admin
 * platform shows it. Resolves to stopSending's result when the cloud no
 * longer knows the token, else null.
 */
async function reportStopped() {
  const link = readLink();
  const stopped = link?.state === 'joined' ? link.sync?.stopped : null;
  if (stopped?.code !== 'DATA_RESTORED') return null;
  const now = settings.clock();
  const last = link.sync.stoppedReport;
  const wait = last?.ok ? settings.stoppedReportMs : settings.stoppedRetryMs;
  if (last && now.getTime() - Date.parse(last.at) < wait) return null;
  const at = now.toISOString();
  const result = await cloudRequest(link.cloudUrl, '/sync/stopped', {
    method: 'POST',
    json: { code: stopped.code, at: stopped.at },
    headers: { Authorization: `Bearer ${link.token}` },
    timeoutMs: settings.requestMs,
  });
  if (result.status === 401) return stopSending('DEVICE_NOT_LINKED', cloudError(result.status, result.body).message, at);
  noteSync({ sync: { stoppedReport: { at, ok: !result.error && result.status >= 200 && result.status < 300 } } });
  return null;
}

async function syncOnce(conn, { force, fetch }) {
  let sent = await sendOnce(conn, { force });
  if (sent.outcome === 'stopped') {
    const unlinked = await reportStopped().catch((error) => {
      log.warn({ err: error }, "Couldn't tell the cloud why this PC stopped syncing");
      return null;
    });
    if (unlinked) sent = unlinked;
  }
  if (!fetch) return sent;
  const fetched = sent.outcome === 'sent' || sent.outcome === 'nothing' ? await fetchOnce(conn) : null;
  // Then a few photos and scans each way (services/cloudFiles.js)
  const files = fetched && ['fetched', 'nothing'].includes(fetched.outcome) ? await moveFiles(conn) : null;
  return { ...sent, fetch: fetched, files };
}

/**
 * Send this PC's waiting changes, then fetch the cloud's (one at a time: a
 * call while one is under way gets that one's result). force: send even
 * with nothing waiting (Sync Now). Resolves to { outcome: not_joined |
 * stopped | busy | nothing | failed | sent, ..., fetch: { outcome:
 * not_joined | stopped | busy | nothing | failed | fetched, ... } | null };
 * never rejects for the cloud's answers.
 */
export function syncWithCloud({ conn = db, force = false, fetch = true } = {}) {
  if (!running) {
    running = syncOnce(conn, { force, fetch }).finally(() => {
      running = null;
    });
  }
  return running;
}

/** Only send (no fetching) */
export function sendChanges({ conn = db, force = false } = {}) {
  return syncWithCloud({ conn, force, fetch: false });
}

/** Only fetch (one at a time with sending) */
export function fetchChanges({ conn = db } = {}) {
  if (!running) {
    running = fetchOnce(conn).finally(() => {
      running = null;
    });
  }
  return running;
}

const markOf = (text) => (typeof text === 'string' && /^\d{1,19}$/.test(text) ? BigInt(text) : null);
const pause = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms).unref?.();
});

/**
 * Fetch until the cloud's changes saved before `mark` (the X-Committed-Before
 * of its answer to a change this PC passed on) are here: until a fetch that
 * isn't full reaches it (its upTo). One at a time with the schedule; a fetch
 * under way may have started before the change was saved, so it fetches
 * again after it. Resolves true once they are here, false when fetching
 * fails or waitMs passes.
 */
export async function waitForCloudChanges({ conn = db, mark, waitMs = settings.catchUpMs } = {}) {
  const target = markOf(mark);
  if (target === null) return false;
  const deadline = Date.now() + waitMs;
  for (;;) {
    while (running) await running.catch(() => {});
    const result = await fetchChanges({ conn });
    // fetchChanges may have joined a send and fetch begun meanwhile
    const fetched = result && 'fetch' in result ? result.fetch : result;
    if (!fetched || ['failed', 'stopped', 'not_joined', 'busy'].includes(fetched.outcome)) return false;
    const upTo = markOf(fetched.upTo);
    if (fetched.outcome === 'fetched' && !fetched.full && upTo !== null && upTo >= target) return true;
    if (Date.now() >= deadline) return false;
    if (!(fetched.outcome === 'fetched' && fetched.full)) await pause(settings.catchUpPollMs);
  }
}

// --- The schedule ------------------------------------------------------------

function schedule(ms) {
  if (!schedulerOn) return;
  timer = setTimeout(tick, ms);
  timer.unref?.();
}

async function tick() {
  timer = null;
  let next = settings.intervalMs;
  try {
    const result = await syncWithCloud();
    if (result.outcome === 'failed' || result.fetch?.outcome === 'failed') {
      next = settings.backoffMs[Math.min(failures, settings.backoffMs.length - 1)];
      failures += 1;
    } else {
      failures = 0;
      if ((result.outcome === 'sent' && result.full) || (result.fetch?.outcome === 'fetched' && result.fetch.full) || result.files?.more) {
        next = settings.followUpMs;
      }
    }
  } catch (error) {
    log.error({ err: error }, 'Sending changes to the cloud failed');
    next = settings.backoffMs[Math.min(failures, settings.backoffMs.length - 1)];
    failures += 1;
  }
  schedule(next);
}

/** Start sending (the backend's start; does nothing until the PC joins) */
export function startCloudSync() {
  if (schedulerOn) return;
  schedulerOn = true;
  failures = 0;
  schedule(settings.firstDelayMs);
}

export function stopCloudSync() {
  schedulerOn = false;
  if (timer) clearTimeout(timer);
  timer = null;
}

export function isCloudSyncRunning() {
  return schedulerOn;
}
