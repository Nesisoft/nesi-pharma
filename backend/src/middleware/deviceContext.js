/**
 * The cloud server's first step for a sync request from a pharmacy's PC
 * (roadmap section 8, phase 3): its device token (Authorization: Bearer,
 * given when it joined: services/cloudJoin.js) picks the pharmacy, as the
 * pharmacy code does for a browser (middleware/pharmacyContext.js), and the
 * rest of the request runs on that pharmacy's database. No one signs in:
 * the token is the PC's.
 *
 * 401 DEVICE_TOKEN_REQUIRED without a token, 401 DEVICE_NOT_LINKED for one
 * the directory doesn't know (or that was revoked), 403 PHARMACY_SUSPENDED,
 * 503 PHARMACY_UNAVAILABLE while the pharmacy's database can't be updated or
 * checked.
 */
import { findDeviceByToken, noteDeviceSeen } from '../db/directory/devices.js';
import { borrowDatabase, preparePharmacyDatabase } from '../db/pharmacyDatabases.js';
import { runWithPharmacy } from '../db/requestDatabase.js';
import { errorResponse } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('device-context');

function bearerToken(req) {
  const header = String(req.get('Authorization') || '');
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

export function deviceContext() {
  return async (req, res, next) => {
    let found;
    try {
      const token = bearerToken(req);
      if (!token) {
        return res.status(401).json(errorResponse('DEVICE_TOKEN_REQUIRED', "Send this PC's device token"));
      }
      found = await findDeviceByToken(token);
    } catch (error) {
      return next(error);
    }
    if (!found) {
      return res
        .status(401)
        .json(errorResponse('DEVICE_NOT_LINKED', "This PC's link to the cloud doesn't work any more. Contact Adurofie support."));
    }
    const { device, pharmacy } = found;
    if (pharmacy.status !== 'active') {
      return res.status(403).json(errorResponse('PHARMACY_SUSPENDED', "This pharmacy can't use the cloud at the moment. Contact Adurofie support."));
    }
    try {
      await preparePharmacyDatabase(pharmacy);
      await noteDeviceSeen(device);
    } catch (error) {
      (req.log || log).error({ err: error, pharmacy: pharmacy.code }, "The pharmacy's database could not be updated or checked");
      return res
        .status(503)
        .json(errorResponse('PHARMACY_UNAVAILABLE', "This pharmacy's data can't be opened at the moment. Try again in a minute; if it goes on, contact Adurofie support."));
    }

    const borrowed = borrowDatabase(pharmacy);
    res.once('close', borrowed.release);
    req.pharmacy = { id: pharmacy.id, code: pharmacy.code, name: pharmacy.name, organizationId: pharmacy.organization_id };
    req.device = device;
    runWithPharmacy({ pharmacy, database: borrowed.database }, () => next());
  };
}
