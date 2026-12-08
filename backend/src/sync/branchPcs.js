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
 */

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
