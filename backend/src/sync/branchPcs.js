/**
 * The branches that have their own PC syncing with the cloud (cloud phase 3
 * step 4; owner's decision of 2026-12-07: a branch's sales, stock and cash
 * are made in one place only, its PC once it has one).
 *
 * The directory's devices row says which branches each PC writes for
 * (branch_ids). Each pharmacy's database on the cloud keeps a copy in
 * sync_devices (migration 052), written when the PC joins and again with each
 * sync, so the cloud's guard triggers (sync/changeCapture.js) and its own
 * routes (recalls, pack prices) can tell without asking the directory. On a
 * PC sync_devices is empty: every branch in its data is its own.
 *
 * Support can free a PC (services/freePc.js; phase 5 step 3): its tokens
 * stop working, then its sync_devices row goes, so its branches have no PC.
 * A sync request that was already under way when its token stopped must not
 * write that row back: what a sync request writes (keepLinkedPcBranches) and
 * the freeing (forgetPcBranches) take the same lock on the PC, and the
 * request checks its token again once it has it.
 */
import { isSqlite } from '../db/dialect.js';
import { deviceStillLinked, NOT_LINKED_MESSAGE } from '../db/directory/devices.js';
import { ApiError } from '../utils/helpers.js';

function parseIds(text) {
  try {
    const ids = JSON.parse(text);
    return Array.isArray(ids) ? ids.map(String) : [];
  } catch {
    return [];
  }
}

/** The ids of the branches some PC writes for (none on a PC) */
export async function branchesWithPc(conn) {
  const rows = await conn('sync_devices').select('branch_ids');
  return [...new Set(rows.flatMap((row) => parseIds(row.branch_ids)))];
}

/**
 * Keep the directory's branches of this PC (its devices row) in the
 * pharmacy's database, adding its sync_devices row if there is none yet
 */
export async function keepDeviceBranches(conn, { deviceId, branchIds }, at = new Date().toISOString()) {
  const ids = JSON.stringify([...new Set((Array.isArray(branchIds) ? branchIds : parseIds(branchIds)).map(String))]);
  const row = await conn('sync_devices').where('device_id', String(deviceId)).first('branch_ids');
  if (!row) {
    await conn('sync_devices')
      .insert({ device_id: String(deviceId), last_seq: 0, refused_count: 0, branch_ids: ids, updated_at: at })
      .onConflict('device_id')
      .merge(['branch_ids']);
  } else if (row.branch_ids !== ids) {
    await conn('sync_devices').where('device_id', String(deviceId)).update({ branch_ids: ids, updated_at: at });
  }
}

// pg_advisory_xact_lock's first key in each pharmacy's database (the second
// is the PC's device id's hash): the PC's row in sync_devices
const PC_LOCK = 52003;

async function lockPc(trx, deviceId) {
  if (isSqlite(trx)) return;
  await trx.raw('SELECT pg_advisory_xact_lock(?::integer, hashtext(?))', [PC_LOCK, String(deviceId)]);
}

/**
 * keepDeviceBranches for a sync request from the PC (device: its directory
 * row): only while its token still works, so a PC support has freed can't
 * claim its branches again. conn: a transaction (the lock is held until it
 * ends: a push) or the database (a transaction of its own). 401
 * DEVICE_NOT_LINKED once the token stopped working. stillLinked(device):
 * the directory's answer (tests without a directory give their own).
 */
export async function keepLinkedPcBranches(conn, device, { at = new Date().toISOString(), stillLinked = (pc) => deviceStillLinked(pc.id) } = {}) {
  const work = async (trx) => {
    await lockPc(trx, device.device_id);
    if (!(await stillLinked(device))) throw new ApiError(401, 'DEVICE_NOT_LINKED', NOT_LINKED_MESSAGE);
    await keepDeviceBranches(trx, { deviceId: device.device_id, branchIds: device.branch_ids }, at);
  };
  return conn.isTransaction ? work(conn) : conn.transaction(work);
}

/**
 * A freed PC's branches have no PC any more: its sync_devices row goes (once
 * its tokens have stopped working). Resolves to the ids of the branches it
 * wrote for ([] when it had no row).
 */
export function forgetPcBranches(conn, deviceId) {
  return conn.transaction(async (trx) => {
    await lockPc(trx, deviceId);
    const row = await trx('sync_devices').where('device_id', String(deviceId)).first('branch_ids');
    if (!row) return [];
    await trx('sync_devices').where('device_id', String(deviceId)).del();
    return parseIds(row.branch_ids);
  });
}
