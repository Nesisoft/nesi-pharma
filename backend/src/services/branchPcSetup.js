/**
 * A new branch's PC joining its pharmacy on the cloud from the first-run
 * wizard (roadmap section 8, cloud phase 3 step 5, second part; owner's
 * decisions of 2026-12-08). The cloud's side is services/branchJoin.js.
 *
 * 1. An administrator makes a code for the branch's PC on the cloud's
 *    Settings > Branches. On the new PC the wizard's "Join your pharmacy's
 *    cloud" takes the pharmacy code and that code, and checkBranchJoin asks
 *    the cloud which pharmacy and branch they join, before anything changes.
 * 2. joinAsBranchPc: the cloud gives this PC its device token, writing for
 *    that branch only (POST /join/branch). The token waits in
 *    branch-join.json, not cloud-link.json: nothing syncs before the data is
 *    here. A join whose answer never came is unknown, so nothing is kept and
 *    joining again asks the cloud, which gives the token again
 *    (POST /join/branch/again) to the PC that joined with that code.
 * 3. The first copy (services/firstCopySave.js): fetched whole into a
 *    temporary file and checked, then saved into the empty database in one
 *    transaction that also turns sync's record of changes on, with the copy's
 *    join id and where fetching the cloud's changes starts. Only then does
 *    cloud-link.json say joined (kind 'branch': every write on this PC goes
 *    to that branch, middleware/tenant.js) and branch-join.json go. A copy
 *    that fails changes nothing here: joining again fetches it again with the
 *    token kept. A start that finds the copy saved but the link not yet
 *    written (the app stopped in between) finishes it (settleBranchJoin).
 * 4. Users sign in with their usual accounts, and an administrator activates
 *    the pharmacy's licence in Settings > License (owner's decision). Until
 *    then the PC is on the free plan and its changes wait here: they are
 *    sent with the plan's Cloud Sync only (services/cloudSync.js).
 *
 * While a join waits for its copy, the wizard offers only to fetch it again
 * or to stop joining (stopBranchJoin), and setting the PC up otherwise is
 * refused (409 BRANCH_JOIN_PENDING, routes/setup.js). Stopping doesn't tell
 * the cloud, which still counts this PC as the branch's PC: Adurofie support
 * frees the branch before another PC can join for it.
 */
import crypto from 'crypto';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import {
  cloudUrl,
  requireCloudUrl,
  cloudRequest,
  cloudError,
  answerOf,
  isRefusal,
  isLimited,
  readBranchJoin,
  writeBranchJoin,
  clearBranchJoin,
  readLink,
  writeLink,
  cloudConnection,
} from './cloudLink.js';
import { getDeviceId } from './deviceId.js';
import { downloadFirstCopy, saveFirstCopy } from './firstCopySave.js';
import { clearSetupCache } from '../middleware/setupGuard.js';
import { lastMigrationName } from '../sync/schemaVersion.js';
import { normalizePharmacyCode, pharmacyCodeProblem } from '../constants/pharmacyCodes.js';
import { normalizeInviteCode, formatInviteCode } from '../constants/inviteCodes.js';
import { ApiError, now } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('branch-pc-setup');

let working = false;

/** The pharmacy code and the PC's code as typed, checked: { pharmacyCode, code } */
export function typedCodes({ pharmacyCode, code } = {}) {
  const pharmacy = normalizePharmacyCode(pharmacyCode);
  const problem = pharmacyCodeProblem(pharmacy);
  if (problem) throw new ApiError(400, 'VALIDATION_ERROR', `${problem}: the code your pharmacy signs in to the cloud with.`);
  const normalized = normalizeInviteCode(code);
  if (!normalized) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      "The PC's code has 16 letters and digits, like ABCD-EFGH-JKMN-PQRS. An administrator makes it on the cloud's Settings > Branches."
    );
  }
  return { pharmacyCode: pharmacy, code: formatInviteCode(normalized) };
}

const pendingOf = (join) => (join ? { pharmacy: join.pharmacy, branch: join.branch, joinedAt: join.joinedAt } : null);

