/**
 * The temporary password an administrator reads out or writes down for a
 * user after resetting theirs (POST /users/:id/reset-password). Ten
 * characters with capitals, small letters and digits, without the ones
 * that are easy to mix up on paper (0/O, 1/l/I). The user must choose their
 * own password the first time they sign in with it.
 */
import { randomInt } from 'node:crypto';

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnpqrstuvwxyz';
const DIGITS = '23456789';
const ALL = UPPER + LOWER + DIGITS;

export const TEMPORARY_PASSWORD_LENGTH = 10;

const pick = (characters) => characters[randomInt(characters.length)];

export function temporaryPassword(length = TEMPORARY_PASSWORD_LENGTH) {
  // One of each kind, the rest from all of them, then shuffled
  const characters = [pick(UPPER), pick(LOWER), pick(DIGITS)];
  while (characters.length < length) characters.push(pick(ALL));
  for (let i = characters.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [characters[i], characters[j]] = [characters[j], characters[i]];
  }
  return characters.join('');
}
