/**
 * The licence key is for admins only: other staff could copy it, and the
 * licence server accepts a copied key on any PC. The licence row
 * (licenses.license_key) is the record; organizations.license_key is an old
 * copy that earlier versions wrote at activation (nothing reads it), so it
 * is hidden the same way wherever an organization is returned.
 */

const ADMIN_ROLE = 'admin';

/**
 * A licence key as other staff may see it: the first and last group only
 */
export function maskLicenseKey(key) {
  if (!key) return key;
  const parts = String(key).split('-');
  if (parts.length >= 5) return `${parts[0]}-****-****-****-${parts[parts.length - 1]}`;
  return `${String(key).slice(0, 4)}****`;
}

/**
 * An organizations row for a user with this role: the licence key masked
 * unless the user is an admin
 */
export function organizationForViewer(organization, role) {
  if (!organization || typeof organization !== 'object' || role === ADMIN_ROLE) return organization;
  if (!organization.license_key) return organization;
  return { ...organization, license_key: maskLicenseKey(organization.license_key) };
}
