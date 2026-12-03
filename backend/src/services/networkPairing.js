/**
 * Pairing the other PCs of a pharmacy with its main PC (LAN, the multiPc plan
 * feature; roadmap section 8).
 *
 * On the main PC an administrator asks for a pairing code: one at a time, for
 * one PC, for 10 minutes. On the other PC someone types the main PC's address
 * and the code. The code itself is never sent, so a PC standing in between
 * learns nothing from the exchange. Both sides prove they know it with
 * HMACs that include the main PC's certificate fingerprint as each one sees
 * it (services/networkCertificate.js):
 *
 *   1. POST /network/pair/start { tillNonce }: the main PC answers
 *      { serverNonce, serverProof }. The other PC checks serverProof with the
 *      fingerprint of the certificate it was shown, and stops if it doesn't
 *      match: that isn't the main PC.
 *   2. POST /network/pair/finish { serverNonce, tillProof, name }: the main PC
 *      checks tillProof, and answers the PC's device token, which the PC sends
 *      with every request from then on (middleware/network.js). Only the
 *      token's SHA-256 is kept (paired_devices, migration 047).
 *
 * A code allows 5 starts and 3 wrong proofs; then it is void, as it is once a
 * PC has paired with it.
 *
 * The PCs on the shop network, the main PC included, count against the
 * plan's maxPcs (entitlement().limits.pcs; -1 or not known: no limit). A
 * pharmacy over it after a smaller plan keeps its PCs and can't pair more.
 */
import crypto from 'crypto';
import { entitlement } from './entitlement.js';
import { assertPlanIncludes } from '../middleware/features.js';
import { FEATURE_MODULES } from '../constants/features.js';
import { ApiError, createAuditLog, generateId, now } from '../utils/helpers.js';

export const CODE_MINUTES = 10;
export const MAX_STARTS = 5;
export const MAX_WRONG_PROOFS = 3;
const CODE_LENGTH = 10;
// Crockford's base32: no I, L, O or U to misread
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const NONCE = /^[0-9a-f]{32}$/;
const PROTOCOL = 'adurofie-pair-v1';
const SEEN_EVERY_MS = 60 * 1000;

let pending = null;

