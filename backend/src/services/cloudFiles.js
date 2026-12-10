/**
 * Photos and scans travelling with sync, a joined PC's side (cloud phase 5;
 * roadmap section 8). The cloud's side is services/syncFiles.js.
 *
 * An attachment's row syncs like any other row, but its picture is a file
 * beside the database (services/attachments.js), named by the SHA-256 of its
 * bytes and its type. So the files go apart:
 *
 * Up. Before a batch of changes goes (sendOnce in services/cloudSync.js), the
 * files its attachment rows name are sent first, those the cloud doesn't
 * have (sendFiles), so a row never reaches the cloud before its file. No
 * answer keeps the batch here; a file the cloud refuses (not a picture, its
 * bytes changed) is logged and the row goes without it, so one bad file
 * never stops sync, and so does a file this PC doesn't have (lost before it
 * joined). The photos this PC had when it joined came to the cloud as rows
 * in its copy, not through the outbox: they are sent a few at a time after
 * each sync, in name order, until all are there (moveFiles).
 *
 * Down. After a fetch that brought attachment rows, and once after joining
 * (a branch's PC starts from the cloud's copy), the PC fetches the files of
 * the records it has: products' photos, the receipt logo, and the scans of
 * the prescriptions on this PC (another branch's prescriptions never come
 * here), a few at a time. A file the cloud is still waiting for (the PC it
 * was added on hasn't synced) is asked for again an hour later; one the
 * cloud says isn't for this PC is left.
 *
 * What it has done is in cloud-link.json, link.files, for the link's joinId
 * (a new join starts again): { joinId, sentAfter, sentAll, fetchDue,
 * waitingHere, lastCheckAt, error }.
 */
import fsp from 'fs/promises';
import db from '../config/database.js';
import { readLink, writeLink, cloudRequest, cloudError } from './cloudLink.js';
import { attachmentsDir, filesOfRow, hasStoredFile, imageTypeOf, placeStoredFile, sha256Of, storedPath } from './attachments.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('cloud-files');

const DEFAULTS = Object.freeze({
  // At most this many files, and about this many bytes, each way per pass
  filesPerPass: 20,
  bytesPerPass: 10 * 1024 * 1024,
  // The names asked about at once (the cloud takes 500)
  namesPerAsk: 500,
  // A file the cloud is still waiting for is asked for again after this
  recheckMs: 60 * 60 * 1000,
  requestMs: 60 * 1000,
  clock: () => new Date(),
});

let settings = { ...DEFAULTS };

/** Tests: smaller passes, another clock */
export function configureCloudFiles(overrides = {}) {
  settings = { ...settings, ...overrides };
}

export function resetCloudFilesForTests() {
  settings = { ...DEFAULTS };
}

const UNREACHABLE = "Can't reach the cloud from this PC at the moment. Its changes wait here.";

function localDir() {
  try {
    return attachmentsDir();
  } catch {
    // A database in memory: no photos
    return null;
  }
}

/** What has been done for this join (a new join starts again) */
export function filesState(link) {
  const joinId = link?.joinId || null;
  if (link?.files && link.files.joinId === joinId) return link.files;
  return { joinId, sentAfter: '', sentAll: false, fetchDue: true, waitingHere: 0, lastCheckAt: null, error: null };
}

function noteFiles(change) {
  const link = readLink();
  if (link?.state !== 'joined') return;
  writeLink({ ...link, files: { ...filesState(link), ...change } });
}

/** A fetch brought attachment rows: their files are fetched after it */
export function noteAttachmentsFetched(changes) {
  if (changes.some((change) => change.table === 'attachments' && change.op === 'upsert')) noteFiles({ fetchDue: true });
}

/** The files the attachment rows of a batch of changes name (not removed ones): [{ name, sha256, ext }] */
export function filesOfChanges(changes) {
  const files = new Map();
  for (const change of changes) {
    if (change.table !== 'attachments' || change.op !== 'upsert' || change.row?.removed_at) continue;
    for (const file of filesOfRow(change.row)) files.set(file.name, file);
  }
  return [...files.values()];
}

const authorization = (link) => ({ Authorization: `Bearer ${link.token}` });

function failure(result) {
  if (result.error) return { status: null, error: { code: 'CLOUD_UNREACHABLE', message: UNREACHABLE } };
  return { status: result.status, error: cloudError(result.status, result.body) };
}