/** What the wizard shows: { available (the cloud's address is set), pending } */
export function branchJoinState() {
  return { available: Boolean(cloudUrl()), pending: pendingOf(readBranchJoin()) };
}

/** 409 BRANCH_JOIN_PENDING while a join waits for its copy (the other ways to set the PC up) */
export function assertNoBranchJoin() {
  if (readBranchJoin()) {
    throw new ApiError(
      409,
      'BRANCH_JOIN_PENDING',
      "This PC has joined a pharmacy on the cloud and is waiting for its data. Finish joining, or stop joining first."
    );
  }
}

/**
 * Which pharmacy and branch the codes join, from the cloud: { pharmacy,
 * branch, expiresAt, joined }. The cloud's refusals come back as they are
 * (404 BRANCH_CODE_NOT_FOUND, 409 BRANCH_CODE_USED, 410 BRANCH_CODE_EXPIRED...).
 */
export async function checkBranchJoin(input) {
  const url = requireCloudUrl();
  const codes = typedCodes(input);
  return answerOf(await cloudRequest(url, '/join/branch/check', { method: 'POST', json: { ...codes, deviceId: getDeviceId() } }));
}

// The device token for the codes: a new join, or the one whose answer was lost
// (also a PC joining again: services/cloudCopy.js)
export async function joinForToken(url, codes) {
  const deviceId = getDeviceId();
  const name = os.hostname().slice(0, 100);
  const checked = answerOf(await cloudRequest(url, '/join/branch/check', { method: 'POST', json: { ...codes, deviceId } }));
  if (checked.joined) {
    return answerOf(await cloudRequest(url, '/join/branch/again', { method: 'POST', json: { ...codes, deviceId, name } }));
  }
  const sent = await cloudRequest(url, '/join/branch', { method: 'POST', json: { ...codes, deviceId, name, schema: lastMigrationName() } });
  if (isRefusal(sent) || isLimited(sent)) throw cloudError(sent.status, sent.body);
  if (sent.error || sent.status !== 201 || !sent.body?.success) {
    log.warn({ status: sent.status, err: sent.error }, "Asked to join the cloud as a branch's PC, but no answer came");
    throw new ApiError(
      502,
      'CLOUD_JOIN_UNSURE',
      "The cloud's answer didn't arrive, so this PC can't tell whether it joined. Check the internet connection and choose Join again."
    );
  }
  return sent.body.data;
}

// The copy saved (its data holds the join's id): the link says joined
async function finishJoin(conn, join) {
  writeLink({
    state: 'joined',
    kind: 'branch',
    cloudUrl: join.cloudUrl,
    pharmacy: join.pharmacy,
    branch: join.branch,
    device: { id: join.device.id, name: join.device.name || null, branchIds: join.device.branchIds },
    token: join.token,
    joinedAt: join.joinedAt,
    joinId: join.joinId,
    pushedSeq: 0,
    sync: { lastPushAt: null, lastError: null, refusedTotal: 0, stopped: null, lastFetchAt: null, fetchError: null, fetchRefusedTotal: 0 },
  });
  clearBranchJoin();
  clearSetupCache();
}

async function dataJoinId(conn) {
  const row = await conn('sync_state').where('id', 1).first('join_id');
  return row?.join_id || null;
}

/**
 * At the start: a join whose copy was saved before the app stopped, without
 * its link written yet, is finished. Resolves true when it did.
 */
export async function settleBranchJoin(conn) {
  const join = readBranchJoin();
  if (!join?.joinId || readLink()) return false;
  if ((await dataJoinId(conn)) !== join.joinId) return false;
  await finishJoin(conn, join);
  log.info({ pharmacy: join.pharmacy?.code }, "Finished joining the cloud as a branch's PC: its data was saved before the app stopped");
  return true;
}

/**
 * Join the pharmacy on the cloud as a branch's PC and save the data it starts
 * from. With a join waiting for its copy, the codes aren't needed: the copy is
 * fetched again. Returns { pharmacy, branch, rows }. Throws the cloud's
 * refusals as they are, 403 ALREADY_INITIALIZED, 409 JOIN_IN_PROGRESS, 502
 * CLOUD_UNREACHABLE, CLOUD_JOIN_UNSURE (join again), FIRST_COPY_CUT_SHORT or
 * FIRST_COPY_UNREADABLE (the token is kept: join again), 503 CLOUD_BUSY.
 */