/** A code as typed (any case, spaces, dashes, O for 0, I or L for 1), or null */
export function normalizeCode(input) {
  const code = String(input ?? '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (code.length !== CODE_LENGTH || [...code].some((character) => !CODE_ALPHABET.includes(character))) return null;
  return code;
}

/** ABCDE-FGHJK */
export function formatCode(code) {
  return `${code.slice(0, 5)}-${code.slice(5)}`;
}

function proof(role, { code, fingerprint, tillNonce, serverNonce }) {
  const key = normalizeCode(code);
  if (!key) throw new Error('Not a pairing code');
  return crypto
    .createHmac('sha256', key)
    .update([PROTOCOL, role, String(fingerprint).toLowerCase(), tillNonce, serverNonce].join('\n'))
    .digest('hex');
}

/** The main PC's proof that it knows the code (the other PC checks it) */
export const serverProof = (values) => proof('main-pc', values);
/** The other PC's proof that it knows the code */
export const tillProof = (values) => proof('pc', values);
/** A nonce as the protocol sends them */
export const makeNonce = () => crypto.randomBytes(16).toString('hex');

function sameHex(a, b) {
  const left = Buffer.from(String(a), 'utf8');
  const right = Buffer.from(String(b), 'utf8');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/** SHA-256 of a device token, as paired_devices keeps it */
export const tokenHash = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

function activePending(at = Date.now()) {
  if (pending && at > pending.expiresAt) pending = null;
  return pending;
}

const PAIRING_FAILED = () =>
  new ApiError(403, 'PAIRING_FAILED', 'The pairing code is wrong or has expired. On the main PC, get a new code and type it again.');

/**
 * The PCs on the shop network: { used, limit }, the main PC counted in used;
 * limit -1 = unlimited, null = not known (no limit)
 */
export async function pcUsage(conn, organizationId) {
  const [{ limits }, row] = await Promise.all([
    entitlement(conn, organizationId),
    conn('paired_devices').where({ organization_id: organizationId }).whereNull('revoked_at').count('* as n').first(),
  ]);
  const limit = limits && Number.isFinite(limits.pcs) ? limits.pcs : null;
  return { used: 1 + (Number(row?.n) || 0), limit };
}

/** The refusal text when pairing one more PC goes past the plan (pure), or null */
export function pcLimitRefusal({ used, limit }) {
  if (limit === null || limit === undefined || limit < 0 || used < limit) return null;
  const pcs = (n) => `${n} ${n === 1 ? 'PC' : 'PCs'}`;
  return (
    `Your plan allows ${pcs(limit)} on the shop network, the main PC included, and this pharmacy has ${used}. ` +
    'Remove a PC you no longer use, or move to a bigger plan in Settings > License.'
  );
}

async function assertRoomForPc(conn, organizationId) {
  await assertPlanIncludes(conn, organizationId, FEATURE_MODULES.MULTI_PC);
  const refusal = pcLimitRefusal(await pcUsage(conn, organizationId));
  if (refusal) throw new ApiError(403, 'PLAN_LIMIT_REACHED', refusal);
}

/**
 * A new pairing code for one PC, valid CODE_MINUTES (any earlier code is
 * void): { code: 'ABCDE-FGHJK', expiresAt }
 */
export async function createPairingCode(conn, { organizationId, userId }) {
  await assertRoomForPc(conn, organizationId);
  const bytes = crypto.randomBytes(CODE_LENGTH);
  const code = [...bytes].map((byte) => CODE_ALPHABET[byte % 32]).join('');
  pending = {
    code,
    organizationId,
    createdBy: userId,
    expiresAt: Date.now() + CODE_MINUTES * 60 * 1000,
    starts: 0,
    wrong: 0,
    challenges: new Map(),
  };
  return { code: formatCode(code), expiresAt: new Date(pending.expiresAt).toISOString() };
}

/** Void the pairing code (Cancel on the main PC) */
export function cancelPairingCode() {
  pending = null;
}

/** { active, expiresAt }: never the code */
export function pairingCodeStatus() {
  const current = activePending();
  return { active: Boolean(current), expiresAt: current ? new Date(current.expiresAt).toISOString() : null };
}

/**
 * Step 1, on the main PC: { serverNonce, serverProof } for the other PC's
 * tillNonce. fingerprint: this PC's certificate.
 */
export function startPairing({ tillNonce, fingerprint }) {
  if (!NONCE.test(String(tillNonce))) throw new ApiError(400, 'VALIDATION_ERROR', 'tillNonce must be 32 hex digits');
  const current = activePending();
  if (!current) {
    throw new ApiError(
      409,
      'NO_PAIRING_CODE',
      'The main PC isn\'t waiting for a PC to pair. On the main PC, open Settings, choose to pair a PC and type the code it shows.'
    );
  }
  current.starts += 1;
  if (current.starts > MAX_STARTS) {
    pending = null;
    throw PAIRING_FAILED();
  }
  const serverNonce = makeNonce();
  current.challenges.set(serverNonce, tillNonce);
  return { serverNonce, serverProof: serverProof({ code: current.code, fingerprint, tillNonce, serverNonce }) };
}

function deviceName(value) {
  const name = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!name) return 'PC';
  if (name.length > 60) throw new ApiError(400, 'VALIDATION_ERROR', 'The PC\'s name can have at most 60 characters');
  return name;
}

/**
 * Step 2, on the main PC: checks the other PC's proof and pairs it.
 * Returns { device: { id, name }, token } (the token only now, never again).
 */
export async function finishPairing(conn, { serverNonce, tillProof: sent, name, fingerprint, address = null, appVersion = null }) {
  const label = deviceName(name);
  const current = activePending();
  const tillNonce = current?.challenges.get(String(serverNonce));
  if (!current || !tillNonce || typeof sent !== 'string') throw PAIRING_FAILED();
  const expected = tillProof({ code: current.code, fingerprint, tillNonce, serverNonce });
  if (!sameHex(sent.toLowerCase(), expected)) {
    current.wrong += 1;
    if (current.wrong >= MAX_WRONG_PROOFS) pending = null;
    throw PAIRING_FAILED();
  }
  // One PC per code
  pending = null;
  const { organizationId, createdBy } = current;
  const token = crypto.randomBytes(32).toString('base64url');
  const device = await conn.transaction(async (trx) => {
    await assertRoomForPc(trx, organizationId);
    const row = {
      id: generateId(),
      organization_id: organizationId,
      name: label,
      token_hash: tokenHash(token),
      certificate_fingerprint: String(fingerprint).toLowerCase(),
      paired_by: createdBy,
      paired_at: now(),
      last_seen_at: now(),
      last_seen_address: address,
      app_version: appVersion,
    };
    await trx('paired_devices').insert(row);
    await createAuditLog(trx, {
      organizationId,
      userId: createdBy,
      entityType: 'paired_device',
      entityId: row.id,
      action: 'create',
      description: `Paired the PC "${label}" with this main PC${address ? ` (from ${address})` : ''}`,
      ipAddress: address,
    });
    return row;
  });
  return { device: { id: device.id, name: device.name }, token };
}

/** The paired PC a device token belongs to (not removed), or null */
export async function deviceForToken(conn, token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
  return (await conn('paired_devices').where({ token_hash: tokenHash(token) }).whereNull('revoked_at').first()) || null;
}

/** Note when and from where a paired PC was last seen (at most once a minute) */
export async function noteDeviceSeen(conn, device, { address = null, appVersion = null } = {}) {
  const last = Date.parse(device.last_seen_at || '') || 0;
  const changed = (address && address !== device.last_seen_address) || (appVersion && appVersion !== device.app_version);
  if (!changed && Date.now() - last < SEEN_EVERY_MS) return;
  const update = { last_seen_at: now() };
  if (address) update.last_seen_address = address;
  if (appVersion) update.app_version = appVersion;
  await conn('paired_devices').where({ id: device.id }).update(update);
}

/** The pharmacy's paired PCs (not removed), first paired first */
export async function listDevices(conn, organizationId, { fingerprint = null } = {}) {
  const rows = await conn('paired_devices as d')
    .leftJoin('users as u', 'u.id', 'd.paired_by')
    .where('d.organization_id', organizationId)
    .whereNull('d.revoked_at')
    .orderBy('d.paired_at')
    .select('d.*', 'u.full_name as paired_by_name', 'u.username as paired_by_username');
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    pairedAt: row.paired_at,
    pairedBy: row.paired_by_name || row.paired_by_username || null,
    lastSeenAt: row.last_seen_at,
    lastSeenAddress: row.last_seen_address,
    appVersion: row.app_version,
    // Paired with another certificate of the main PC: it must pair again
    needsPairing: Boolean(fingerprint) && row.certificate_fingerprint !== fingerprint,
  }));
}

