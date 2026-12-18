/**
 * The main PC joining the cloud with an invite code (roadmap section 8, phase
 * 3 step 2; owner's decision 2026-12-07): Settings > Cloud (routes/cloud.js).
 * The cloud's side is services/cloudJoin.js.
 *
 * 1. The owner types the invite code from Adurofie. The cloud says which
 *    pharmacy code it joins as (checkInviteCode), before anything is sent.
 * 2. Joining (joinCloud), with the plan's Cloud Sync and a code on every
 *    active branch: the database is copied on the app's only connection, and
 *    in the same moment sync's record of changes is turned on
 *    (sync/changeCapture.js), so every change after the copy is recorded and
 *    nothing sold meanwhile is missed. The copy is sent to the cloud, which
 *    adds the pharmacy and answers this PC's device token.
 * 3. If the cloud refuses (a wrong or used invite, a plan without Cloud
 *    Sync...), nothing was added there: recording stops and its records go.
 *    If no answer comes (the connection dropped, the cloud timed out), the
 *    PC can't tell whether it joined, so it keeps recording and keeps the
 *    invite: joining again asks the cloud, which either gives this PC its
 *    token (it had joined) or takes a new copy (it hadn't). The owner can also
 *    stop joining (stopJoining).
 *
 * Kept in the data folder (cloud-link.json), outside pharmacy.db like the
 * device id and the session secret, so a backup carries no device token:
 *   { state: 'joining', cloudUrl, invite, pharmacyCode, name, startedAt, joinId }
 *   { state: 'joined', cloudUrl, pharmacy: { code, name }, device, token, joinedAt,
 *     joinId, pushedSeq, sync: { lastPushAt, lastError, refusedTotal, stopped,
 *     lastFetchAt, fetchError, fetchRefusedTotal } }
 * A new branch's PC that joined from its first-run wizard
 * (services/branchPcSetup.js) has kind: 'branch' and branch: { id, name, code }
 * too: every write there goes to that branch (branchOfThisPc,
 * middleware/tenant.js).
 *
 * joinId: a random id written into sync_state with the copy the cloud got,
 * and pushedSeq: the last of this PC's changes the cloud has (also in
 * sync_state). Data restored from a backup has another join id or a smaller
 * pushed seq, and the PC stops sending (services/cloudSync.js sends the
 * changes, phase 3 step 3).
 *
 * The cloud's address is ADUROFIE_CLOUD_URL (electron/cloudServer.js passes
 * it; none in an installed app until the cloud is hosted, phase 5).
 */
import crypto from 'crypto';
import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import { getDatabaseFile, isCloudServer } from '../config/database.js';
import { copyDatabaseForCloud, getCurrentJob } from './backups.js';
import { getDeviceId } from './deviceId.js';
import { assertPlanIncludes, planIncludes } from '../middleware/features.js';
import { ensureChangeCapture, setCapture, captureState } from '../sync/changeCapture.js';
import { normalizeInviteCode, formatInviteCode } from '../constants/inviteCodes.js';
import {
  readCloudLinkIn,
  writeCloudLinkIn,
  clearCloudLinkIn,
  readBranchJoinIn,
  writeBranchJoinIn,
  clearBranchJoinIn,
} from '../sync/cloudLinkFile.js';
import { FEATURE_MODULES } from '../constants/features.js';
import { activeLicence, licenceTrust } from './entitlement.js';
import { ApiError, createAuditLog, now } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('cloud-link');
const REQUEST_MS = 20 * 1000;
const UPLOAD_MS = 60 * 60 * 1000;
const HELLO_MS = 10 * 1000;

let memoryLink = null;
let memoryBranchJoin = null;
let joining = false;
// The branch of a branch's PC ({ id, name }), null on any other PC;
// undefined until the link is first read
let pcBranch;

function dataFolder() {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  const file = getDatabaseFile();
  return file ? path.dirname(file) : null;
}

