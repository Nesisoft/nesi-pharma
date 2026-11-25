/**
 * What a pharmacy's licence lets it switch on (its entitlement), as this
 * app's feature keys (on/off), or null when that isn't known (a licence
 * stored before its plan was read: then nothing is held back).
 *
 * - No licence: the free plan.
 * - A licence downgraded by enforcement: the free plan, plus backups when
 *   they were on (backups keep running: services/licenceCheck.js).
 * - A licence the licence server signed for this PC, with its lease running
 *   (services/licenceToken.js): the plan it signed.
 * - Any other licence (not signed yet, signed for another PC, lease ended,
 *   or edited): 'unconfirmed', the free plan, plus backups when its stored
 *   plan had them (backups keep running, as when downgraded).
 *
 * Settings > Features can switch features off, and on again only within
 * this (routes/systemSettings.js clamps feature_config to it). What the app
 * and the backend use is feature_config clamped to this as well
 * (effectiveFeatures), so editing feature_config in the database switches
 * nothing on.
 */
import { APP_FEATURE_KEYS, planLimits, toAppFeatures } from '../constants/features.js';
import { readFreePlan } from './freePlan.js';
import { checkLicenceToken } from './licenceToken.js';
import { getDeviceId } from './deviceId.js';

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function parse(value) {
  if (isObject(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** The organization's active licence row, or undefined */
export function activeLicence(conn, organizationId) {
  return conn('licenses')
    .where('organization_id', organizationId)
    .where('status', 'active')
    .orderBy('activated_at', 'desc')
    .first();
}

/**
 * Is a licence row confirmed for this PC (services/licenceToken.js)?
 * { state: 'signed', until, claims } or { state, until }, state one of
 * unsigned (no token yet), other_device (signed for another PC: a backup
 * restored here), lease_ended (no valid licence check for 60 days),
 * invalid (not signed by the licence server, or for another key).
 */
export function licenceTrust(licence, { deviceId = getDeviceId(), now = Date.now() } = {}) {
  const check = checkLicenceToken(licence?.licence_token, { licenseKey: licence?.license_key, deviceId, now });
  if (check.valid) return { state: 'signed', until: check.until, claims: check.claims };
  const state = check.reason === 'missing'
    ? 'unsigned'
    : check.reason === 'other_device' || check.reason === 'lease_ended'
      ? check.reason
      : 'invalid';
  return { state, until: check.until || null };
}

/**
 * { features, limits, source: 'free' | 'enforced' | 'licence' | 'unconfirmed',
 * planCode, trust } (trust: { state, until }, null without a licence).
 * limits: { users, branches, products } (-1 = unlimited), the signed plan's,
 * or the free plan's whenever the free plan applies; null when the signed
 * plan has no whole set of limits.
 */
export async function entitlement(conn, organizationId, options = {}) {
  const licence = await activeLicence(conn, organizationId);
  if (!licence) {
    const free = await readFreePlan(conn, organizationId);
    return { features: { ...free.features }, limits: { ...free.limits }, source: 'free', planCode: String(free.code).toLowerCase(), trust: null };
  }
  const { claims, ...trust } = licenceTrust(licence, options);
  if (licence.enforced_at) {
    const free = await readFreePlan(conn, organizationId);
    const before = parse(licence.features_before_enforcement) || {};
    return {
      features: { ...free.features, backupRestore: free.features.backupRestore === true || before.backupRestore === true },
      limits: { ...free.limits },
      source: 'enforced',
      planCode: String(free.code).toLowerCase(),
      trust,
    };
  }
  if (trust.state !== 'signed') {
    const free = await readFreePlan(conn, organizationId);
    const stored = parse(licence.features) || {};
    return {
      features: { ...free.features, backupRestore: free.features.backupRestore === true || stored.backupRestore === true },
      limits: { ...free.limits },
      source: 'unconfirmed',
      planCode: String(free.code).toLowerCase(),
      trust,
    };
  }
  const planCode = String(claims.plan || claims.tier || licence.plan_code || licence.tier || '').toLowerCase() || null;
  return { features: toAppFeatures(claims.features), limits: planLimits(claims.features), source: 'licence', planCode, trust };
}

/**
 * The features the pharmacy can use now: its feature_config (the plan's
 * features plus its own switches) clamped to its entitlement. config: the
 * parsed feature_config (null: none saved).
 */
export async function effectiveFeatures(conn, organizationId, config) {
  if (!isObject(config)) return config ?? null;
  const { features: entitled } = await entitlement(conn, organizationId);
  // A feature newer than the saved config (added to the app later) follows
  // the entitlement until the plan is next applied, as mergePlanFeatures
  // would switch it on
  const filled = { ...config };
  if (isObject(entitled)) {
    for (const key of APP_FEATURE_KEYS) {
      if (!(key in filled)) filled[key] = entitled[key] === true;
    }
  }
  return clampToEntitlement(filled, entitled);
}

/**
 * A feature config with every feature outside the entitlement switched off
 * (pure). Keys that are not plan features stay as they are.
 */
export function clampToEntitlement(config, entitled) {
  if (!isObject(config) || !isObject(entitled)) return config;
  const next = { ...config };
  for (const key of APP_FEATURE_KEYS) {
    if (next[key] === true && entitled[key] !== true) next[key] = false;
  }
  return next;
}