async function activeDevice(conn, organizationId, id) {
  const row = await conn('paired_devices').where({ id, organization_id: organizationId }).whereNull('revoked_at').first();
  if (!row) throw new ApiError(404, 'NOT_FOUND', 'That PC isn\'t paired with this main PC');
  return row;
}

/** Remove a PC: its token stops working at once */
export async function revokeDevice(conn, { organizationId, id, userId, ipAddress = null }) {
  return conn.transaction(async (trx) => {
    const row = await activeDevice(trx, organizationId, id);
    await trx('paired_devices').where({ id }).update({ revoked_at: now(), revoked_by: userId });
    await createAuditLog(trx, {
      organizationId,
      userId,
      entityType: 'paired_device',
      entityId: id,
      action: 'delete',
      description: `Removed the PC "${row.name}" from the shop network`,
      ipAddress,
    });
  });
}

/** Rename a paired PC */
export async function renameDevice(conn, { organizationId, id, name, userId, ipAddress = null }) {
  const label = deviceName(name);
  return conn.transaction(async (trx) => {
    const row = await activeDevice(trx, organizationId, id);
    await trx('paired_devices').where({ id }).update({ name: label });
    await createAuditLog(trx, {
      organizationId,
      userId,
      entityType: 'paired_device',
      entityId: id,
      action: 'update',
      description: `Renamed the PC "${row.name}" to "${label}"`,
      oldValues: { name: row.name },
      newValues: { name: label },
      ipAddress,
    });
  });
}

/** Forget the pairing code (tests) */
export function resetPairingForTests() {
  pending = null;
}
