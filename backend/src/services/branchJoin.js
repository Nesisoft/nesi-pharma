/**
 * A new branch's PC joining its pharmacy on the cloud (roadmap section 8,
 * phase 3 step 5; owner's decisions of 2026-12-08), on the cloud server. The
 * PC's side is the desktop app's first-run wizard.
 *
 *   1. An administrator makes a code for the branch on the cloud's Settings >
 *      Branches (makeBranchPcCode: POST /api/v1/branches/:id/pc-code). Only a
 *      branch without a PC can get one (a branch the main PC writes for keeps
 *      it: moving a branch to another PC is a later step), and it needs its
 *      code for document numbers and the plan's Cloud Sync.
 *   2. The new PC's wizard sends the pharmacy code and that code:
 *      POST /api/v1/join/branch/check says which pharmacy and branch it joins
 *      (checkBranchCode), before anything is changed.
 *   3. POST /api/v1/join/branch (joinAsBranchPc): from that moment the cloud
 *      leaves the branch's sales, stock and cash to this PC (its sync_devices
 *      row, which the cloud's guards read: sync/branchPcs.js), and the PC gets
 *      its device token, writing for that branch only.
 *   4. With its token the PC fetches the first copy of the data it starts from
 *      (GET /api/v1/sync/first-copy: services/firstCopy.js), then syncs as the
 *      main PC does.
 *   5. If the PC never heard step 3's answer, it asks again with the same code
 *      (POST /api/v1/join/branch/again: rejoinBranchPc) until the code would
 *      have run out and as long as no token of that PC has been used.
 *
 * A join that fails leaves nothing behind: the branch keeps no PC and the code
 * can be used again.
 */
import { findPharmacy, openDirectory } from '../db/directory/directory.js';
import { preparePharmacyDatabase, borrowDatabase } from '../db/pharmacyDatabases.js';
import { runWithPharmacy } from '../db/requestDatabase.js';
import {
  createBranchCode,
  findBranchCode,
  branchCodeRefusal,
  claimBranchCode,
  releaseBranchCode,
  markBranchCodeJoined,
  openBranchCodes,
} from '../db/directory/branchCodes.js';
import { addDevice, devicesOfPc, revokeDevicesOfPc, publicDevice } from '../db/directory/devices.js';
import { branchesWithPc, keepDeviceBranches } from '../sync/branchPcs.js';
import { knowsMigration } from '../sync/schemaVersion.js';
import { lockForUpdate } from '../db/dialect.js';
import { assertCloudSyncPlan } from './syncPush.js';
import { checkDeviceId, JOIN_UNDER_WAY } from './cloudJoin.js';
import { ApiError, createAuditLog } from '../utils/helpers.js';

const unavailable = () =>
  new ApiError(503, 'PHARMACY_UNAVAILABLE', "This pharmacy's data can't be opened at the moment. Try again in a minute; if it goes on, contact Adurofie support.");

/** fn(conn) on a pharmacy's database (its directory row), brought up to date first */
export async function withPharmacyDatabase(pharmacy, fn) {
  try {
    await preparePharmacyDatabase(pharmacy);
  } catch {
    throw unavailable();
  }
  const borrowed = borrowDatabase(pharmacy);
  try {
    return await runWithPharmacy({ pharmacy, database: borrowed.database }, () => fn(borrowed.database));
  } finally {
    borrowed.release();
  }
}

const pharmacyOf = (row) => ({ code: row.code, name: row.name });
const branchOf = (row) => ({ id: row.id, name: row.name, code: row.code || null });

const parseIds = (text) => {
  try {
    const ids = JSON.parse(text);
    return Array.isArray(ids) ? ids.map(String) : [];
  } catch {
    return [];
  }
};

// The PCs of a pharmacy whose tokens work, from the directory
function linkedDevices(pharmacyId) {
  return openDirectory()('devices').where('pharmacy_id', String(pharmacyId)).whereNull('revoked_at').orderBy('created_at');
}

// Why a branch can't get its own PC now (an ApiError), or null when it can
async function branchRefusal(conn, pharmacy, branch) {
  if (!branch) return new ApiError(404, 'NOT_FOUND', 'Branch not found');
  if (Number(branch.is_active) === 0) {
    return new ApiError(409, 'BRANCH_INACTIVE', `${branch.name} is switched off. Switch it on first.`);
  }
  if (!branch.code) {
    return new ApiError(400, 'BRANCH_CODE_REQUIRED', `Give ${branch.name} a code first (Settings > Branches): its PC numbers its documents with it.`);
  }
  if ((await branchesWithPc(conn)).includes(branch.id)) {
    const pc = (await linkedDevices(pharmacy.id)).find((device) => parseIds(device.branch_ids).includes(branch.id));
    const name = pc?.name ? ` (${pc.name})` : '';
    return new ApiError(
      409,
      'BRANCH_HAS_PC',
      `${branch.name}'s sales, stock and cash are already made on a PC that syncs with the cloud${name}. Moving a branch to another PC isn't possible yet.`
    );
  }
  return null;
}

