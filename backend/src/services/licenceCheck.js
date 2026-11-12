/**
 * Licence re-check
 *
 * Now and then the backend asks the licence server (the admin platform,
 * LICENSE_API_URL) whether this PC's active licence is still valid, and
 * keeps the answer on the licence row (migration 024). It runs:
 * - on a timer (startLicenceCheckScheduler, from src/index.js): about a minute
 *   after start if the last check is older than an hour, then whenever the
 *   last check is 12 hours old; never while a backup or restore is running;
 * - when someone signs in, and from Settings > License > Check now
 *   (POST /api/v1/licenses/check).
 *
 * What an answer does:
 * - valid: the licence row gets the plan as the server has it now (plan code,
 *   expiry, and - when the answer has the whole plan, limits included - its
 *   features and limits). The pharmacy's feature_config is brought up to date
 *   with mergePlanFeatures(): features outside the plan are switched off,
 *   the pharmacy's own switches for features in the plan stay. Admins are
 *   told once which features were switched off (the licence notice).
 * - revoked / suspended / expired / pharmacy account not active: recorded and
 *   shown as a warning only. Nothing is switched off and the licence stays
 *   active (enforcement is for a later release).
 * - key not found (404/400): recorded as a warning only.
 * - anything else (no network, timeout, 429, 5xx, an unexpected answer):
 *   nothing changes except when it was last tried. The licence keeps working;
 *   Settings shows when it was last verified.
 *
 * The network request runs outside any transaction; the writes then happen
 * in one transaction that re-reads the licence row and writes nothing if an
 * activation or deactivation replaced it meanwhile.
 */
import db from '../config/database.js';
import { createLogger } from '../utils/logger.js';
import { generateId, now as nowIso } from '../utils/helpers.js';
import { isInMaintenance } from '../middleware/maintenance.js';
import { getCurrentJob, loadSettings } from './backups.js';
import {
  featuresSwitchedOff,
  isCompletePlan,
  mergePlanFeatures,
  planLimits,
  sameAppFeatures,
  toAppFeatures,
} from '../constants/features.js';

const log = createLogger('licence-check');

export const HOUR_MS = 60 * 60 * 1000;
// A check asked for at sign-in (or by the timer at start) runs only if the
// last one is older than this
export const CHECK_MIN_AGE_MS = HOUR_MS;
// The timer checks again once the last check is this old
export const CHECK_EVERY_MS = 12 * HOUR_MS;
// A last check dated further in the future than this means the PC clock went
// back: check rather than wait for that date
export const FUTURE_TOLERANCE_MS = HOUR_MS;

// system_settings keys
export const FEATURE_CONFIG_KEY = 'feature_config';
// The plan last applied to feature_config: { source: 'licence' | 'free',
// licenceId, planCode, features, appliedAt }. mergePlanFeatures compares
// with it to tell the pharmacy's own switches from plan changes.
export const PLAN_RECORD_KEY = 'plan_features_applied';
// Features switched off because the plan doesn't include them, until an
// admin has seen it: { id, features: [...], planCode, source, at }
export const NOTICE_KEY = 'licence_notice';

// The licence server's answers that are definitive (admin platform:
// licensePublic.controller.ts). It sends no codes yet, only these texts.
const REJECTION_TEXTS = {
  'License has been revoked': 'revoked',
  'License has been suspended': 'suspended',
  'License has expired': 'expired',
  'Pharmacy account is not active': 'pharmacy_inactive',
};
const REJECTION_CODES = {
  LICENSE_REVOKED: 'revoked',
  REVOKED: 'revoked',
  LICENSE_SUSPENDED: 'suspended',
  SUSPENDED: 'suspended',
  LICENSE_EXPIRED: 'expired',
  EXPIRED: 'expired',
  PHARMACY_INACTIVE: 'pharmacy_inactive',
  PHARMACY_NOT_ACTIVE: 'pharmacy_inactive',
};
export const SERVER_ANSWERS = ['valid', 'revoked', 'suspended', 'expired', 'pharmacy_inactive', 'not_found'];