export async function joinAsBranchPc(conn, input = {}) {
  if (working) throw new ApiError(409, 'JOIN_IN_PROGRESS', 'This PC is joining the cloud already.');
  working = true;
  try {
    const url = requireCloudUrl();
    if (readLink()) throw new ApiError(409, 'ALREADY_JOINED', 'This PC has joined the cloud already.');
    if (await settleBranchJoin(conn)) {
      const link = readLink();
      return { pharmacy: link.pharmacy, branch: link.branch, rows: null };
    }

    let join = readBranchJoin();
    if (!join) {
      const codes = typedCodes(input);
      // Never asked of a PC set up already: the cloud would hand it the branch
      if ((await conn('users').first('id')) || (await conn('organizations').first('id'))) {
        throw new ApiError(403, 'ALREADY_INITIALIZED', "This PC is already set up, so it can't join a pharmacy on the cloud as a branch's PC.");
      }
      const answer = await joinForToken(url, codes);
      join = {
        cloudUrl: url,
        pharmacy: answer.pharmacy,
        branch: answer.branch,
        device: { id: answer.device.id, name: answer.device.name || null, branchIds: (answer.device.branchIds || []).map(String) },
        token: answer.token,
        joinedAt: now(),
      };
      writeBranchJoin(join);
    }

    const folder = await fsp.mkdtemp(path.join(os.tmpdir(), 'adurofie-first-copy-'));
    try {
      const file = path.join(folder, 'first-copy.jsonl');
      const fetched = await downloadFirstCopy({ url: join.cloudUrl, token: join.token, file, expect: { branchIds: join.device.branchIds } }).catch((error) => {
        // A 401 would sign the wizard's page out: the token isn't known any more
        if (error?.status === 401) {
          throw new ApiError(
            409,
            'DEVICE_NOT_LINKED',
            "The cloud doesn't know this PC's link any more. Stop joining, ask an administrator for a new code on the cloud's Settings > Branches, and join again."
          );
        }
        throw error;
      });
      // The id the link and the data will share, kept first: a start after
      // the copy is saved finishes the join from it
      join = { ...join, joinId: crypto.randomUUID() };
      writeBranchJoin(join);
      const saved = await saveFirstCopy(conn, { file, start: fetched.start, joinId: join.joinId });
      if (saved.leftOut.tables.length || saved.leftOut.columns.length) {
        log.warn({ leftOut: saved.leftOut }, "Left out of the cloud's data what this version of Adurofie doesn't have");
      }
      // The join's audit entry is the cloud's (pc_joined, in the copy)
      await finishJoin(conn, join);
      log.info({ pharmacy: join.pharmacy.code, branch: join.branch?.code, rows: saved.rows }, "Joined the cloud as a branch's PC");
      const hello = await cloudConnection().catch(() => null);
      if (!hello?.ok) log.warn({ error: hello?.error }, "Joined the cloud as a branch's PC, but its first hello got no answer");
      return { pharmacy: join.pharmacy, branch: join.branch, rows: saved.rows };
    } finally {
      await fsp.rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  } finally {
    working = false;
  }
}

/**
 * Give up a join that waits for its copy: the token is forgotten. The cloud
 * still counts this PC as the branch's PC until Adurofie support frees the
 * branch.
 */
export function stopBranchJoin() {
  if (working) throw new ApiError(409, 'JOIN_IN_PROGRESS', 'This PC is joining the cloud right now.');
  const join = readBranchJoin();
  if (!join) throw new ApiError(409, 'NOT_JOINING', "This PC isn't joining the cloud.");
  clearBranchJoin();
  log.warn({ pharmacy: join.pharmacy?.code, branch: join.branch?.code }, "Stopped joining the cloud as a branch's PC: the cloud still counts this PC as the branch's");
  return branchJoinState();
}
