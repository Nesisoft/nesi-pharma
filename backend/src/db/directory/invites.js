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
 *
 * The admin platform (phase 5 step 2, routes/cloudAdmin.js) makes each invite
 * for one of its pharmacies and one of that pharmacy's licences
 * (admin_pharmacy_id, licence_id): the main PC joins only with that licence
 * (services/cloudJoin.js), and a pharmacy on the cloud already, or a newer
 * invite for it, stops the others. Invites made on the command line have
 * neither and are not checked.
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

/** 409 ALREADY_ON_CLOUD: the admin platform's pharmacy has a pharmacy on the cloud */
export function alreadyOnCloud(code) {
  return new ApiError(409, 'ALREADY_ON_CLOUD', `This pharmacy is on the cloud already, as ${code}.`);
}

/**
 * Make an invite for a pharmacy code that no pharmacy has: { code (shown
 * once), pharmacyCode, name, expiresAt, adminPharmacyId, licenceId }. 400 for
 * a code that can't be one or days out of range, 409 PHARMACY_TAKEN for a
 * code a pharmacy has, 409 ALREADY_ON_CLOUD for an admin platform pharmacy
 * that has one, 409 CODE_INVITED for a code another pharmacy's open invite
 * has (from the admin platform only: the command line replaces it).
 * adminPharmacyId and licenceId go together.
 */
export async function createInvite({
  pharmacyCode,
  name = null,
  days = INVITE_DAYS,
  adminPharmacyId = null,
  licenceId = null,
  madeBy = null,
  at = Date.now(),
}) {
  const normal = normalizePharmacyCode(pharmacyCode);
  const problem = pharmacyCodeProblem(normal);
  if (problem) throw new ApiError(400, 'VALIDATION_ERROR', problem);
  const lasts = Number(days);
  if (!Number.isInteger(lasts) || lasts < 1 || lasts > MAX_INVITE_DAYS) {
    throw new ApiError(400, 'VALIDATION_ERROR', `An invite lasts 1 to ${MAX_INVITE_DAYS} days`);
  }
  const admin = adminPharmacyId ? String(adminPharmacyId) : null;
  const licence = licenceId ? String(licenceId) : null;
  if (Boolean(admin) !== Boolean(licence)) {
    throw new ApiError(400, 'VALIDATION_ERROR', "An invite from the admin platform names its pharmacy and the licence it joins with");
  }
  const conn = openDirectory();
  if (await conn('pharmacies').where('code', normal).first('id')) {
    throw new ApiError(409, 'PHARMACY_TAKEN', `A pharmacy already has the code ${normal}`);
  }
  if (admin) {
    const listed = await conn('pharmacies').where('admin_pharmacy_id', admin).first('code');
    if (listed) throw alreadyOnCloud(listed.code);
    const invited = await openInvites({ at })
      .where('pharmacy_code', normal)
      .where((query) => query.whereNull('admin_pharmacy_id').orWhereNot('admin_pharmacy_id', admin))
      .first('expires_at');
    if (invited) {
      throw new ApiError(409, 'CODE_INVITED', `Another pharmacy's invite has the code ${normal} until ${invited.expires_at.slice(0, 10)}. Choose another code.`);
    }
  }
  const code = makeCode();
  const row = {
    id: generateId(),
    code_hash: inviteCodeHash(code),
    pharmacy_code: normal,
    name: name ? String(name).trim() || null : null,
    created_at: iso(at),
    expires_at: iso(at + lasts * DAY),
    admin_pharmacy_id: admin,
    licence_id: licence,
    made_by: madeBy ? String(madeBy).slice(0, 200) : null,
  };
  await conn.transaction(async (trx) => {
    // The ones before it stop working: for this code, and for this pharmacy
    // under another code
    await trx('invites')
      .whereNull('pharmacy_id')
      .where('expires_at', '>', row.created_at)
      .where((query) => {
        query.where('pharmacy_code', normal);
        if (admin) query.orWhere('admin_pharmacy_id', admin);
      })
      .update({ expires_at: row.created_at });
    await trx('invites').insert(row);
  });
  return {
    code: formatInviteCode(code),
    pharmacyCode: normal,
    name: row.name,
    expiresAt: row.expires_at,
    adminPharmacyId: admin,
    licenceId: licence,
  };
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

/**
 * The invites that can still be used, newest first (the command line's list
 * and the admin platform's): of one admin platform pharmacy when asked
 */
export function openInvites({ at = Date.now(), adminPharmacyId = null } = {}) {
  const query = openDirectory()('invites')
    .whereNull('pharmacy_id')
    .whereNull('used_at')
    .where('expires_at', '>', iso(at))
    .orderBy('created_at', 'desc')
    .select('pharmacy_code', 'name', 'created_at', 'expires_at', 'admin_pharmacy_id', 'licence_id', 'made_by');
  if (adminPharmacyId) query.where('admin_pharmacy_id', String(adminPharmacyId));
  return query;
}
