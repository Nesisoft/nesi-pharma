/**
 * Sign-in lockout: after 5 wrong passwords in a row a user can't sign in for
 * 5 minutes, then 10, 20, 40 and at most 60 minutes for each further 5.
 * Someone guessing at the PC gets about 5 tries an hour instead of
 * thousands. The count is on the user row (migration 032), so restarting the
 * app doesn't reset it; a good sign-in or a password reset by an
 * administrator does.
 *
 * While a user is locked even the right password is refused, otherwise the
 * lock would let the guessing go on.
 */

export const FAILURES_BEFORE_LOCK = 5;
export const FIRST_LOCK_MINUTES = 5;
export const MAX_LOCK_MINUTES = 60;

/**
 * How many minutes a user is locked for after this many wrong passwords in
 * a row: 0 except at each 5th
 */
export function lockMinutesAfter(failures) {
  if (!Number.isInteger(failures) || failures < FAILURES_BEFORE_LOCK || failures % FAILURES_BEFORE_LOCK !== 0) {
    return 0;
  }
  const lockouts = failures / FAILURES_BEFORE_LOCK;
  return Math.min(MAX_LOCK_MINUTES, FIRST_LOCK_MINUTES * 2 ** (lockouts - 1));
}

/**
 * Whole minutes (rounded up) until a user may sign in again; 0 if not
 * locked. A lock further ahead than the longest one comes from a PC clock
 * that was put back: it is ignored, so a wrong clock can't lock someone
 * out for a day.
 */
export function minutesLocked(user, at = Date.now()) {
  const until = Date.parse(user?.locked_until || '');
  if (!Number.isFinite(until) || until <= at) return 0;
  const left = until - at;
  if (left > MAX_LOCK_MINUTES * 60_000) return 0;
  return Math.ceil(left / 60_000);
}

export function lockedMessage(minutes) {
  const time = minutes === 1 ? '1 minute' : `${minutes} minutes`;
  return `Too many wrong passwords for this user. Try again in ${time}, or ask an administrator to reset the password.`;
}

/**
 * Count a wrong password; returns { failures, minutes } where minutes > 0
 * means the user is now locked for that long
 */
export async function recordFailedSignIn(knex, userId, at = Date.now()) {
  return knex.transaction(async (trx) => {
    await trx('users').where('id', userId).increment('failed_sign_ins', 1);
    const row = await trx('users').where('id', userId).first('failed_sign_ins');
    const failures = Number(row?.failed_sign_ins) || 0;
    const minutes = lockMinutesAfter(failures);
    if (minutes > 0) {
      await trx('users')
        .where('id', userId)
        .update({ locked_until: new Date(at + minutes * 60_000).toISOString() });
    }
    return { failures, minutes };
  });
}

/** What a good sign-in or a password reset writes: a fresh count, no lock */
export const CLEAR_LOCKOUT = Object.freeze({ failed_sign_ins: 0, locked_until: null });