/** Which of these names the cloud lacks: { missing } or { failed: { status, error } } */
async function askMissing(link, names) {
  const missing = [];
  for (let start = 0; start < names.length; start += settings.namesPerAsk) {
    const result = await cloudRequest(link.cloudUrl, '/sync/files/missing', {
      method: 'POST',
      json: { files: names.slice(start, start + settings.namesPerAsk) },
      headers: authorization(link),
      timeoutMs: settings.requestMs,
    });
    if (!(result.status >= 200 && result.status < 300 && Array.isArray(result.body?.data?.missing))) return { failed: failure(result) };
    missing.push(...result.body.data.missing);
  }
  return { missing };
}

/** Send one file: { outcome: sent | refused | not_here, bytes } or { failed } */
async function sendFile(link, dir, file) {
  let bytes;
  try {
    bytes = await fsp.readFile(storedPath(file.sha256, file.ext, dir));
  } catch (error) {
    if (error.code === 'ENOENT') return { outcome: 'not_here', bytes: 0 };
    throw error;
  }
  const result = await cloudRequest(link.cloudUrl, `/sync/files/${file.name}`, {
    method: 'PUT',
    body: bytes,
    headers: { ...authorization(link), 'Content-Type': 'application/octet-stream' },
    timeoutMs: settings.requestMs,
  });
  if (result.status >= 200 && result.status < 300) return { outcome: 'sent', bytes: bytes.length };
  // Refused for what it is (not for this PC's link or plan): the row goes without it
  if (!result.error && [400, 413, 415].includes(result.status)) {
    log.warn({ file: file.name, code: result.body?.error?.code }, 'The cloud refused a photo');
    return { outcome: 'refused', bytes: bytes.length };
  }
  return { failed: failure(result) };
}

/**
 * Send the files the cloud lacks, until the budget ({ files, bytes }, used up
 * as it goes) runs out. { sent, refused, notHere, last (the last name sent),
 * stoppedAt (the first name left for want of budget) } or { failed: { status,
 * error } }
 */
async function sendMissing(link, dir, files, budget = { files: Infinity, bytes: Infinity }) {
  const done = { sent: 0, refused: 0, notHere: 0, last: null, stoppedAt: null };
  if (!files.length) return done;
  const asked = await askMissing(link, files.map((file) => file.name));
  if (asked.failed) return { failed: asked.failed };
  const byName = new Map(files.map((file) => [file.name, file]));
  for (const name of asked.missing) {
    const file = byName.get(name);
    if (!file) continue;
    if (budget.files <= 0 || budget.bytes <= 0) {
      done.stoppedAt = name;
      break;
    }
    const sent = await sendFile(link, dir, file);
    if (sent.failed) return { failed: sent.failed };
    budget.files -= 1;
    budget.bytes -= sent.bytes;
    if (sent.outcome === 'sent') done.sent += 1;
    else if (sent.outcome === 'refused') done.refused += 1;
    else done.notHere += 1;
    done.last = name;
  }
  return done;
}

/**
 * The files of a batch of changes, before the batch (sendOnce): { outcome:
 * 'ok', sent, refused, notHere } or { outcome: 'failed', status, error }
 */
export async function sendFiles(link, files) {
  const dir = localDir();
  if (!files.length) return { outcome: 'ok', sent: 0, refused: 0, notHere: 0 };
  if (!dir) return { outcome: 'ok', sent: 0, refused: 0, notHere: files.length };
  const done = await sendMissing(link, dir, files);
  if (done.failed) return { outcome: 'failed', ...done.failed };
  return { outcome: 'ok', sent: done.sent, refused: done.refused, notHere: done.notHere };
}

// --- After each sync ---------------------------------------------------------------

/** The files of every attachment on this PC that isn't removed, by name: [{ name, sha256, ext }] */
async function filesHere(conn) {
  const rows = await conn('attachments').whereNull('removed_at').select('sha256', 'file_ext', 'thumb_sha256', 'thumb_ext');
  const files = new Map();
  for (const row of rows) for (const file of filesOfRow(row)) files.set(file.name, file);
  return [...files.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** The photos this PC had when it joined, a few at a time */
async function sendEarlierFiles(conn, link, dir, state, budget) {
  const chunk = (await filesHere(conn)).filter((file) => file.name > (state.sentAfter || '')).slice(0, settings.namesPerAsk);
  const done = await sendMissing(link, dir, chunk, budget);
  if (done.failed) return done;
  const finished = !done.stoppedAt;
  return {
    sent: done.sent,
    sentAfter: finished ? (chunk.length ? chunk[chunk.length - 1].name : state.sentAfter) : done.last || state.sentAfter,
    sentAll: finished && chunk.length < settings.namesPerAsk,
  };
}

/** A file's bytes from the cloud: { status, bytes } or { status, body } or { error } */
async function downloadFile(link, name) {
  try {
    const response = await fetch(`${link.cloudUrl}/api/v1/sync/files/${name}`, {
      headers: authorization(link),
      signal: AbortSignal.timeout(settings.requestMs),
    });
    if (response.ok) return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()) };
    let body = null;
    try {
      body = JSON.parse(await response.text());
    } catch {
      // A proxy's error page, say
    }
    return { status: response.status, body };
  } catch (error) {
    return { error };
  }
}

