/**
 * Branch codes in document numbers (owner's decisions, 2026-12-04; roadmap
 * section 8). Shared with the app like the permissions catalogue
 * (src/utils/branchCodes.js re-exports it): keep it free of imports.
 *
 * A branch code is optional. Once a branch has one, the documents it numbers
 * carry it (SL-ACC-2026-0001 instead of SL-2026-0001), so branches that sell
 * apart (the cloud edition) never print the same number. A branch needs one
 * before it connects to the cloud. Numbers already printed never change.
 *
 * A code is 2 to 5 letters or digits and starts with a letter, so it can't be
 * mistaken for the year in a number (SL-2026-...); it is kept in capitals and
 * is different for each branch of a pharmacy. Adurofie suggests one from the
 * branch's name; an administrator can change it until the branch's first
 * document carries it, then it stays.
 */

export const BRANCH_CODE_MIN_LENGTH = 2;
export const BRANCH_CODE_MAX_LENGTH = 5;
export const BRANCH_CODE_PATTERN = /^[A-Z][A-Z0-9]{1,4}$/;

/** A code as typed, in capitals and without spaces; null when empty */
export function normalizeBranchCode(value) {
  if (value === null || value === undefined) return null;
  const code = String(value).replace(/\s+/g, '').toUpperCase();
  return code === '' ? null : code;
}

/** What is wrong with a code (already normalized), or null when it is fine */
export function branchCodeProblem(code) {
  if (code === null) return null;
  if (typeof code !== 'string' || code.length < BRANCH_CODE_MIN_LENGTH || code.length > BRANCH_CODE_MAX_LENGTH) {
    return `A branch code has ${BRANCH_CODE_MIN_LENGTH} to ${BRANCH_CODE_MAX_LENGTH} letters or digits.`;
  }
  if (!BRANCH_CODE_PATTERN.test(code)) {
    return 'A branch code has only letters and digits, and starts with a letter (for example ACC or KSI2).';
  }
  return null;
}

/**
 * A free code for a branch called `name`: its first three letters or digits
 * (Accra Central gives ACC), else its first two with a digit (AC2 ... AC9),
 * else its first three with a digit (ACC2 ... ACC9), else BR2 ... BR99.
 * taken: the codes the pharmacy's other branches already have.
 */
export function suggestBranchCode(name, taken = []) {
  const used = new Set([...taken].map(normalizeBranchCode).filter(Boolean));
  // Letters and digits only, starting at the first letter
  const letters = String(name || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^[0-9]+/, '');
  const candidates = [];
  if (letters.length >= BRANCH_CODE_MIN_LENGTH) {
    const three = letters.slice(0, 3);
    const two = letters.slice(0, 2);
    candidates.push(three);
    for (let digit = 2; digit <= 9; digit += 1) candidates.push(`${two}${digit}`);
    if (three.length === 3) {
      for (let digit = 2; digit <= 9; digit += 1) candidates.push(`${three}${digit}`);
    }
  }
  candidates.push('BR');
  for (let digit = 2; digit <= 99; digit += 1) candidates.push(`BR${digit}`);
  return candidates.find((code) => !branchCodeProblem(code) && !used.has(code)) || null;
}
