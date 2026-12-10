/**
 * Freeing a PC (roadmap section 8, phase 5 step 3; owner's decisions
 * 2026-12-10): Adurofie support, from the admin platform, for any PC of a
 * pharmacy, its main PC too (a dead main PC is the likeliest case).
 *
 * Its tokens stop working at once (the directory: revoked_at, revoked_by),
 * then its sync_devices row in the pharmacy's database goes, so its branches
 * have no PC: the cloud's own pages can write their sales, stock and cash
 * again, and the cloud's Settings > Branches can set up a new PC for each.
 * What the PC never sent stays on it. Its next request is refused (401
 * DEVICE_NOT_LINKED) and it stops syncing.
 *
 * In that order, so the PC can't claim its branches again in between (a
 * request already under way checks its token again under the same lock:
 * sync/branchPcs.js). Freeing again does nothing more, and finishes a
 * freeing whose second half failed (the pharmacy's database unavailable).
 */
import { openDirectory } from '../db/directory/directory.js';
import { revokeDevicesOfPc, publicDevice } from '../db/directory/devices.js';
import { forgetPcBranches } from '../sync/branchPcs.js';
import { withPharmacyDatabase } from './branchJoin.js';
import { ApiError } from '../utils/helpers.js';

/**
 * Free the PC of one of a pharmacy's tokens (pharmacy: its directory row; id:
 * the devices row's id, as the admin platform lists it). by: who (the admin
 * user's email). Resolves to { pc: publicDevice } (pc.branchIds: the
 * branches it wrote for, which now have no PC). 404 PC_NOT_FOUND.
 */
export async function freePc(pharmacy, id, { by = null } = {}) {
  const conn = openDirectory();
  const row = await conn('devices').where({ id: String(id), pharmacy_id: String(pharmacy.id) }).first();
  if (!row) throw new ApiError(404, 'PC_NOT_FOUND', 'This pharmacy has no such PC on the cloud.');

  // Every token of that PC for this pharmacy (a PC that joined again has several)
  await revokeDevicesOfPc(conn, pharmacy.id, row.device_id, { by });
  await withPharmacyDatabase(pharmacy, (database) => forgetPcBranches(database, row.device_id));
  return { pc: publicDevice(await conn('devices').where('id', row.id).first()) };
}
