/**
 * The free plan (the admin platform's BASIC plan): what a PC without a
 * licence, or with a licence that was downgraded (licence enforcement),
 * may use.
 *
 * The licence server's answer (GET /api/public/license/plans) is cached in
 * system_settings 'free_plan', refreshed at most once a day during licence
 * checks. Only the plan the server signed counts (freePlanToken, 1.4.0:
 * services/licenceToken.js), since anyone at the PC can edit the cached
 * copy. Without it the recorded copy of the plans (constants/
 * plansSnapshot.json, shared with the app's plan comparison) is used.
 *
 * A plan here: { code, features (this app's keys, on/off), limits: { users,
 * branches, products } (-1 = unlimited), source: 'server' | 'builtin',
 * fetchedAt }
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { isCompletePlan, toAppFeatures } from '../constants/features.js';
import { generateId } from '../utils/helpers.js';
import { readFreePlanToken } from './licenceToken.js';

export const FREE_PLAN_CODE = 'BASIC';
export const FREE_PLAN_KEY = 'free_plan';
// Ask the licence server for the free plan again after this long
export const FREE_PLAN_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const SNAPSHOT_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'constants', 'plansSnapshot.json');

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * The free plan out of a /plans answer's data ({ plans: [...] }), or null
 * when it isn't there or isn't whole (features and all three limits)
 */
export function freePlanFrom(data, { source = 'server', fetchedAt = null } = {}) {
  const plans = Array.isArray(data?.plans) ? data.plans : [];
  const plan = plans.find((entry) => String(entry?.code || '').toUpperCase() === FREE_PLAN_CODE);
  if (!plan || !isObject(plan.features)) return null;
  const limits = isObject(plan.limits) ? plan.limits : plan.features;
  if (!isCompletePlan(limits)) return null;
  return {
    code: FREE_PLAN_CODE,
    features: toAppFeatures(plan.features),
    limits: { users: limits.maxUsers, branches: limits.maxBranches, products: limits.maxProducts },
    source,
    fetchedAt,
  };
}

let builtin = null;

/** The free plan as recorded in the plans snapshot */
export function builtinFreePlan() {
  if (!builtin) {
    const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8'));
    builtin = freePlanFrom(snapshot.data, { source: 'builtin', fetchedAt: snapshot.recordedAt || null });
    if (!builtin) throw new Error(`The plans snapshot has no whole ${FREE_PLAN_CODE} plan`);
  }
  return builtin;
}

function parse(value) {
  if (isObject(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The free plan the licence server signed in a /plans answer's data
 * (freePlanToken), with the token to keep; null without a good one
 */
export function signedFreePlanFrom(data, { fetchedAt = null } = {}) {
  const token = typeof data?.freePlanToken === 'string' ? data.freePlanToken : null;
  const signed = token ? readFreePlanToken(token) : null;
  const plan = signed ? freePlanFrom({ plans: [signed] }, { source: 'server', fetchedAt }) : null;
  return plan ? { ...plan, token } : null;
}

/**
 * The cached answer of the licence server, if any (system_settings), read
 * from its signed copy: the other fields of the row are not trusted
 */
async function cachedFreePlan(conn, organizationId) {
  const row = await conn('system_settings').where({ organization_id: organizationId, setting_key: FREE_PLAN_KEY }).first();
  const cached = row ? parse(row.setting_value) : null;
  if (!cached || typeof cached.token !== 'string') return null;
  return signedFreePlanFrom({ freePlanToken: cached.token }, { fetchedAt: cached.fetchedAt || null });
}

/** The free plan to use now: the licence server's, else the built-in one */
export async function readFreePlan(conn, organizationId) {
  return (await cachedFreePlan(conn, organizationId)) || builtinFreePlan();
}

/** Is the cached free plan missing or older than FREE_PLAN_MAX_AGE_MS? */
export async function isFreePlanStale(conn, organizationId, now = new Date()) {
  const cached = await cachedFreePlan(conn, organizationId);
  const at = cached?.fetchedAt ? new Date(cached.fetchedAt).getTime() : NaN;
  return !Number.isFinite(at) || now.getTime() - at >= FREE_PLAN_MAX_AGE_MS;
}

/** Keep the licence server's free plan (plan from signedFreePlanFrom, token included) */
export async function saveFreePlan(conn, organizationId, plan, at) {
  const value = JSON.stringify(plan);
  const existing = await conn('system_settings').where({ organization_id: organizationId, setting_key: FREE_PLAN_KEY }).first();
  if (existing) {
    await conn('system_settings').where('id', existing.id).update({ setting_value: value, setting_type: 'json', updated_at: at });
  } else {
    await conn('system_settings').insert({
      id: generateId(),
      organization_id: organizationId,
      setting_key: FREE_PLAN_KEY,
      setting_value: value,
      setting_type: 'json',
      created_at: at,
      updated_at: at,
    });
  }
}
