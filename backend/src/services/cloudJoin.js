/**
 * A pharmacy joining the cloud with an invite code, on the cloud server
 * (roadmap section 8, phase 3 step 2; owner's decision 2026-12-07). Its main
 * PC (services/cloudLink.js on the PC):
 *
 *   1. POST /api/v1/join/invite { invite, deviceId }: checkInvite, so
 *      Settings > Cloud can say which pharmacy code it joins as before
 *      anything is sent.
 *   2. PUT /api/v1/join with its data (a copy of its database) as the body,
 *      and X-Invite-Code, X-Device-Id, X-Device-Name: joinWithInvite. The
 *      data is added as a new pharmacy (services/cloudPharmacies.js
 *      addPharmacyFromBackup), only if the main PC's licence includes Cloud
 *      Sync, and the PC gets its device token in the same directory
 *      transaction that lists the pharmacy.
 *   3. If the PC never heard the answer (the connection dropped), it asks
 *      again with the same invite: POST /api/v1/join/again { invite,
 *      deviceId, name } gives it a new token (rejoinWithInvite), as long as
 *      the invite hasn't run out and no token of that PC has been used yet.
 *      The PC recorded every change from the moment it copied its data, so
 *      nothing made in between is missed.
 *
 * A join that fails leaves nothing behind: the new database is removed, and
 * the invite can be used again.
 */
import { openDirectory } from '../db/directory/directory.js';
import { keepDeviceBranches } from '../sync/branchPcs.js';
import { claimInvite, releaseInvite, markInviteJoined, findInvite, inviteRefusal, alreadyOnCloud } from '../db/directory/invites.js';
import { addDevice, devicesOfPc, revokeDevicesOfPc } from '../db/directory/devices.js';
import { addPharmacyFromBackup } from './cloudPharmacies.js';
import { activeLicence, licenceTrust } from './entitlement.js';
import { isUniqueViolation } from '../db/dialect.js';
import { featureName } from '../middleware/features.js';
import { FEATURE_MODULES } from '../constants/features.js';
import { ApiError } from '../utils/helpers.js';

const DEVICE_ID = /^[0-9a-zA-Z-]{8,64}$/;
// Not a refusal: the PC keeps its join going (services/cloudLink.js)
export const JOIN_UNDER_WAY = 'JOIN_UNDER_WAY';

export function checkDeviceId(deviceId) {
  if (!DEVICE_ID.test(String(deviceId ?? ''))) throw new ApiError(400, 'VALIDATION_ERROR', "The PC's device id is missing or can't be one");
  return String(deviceId);
}

const pharmacyOf = (row) => ({ code: row.code, name: row.name });

// The catalogue's name for it once the plans snapshot has it
export function cloudFeatureName() {
  const name = featureName(FEATURE_MODULES.CLOUD_SYNC);
  return name === FEATURE_MODULES.CLOUD_SYNC ? 'Cloud Sync' : name;
}

// An invite the admin platform made for one licence, and a PC with another
export function otherLicence() {
  return new ApiError(
    409,
    'INVITE_OTHER_LICENCE',
    "This invite code was made for another licence than this PC's. Check Settings > License, or ask Adurofie for an invite for this licence."
  );
}

/**
 * What an invite joins: { pharmacyCode, name, expiresAt, joined } (joined:
 * this PC joined with it already, so it may ask for its token again). Throws
 * 404 INVITE_NOT_FOUND, 409 INVITE_USED, 410 INVITE_EXPIRED, and 409
 * JOIN_UNDER_WAY while this PC's own join is still being added. licenceId
 * (optional, the id of the licence signed for the PC): 409
 * INVITE_OTHER_LICENCE at once when the invite was made for another (the join
 * checks the licence in the data it sends anyway).
 */
export async function checkInvite({ invite, deviceId, licenceId = null, at = Date.now() }) {
  const pc = checkDeviceId(deviceId);
  const row = await findInvite(invite);
  const answer = row && { pharmacyCode: row.pharmacy_code, name: row.name || null, expiresAt: row.expires_at };
  if (row?.pharmacy_id && row.used_by_device === pc) return { ...answer, joined: true };
  // This PC's join is still being added (its first try gave up waiting): not
  // a refusal, the PC asks again later
  if (row && !row.pharmacy_id && row.used_at && row.used_by_device === pc) {
    throw new ApiError(409, JOIN_UNDER_WAY, "The cloud is still adding this pharmacy's data. Wait a few minutes and try again.");
  }
  const refusal = inviteRefusal(row, { at });
  if (refusal) throw refusal;
  if (row.licence_id && licenceId && String(licenceId) !== row.licence_id) throw otherLicence();
  return { ...answer, joined: false };
}

// The id of the licence the admin platform signed in a pharmacy's data, or null
async function signedLicenceId(conn, organizationId) {
  const licence = await activeLicence(conn, organizationId);
  if (!licence) return null;
  const trust = licenceTrust(licence, { anyDevice: true });
  return trust.state === 'signed' ? trust.claims?.lid || null : null;
}

