/**
 * Plan features on the server (1.5.0): a route that belongs to a plan
 * feature refuses a pharmacy whose plan doesn't include it, with
 * 403 FEATURE_NOT_IN_PLAN. Before, the app only hid such features.
 *
 * The plan is the entitlement (services/entitlement.js): the plan the
 * licence server signed for this PC, else the free plan (also while
 * unconfirmed or downgraded by licence enforcement). The pharmacy's own
 * switches in Settings > Features only change what the app shows; they are
 * not enforced here.
 *
 * requireFeature(feature, { readAlso, readsOpen }): GET and HEAD also pass
 * with any feature in readAlso, for lists another feature's pages pick from
 * (a goods receipt picks its purchase order); readsOpen lets every GET and
 * HEAD through (suppliers: Inventory's Add Stock picks one on any plan),
 * so only the writes need the feature. Use after authenticate and
 * tenantIsolation. Map of routes to features: CLAUDE.md "Plan features on
 * the server".
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import db from '../config/database.js';
import { entitlement } from '../services/entitlement.js';
import { ApiError, errorResponse } from '../utils/helpers.js';
import { logRefusal } from '../utils/refusals.js';

const SNAPSHOT_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'constants', 'plansSnapshot.json');

let names = null;

// The feature's name in the admin platform's catalogue ("Customer Management")
export function featureName(key) {
  if (!names) {
    names = {};
    try {
      const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8'));
      for (const feature of snapshot?.data?.features || []) {
        if (feature?.key && feature?.name) names[feature.key] = feature.name;
      }
    } catch {
      // the key is shown instead
    }
  }
  return names[key] || key;
}

/**
 * Does the pharmacy's plan include any of `keys`? An entitlement without
 * features (not known) holds nothing back, as entitlement.js says.
 */
export async function planIncludes(conn, organizationId, keys) {
  const { features } = await entitlement(conn, organizationId);
  if (!features) return true;
  return keys.some((key) => features[key] === true);
}

function refusalMessage(feature) {
  return `${featureName(feature)} isn't included in this pharmacy's plan. Settings > License shows the plans that include it.`;
}

/**
 * Inside a route, for a feature that is part of a request rather than a
 * whole route (a discount on a sale, a split payment, a barcode lookup):
 * throws ApiError 403 FEATURE_NOT_IN_PLAN when the plan lacks it. Call it
 * with db before any transaction (the pool has one connection); req is for
 * the refusal's log line.
 */
export async function assertPlanIncludes(conn, organizationId, feature, req = null) {
  if (!(await planIncludes(conn, organizationId, [feature]))) {
    logRefusal(req, 'plan', { feature });
    throw new ApiError(403, 'FEATURE_NOT_IN_PLAN', refusalMessage(feature));
  }
}

export function requireFeature(feature, { readAlso = [], readsOpen = false } = {}) {
  return async (req, res, next) => {
    try {
      const reading = req.method === 'GET' || req.method === 'HEAD';
      if (reading && readsOpen) return next();
      if (await planIncludes(db, req.organizationId, reading ? [feature, ...readAlso] : [feature])) {
        return next();
      }
      logRefusal(req, 'plan', { feature });
      return res.status(403).json(errorResponse('FEATURE_NOT_IN_PLAN', refusalMessage(feature)));
    } catch (error) {
      return next(error);
    }
  };
}

export default { requireFeature, assertPlanIncludes, planIncludes, featureName };
