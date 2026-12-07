/**
 * The cloud server's first step for each request (roadmap section 8: a
 * database per pharmacy): which pharmacy it is for, from the pharmacy code in
 * the X-Pharmacy-Code header (the code typed at the cloud's sign-in). The rest
 * of the request runs inside that pharmacy (db/requestDatabase.js), so every
 * route's `db` is the pharmacy's own database.
 *
 * The code only chooses the database, like a web address: signing in, and the
 * session every later request needs, are checked in that pharmacy's own
 * database, so another pharmacy's session is unknown there (401).
 *
 * The pharmacy's database is brought up to this version before its first
 * request in this process (db/pharmacyDatabases.js preparePharmacyDatabase;
 * the server's start does every pharmacy, and this waits for it).
 *
 * 400 PHARMACY_REQUIRED without a code, 404 PHARMACY_NOT_FOUND for a code
 * the directory doesn't list, 403 PHARMACY_SUSPENDED for one suspended, 503
 * PHARMACY_UNAVAILABLE while its database can't be updated or checked.
 */
import { findPharmacy } from '../db/directory/directory.js';
import { borrowDatabase, preparePharmacyDatabase } from '../db/pharmacyDatabases.js';
import { runWithPharmacy } from '../db/requestDatabase.js';
import { normalizePharmacyCode } from '../constants/pharmacyCodes.js';
import { errorResponse } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('pharmacy-context');

export const PHARMACY_CODE_HEADER = 'X-Pharmacy-Code';

export function pharmacyContext() {
  return async (req, res, next) => {
    let pharmacy;
    try {
      const code = normalizePharmacyCode(req.get(PHARMACY_CODE_HEADER));
      if (!code) {
        return res.status(400).json(errorResponse('PHARMACY_REQUIRED', 'Say which pharmacy this is for: send its pharmacy code'));
      }
      pharmacy = await findPharmacy(code);
    } catch (error) {
      return next(error);
    }
    if (!pharmacy) {
      return res.status(404).json(errorResponse('PHARMACY_NOT_FOUND', 'No pharmacy has that code. Check the pharmacy code.'));
    }
    if (pharmacy.status !== 'active') {
      return res.status(403).json(errorResponse('PHARMACY_SUSPENDED', 'This pharmacy can\'t use the cloud at the moment. Contact Adurofie support.'));
    }
    try {
      await preparePharmacyDatabase(pharmacy);
    } catch (error) {
      (req.log || log).error({ err: error, pharmacy: pharmacy.code }, "The pharmacy's database could not be updated or checked");
      return res
        .status(503)
        .json(errorResponse('PHARMACY_UNAVAILABLE', "This pharmacy's data can't be opened at the moment. Try again in a minute; if it goes on, contact Adurofie support."));
    }

    const borrowed = borrowDatabase(pharmacy);
    res.once('close', borrowed.release);
    req.pharmacy = { id: pharmacy.id, code: pharmacy.code, organizationId: pharmacy.organization_id };
    runWithPharmacy({ pharmacy, database: borrowed.database }, () => next());
  };
}
