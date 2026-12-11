/**
 * The PCs that sync with the cloud (roadmap section 8, phase 3 step 2). A PC
 * gets a device token when it joins (services/cloudJoin.js) and sends it with
 * every sync request (middleware/deviceContext.js): the token picks the
 * pharmacy's database, as the pharmacy code does for a browser. Only the
 * token's SHA-256 is kept.
 *
 * Each PC writes the sales, stock and cash of its own branches only (owner's
 * decision 2026-12-07): branch_ids lists them. The main PC writes for every
 * branch its data had when it joined.
 *
 * Support (phase 5 step 3, owner's decisions 2026-12-10): a PC that stopped
 * syncing says why (stopped_code, stopped_at), and support can free a PC:
 * its tokens stop working (revoked_by: who) and its branches have no PC
 * (services/freePc.js).
 */
import crypto from 'crypto';
import { openDirectory } from './directory.js';
import { generateId, now } from '../../utils/helpers.js';

// A token the directory doesn't know, or that stopped working (support freed the PC)
export const NOT_LINKED_MESSAGE =
  "This PC's link to the cloud doesn't work any more. Join again in Settings > Cloud, with a new PC code from the cloud's Settings > Branches.";

// last_seen_at is written at most this often per PC
export const SEEN_EVERY_MS = 60 * 1000;

const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

function parseBranchIds(value) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/** A device row as the API shows it (never its token's hash) */
export function publicDevice(row) {
  return {
    id: row.id,
    deviceId: row.device_id,
    name: row.name || null,
    branchIds: parseBranchIds(row.branch_ids),
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at || null,
    revokedAt: row.revoked_at || null,
    revokedBy: row.revoked_by || null,
    // Why it stopped syncing, as it last said (DATA_RESTORED), or null
    stopped: row.stopped_code ? { code: row.stopped_code, at: row.stopped_at || null } : null,
  };
}

/**
 * A new device token for a PC of a pharmacy (conn: the directory, or a
 * transaction on it): { device: publicDevice, token }. The token is returned
 * only here.
 */
export async function addDevice(conn, { pharmacyId, deviceId, name = null, branchIds = [] }) {
  const token = crypto.randomBytes(32).toString('base64url');
  const row = {
    id: generateId(),
    pharmacy_id: String(pharmacyId),
    token_hash: hashToken(token),
    device_id: String(deviceId),
    name: name ? String(name).slice(0, 100) : null,
    branch_ids: JSON.stringify(branchIds.map(String)),
    created_at: now(),
  };
  await conn('devices').insert(row);
  return { device: publicDevice(row), token };
}

/**
 * The device and its pharmacy for a token, or null (unknown or revoked):
 * { device: its row, pharmacy: the pharmacy's directory row }
 */
export async function findDeviceByToken(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
  const conn = openDirectory();
  const device = await conn('devices').where('token_hash', hashToken(token)).whereNull('revoked_at').first();
  if (!device) return null;
  const pharmacy = await conn('pharmacies').where('id', device.pharmacy_id).first();
  return pharmacy ? { device, pharmacy } : null;
}

/** Note that the PC was heard from (at most once a minute) */
export async function noteDeviceSeen(device, { at = Date.now() } = {}) {
  const last = device.last_seen_at ? new Date(device.last_seen_at).getTime() : 0;
  if (at - last < SEEN_EVERY_MS) return;
  await openDirectory()('devices').where('id', device.id).update({ last_seen_at: new Date(at).toISOString() });
}

/** A PC's tokens for a pharmacy (newest first), revoked ones too */
export function devicesOfPc(conn, pharmacyId, deviceId) {
  return conn('devices').where({ pharmacy_id: String(pharmacyId), device_id: String(deviceId) }).orderBy('created_at', 'desc');
}

/** Stop a PC's tokens for a pharmacy working (by: who, when support frees it) */
export function revokeDevicesOfPc(conn, pharmacyId, deviceId, { by = null } = {}) {
  return conn('devices')
    .where({ pharmacy_id: String(pharmacyId), device_id: String(deviceId) })
    .whereNull('revoked_at')
    .update({ revoked_at: now(), revoked_by: by ? String(by).slice(0, 200) : null });
}

/** Is this token (its devices row's id) still working? */
export async function deviceStillLinked(id) {
  const row = await openDirectory()('devices').where('id', String(id)).whereNull('revoked_at').first('id');
  return Boolean(row);
}

// Why a PC may say it stopped syncing (services/cloudSync.js on the PC)
export const STOPPED_CODES = Object.freeze(['DATA_RESTORED']);

/** Note why the PC stopped syncing ({ code, at }), or that it syncs again (null) */
export async function noteDeviceStopped(device, stopped) {
  const values = stopped ? { stopped_code: stopped.code, stopped_at: stopped.at } : { stopped_code: null, stopped_at: null };
  await openDirectory()('devices').where('id', device.id).update(values);
}

/** A pharmacy's PCs, newest first (the command line's list) */
export async function listDevices(pharmacyId) {
  const rows = await openDirectory()('devices').where('pharmacy_id', String(pharmacyId)).orderBy('created_at', 'desc');
  return rows.map(publicDevice);
}
