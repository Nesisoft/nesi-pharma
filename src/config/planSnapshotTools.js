/**
 * The built-in plans (backend/src/constants/plansSnapshot.json) are a recorded answer of
 * the licence server's GET /api/public/license/plans. These helpers check,
 * write and compare that answer. They are pure (no network, no files), so the
 * refresh script (scripts/refresh-plans-snapshot.js, `npm run plans:check` /
 * `npm run plans:snapshot`) and the tests share them. Plain relative imports
 * only: the script runs under Node, without Vite's "@/" alias.
 */
import { APP_FEATURE_KEYS, PLAN_LIMIT_KEYS } from '../../backend/src/constants/features.js';

// The licence server installed apps use (.env.production, electron/licenceServer.js)
export const DEFAULT_LICENCE_SERVER = 'https://adurofie.nesisoft.com';
export const PLANS_PATH = '/api/public/license/plans';

// The admin platform's plan that a PC without a licence uses
export const FREE_PLAN_CODE = 'BASIC';

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const priceOf = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

/**
 * The same value with every object's keys sorted (array order kept: it is
 * the admin platform's display order), so the file only changes when the
 * plans do
 */
export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])])
    );
  }
  return value;
}

/** The snapshot file's text: sorted keys, two-space indent, "\n" line endings */
export function snapshotText(snapshot) {
  return `${JSON.stringify(canonical(snapshot), null, 2)}\n`;
}

/** Do two plans answers hold the same data (whatever their key order)? */
export function samePlansData(a, b) {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/**
 * What is wrong with a plans answer (its `data`) for this app, as sentences;
 * empty when it can be recorded. The app needs: plans with a code, a name and
 * all three limits; the free plan (BASIC); and every feature this app has in
 * the catalogue (a missing one means the admin platform renamed or dropped it).
 */
export function plansDataProblems(data) {
  const problems = [];
  if (!isObject(data)) return ['The answer has no data.'];
  const plans = Array.isArray(data.plans) ? data.plans : null;
  const catalogue = Array.isArray(data.features) ? data.features : null;
  if (!plans || !plans.length) problems.push('The answer has no plans.');
  if (!catalogue) problems.push('The answer has no feature catalogue.');

  const seen = new Set();
  for (const [index, plan] of (plans || []).entries()) {
    const code = isObject(plan) && typeof plan.code === 'string' ? plan.code : '';
    const label = code || `Plan ${index + 1}`;
    if (!code) {
      problems.push(`${label} has no code.`);
      continue;
    }
    if (seen.has(code.toUpperCase())) problems.push(`${label} is listed twice.`);
    seen.add(code.toUpperCase());
    if (typeof plan.name !== 'string' || !plan.name.trim()) problems.push(`${label} has no name.`);
    const limits = isObject(plan.limits) ? plan.limits : {};
    for (const key of PLAN_LIMIT_KEYS) {
      if (typeof limits[key] !== 'number' || !Number.isFinite(limits[key])) {
        problems.push(`${label} has no ${key} limit.`);
      }
    }
    if (!isObject(plan.features)) problems.push(`${label} has no features.`);
  }
  if (plans && !seen.has(FREE_PLAN_CODE)) {
    problems.push(`The free plan (${FREE_PLAN_CODE}) is missing.`);
  }

  if (catalogue) {
    const keys = new Set(catalogue.filter(isObject).map((feature) => feature.key));
    const missing = APP_FEATURE_KEYS.filter((key) => !keys.has(key));
    if (missing.length) {
      problems.push(`The feature catalogue is missing features this app has: ${missing.join(', ')}.`);
    }
  }
  return problems;
}

/** The snapshot file's content for a plans answer */
export function buildSnapshot(data, { source, recordedAt }) {
  return { source, recordedAt, data };
}

const planLabel = (plan) => `${plan.name || plan.code} (${plan.code})`;

const limitText = (value) => (value === -1 ? 'unlimited' : String(value));

/**
 * How the plans changed from `before` to `after` (two answers' `data`), as
 * lines for a person to review: plans added or removed, and per plan its
 * name, price, limits, order and the app features switched on or off.
 * Empty when the data is the same.
 */
export function describePlanChanges(before, after) {
  if (samePlansData(before, after)) return [];
  const lines = [];
  const oldPlans = Array.isArray(before?.plans) ? before.plans : [];
  const newPlans = Array.isArray(after?.plans) ? after.plans : [];
  const byCode = (plans) => new Map(plans.filter((plan) => plan?.code).map((plan) => [plan.code, plan]));
  const oldByCode = byCode(oldPlans);
  const newByCode = byCode(newPlans);

  for (const plan of newPlans) {
    if (plan?.code && !oldByCode.has(plan.code)) lines.push(`New plan: ${planLabel(plan)}`);
  }
  for (const plan of oldPlans) {
    if (plan?.code && !newByCode.has(plan.code)) lines.push(`Plan removed: ${planLabel(plan)}`);
  }

  const oldOrder = oldPlans.map((plan) => plan?.code).filter((code) => newByCode.has(code));
  const newOrder = newPlans.map((plan) => plan?.code).filter((code) => oldByCode.has(code));
  if (oldOrder.join() !== newOrder.join()) {
    lines.push(`Plan order: ${oldOrder.join(', ')} -> ${newOrder.join(', ')}`);
  }

  for (const plan of newPlans) {
    const old = plan?.code ? oldByCode.get(plan.code) : null;
    if (!old) continue;
    const changes = [];
    if (old.name !== plan.name) changes.push(`name "${old.name}" -> "${plan.name}"`);
    if ((old.description || '') !== (plan.description || '')) changes.push('description changed');
    const oldPrice = `${priceOf(old.price) ?? '-'} ${old.currency || ''}`.trim();
    const newPrice = `${priceOf(plan.price) ?? '-'} ${plan.currency || ''}`.trim();
    if (oldPrice !== newPrice) changes.push(`price ${oldPrice} -> ${newPrice}`);
    for (const key of PLAN_LIMIT_KEYS) {
      const was = old.limits?.[key];
      const now = plan.limits?.[key];
      if (was !== now) changes.push(`${key} ${limitText(was)} -> ${limitText(now)}`);
    }
    const switchedOn = APP_FEATURE_KEYS.filter((key) => old.features?.[key] !== true && plan.features?.[key] === true);
    const switchedOff = APP_FEATURE_KEYS.filter((key) => old.features?.[key] === true && plan.features?.[key] !== true);
    if (switchedOn.length) changes.push(`now includes ${switchedOn.join(', ')}`);
    if (switchedOff.length) changes.push(`no longer includes ${switchedOff.join(', ')}`);
    if (changes.length) lines.push(`${planLabel(plan)}: ${changes.join('; ')}`);
  }

  const appCatalogue = (data) =>
    (Array.isArray(data?.features) ? data.features : []).filter((feature) => APP_FEATURE_KEYS.includes(feature?.key));
  if (!samePlansData(appCatalogue(before), appCatalogue(after))) {
    lines.push('The names, descriptions or groups of this app\'s features changed in the catalogue.');
  }

  if (!lines.length) {
    lines.push('Only details this app does not use changed (colours, durations or features this app does not have).');
  }
  return lines;
}