/** The files of the records on this PC that aren't here: the products', the logo, its prescriptions' */
async function filesWanted(conn, dir) {
  const rows = await conn('attachments as a')
    .whereNull('a.removed_at')
    .where((query) =>
      query.whereNot('a.entity_type', 'prescription').orWhereExists(function prescriptionHere() {
        this.select(conn.raw('1')).from('prescriptions as p').whereRaw('p.id = a.entity_id');
      })
    )
    .select('a.sha256', 'a.file_ext', 'a.thumb_sha256', 'a.thumb_ext');
  const files = new Map();
  for (const row of rows) for (const file of filesOfRow(row)) files.set(file.name, file);
  const wanted = [];
  for (const file of files.values()) {
    if (!(await hasStoredFile(file.sha256, file.ext, dir))) wanted.push(file);
  }
  return wanted.sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** Fetch what isn't here: { fetched, waiting, more } or { failed } */
async function fetchWanted(conn, link, dir, budget) {
  const done = { fetched: 0, waiting: 0, more: false };
  for (const file of await filesWanted(conn, dir)) {
    if (budget.files <= 0 || budget.bytes <= 0) {
      done.more = true;
      break;
    }
    const result = await downloadFile(link, file.name);
    budget.files -= 1;
    if (result.bytes) {
      budget.bytes -= result.bytes.length;
      if (sha256Of(result.bytes) !== file.sha256 || imageTypeOf(result.bytes)?.ext !== file.ext) {
        log.warn({ file: file.name }, "A photo from the cloud didn't match its name; asked for again later");
        done.waiting += 1;
        continue;
      }
      await placeStoredFile(file.sha256, file.ext, (temporary) => fsp.writeFile(temporary, result.bytes), dir);
      done.fetched += 1;
    } else if (result.status === 404 && result.body?.error?.code === 'FILE_NOT_HERE_YET') {
      done.waiting += 1;
    } else if (result.status === 404) {
      // Not for this PC (another branch's scan, say): left
    } else {
      return { failed: failure(result) };
    }
  }
  return done;
}

/**
 * After each sync (services/cloudSync.js): send a few of the photos this PC
 * had when it joined, and fetch a few of those the cloud has for it.
 * Resolves to { outcome: not_joined | nothing | failed | done, sent,
 * fetched, waiting, more } (more: call again soon); never rejects for the
 * cloud's answers.
 */
export async function moveFiles(conn = db) {
  const link = readLink();
  if (link?.state !== 'joined' || link.sync?.stopped) return { outcome: 'not_joined' };
  const dir = localDir();
  if (!dir) return { outcome: 'nothing' };
  let state = filesState(link);
  const at = settings.clock();
  const budget = { files: settings.filesPerPass, bytes: settings.bytesPerPass };
  const result = { outcome: 'done', sent: 0, fetched: 0, waiting: state.waitingHere || 0, more: false };
  const failed = (failedWith) => {
    if (state.error?.code !== failedWith.error.code) log.warn({ code: failedWith.error.code }, "Photos and scans couldn't go across");
    noteFiles({ ...state, error: { ...failedWith.error, at: at.toISOString() } });
    return { outcome: 'failed', error: failedWith.error, status: failedWith.status };
  };

  if (!state.sentAll) {
    const up = await sendEarlierFiles(conn, link, dir, state, budget);
    if (up.failed) return failed(up.failed);
    state = { ...state, sentAfter: up.sentAfter, sentAll: up.sentAll };
    result.sent = up.sent;
    result.more = !up.sentAll;
  }

  const lastCheck = Date.parse(state.lastCheckAt || '');
  const recheck = state.waitingHere > 0 && (!Number.isFinite(lastCheck) || at.getTime() - lastCheck >= settings.recheckMs);
  if ((state.fetchDue || recheck) && budget.files > 0 && budget.bytes > 0) {
    const down = await fetchWanted(conn, link, dir, budget);
    if (down.failed) return failed(down.failed);
    result.fetched = down.fetched;
    result.waiting = down.waiting;
    if (down.more) result.more = true;
    else state = { ...state, fetchDue: false, waitingHere: down.waiting, lastCheckAt: at.toISOString() };
  } else if (state.fetchDue) {
    result.more = true;
  }
  noteFiles({ ...state, error: null });
  return result;
}
