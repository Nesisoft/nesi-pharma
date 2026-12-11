/**
 * A PC that stopped syncing starts again from the cloud's copy (roadmap
 * section 8, cloud phase 5 step 3; owner's decisions of 2026-12-10).
 *
 * - Restored from a backup (DATA_RESTORED, services/cloudSync.js): its data
 *   no longer matches what the cloud has. The pharmacy's admin chooses "Take
 *   the Cloud's Copy" on that PC (Settings > Cloud, routes/cloud.js), told
 *   what is lost first; no step by Adurofie support.
 * - Freed by support, or otherwise unknown to the cloud (DEVICE_NOT_LINKED):
 *   it joins again with a new PC code from the cloud's Settings > Branches,
 *   as that branch's PC (a freed main PC comes back as one branch's PC), then
 *   takes the cloud's copy the same way. Until the copy is in, it is stopped
 *   with COPY_NEEDED, and "Take the Cloud's Copy" finishes it.
 *
 * Taking the copy: it is fetched whole with the PC's token and checked
 * (services/firstCopySave.js downloadFirstCopy, the cloud's
 * GET /api/v1/sync/first-copy), a safety copy of the whole database is made
 * (backups.js withCloudCopySafety: listed with the restores' copies), then
 * replaceWithCloudCopy puts the cloud's data in place of this PC's in one
 * transaction: the pharmacy's shared records and its branches' records are
 * the cloud's; its licence, shop network PCs, backups and own settings stay.
 * Changes made here that never reached the cloud are not sent: they are in
 * the safety copy. Then the link says it syncs again, with a new join id
 * (photos and scans start again: services/cloudFiles.js), and the cloud is
 * told (POST /sync/stopped with no code).
 *
 * The new join id and where its changes are numbered from are written into
 * the link (takingCopy) before the data is replaced: a start that finds them
 * in the data but not yet in the link finishes it (settleCloudCopy).
 */
import crypto from 'crypto';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import { readLink, writeLink, cloudRequest, answerOf } from './cloudLink.js';
import { downloadFirstCopy, replaceWithCloudCopy } from './firstCopySave.js';
import { withCloudCopySafety } from './backups.js';
import { typedCodes, joinForToken } from './branchPcSetup.js';
import { getDeviceId } from './deviceId.js';
import { ApiError, createAuditLog, now } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('cloud-copy');

// The stops taking the cloud's copy ends
export const TAKES_COPY = Object.freeze(['DATA_RESTORED', 'COPY_NEEDED']);

let working = false;

const notLinked = () =>
  new ApiError(
    409,
    'DEVICE_NOT_LINKED',
    "The cloud doesn't know this PC's link any more. Join again with a new PC code from the cloud's Settings > Branches."
  );

function stoppedLink(codes) {
  const link = readLink();
  if (link?.state !== 'joined') throw new ApiError(409, 'NOT_JOINED', "This PC hasn't joined the cloud.");
  const code = link.sync?.stopped?.code;
  if (codes.includes(code)) return link;
  if (code === 'DEVICE_NOT_LINKED') throw notLinked();
  throw new ApiError(
    409,
    'NOT_STOPPED',
    codes.includes('DEVICE_NOT_LINKED')
      ? 'The cloud still knows this PC, so it needs no new PC code.'
      : "This PC is syncing with the cloud, so it doesn't need the cloud's copy."
  );
}

async function exclusively(fn) {
  if (working) throw new ApiError(409, 'COPY_IN_PROGRESS', "This PC is taking the cloud's copy already.");
  working = true;
  try {
    return await fn();
  } finally {
    working = false;
  }
}

// The link once the copy is in: it syncs again, with the copy's join id
function finishCopy({ joinId, seq }) {
  const link = readLink();
  const { takingCopy: _taking, ...rest } = link;
  writeLink({
    ...rest,
    joinId,
    pushedSeq: seq,
    sync: { ...(link.sync || {}), stopped: null, stoppedReport: null, lastError: null, fetchError: null },
  });
}

