/**
 * The password rule (single source of truth, shared with the app like the
 * permissions catalogue: src/utils/validation.js imports it; keep it free of
 * imports).
 *
 * Length matters most, so: at least MIN_PASSWORD_LENGTH characters, not one
 * of the passwords everyone tries first, not one character repeated, and not
 * the user's own username. Applied whenever a password is set (setup, a new
 * user, a password typed in by an admin, a user choosing their own);
 * existing passwords keep working until they are changed.
 */

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

// Lowercase; compared with the password lowercased
const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password12', 'password123', 'passw0rd', 'p@ssw0rd', 'p@ssword',
  '12345678', '123456789', '1234567890', '0123456789', '87654321', '12341234', '11223344',
  'qwertyui', 'qwerty12', 'qwerty123', 'asdfghjk', 'abcd1234', 'abc12345', 'abcdefgh',
  'iloveyou', 'letmein1', 'welcome1', 'welcome123', 'admin123', 'administrator', 'changeme',
  'pharmacy', 'pharmacy1', 'pharmacy123', 'adurofie', 'adurofie1', 'nesisoft', 'ghana123',
]);

/**
 * What is wrong with a new password, or null when it is fine.
 * username: the user's username, which the password may not contain.
 */
export function passwordProblem(password, { username } = {}) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return `The password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return `The password can be at most ${MAX_PASSWORD_LENGTH} characters`;
  }
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) {
    return 'That password is one of the first anyone would try. Choose another';
  }
  if (/^(.)\1+$/.test(password)) {
    return 'The password cannot be one character repeated';
  }
  const name = typeof username === 'string' ? username.trim().toLowerCase() : '';
  if (name.length >= 3 && lower.includes(name)) {
    return 'The password cannot contain the username';
  }
  return null;
}

export default { MIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH, passwordProblem };
