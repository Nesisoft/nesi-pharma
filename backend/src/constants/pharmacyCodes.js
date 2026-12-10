/**
 * A pharmacy's code on the cloud (owner's decision 2026-12-07, roadmap
 * section 8): chosen when the pharmacy joins, unique on the cloud, typed at
 * the cloud's sign-in beside the username. It picks the pharmacy's own
 * database (src/db/directory/). 3 to 30 lowercase letters, digits and single
 * hyphens, starting with a letter and ending with a letter or digit
 * ("agnes-pharmacy"), so it could also be part of a web address later.
 *
 * No imports: the app can share it, as with branchCodes.js.
 */

export const PHARMACY_CODE_PATTERN = /^[a-z](?:[a-z0-9]|-(?=[a-z0-9])){2,29}$/;

/** The code as typed, made comparable: trimmed, lowercase */
export function normalizePharmacyCode(code) {
  return typeof code === 'string' ? code.trim().toLowerCase() : '';
}

/** Why a (normalized) code can't be used, or null */
export function pharmacyCodeProblem(code) {
  if (!code) return 'Enter the pharmacy code';
  if (code.length < 3 || code.length > 30) return 'A pharmacy code has 3 to 30 characters';
  if (!PHARMACY_CODE_PATTERN.test(code)) {
    return 'A pharmacy code has lowercase letters, digits and single hyphens, starts with a letter and ends with a letter or digit';
  }
  return null;
}

/**
 * A code made from a pharmacy's name ("Agnes Pharmacy & Sons Ltd." ->
 * "agnes-pharmacy-sons-ltd"), or null when the name has too few letters or
 * digits. Never longer than 30, cut at a hyphen when it can be.
 */
export function suggestPharmacyCode(name) {
  let code = String(name ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+/, '')
    .replace(/-+$/, '');
  if (code.length > 30) {
    const cut = code.slice(0, 31);
    const lastHyphen = cut.lastIndexOf('-');
    code = (lastHyphen >= 3 ? cut.slice(0, lastHyphen) : code.slice(0, 30)).replace(/-+$/, '');
  }
  return pharmacyCodeProblem(code) ? null : code;
}