async function takeCopy(conn, { organizationId, userId, branchId = null, ipAddress = null }) {
  const link = stoppedLink(TAKES_COPY);
  const folder = await fsp.mkdtemp(path.join(os.tmpdir(), 'adurofie-cloud-copy-'));
  try {
    const file = path.join(folder, 'cloud-copy.jsonl');
    const branchIds = link.device?.branchIds?.length ? link.device.branchIds.map(String) : undefined;
    const fetched = await downloadFirstCopy({ url: link.cloudUrl, token: link.token, file, expect: { branchIds } }).catch((error) => {
      if (error?.status !== 401) throw error;
      // The cloud no longer knows the token: it needs joining again
      const current = readLink();
      const stopped = { code: 'DEVICE_NOT_LINKED', message: notLinked().message, at: now() };
      writeLink({ ...current, sync: { ...(current.sync || {}), stopped } });
      throw notLinked();
    });

    // Its next changes come after the last the cloud took from it
    const seq = Math.max(Number(fetched.start.lastSeq) || 0, Number(link.pushedSeq) || 0);
    const joinId = crypto.randomUUID();
    writeLink({ ...readLink(), takingCopy: { joinId, seq } });
    const { saved, safetyCopy } = await withCloudCopySafety(async (copy) => ({
      saved: await replaceWithCloudCopy(conn, { file, start: fetched.start, end: fetched.end, joinId, seq }),
      safetyCopy: copy,
    })).catch((error) => {
      const { takingCopy: _taking, ...rest } = readLink();
      writeLink(rest);
      throw error;
    });
    finishCopy({ joinId, seq });
    if (saved.leftOut.tables.length || saved.leftOut.columns.length) {
      log.warn({ leftOut: saved.leftOut }, "Left out of the cloud's data what this version of Adurofie doesn't have");
    }
    log.info({ pharmacy: link.pharmacy?.code, rows: saved.rows, safetyCopy: safetyCopy?.name || null }, "Took the cloud's copy in place of this PC's data");

    // Recorded once the copy is in (it replaces the audit log), so they go
    // up: the cloud sees who did it
    const joined = link.joinedAgain;
    if (joined) {
      await createAuditLog(conn, {
        organizationId,
        userId: joined.userId || userId,
        branchId: branchIds?.[0] || branchId,
        entityType: 'cloud',
        action: 'join_again',
        description: `Joined the cloud again as the PC of ${link.branch?.name || 'a branch'}`,
        newValues: { pharmacyCode: link.pharmacy?.code || null, branch: joined.branch, device: joined.device, at: joined.at },
        ipAddress,
      });
      const { joinedAgain: _joined, ...rest } = readLink();
      writeLink(rest);
    }
    await createAuditLog(conn, {
      organizationId,
      userId,
      branchId: branchIds?.[0] || branchId,
      entityType: 'cloud',
      action: 'take_copy',
      description: "Took the cloud's copy in place of this PC's data",
      newValues: { reason: link.sync?.stopped?.code || null, rows: saved.rows, safetyCopy: safetyCopy?.name || null },
      ipAddress,
    });
    // The cloud no longer shows this PC stopped (its next push clears it too)
    const told = await cloudRequest(link.cloudUrl, '/sync/stopped', {
      method: 'POST',
      json: { code: null },
      headers: { Authorization: `Bearer ${link.token}` },
    });
    if (told.error || told.status >= 300) log.warn({ status: told.status, err: told.error }, "Couldn't tell the cloud this PC syncs again");
    return { rows: saved.rows, safetyCopy: safetyCopy ? { name: safetyCopy.name } : null };
  } finally {
    await fsp.rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

/**
 * Take the cloud's copy in place of this PC's data (a PC stopped with
 * DATA_RESTORED or COPY_NEEDED). Returns { rows, safetyCopy: { name } |
 * null }. Throws 409 NOT_JOINED, NOT_STOPPED, COPY_IN_PROGRESS,
 * DEVICE_NOT_LINKED (join again), OTHER_PHARMACY, JOB_IN_PROGRESS (a backup
 * or restore running), 502 CLOUD_UNREACHABLE, FIRST_COPY_CUT_SHORT or
 * FIRST_COPY_UNREADABLE, 503 CLOUD_BUSY: nothing changed here.
 */
export function takeCloudCopy(conn, actor) {
  return exclusively(() => takeCopy(conn, actor));
}

/**
 * Which branch a new PC code joins this PC again as (a PC the cloud no
 * longer knows: DEVICE_NOT_LINKED), asking the cloud: { pharmacy, branch,
 * expiresAt, joined }. The pharmacy is this PC's.
 */
export async function checkJoinAgain({ code }) {
  const link = stoppedLink(['DEVICE_NOT_LINKED']);
  const codes = typedCodes({ pharmacyCode: link.pharmacy?.code, code });
  return answerOf(await cloudRequest(link.cloudUrl, '/join/branch/check', { method: 'POST', json: { ...codes, deviceId: getDeviceId() } }));
}

const copyNeeded = (branch) => ({
  code: 'COPY_NEEDED',
  message: `This PC joined the cloud again as ${branch?.name || 'its branch'}'s PC, but doesn't have the cloud's data yet. Take the cloud's copy below to start syncing.`,
  at: now(),
});

/**
 * Join the cloud again as a branch's PC with a new PC code (a PC the cloud no
 * longer knows), then take the cloud's copy. Returns { branch, rows,
 * safetyCopy }. Once the cloud gave the token, the link keeps it: if taking
 * the copy then fails, the PC is stopped with COPY_NEEDED and "Take the
 * Cloud's Copy" finishes it. Throws the cloud's refusals of the code as they
 * are, and what takeCloudCopy throws.
 */
export function joinAgain(conn, { code, organizationId, userId, ipAddress = null }) {
  return exclusively(async () => {
    const link = stoppedLink(['DEVICE_NOT_LINKED']);
    const codes = typedCodes({ pharmacyCode: link.pharmacy?.code, code });
    const answer = await joinForToken(link.cloudUrl, codes);
    const branchIds = (answer.device.branchIds || []).map(String);
    writeLink({
      state: 'joined',
      kind: 'branch',
      cloudUrl: link.cloudUrl,
      pharmacy: answer.pharmacy,
      branch: answer.branch,
      device: { id: answer.device.id, name: answer.device.name || null, branchIds },
      token: answer.token,
      joinedAt: now(),
      joinId: link.joinId || null,
      // Its changes are never numbered lower than before
      pushedSeq: Number(link.pushedSeq) || 0,
      sync: { lastPushAt: null, lastError: null, refusedTotal: 0, stopped: copyNeeded(answer.branch), lastFetchAt: null, fetchError: null, fetchRefusedTotal: 0 },
      // Its audit entry is written once the copy is in
      joinedAgain: { userId, at: now(), branch: answer.branch?.code || null, device: answer.device.id },
    });
    log.info({ pharmacy: answer.pharmacy?.code, branch: answer.branch?.code }, "Joined the cloud again as a branch's PC");
    const taken = await takeCopy(conn, { organizationId, userId, branchId: branchIds[0] || null, ipAddress });
    return { branch: answer.branch, ...taken };
  });
}

/**
 * At the start: a copy put in place of the data before the app stopped,
 * without the link written yet, is finished; one that didn't go in is
 * forgotten (the PC is still stopped, and the copy can be taken again).
 * Resolves true when it finished one.
 */
export async function settleCloudCopy(conn) {
  const link = readLink();
  const taking = link?.takingCopy;
  if (!taking?.joinId) return false;
  const state = await conn('sync_state').where('id', 1).first('join_id');
  if (state?.join_id === taking.joinId) {
    finishCopy(taking);
    log.info("Finished taking the cloud's copy: the data was replaced before the app stopped");
    return true;
  }
  const { takingCopy: _taking, ...rest } = link;
  writeLink(rest);
  return false;
}