/** The cloud's address (ADUROFIE_CLOUD_URL), or null while there is none */
export function cloudUrl(env = process.env) {
  const value = String(env.ADUROFIE_CLOUD_URL || '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s/]+/i.test(value) ? value : null;
}

/** This PC's link to the cloud (cloud-link.json, sync/cloudLinkFile.js), or null */
export function readLink() {
  const folder = dataFolder();
  return folder ? readCloudLinkIn(folder) : memoryLink;
}

const branchOfLink = (link) =>
  link?.state === 'joined' && link.kind === 'branch' && link.device?.branchIds?.length
    ? { id: String(link.device.branchIds[0]), name: link.branch?.name || null }
    : null;

export function writeLink(link) {
  const folder = dataFolder();
  if (folder) writeCloudLinkIn(folder, link);
  else memoryLink = link;
  pcBranch = branchOfLink(link);
}

function clearLink() {
  memoryLink = null;
  clearCloudLinkIn(dataFolder());
  pcBranch = null;
}

/**
 * The branch this PC makes the sales, stock and cash of when it is a branch's
 * own PC (joined from the cloud: services/branchPcSetup.js): { id, name }, or
 * null on any other PC. Kept in memory once read: this process alone writes
 * the link, and a branch's PC stays one.
 */
export function branchOfThisPc() {
  if (isCloudServer) return null;
  if (pcBranch === undefined) pcBranch = branchOfLink(readLink());
  return pcBranch;
}

/**
 * A branch's PC that has its device token but not yet its data (the
 * first-run wizard: services/branchPcSetup.js): branch-join.json, or null
 */
export function readBranchJoin() {
  const folder = dataFolder();
  return folder ? readBranchJoinIn(folder) : memoryBranchJoin;
}

export function writeBranchJoin(join) {
  const folder = dataFolder();
  if (folder) writeBranchJoinIn(folder, join);
  else memoryBranchJoin = join;
}

export function clearBranchJoin() {
  memoryBranchJoin = null;
  clearBranchJoinIn(dataFolder());
}

/** Forget the link kept in memory (tests without a data folder) */
export function forgetLinkForTests() {
  memoryLink = null;
  memoryBranchJoin = null;
  joining = false;
  pcBranch = undefined;
}

// --- Talking to the cloud ---------------------------------------------------

export function cloudError(status, body) {
  const code = body?.error?.code || 'CLOUD_ERROR';
  const message = body?.error?.message || `The cloud answered ${status}`;
  return new ApiError(status >= 400 && status < 500 ? status : 502, code, message);
}

const unreachable = () =>
  new ApiError(502, 'CLOUD_UNREACHABLE', "Adurofie couldn't reach the cloud. Check this PC's internet connection and try again.");

/**
 * A request to the cloud: { status, body, headers } (body: the parsed JSON,
 * or null), or { error } when no answer came. Never rejects.
 */
export async function cloudRequest(url, apiPath, { method = 'GET', json = undefined, body = undefined, headers = {}, timeoutMs = REQUEST_MS } = {}) {
  try {
    const response = await fetch(`${url}/api/v1${apiPath}`, {
      method,
      headers: { Accept: 'application/json', ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: json !== undefined ? JSON.stringify(json) : body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      // A proxy's error page, say
    }
    return { status: response.status, body: parsed, headers: response.headers };
  } catch (error) {
    return { error };
  }
}

/** The cloud's answer, or the ApiError to throw */
export function answerOf(result) {
  if (result.error) throw unreachable();
  if (result.status >= 200 && result.status < 300 && result.body?.success) return result.body.data;
  throw cloudError(result.status, result.body);
}

// The cloud's limit on requests from one address (429, middleware/requestLimits.js)
// turned the request away before looking at it: it says nothing of an
// earlier try whose answer was lost
export const isLimited = (result) => !result.error && result.status === 429;

// A refusal means the cloud added nothing; anything else (no answer, a
// server error, a gateway that gave up, this PC's own join still being
// added: JOIN_UNDER_WAY, too many requests: isLimited) leaves it unknown
export const isRefusal = (result) =>
  !result.error &&
  result.status >= 400 &&
  result.status < 500 &&
  !isLimited(result) &&
  Boolean(result.body?.error) &&
  result.body.error.code !== 'JOIN_UNDER_WAY';

export function requireCloudUrl() {
  const url = cloudUrl();
  if (!url) throw new ApiError(503, 'CLOUD_NOT_AVAILABLE', "The Adurofie cloud isn't open yet.");
  return url;
}

// --- What Settings > Cloud shows --------------------------------------------

async function branchesWithoutCode(conn, organizationId) {
  return conn('branches')
    .where('organization_id', organizationId)
    .where((query) => query.where('is_active', 1).orWhereNull('is_active'))
    .where((query) => query.whereNull('code').orWhere('code', ''))
    .orderBy('name')
    .pluck('name');
}

async function waitingChanges(conn) {
  const row = await conn('sync_outbox').count({ count: '*' }).first();
  return Number(row?.count) || 0;
}

/**
 * { available, inPlan, state: 'not_joined' | 'joining' | 'joined',
 *   branchesWithoutCode, recording, invite?: { pharmacyCode, name, startedAt },
 *   pharmacy?, device?, joinedAt?, waitingChanges? }
 */
export async function cloudOverview(conn, organizationId) {
  const link = readLink();
  const [inPlan, withoutCode, state] = await Promise.all([
    planIncludes(conn, organizationId, [FEATURE_MODULES.CLOUD_SYNC]),
    branchesWithoutCode(conn, organizationId),
    captureState(conn),
  ]);
  const overview = {
    available: Boolean(cloudUrl()),
    inPlan,
    state: link?.state || 'not_joined',
    branchesWithoutCode: withoutCode,
    recording: state.capture,
  };
  if (link?.state === 'joining') {
    overview.invite = { pharmacyCode: link.pharmacyCode, name: link.name || null, startedAt: link.startedAt };
  }
  if (link?.state === 'joining' || link?.state === 'joined') overview.waitingChanges = await waitingChanges(conn);
  if (link?.state === 'joined') {
    overview.pharmacy = link.pharmacy;
    overview.device = { id: link.device?.id, name: link.device?.name || null };
    overview.joinedAt = link.joinedAt;
    // Sending this PC's changes and fetching the cloud's (services/cloudSync.js)
    const sync = link.sync || {};
    overview.sync = {
      lastPushAt: sync.lastPushAt || null,
      lastError: sync.lastError || null,
      refusedTotal: Number(sync.refusedTotal) || 0,
      stopped: sync.stopped || null,
      lastFetchAt: sync.lastFetchAt || null,
      fetchError: sync.fetchError || null,
      fetchRefusedTotal: Number(sync.fetchRefusedTotal) || 0,
    };
    // Photos and scans (services/cloudFiles.js), for this join
    const files = link.files && link.files.joinId === (link.joinId || null) ? link.files : null;
    overview.files = {
      sending: !files?.sentAll,
      waitingHere: Number(files?.waitingHere) || 0,
      error: files?.error || null,
    };
  }
  return overview;
}

/**
 * Is the cloud reachable with this PC's token? { ok, checkedAt, pharmacy? ,
 * error? } (joined PCs only)
 */
export async function cloudConnection() {
  const link = readLink();
  if (link?.state !== 'joined') throw new ApiError(409, 'NOT_JOINED', "This PC hasn't joined the cloud.");
  const result = await cloudRequest(link.cloudUrl, '/sync/hello', { headers: { Authorization: `Bearer ${link.token}` }, timeoutMs: HELLO_MS });
  const checkedAt = new Date().toISOString();
  if (result.error) return { ok: false, checkedAt, error: { code: 'CLOUD_UNREACHABLE', message: "Can't reach the cloud from this PC at the moment." } };
  if (result.status === 200 && result.body?.success) return { ok: true, checkedAt, pharmacy: result.body.data.pharmacy };
  const error = cloudError(result.status, result.body);
  return { ok: false, checkedAt, error: { code: error.code, message: error.message } };
}

// --- Joining ------------------------------------------------------------------

// The database file's size, sent with the invite check so the cloud refuses
// data too big before it is sent (undefined for an in-memory database)
function databaseBytes() {
  const file = getDatabaseFile();
  try {
    return file ? fs.statSync(file).size : undefined;
  } catch {
    return undefined;
  }
}

function inviteOrThrow(invite) {
  const code = normalizeInviteCode(invite);
  if (!code) throw new ApiError(400, 'VALIDATION_ERROR', 'An invite code has 16 letters and digits, like ABCD-EFGH-JKMN-PQRS.');
  return formatInviteCode(code);
}

async function assertCanJoin(conn, organizationId) {
  await assertPlanIncludes(conn, organizationId, FEATURE_MODULES.CLOUD_SYNC);
  const withoutCode = await branchesWithoutCode(conn, organizationId);
  if (withoutCode.length) {
    throw new ApiError(
      400,
      'BRANCH_CODE_REQUIRED',
      `Every branch needs a code before the pharmacy joins the cloud (Settings > Pharmacy Info). Without one: ${withoutCode.join(', ')}.`
    );
  }
}

// The id of the licence the admin platform signed for this PC, or null: an
// invite made for another licence is refused before the data is sent
async function signedLicenceId(conn, organizationId) {
  const licence = await activeLicence(conn, organizationId);
  if (!licence) return null;
  const trust = licenceTrust(licence);
  return trust.state === 'signed' ? trust.claims?.lid || null : null;
}

/**
 * What an invite code joins, from the cloud: { pharmacyCode, name,
 * expiresAt, joined }. The cloud's refusals come back as they are (404
 * INVITE_NOT_FOUND, 409 INVITE_USED, 410 INVITE_EXPIRED, 409
 * INVITE_OTHER_LICENCE).
 */
export async function checkInviteCode(conn, organizationId, invite) {
  const url = requireCloudUrl();
  const code = inviteOrThrow(invite);
  await assertPlanIncludes(conn, organizationId, FEATURE_MODULES.CLOUD_SYNC);
  const licenceId = await signedLicenceId(conn, organizationId);
  return answerOf(
    await cloudRequest(url, '/join/invite', { method: 'POST', json: { invite: code, deviceId: getDeviceId(), bytes: databaseBytes(), licenceId } })
  );
}

// Recording stops and its records go: the cloud has nothing of this PC's
async function stopRecording(conn) {
  await setCapture(conn, false);
  await conn('sync_outbox').del();
}

// The join id the data holds now (sync_state, migration 051)
async function dataJoinId(conn) {
  const row = await conn('sync_state').where('id', 1).first('join_id');
  return row?.join_id || null;
}

async function saveJoined(conn, { url, answer, joinId, organizationId, userId, ipAddress, again }) {
  writeLink({
    state: 'joined',
    cloudUrl: url,
    pharmacy: answer.pharmacy,
    device: { id: answer.device.id, name: answer.device.name || null, branchIds: answer.device.branchIds || [] },
    token: answer.token,
    joinedAt: now(),
    // The copy the cloud got (a PC that lost its link: the data's own)
    joinId: joinId || (await dataJoinId(conn)),
    pushedSeq: 0,
    sync: { lastPushAt: null, lastError: null, refusedTotal: 0, stopped: null, lastFetchAt: null, fetchError: null, fetchRefusedTotal: 0 },
  });
  await createAuditLog(conn, {
    organizationId,
    userId,
    entityType: 'cloud',
    action: 'join',
    description: `Joined the cloud as ${answer.pharmacy.code}${again ? ' (its link sent again)' : ''}`,
    newValues: { pharmacyCode: answer.pharmacy.code, device: answer.device.id },
    ipAddress,
  });
  // The cloud notes this PC has its token: the invite can't make another now
  const hello = await cloudConnection().catch(() => null);
  if (!hello?.ok) log.warn({ error: hello?.error }, 'Joined the cloud, but its first hello got no answer');
}

/**
 * Join the cloud with an invite code (or, while joining, the one kept).
 * Returns cloudOverview. Throws the cloud's refusals as they are, 400
 * BRANCH_CODE_REQUIRED, 403 FEATURE_NOT_IN_PLAN, 409 ALREADY_JOINED or
 * JOIN_IN_PROGRESS, 502 CLOUD_UNREACHABLE (nothing was sent) or
 * CLOUD_JOIN_UNSURE (sent, but no answer: join again to finish).
 */
export async function joinCloud(conn, { organizationId, invite = null, userId = null, ipAddress = null }) {
  if (joining) throw new ApiError(409, 'JOIN_IN_PROGRESS', 'This PC is joining the cloud already.');
  joining = true;
  try {
    const url = requireCloudUrl();
    const link = readLink();
    if (link?.state === 'joined') throw new ApiError(409, 'ALREADY_JOINED', 'This PC has joined the cloud already.');
    const code = inviteOrThrow(invite || (link?.state === 'joining' ? link.invite : null));
    if (getCurrentJob() === 'restore') throw new ApiError(409, 'JOB_IN_PROGRESS', 'A backup is being restored. Wait for it to finish.');
    await assertCanJoin(conn, organizationId);
    // The triggers that record changes, made again now: joining must never
    // go ahead without them (the start only logs if they can't be made)
    await ensureChangeCapture(conn);

    const deviceId = getDeviceId();
    const deviceName = os.hostname().slice(0, 100);
    const licenceId = await signedLicenceId(conn, organizationId);
    const checked = await cloudRequest(url, '/join/invite', { method: 'POST', json: { invite: code, deviceId, bytes: databaseBytes(), licenceId } });
    if (isRefusal(checked)) {
      // An earlier try that got no answer didn't join for this PC either
      if (link?.state === 'joining') {
        await stopRecording(conn);
        clearLink();
      }
      throw cloudError(checked.status, checked.body);
    }
    const answer = answerOf(checked);
    if (answer.joined) {
      // It had joined: only this PC's token went missing
      const again = answerOf(await cloudRequest(url, '/join/again', { method: 'POST', json: { invite: code, deviceId, name: deviceName } }));
      await saveJoined(conn, { url, answer: again, joinId: link?.joinId, organizationId, userId, ipAddress, again: true });
      return cloudOverview(conn, organizationId);
    }

    const joinId = crypto.randomUUID();
    writeLink({ state: 'joining', cloudUrl: url, invite: code, pharmacyCode: answer.pharmacyCode, name: answer.name || null, startedAt: now(), joinId });
    const folder = await fsp.mkdtemp(path.join(os.tmpdir(), 'adurofie-cloud-'));
    try {
      const file = path.join(folder, 'pharmacy.db');
      // The copy and the start of recording in one moment (see the top)
      try {
        await copyDatabaseForCloud(file, {
          before: (connection) => {
            connection.prepare('DELETE FROM sync_outbox').run();
            connection
              .prepare('UPDATE sync_state SET capture = 1, applying = 0, join_id = ?, pushed_seq = 0, pull_cursor = NULL, updated_at = ? WHERE id = 1')
              .run(joinId, now());
          },
        });
      } catch (error) {
        // Nothing was sent (a backup running, the disk full): back to how it
        // was. A PC that was joining already stays so, still recording
        if (link?.state !== 'joining') {
          await stopRecording(conn);
          clearLink();
        } else {
          // The join id of the data as it is now (the new one if the copy
          // got that far)
          writeLink({ ...link, joinId: await dataJoinId(conn) });
        }
        throw error;
      }
      const sent = await cloudRequest(url, '/join', {
        method: 'PUT',
        body: await fs.openAsBlob(file),
        headers: { 'Content-Type': 'application/octet-stream', 'X-Invite-Code': code, 'X-Device-Id': deviceId, 'X-Device-Name': deviceName },
        timeoutMs: UPLOAD_MS,
      });
      if (isRefusal(sent)) {
        await stopRecording(conn);
        clearLink();
        throw cloudError(sent.status, sent.body);
      }
      // Turned away before the cloud read it: still joining, and Try again
      // sends a new copy unless the invite says it joined
      if (isLimited(sent)) throw cloudError(sent.status, sent.body);
      if (sent.error || sent.status !== 201 || !sent.body?.success) {
        log.warn({ status: sent.status, err: sent.error }, 'Sent the data to the cloud, but no answer came');
        throw new ApiError(
          502,
          'CLOUD_JOIN_UNSURE',
          "The pharmacy's data was sent, but the cloud's answer didn't arrive, so this PC can't tell whether it joined. Check the internet connection and choose Try again."
        );
      }
      await saveJoined(conn, { url, answer: sent.body.data, joinId, organizationId, userId, ipAddress, again: false });
      return cloudOverview(conn, organizationId);
    } finally {
      await fsp.rm(folder, { recursive: true, force: true }).catch(() => {});
    }
  } finally {
    joining = false;
  }
}

/**
 * Give up a join that got no answer: recording stops and the invite is
 * forgotten. If the pharmacy did join, the cloud keeps the copy it got, and
 * Adurofie support removes it before the pharmacy can join again.
 */
export async function stopJoining(conn, { organizationId, userId = null, ipAddress = null }) {
  if (joining) throw new ApiError(409, 'JOIN_IN_PROGRESS', 'This PC is joining the cloud right now.');
  const link = readLink();
  if (link?.state !== 'joining') throw new ApiError(409, 'NOT_JOINING', "This PC isn't joining the cloud.");
  await stopRecording(conn);
  clearLink();
  await createAuditLog(conn, {
    organizationId,
    userId,
    entityType: 'cloud',
    action: 'stop_joining',
    description: `Stopped joining the cloud as ${link.pharmacyCode}`,
    ipAddress,
  });
  return cloudOverview(conn, organizationId);
}
