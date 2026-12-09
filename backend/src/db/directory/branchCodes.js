/**
 * Codes that let a new branch's PC join its pharmacy on the cloud (roadmap
 * section 8, phase 3 step 5; owner's decision 2026-12-08): an administrator
 * makes one for a branch on the cloud's Settings > Branches, and types it,
 * with the pharmacy code, in the first-run wizard of that branch's new PC
 * (services/branchJoin.js).
 *
 * A code looks like an invite code (constants/inviteCodes.js: 80 random
 * bits). Only its SHA-256 is kept, so the directory alone can't be used to
 * join. It is used once and runs out after BRANCH_CODE_HOURS; a new code for
 * the same branch replaces any that hasn't been used.
 */
import crypto from 'crypto';
import { openDirectory } from './directory.js';
import { INVITE_CODE_LENGTH, INVITE_CODE_ALPHABET, normalizeInviteCode, formatInviteCode } from '../../constants/inviteCodes.js';
import { generateId, ApiError } from '../../utils/helpers.js';

export const BRANCH_CODE_HOURS = 24;
const HOUR = 60 * 60 * 1000;

const iso = (ms) => new Date(ms).toISOString();

// 256 is a multiple of 32: every character is as likely
function makeCode() {
  const bytes = crypto.randomBytes(INVITE_CODE_LENGTH);
  return [...bytes].map((byte) => INVITE_CODE_ALPHABET[byte % INVITE_CODE_ALPHABET.length]).join('');
}

/** The SHA-256 the directory keeps, or null for a code that can't be one */
export function branchCodeHash(input) {
  const code = normalizeInviteCode(input);
  return code ? crypto.createHash('sha256').update(`branch:${code}`).digest('hex') : null;
}

/**
 * A new code for a branch of a pharmacy (its directory row's id):
 * { code (shown once), expiresAt }. The branch's earlier codes that haven't
 * been used stop working.
 */
export async function createBranchCode({ pharmacyId, branchId, madeBy = null, at = Date.now() }) {
  const code = makeCode();
  const row = {
    id: generateId(),
    code_hash: branchCodeHash(code),
    pharmacy_id: String(pharmacyId),
    branch_id: String(branchId),
    made_by: madeBy ? String(madeBy) : null,
    created_at: iso(at),
    expires_at: iso(at + BRANCH_CODE_HOURS * HOUR),
  };
  await openDirectory().transaction(async (trx) => {
    await trx('branch_codes')
      .where({ pharmacy_id: row.pharmacy_id, branch_id: row.branch_id })
      .whereNull('used_at')
      .where('expires_at', '>', row.created_at)
      .update({ expires_at: row.created_at });
    await trx('branch_codes').insert(row);
  });
  return { code: formatInviteCode(code), expiresAt: row.expires_at };
}

/** The code's row for a code as typed, or null */
export async function findBranchCode(input) {
  const hash = branchCodeHash(input);
  if (!hash) return null;
  return (await openDirectory()('branch_codes').where('code_hash', hash).first()) || null;
}

/**
 * Why a code can't be joined with now (an ApiError), or null when it can.
 * A PC that joined with it already is told so by the caller.
 */
export function branchCodeRefusal(row, { at = Date.now() } = {}) {
  if (!row) {
    return new ApiError(404, 'BRANCH_CODE_NOT_FOUND', "That pharmacy code and branch code don't go together. Check both, or make a new branch code on the cloud (Settings > Branches).");
  }
  if (row.used_at || row.device_row_id) {
    return new ApiError(409, 'BRANCH_CODE_USED', 'That branch code has been used. Make a new one on the cloud (Settings > Branches).');
  }
  if (row.expires_at <= iso(at)) {
    return new ApiError(410, 'BRANCH_CODE_EXPIRED', 'That branch code has run out. Make a new one on the cloud (Settings > Branches).');
  }
  return null;
}

/**
 * Take a code for a PC's join, so no other join can use it meanwhile.
 * Returns its row; throws branchCodeRefusal's errors.
 */
export async function claimBranchCode(row, deviceId, { at = Date.now() } = {}) {
  const refusal = branchCodeRefusal(row, { at });
  if (refusal) throw refusal;
  const taken = await openDirectory()('branch_codes')
    .where('id', row.id)
    .whereNull('used_at')
    .whereNull('device_row_id')
    .where('expires_at', '>', iso(at))
    .update({ used_at: iso(at), used_by_device: String(deviceId) });
  // Another join took it between the two
  if (!taken) throw branchCodeRefusal({ ...row, used_at: iso(at) });
  return { ...row, used_at: iso(at), used_by_device: String(deviceId) };
}

/** Give a code back after a join that failed (no device token was made) */
export async function releaseBranchCode(id) {
  await openDirectory()('branch_codes').where('id', id).whereNull('device_row_id').update({ used_at: null, used_by_device: null });
}

/** The device token it gave (inside the directory transaction that makes it) */
export async function markBranchCodeJoined(trx, id, deviceRowId) {
  await trx('branch_codes').where('id', id).update({ device_row_id: String(deviceRowId) });
}

/** A pharmacy's codes that can still be used, by branch: Map(branchId -> expiresAt) */
export async function openBranchCodes(pharmacyId, { at = Date.now() } = {}) {
  const rows = await openDirectory()('branch_codes')
    .where('pharmacy_id', String(pharmacyId))
    .whereNull('used_at')
    .whereNull('device_row_id')
    .where('expires_at', '>', iso(at))
    .select('branch_id', 'expires_at');
  return new Map(rows.map((row) => [row.branch_id, row.expires_at]));
}
