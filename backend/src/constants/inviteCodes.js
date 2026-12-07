/**
 * Invite codes for joining the cloud (roadmap section 8, phase 3 step 2):
 * 16 characters of Crockford's base32 (80 random bits, no I, L, O or U to
 * misread), shown as ABCD-EFGH-JKMN-PQRS and read back in any case, with or
 * without the dashes (O for 0, I or L for 1). The cloud makes them
 * (src/db/directory/invites.js); the main PC reads what the owner types
 * (services/cloudLink.js), and so can the app.
 *
 * No imports: the app can share it, as with pharmacyCodes.js.
 */

export const INVITE_CODE_LENGTH = 16;
export const INVITE_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A code as typed, as its 16 characters, or null for one that can't be one */
export function normalizeInviteCode(input) {
  const code = String(input ?? '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (code.length !== INVITE_CODE_LENGTH || [...code].some((character) => !INVITE_CODE_ALPHABET.includes(character))) return null;
  return code;
}

/** ABCD-EFGH-JKMN-PQRS */
export function formatInviteCode(code) {
  return code.match(/.{4}/g).join('-');
}
