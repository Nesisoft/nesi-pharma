/**
 * Invites to join the cloud (roadmap section 8, phase 3 step 2; owner's
 * decision 2026-12-07): Adurofie makes one for a pharmacy code (the command
 * line now, the admin platform in phase 5), and the pharmacy's owner types it
 * in Settings > Cloud on the main PC, which then sends its data
 * (services/cloudJoin.js).
 *
 * A code (constants/inviteCodes.js) has 80 random bits. Only its SHA-256 is
 * kept, so the directory alone can't be used to join. An invite is used once
 * and runs out after INVITE_DAYS (or as many days as asked); a new invite for
 * the same pharmacy code replaces any that hasn't joined a pharmacy yet.
 */
import crypto from 'crypto';
import { openDirectory } from './directory.js';
import { normalizePharmacyCode, pharmacyCodeProblem } from '../../constants/pharmacyCodes.js';
import { INVITE_CODE_LENGTH, INVITE_CODE_ALPHABET, normalizeInviteCode, formatInviteCode } from '../../constants/inviteCodes.js';
import { generateId, ApiError } from '../../utils/helpers.js';

export const INVITE_DAYS = 7;
export const MAX_INVITE_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;

const iso = (ms) => new Date(ms).toISOString();

// 256 is a multiple of 32: every character is as likely
function makeCode() {
  const bytes = crypto.randomBytes(INVITE_CODE_LENGTH);
  return [...bytes].map((byte) => INVITE_CODE_ALPHABET[byte % INVITE_CODE_ALPHABET.length]).join('');
}

/** The SHA-256 the directory keeps, or null for a code that can't be one */
export function inviteCodeHash(input) {
  const code = normalizeInviteCode(input);
  return code ? crypto.createHash('sha256').update(code).digest('hex') : null;
}

/**
 * Make an invite for a pharmacy code that no pharmacy has: { code (shown
 * once), pharmacyCode, name, expiresAt }. 400 for a code that can't be one or
 * days out of range, 409 PHARMACY_TAKEN for a code a pharmacy has.
 */
export async function createInvite({ pharmacyCode, name = null, days = INVITE_DAYS, at = Date.now() }) {
  const normal = normalizePharmacyCode(pharmacyCode);
  const problem = pharmacyCodeProblem(normal);
  if (problem) throw new ApiError(400, 'VALIDATION_ERROR', problem);
  const lasts = Number(days);
  if (!Number.isInteger(lasts) || lasts < 1 || lasts > MAX_INVITE_DAYS) {
    throw new ApiError(400, 'VALIDATION_ERROR', `An invite lasts 1 to ${MAX_INVITE_DAYS} days`);
  }
  const conn = openDirectory();
  if (await conn('pharmacies').where('code', normal).first('id')) {
    throw new ApiError(409, 'PHARMACY_TAKEN', `A pharmacy already has the code ${normal}`);
  }
  const code = makeCode();
  const row = {
    id: generateId(),
    code_hash: inviteCodeHash(code),
    pharmacy_code: normal,
    name: name ? String(name).trim() || null : null,
    created_at: iso(at),
    expires_at: iso(at + lasts * DAY),
  };
  await conn.transaction(async (trx) => {
    // The ones before it stop working
    await trx('invites').where('pharmacy_code', normal).whereNull('pharmacy_id').where('expires_at', '>', row.created_at).update({ expires_at: row.created_at });
    await trx('invites').insert(row);
  });
  return { code: formatInviteCode(code), pharmacyCode: normal, name: row.name, expiresAt: row.expires_at };
}

/** The invite's row for a code as typed, or null */
export async function findInvite(input) {
  const hash = inviteCodeHash(input);
  if (!hash) return null;
  return (await openDirectory()('invites').where('code_hash', hash).first()) || null;
}

/**
 * Why an invite can't be joined with now (an ApiError), or null when it can.
 * A PC that joined with it already is told so by the caller (joinedBy).
 */
export function inviteRefusal(row, { at = Date.now() } = {}) {
  if (!row) return new ApiError(404, 'INVITE_NOT_FOUND', 'That invite code is not right. Check it, or ask Adurofie for a new one.');
  if (row.pharmacy_id || row.used_at) {
    return new ApiError(409, 'INVITE_USED', 'That invite code has been used. Ask Adurofie for a new one.');
  }
  if (row.expires_at <= iso(at)) {
    return new ApiError(410, 'INVITE_EXPIRED', 'That invite code has run out. Ask Adurofie for a new one.');
  }
  return null;
}

/**
 * Take an invite for a PC's join, so no other join can use it meanwhile.
 * Returns its row; throws inviteRefusal's errors.
 */
export async function claimInvite(input, deviceId, { at = Date.now() } = {}) {
  const row = await findInvite(input);
  const refusal = inviteRefusal(row, { at });
  if (refusal) throw refusal;
  const taken = await openDirectory()('invites')
    .where('id', row.id)
    .whereNull('used_at')
    .whereNull('pharmacy_id')
    .where('expires_at', '>', iso(at))
    .update({ used_at: iso(at), used_by_device: String(deviceId) });
  // Another join took it between the two
  if (!taken) throw inviteRefusal({ ...row, used_at: iso(at) });
  return { ...row, used_at: iso(at), used_by_device: String(deviceId) };
}

/** Give an invite back after a join that failed (nothing was listed) */
export async function releaseInvite(id) {
  await openDirectory()('invites').where('id', id).whereNull('pharmacy_id').update({ used_at: null, used_by_device: null });
}

/** The pharmacy it joined (inside the transaction that lists it) */
export async function markInviteJoined(trx, id, pharmacyId) {
  await trx('invites').where('id', id).update({ pharmacy_id: pharmacyId });
}

/** The invites that can still be used, newest first (the command line's list) */
export function openInvites({ at = Date.now() } = {}) {
  return openDirectory()('invites')
    .whereNull('pharmacy_id')
    .whereNull('used_at')
    .where('expires_at', '>', iso(at))
    .orderBy('created_at', 'desc')
    .select('pharmacy_code', 'name', 'created_at', 'expires_at');
}