/**
 * A code for a branch's new PC (an administrator, on the cloud):
 * { code (shown once), expiresAt, branch }. conn: the pharmacy's database;
 * pharmacy: its directory row. 404, 409 BRANCH_INACTIVE or BRANCH_HAS_PC, 400
 * BRANCH_CODE_REQUIRED, 403 CLOUD_NOT_IN_PLAN.
 */
export async function makeBranchPcCode(conn, { pharmacy, organizationId, branchId, userId = null, ipAddress = null }) {
  const branch = await conn('branches').where({ id: String(branchId), organization_id: organizationId }).first();
  const refusal = await branchRefusal(conn, pharmacy, branch);
  if (refusal) throw refusal;
  await assertCloudSyncPlan(conn, organizationId);
  const made = await createBranchCode({ pharmacyId: pharmacy.id, branchId: branch.id, madeBy: userId });
  await createAuditLog(conn, {
    organizationId,
    userId,
    branchId: branch.id,
    entityType: 'branch',
    entityId: branch.id,
    action: 'pc_code_made',
    description: `A code for ${branch.name}'s PC to join the cloud was made (it runs out ${made.expiresAt})`,
    ipAddress,
  });
  return { ...made, branch: branchOf(branch) };
}

/**
 * Each branch's PCs and the code that can still be used, for the cloud's
 * Settings > Branches: [{ branchId, pcs: [{ id, name, createdAt, lastSeenAt,
 * branchCount }], codeExpiresAt }]
 */
export async function branchPcList(conn, { pharmacy, organizationId }) {
  const [branches, devices, codes] = await Promise.all([
    conn('branches').where('organization_id', organizationId).select('id'),
    linkedDevices(pharmacy.id),
    openBranchCodes(pharmacy.id),
  ]);
  const pcs = devices.map((row) => {
    const device = publicDevice(row);
    return { id: device.id, name: device.name, createdAt: device.createdAt, lastSeenAt: device.lastSeenAt, branchIds: device.branchIds };
  });
  return branches.map((branch) => ({
    branchId: branch.id,
    pcs: pcs
      .filter((pc) => pc.branchIds.includes(branch.id))
      .map(({ branchIds, ...pc }) => ({ ...pc, branchCount: branchIds.length })),
    codeExpiresAt: codes.get(branch.id) || null,
  }));
}

// The pharmacy and the code's row for what was typed: 404 unless they go together
async function codeOfPharmacy(pharmacyCode, code) {
  const [pharmacy, row] = await Promise.all([findPharmacy(pharmacyCode), findBranchCode(code)]);
  if (!pharmacy || !row || row.pharmacy_id !== pharmacy.id) throw branchCodeRefusal(null);
  if (pharmacy.status !== 'active') {
    throw new ApiError(403, 'PHARMACY_SUSPENDED', "This pharmacy can't use the cloud at the moment. Contact Adurofie support.");
  }
  return { pharmacy, row };
}

/**
 * What a branch code joins: { pharmacy, branch, expiresAt, joined } (joined:
 * this PC joined with it already, so it may ask for its token again).
 * Throws 404 BRANCH_CODE_NOT_FOUND (also for a pharmacy code that doesn't go
 * with it), 409 BRANCH_CODE_USED, 410 BRANCH_CODE_EXPIRED, 403
 * PHARMACY_SUSPENDED, and 409 JOIN_UNDER_WAY while this PC's own join is
 * being made.
 */
export async function checkBranchCode({ pharmacyCode, code, deviceId, at = Date.now() }) {
  const pc = checkDeviceId(deviceId);
  const { pharmacy, row } = await codeOfPharmacy(pharmacyCode, code);
  let joined = false;
  if (row.device_row_id && row.used_by_device === pc) joined = true;
  else if (row.used_at && row.used_by_device === pc) {
    throw new ApiError(409, JOIN_UNDER_WAY, 'This PC is joining with that code right now. Wait a moment and try again.');
  } else {
    const refusal = branchCodeRefusal(row, { at });
    if (refusal) throw refusal;
  }
  const branch = await withPharmacyDatabase(pharmacy, (conn) => conn('branches').where('id', row.branch_id).first());
  if (!branch) throw new ApiError(404, 'NOT_FOUND', 'The branch this code was made for is no longer there. Make a new code on the cloud (Settings > Branches).');
  return { pharmacy: pharmacyOf(pharmacy), branch: branchOf(branch), expiresAt: row.expires_at, joined };
}

/**
 * Join as a branch's PC with its code: { pharmacy, branch, device, token }.
 * schema: the PC's last migration (409 CLOUD_NEEDS_UPDATE when the cloud
 * doesn't have it). Besides checkBranchCode's refusals: the branch's own
 * (409 BRANCH_HAS_PC, BRANCH_INACTIVE, 400 BRANCH_CODE_REQUIRED), 403
 * CLOUD_NOT_IN_PLAN, 409 ALREADY_JOINED for a PC already linked to this
 * pharmacy. The code can be used again after any failure.
 */