/**
 * Add the pharmacy whose data is in `source` (its main PC's database, as
 * uploaded) with an invite: { pharmacy: { code, name }, device, token, plan }.
 * Besides checkInvite's refusals and addPharmacyFromBackup's (400 for a copy
 * of several pharmacies or a branch without a code, 409 for a code or
 * database taken): 403 CLOUD_NOT_IN_PLAN when the main PC's licence doesn't
 * include Cloud Sync, 409 INVITE_OTHER_LICENCE when the admin platform made
 * the invite for another licence, 409 ALREADY_ON_CLOUD when its pharmacy is
 * on the cloud already. The pharmacy keeps the invite's admin platform
 * pharmacy and licence. The invite can be used again after any failure.
 */
export async function joinWithInvite({ invite, deviceId, deviceName = null, source, log = () => {} }) {
  const pc = checkDeviceId(deviceId);
  const claimed = await claimInvite(invite, pc);
  let device = null;
  let token = null;
  try {
    const added = await addPharmacyFromBackup({
      code: claimed.pharmacy_code,
      name: claimed.name || undefined,
      source,
      log,
      beforeListing: async ({ conn, organization, entitled }) => {
        if (entitled.features?.[FEATURE_MODULES.CLOUD_SYNC] !== true) {
          throw new ApiError(
            403,
            'CLOUD_NOT_IN_PLAN',
            `${cloudFeatureName()} isn't included in this pharmacy's plan (its main PC's licence). Settings > License shows the plans that include it.`
          );
        }
        if (claimed.licence_id && (await signedLicenceId(conn, organization.id)) !== claimed.licence_id) throw otherLicence();
        // The main PC writes the sales, stock and cash of every branch it has
        const branchIds = await conn('branches').where('organization_id', organization.id).orderBy('created_at').pluck('id');
        // Kept in the pharmacy's database too, so from the start the cloud
        // leaves those branches' sales, stock and cash to this PC
        await keepDeviceBranches(conn, { deviceId: pc, branchIds });
        return { branchIds };
      },
      alsoInDirectory: async (trx, pharmacy, { branchIds }) => {
        if (claimed.admin_pharmacy_id) {
          const listed = await trx('pharmacies').where('admin_pharmacy_id', claimed.admin_pharmacy_id).first('code');
          if (listed) throw alreadyOnCloud(listed.code);
          try {
            await trx('pharmacies')
              .where('id', pharmacy.id)
              .update({ admin_pharmacy_id: claimed.admin_pharmacy_id, licence_id: claimed.licence_id });
          } catch (error) {
            // Another join listed it meanwhile
            if (isUniqueViolation(error, { name: 'pharmacies_admin_pharmacy_unique' })) throw alreadyOnCloud('another code');
            throw error;
          }
        }
        ({ device, token } = await addDevice(trx, { pharmacyId: pharmacy.id, deviceId: pc, name: deviceName, branchIds }));
        await markInviteJoined(trx, claimed.id, pharmacy.id);
      },
    });
    return { pharmacy: pharmacyOf(added.pharmacy), device, token, plan: added.plan };
  } catch (error) {
    await releaseInvite(claimed.id).catch(() => {});
    throw error;
  }
}

/**
 * A new device token for the PC that joined with this invite, when it never
 * heard the first answer: { pharmacy, device, token }. Its earlier tokens
 * stop working. Allowed until the invite would have run out, and only while
 * no token of that PC has been used (after that the PC has its token, and the
 * invite code mustn't be able to make another). 409 INVITE_USED otherwise.
 */
export async function rejoinWithInvite({ invite, deviceId, deviceName = null, at = Date.now() }) {
  const pc = checkDeviceId(deviceId);
  const row = await findInvite(invite);
  if (!row) throw inviteRefusal(null);
  if (!row.pharmacy_id || row.used_by_device !== pc) {
    throw new ApiError(409, 'INVITE_USED', row.pharmacy_id ? 'That invite code has been used. Ask Adurofie for a new one.' : 'No pharmacy has joined with that invite code yet.');
  }
  if (row.expires_at <= new Date(at).toISOString()) {
    throw new ApiError(410, 'INVITE_EXPIRED', 'That invite code has run out. Ask Adurofie for a new one.');
  }
  const conn = openDirectory();
  const pharmacy = await conn('pharmacies').where('id', row.pharmacy_id).first();
  if (!pharmacy) throw new ApiError(404, 'PHARMACY_NOT_FOUND', 'The pharmacy this invite joined is no longer on the cloud. Contact Adurofie support.');
  if (pharmacy.status !== 'active') {
    throw new ApiError(403, 'PHARMACY_SUSPENDED', "This pharmacy can't use the cloud at the moment. Contact Adurofie support.");
  }
  return conn.transaction(async (trx) => {
    const earlier = await devicesOfPc(trx, pharmacy.id, pc).forUpdate();
    if (earlier.some((device) => device.last_seen_at)) {
      throw new ApiError(409, 'INVITE_USED', 'This PC is already linked to the cloud. If it lost its link, contact Adurofie support.');
    }
    await revokeDevicesOfPc(trx, pharmacy.id, pc);
    const branchIds = earlier.length ? JSON.parse(earlier[0].branch_ids || '[]') : [];
    const { device, token } = await addDevice(trx, { pharmacyId: pharmacy.id, deviceId: pc, name: deviceName, branchIds });
    return { pharmacy: pharmacyOf(pharmacy), device, token };
  });
}