const settings = {
  apiUrl: () => process.env.LICENSE_API_URL || '',
  fetchImpl: (...args) => globalThis.fetch(...args),
  // Render's free plan takes about a minute to wake up
  requestTimeoutMs: 120 * 1000,
  // How long POST /licenses/check waits before answering "still checking"
  // (a request that stays open keeps a restore and the backup timer waiting)
  routeWaitMs: 8 * 1000,
  isBusy: () => isInMaintenance() || Boolean(getCurrentJob()),
  clock: () => new Date(),
};

/**
 * Change how checks run (tests: a fake licence server, a fixed clock)
 */
export function configureLicenceCheck(overrides = {}) {
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) continue;
    settings[key] = key === 'apiUrl' && typeof value === 'string' ? () => value : value;
  }
}

export function getRouteWaitMs() {
  return settings.routeWaitMs;
}

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function parseJson(value) {
  if (isObject(value)) return value;
  if (typeof value !== 'string' || !value) return null;
  try {
    const parsed = JSON.parse(value);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function shorten(text, length = 255) {
  const value = String(text ?? '');
  return value.length > length ? `${value.slice(0, length - 1)}…` : value;
}

function validDate(value) {
  if (typeof value !== 'string' && !(value instanceof Date)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// ---------------------------------------------------------------------------
// Pure parts

/**
 * Is a check due? (pure) Never checked, or last checked at least maxAgeMs
 * ago - or dated in the future, which means the PC clock went back.
 */
export function isCheckDue(lastCheckedAt, now = new Date(), maxAgeMs = CHECK_MIN_AGE_MS) {
  if (!lastCheckedAt) return true;
  const at = new Date(lastCheckedAt).getTime();
  if (Number.isNaN(at)) return true;
  const age = now.getTime() - at;
  return age >= maxAgeMs || age < -FUTURE_TOLERANCE_MS;
}

/**
 * What a licence server answer means (pure). answer: { status, body } for a
 * response (body: the parsed JSON, or null if it wasn't JSON), or { error }
 * when no response came. Returns { kind, ... }:
 * - valid (with license: the server's licence data)
 * - revoked | suspended | expired | pharmacy_inactive (message)
 * - not_found: the server doesn't know the key, or says it's malformed
 * - unreachable (reason): anything else, so it never changes the licence
 */
export function classifyVerifyAnswer({ status, body, error } = {}) {
  if (error) {
    const timedOut = error.name === 'TimeoutError' || error.name === 'AbortError';
    return {
      kind: 'unreachable',
      reason: timedOut
        ? 'The licence server took too long to answer'
        : `Could not reach the licence server (${error.cause?.code || error.code || error.message || 'network error'})`,
    };
  }
  const json = isObject(body) ? body : null;
  const message = typeof json?.error === 'string' ? json.error : typeof json?.message === 'string' ? json.message : '';

  if (status === 200) {
    if (json?.success === true && json.data?.valid === true) {
      return { kind: 'valid', license: isObject(json.data.license) ? json.data.license : {} };
    }
    return { kind: 'unreachable', reason: 'The licence server sent an answer this app does not understand' };
  }
  if (status === 403 && json?.success === false) {
    const code = typeof json.code === 'string' ? REJECTION_CODES[json.code.toUpperCase()] : undefined;
    const kind = code || REJECTION_TEXTS[message.trim()];
    if (kind) return { kind, message };
  }
  if ((status === 404 || status === 400) && json?.success === false) {
    return { kind: 'not_found', message: message || 'License key not found' };
  }
  if (status === 429) {
    return { kind: 'unreachable', reason: 'The licence server is busy (too many requests)' };
  }
  if (status >= 500) {
    return { kind: 'unreachable', reason: `The licence server had a problem (${status})` };
  }
  return { kind: 'unreachable', reason: `Unexpected answer from the licence server (${status}${message ? `: ${message}` : ''})` };
}

// ---------------------------------------------------------------------------
// Settings rows (system_settings)

export async function readSetting(conn, organizationId, key) {
  const row = await conn('system_settings').where({ organization_id: organizationId, setting_key: key }).first();
  return row ? parseJson(row.setting_value) : null;
}

export async function writeSetting(conn, organizationId, key, value, at = nowIso()) {
  const existing = await conn('system_settings').where({ organization_id: organizationId, setting_key: key }).first();
  const settingValue = JSON.stringify(value);
  if (existing) {
    await conn('system_settings').where('id', existing.id).update({ setting_value: settingValue, setting_type: 'json', updated_at: at });
  } else {
    await conn('system_settings').insert({
      id: generateId(),
      organization_id: organizationId,
      setting_key: key,
      setting_value: settingValue,
      setting_type: 'json',
      created_at: at,
      updated_at: at,
    });
  }
}

export async function deleteSetting(conn, organizationId, key) {
  await conn('system_settings').where({ organization_id: organizationId, setting_key: key }).delete();
}

/**
 * Remember features switched off for admins to see; adds to a notice nobody
 * has dismissed yet
 */
async function addNotice(conn, organizationId, { features, planCode, source, at }) {
  const existing = await readSetting(conn, organizationId, NOTICE_KEY);
  const earlier = Array.isArray(existing?.features) ? existing.features : [];
  await writeSetting(conn, organizationId, NOTICE_KEY, {
    id: generateId(),
    features: [...new Set([...earlier, ...features])],
    planCode: planCode || existing?.planCode || null,
    source,
    at,
  }, at);
}

/**
 * Bring the pharmacy's feature_config up to date with a plan (inside the
 * caller's transaction). The plan applied last time comes from the plan
 * record when it is about the same licence (or the free plan), else from
 * fallbackPrevious, else the plan itself (then only features outside the
 * plan change). A pharmacy without a saved config gets the plan as it is.
 * Resolves to { changed, switchedOff, features }.
 */
export async function applyPlanToFeatureConfig(trx, { organizationId, plan, source, licenceId = null, planCode = null, fallbackPrevious = null, at = nowIso() }) {
  const saved = await readSetting(trx, organizationId, FEATURE_CONFIG_KEY);
  const record = await readSetting(trx, organizationId, PLAN_RECORD_KEY);
  const recordApplies =
    record?.source === source && (source !== 'licence' || record.licenceId === licenceId) && isObject(record.features);
  const previous = recordApplies ? record.features : isObject(fallbackPrevious) ? fallbackPrevious : plan;

  const next = saved ? mergePlanFeatures(saved, previous, plan) : { ...plan };
  const switchedOff = featuresSwitchedOff(saved, next);
  const changed = !saved || !sameAppFeatures(saved, next);
  if (changed) {
    await writeSetting(trx, organizationId, FEATURE_CONFIG_KEY, next, at);
  }
  await writeSetting(trx, organizationId, PLAN_RECORD_KEY, { source, licenceId, planCode, features: plan, appliedAt: at }, at);
  if (switchedOff.length) {
    await addNotice(trx, organizationId, { features: switchedOff, planCode, source, at });
  }
  return { changed, switchedOff, features: changed ? next : saved };
}

// ---------------------------------------------------------------------------
// The check

function findActiveLicence(conn) {
  return conn('licenses')
    .where('status', 'active')
    .orderBy('activated_at', 'desc')
    .orderBy('created_at', 'desc')
    .first();
}

async function readInstallId() {
  try {
    return (await loadSettings()).installId;
  } catch {
    // No database file (tests) or an unreadable data folder
    return null;
  }
}

async function askLicenceServer({ apiUrl, licenseKey, deviceId }) {
  const url = `${apiUrl.replace(/\/+$/, '')}/api/public/license/verify`;
  try {
    const response = await settings.fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(deviceId ? { licenseKey, deviceId } : { licenseKey }),
      signal: AbortSignal.timeout(settings.requestTimeoutMs),
    });
    const text = await response.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      // An HTML error page from a proxy, say
    }
    return { status: response.status, body };
  } catch (error) {
    return { error };
  }
}

/**
 * Write what an answer means (one transaction). Writes nothing if the
 * licence row was replaced or deactivated while the server was asked.
 */
async function applyVerdict(row, verdict, at) {
  const stamp = at.toISOString();
  return db.transaction(async (trx) => {
    const current = await trx('licenses').where('id', row.id).first();
    if (!current || current.status !== 'active' || current.license_key !== row.license_key) {
      return { outcome: 'superseded' };
    }

    const update = { last_checked_at: stamp, updated_at: stamp };
    if (verdict.kind === 'unreachable') {
      update.check_error = shorten(verdict.reason);
      await trx('licenses').where('id', row.id).update(update);
      return { outcome: 'unreachable', reason: verdict.reason };
    }

    update.check_status = verdict.kind;
    update.check_error = null;
    if (verdict.kind !== 'valid') {
      // Warn only in this release: the licence and its features stay
      await trx('licenses').where('id', row.id).update(update);
      return { outcome: verdict.kind, message: verdict.message };
    }

    update.last_verified_at = stamp;
    const license = verdict.license || {};
    if (typeof license.tier === 'string' && license.tier) {
      update.tier = license.tier.toLowerCase();
    }
    const planSource = license.tierCode || license.tier;
    const planCode = typeof planSource === 'string' && planSource ? planSource.toLowerCase().slice(0, 100) : current.plan_code;
    if (planCode) update.plan_code = planCode;
    if ('expiresAt' in license && (license.expiresAt === null || validDate(license.expiresAt))) {
      update.expires_at = license.expiresAt === null ? null : validDate(license.expiresAt);
    }
    if (validDate(license.validFrom)) update.valid_from = validDate(license.validFrom);

    // Only a whole plan (limits included) changes features: a server that
    // could not read the plan answers valid with features {}
    const planKnown = isCompletePlan(license.features);
    let changed = false;
    let switchedOff = [];
    if (planKnown) {
      const plan = toAppFeatures(license.features);
      update.features = JSON.stringify(plan);
      update.limits = JSON.stringify(planLimits(license.features));
      const applied = await applyPlanToFeatureConfig(trx, {
        organizationId: current.organization_id,
        plan,
        source: 'licence',
        licenceId: current.id,
        planCode,
        fallbackPrevious: parseJson(current.features),
        at: stamp,
      });
      changed = applied.changed;
      switchedOff = applied.switchedOff;
    }

    await trx('licenses').where('id', row.id).update(update);
    if (update.tier) {
      await trx('organizations').where('id', current.organization_id).update({ subscription_tier: update.tier, updated_at: stamp });
    }
    return { outcome: 'valid', planKnown, changed, switchedOff };
  });
}

async function runCheck({ id, force, maxAgeMs }) {
  const base = { id, ran: false, changed: false, switchedOff: [] };
  const apiUrl = settings.apiUrl();
  if (!apiUrl) return { ...base, outcome: 'disabled' };

  const row = await findActiveLicence(db);
  if (!row) return { ...base, outcome: 'unlicensed' };
  if (!force && !isCheckDue(row.last_checked_at, settings.clock(), maxAgeMs)) {
    return { ...base, outcome: 'throttled', licenceId: row.id };
  }

  const deviceId = await readInstallId();
  const answer = await askLicenceServer({ apiUrl, licenseKey: row.license_key, deviceId });
  const verdict = classifyVerifyAnswer(answer);
  if (settings.isBusy()) {
    // A restore started meanwhile: try again later
    return { ...base, outcome: 'busy', licenceId: row.id };
  }
  const applied = await applyVerdict(row, verdict, settings.clock());
  const result = { ...base, ran: true, licenceId: row.id, ...applied };
  const logged = { outcome: result.outcome, licenceId: row.id, changed: result.changed, switchedOff: result.switchedOff };
  if (result.outcome === 'valid' || result.outcome === 'superseded') {
    log.info(logged, 'Licence checked');
  } else {
    log.warn({ ...logged, reason: applied.reason || applied.message }, 'Licence check');
  }
  return result;
}

let running = null;
let runningId = 0;
let lastRunId = 0;
let lastResult = null;

/**
 * Start a check, or join the one already running. Returns { runId, promise };
 * the promise never rejects (a failure resolves to outcome 'error').
 * force: check even if the last check is recent (Check now).
 * maxAgeMs: otherwise only check if the last check is at least this old.
 */
export function startLicenceCheck({ force = false, maxAgeMs = CHECK_MIN_AGE_MS } = {}) {
  if (running) return { runId: runningId, promise: running };
  lastRunId += 1;
  const id = lastRunId;
  runningId = id;
  running = runCheck({ id, force, maxAgeMs })
    .catch((error) => {
      log.error({ err: error }, 'Licence check failed');
      return { id, ran: false, changed: false, switchedOff: [], outcome: 'error' };
    })
    .then((result) => {
      lastResult = { ...result, finishedAt: settings.clock().toISOString() };
      return lastResult;
    })
    .finally(() => {
      running = null;
    });
  return { runId: id, promise: running };
}

export function checkLicence(options) {
  return startLicenceCheck(options).promise;
}

export function getCheckState() {
  return { checking: Boolean(running), runId: running ? runningId : lastRunId, result: lastResult };
}

// For tests
export function resetLicenceCheckState() {
  lastResult = null;
}

/**
 * The licence row's check fields, for the routes (null without a licence)
 */
export async function getLicenceCheckSummary(conn, organizationId) {
  const row = await conn('licenses')
    .where('organization_id', organizationId)
    .where('status', 'active')
    .orderBy('activated_at', 'desc')
    .first();
  if (!row) return null;
  return {
    id: row.id,
    planCode: row.plan_code || row.tier,
    expiresAt: row.expires_at,
    lastCheckedAt: row.last_checked_at,
    lastVerifiedAt: row.last_verified_at,
    checkStatus: row.check_status,
    checkError: row.check_error,
  };
}

// ---------------------------------------------------------------------------
// Timer

let timer = null;

/**
 * Check about a minute after start if the last check is older than an hour,
 * then look every hour and check once the last check is 12 hours old. Never
 * while a backup or restore runs (then it looks again in 5 minutes).
 * Does nothing without LICENSE_API_URL (tests, a backend started alone).
 */
export function startLicenceCheckScheduler({
  firstCheckMs = 60 * 1000,
  lookEveryMs = HOUR_MS,
  busyRetryMs = 5 * 60 * 1000,
  checkEveryMs = CHECK_EVERY_MS,
} = {}) {
  stopLicenceCheckScheduler();
  if (!settings.apiUrl()) {
    log.info('Licence re-check is off (no LICENSE_API_URL)');
    return false;
  }
  const schedule = (delay, maxAgeMs) => {
    timer = setTimeout(async () => {
      let next = lookEveryMs;
      let nextMaxAge = checkEveryMs;
      try {
        if (settings.isBusy()) {
          next = busyRetryMs;
          nextMaxAge = maxAgeMs;
        } else {
          const result = await checkLicence({ maxAgeMs });
          if (result.outcome === 'busy') {
            next = busyRetryMs;
            nextMaxAge = maxAgeMs;
          }
        }
      } catch (error) {
        log.error({ err: error }, 'Scheduled licence check failed');
      } finally {
        if (timer) schedule(next, nextMaxAge);
      }
    }, delay);
    timer.unref?.();
  };
  schedule(firstCheckMs, CHECK_MIN_AGE_MS);
  return true;
}

export function stopLicenceCheckScheduler() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

export function isLicenceCheckSchedulerRunning() {
  return Boolean(timer);
}