export async function joinAsBranchPc({ pharmacyCode, code, deviceId, deviceName = null, schema, at = Date.now() }) {
  const pc = checkDeviceId(deviceId);
  if (!knowsMigration(schema)) {
    throw new ApiError(409, 'CLOUD_NEEDS_UPDATE', "The cloud doesn't have this version of Adurofie yet. Try again once Adurofie has updated the cloud.");
  }
  const { pharmacy, row } = await codeOfPharmacy(pharmacyCode, code);
  if ((await devicesOfPc(openDirectory(), pharmacy.id, pc)).some((device) => !device.revoked_at && device.last_seen_at)) {
    throw new ApiError(409, 'ALREADY_JOINED', 'This PC is already linked to this pharmacy on the cloud.');
  }
  const claimed = await claimBranchCode(row, pc, { at });
  let marked = false;
  try {
    const branch = await withPharmacyDatabase(pharmacy, async (conn) => {
      await assertCloudSyncPlan(conn, pharmacy.organization_id);
      return conn.transaction(async (trx) => {
        // Locked: two PCs joining for one branch at once, one after the other
        const found = await lockForUpdate(trx('branches').where({ id: claimed.branch_id, organization_id: pharmacy.organization_id })).first();
        const refusal = await branchRefusal(trx, pharmacy, found);
        if (refusal) throw refusal;
        // From here the cloud leaves this branch's sales, stock and cash to the PC
        await keepDeviceBranches(trx, { deviceId: pc, branchIds: [found.id] }, new Date(at).toISOString());
        marked = true;
        await createAuditLog(trx, {
          organizationId: pharmacy.organization_id,
          userId: claimed.made_by,
          branchId: found.id,
          entityType: 'branch',
          entityId: found.id,
          action: 'pc_joined',
          description: `${deviceName ? `The PC ${String(deviceName).slice(0, 100)}` : 'A PC'} joined the cloud as ${found.name}'s PC`,
          newValues: { device: pc },
        });
        return found;
      });
    });
    const { device, token } = await openDirectory().transaction(async (trx) => {
      const added = await addDevice(trx, { pharmacyId: pharmacy.id, deviceId: pc, name: deviceName, branchIds: [branch.id] });
      await markBranchCodeJoined(trx, claimed.id, added.device.id);
      return added;
    });
    return { pharmacy: pharmacyOf(pharmacy), branch: branchOf(branch), device, token };
  } catch (error) {
    // The branch keeps no PC: the cloud's pages can change its records again
    if (marked) {
      await withPharmacyDatabase(pharmacy, (conn) => conn('sync_devices').where('device_id', pc).del()).catch(() => {});
    }
    await releaseBranchCode(claimed.id).catch(() => {});
    throw error;
  }
}

/**
 * A new device token for the PC that joined with this code, when it never
 * heard the answer: { pharmacy, branch, device, token }. Its earlier tokens
 * stop working. Allowed until the code would have run out, and only while no
 * token this code gave that PC has been used or freed (a PC joining again
 * after support freed it had tokens before: those don't count). 409
 * BRANCH_CODE_USED otherwise.
 */
export async function rejoinBranchPc({ pharmacyCode, code, deviceId, deviceName = null, at = Date.now() }) {
  const pc = checkDeviceId(deviceId);
  const { pharmacy, row } = await codeOfPharmacy(pharmacyCode, code);
  if (!row.device_row_id || row.used_by_device !== pc) {
    throw new ApiError(409, 'BRANCH_CODE_USED', row.device_row_id ? 'That branch code has been used. Make a new one on the cloud (Settings > Branches).' : 'No PC has joined with that branch code yet.');
  }
  if (row.expires_at <= new Date(at).toISOString()) {
    throw new ApiError(410, 'BRANCH_CODE_EXPIRED', 'That branch code has run out. Make a new one on the cloud (Settings > Branches).');
  }
  const { device, token } = await openDirectory().transaction(async (trx) => {
    const earlier = await devicesOfPc(trx, pharmacy.id, pc).forUpdate();
    const ofThisCode = earlier.filter((device) => !row.used_at || device.created_at >= row.used_at);
    if (ofThisCode.some((device) => device.last_seen_at || device.revoked_by)) {
      throw new ApiError(409, 'BRANCH_CODE_USED', 'This PC is already linked to the cloud. If it lost its link, contact Adurofie support.');
    }
    await revokeDevicesOfPc(trx, pharmacy.id, pc);
    const added = await addDevice(trx, { pharmacyId: pharmacy.id, deviceId: pc, name: deviceName, branchIds: [row.branch_id] });
    await markBranchCodeJoined(trx, row.id, added.device.id);
    return added;
  });
  const branch = await withPharmacyDatabase(pharmacy, (conn) => conn('branches').where('id', row.branch_id).first());
  return { pharmacy: pharmacyOf(pharmacy), branch: branch ? branchOf(branch) : { id: row.branch_id, name: null, code: null }, device, token };
}
