/**
 * What a pharmacy's licence lets it switch on (its entitlement), as this
 * app's feature keys (on/off), or null when that isn't known (a licence
 * stored before its plan was read: then nothing is held back).
 *
 * - No licence: the free plan.
 * - A licence downgraded by enforcement: the free plan, plus backups when
 *   they were on (backups keep running: services/licenceCheck.js).
 * - A licence: its plan as last received from the licence server.
 *
 * Settings > Features can switch features off, and on again only within
 * this (routes/systemSettings.js clamps feature_config to it).
 */
import { APP_FEATURE_KEYS, toAppFeatures } from '../constants/features.js';
import { readFreePlan } from './freePlan.js';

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

/** { features, source: 'free' | 'enforced' | 'licence' } or { features: null } */
export async function entitlement(conn, organizationId) {
  const licence = await activeLicence(conn, organizationId);
  if (!licence) {
    const free = await readFreePlan(conn, organizationId);
    return { features: { ...free.features }, source: 'free', planCode: String(free.code).toLowerCase() };
  }
  if (licence.enforced_at) {
    const free = await readFreePlan(conn, organizationId);
    const before = parse(licence.features_before_enforcement) || {};
    return {
      features: { ...free.features, backupRestore: free.features.backupRestore === true || before.backupRestore === true },
      source: 'enforced',
      planCode: String(free.code).toLowerCase(),
    };
  }
  const plan = parse(licence.features);
  if (!plan || !APP_FEATURE_KEYS.some((key) => key in plan)) {
    return { features: null, source: 'licence', planCode: licence.plan_code || licence.tier || null };
  }
  return { features: toAppFeatures(plan), source: 'licence', planCode: licence.plan_code || licence.tier || null };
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
