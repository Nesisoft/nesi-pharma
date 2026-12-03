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
 * - valid: the licence row gets the signed licence for this PC (1.4.0:
 *   services/licenceToken.js; what the pharmacy may use comes only from it,
 *   and its 60-day lease starts again) and the plan as the server has it now (plan code,
 *   expiry, and - when the answer has the whole plan, limits included - its
 *   features and limits). The pharmacy's feature_config is brought up to date
 *   with mergePlanFeatures(): features outside the plan are switched off,
 *   the pharmacy's own switches for features in the plan stay. Admins are
 *   told once which features were switched off (the licence notice).
 * - revoked / suspended / expired / the pharmacy suspended or deactivated:
 *   a strike (licence enforcement, from 1.3.0). Strikes are dated by the
 *   licence server's clock. Once there have been at least MIN_STRIKES of
 *   them at least STRIKE_SPAN_MS apart, with no valid answer since, and
 *   GRACE_MS have passed since the first, the PC goes over to the free plan
 *   (a downgrade): at the first look after the app starts, or after
 *   DOWNGRADE_HOUR in the evening, never in the middle of the day. Backups
 *   keep working. The licence row stays active, so checks go on, and the
 *   first valid answer puts everything back (restore).
 * - key not found (404/400), the pharmacy's account pending, this PC's
 *   activation not found, freed or belonging to another PC: recorded as a
 *   warning only (a licence without a good signed copy is on the free plan
 *   anyway: services/entitlement.js).
 * - anything else (no network, timeout, 429, 5xx, an unexpected answer):
 *   nothing changes except when it was last tried. The licence keeps working;
 *   Settings shows when it was last verified. A licence past its expiry
 *   whose PC gets no answer at all for long enough is downgraded too
 *   (offline expiry: see enforcementState).
 *
 * Requests go through Electron when the backend runs under the desktop app,
 * so Windows' proxy settings apply (services/licenceTransport.js). The check
 * also refreshes the free plan (services/freePlan.js) once a day (and on
 * Check now), and on a PC without a licence applies it to feature_config
 * (applyFreePlanIfUnlicensed), whoever signed in.
 *
 * The network request runs outside any transaction; the writes then happen
 * in one transaction that re-reads the licence row and writes nothing if an
 * activation or deactivation replaced it meanwhile.
 */
import db from '../config/database.js';
import { createLogger } from '../utils/logger.js';
import { generateId, now as nowIso } from '../utils/helpers.js';
import { isInMaintenance } from '../middleware/maintenance.js';
import { getCurrentJob } from './backups.js';
import { licenceRequest } from './licenceTransport.js';
import { getDeviceId } from './deviceId.js';
import { TOKEN_VERSION, checkLicenceToken } from './licenceToken.js';
import { isFreePlanStale, readFreePlan, saveFreePlan, signedFreePlanFrom } from './freePlan.js';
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

// The licence server's definitive answers (admin platform:
// server/src/utils/licenseErrors.ts): its machine codes, and the texts older
// servers sent without codes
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
  PHARMACY_SUSPENDED: 'pharmacy_suspended',
  PHARMACY_DEACTIVATED: 'pharmacy_deactivated',
  PHARMACY_PENDING: 'pharmacy_pending',
  PHARMACY_INACTIVE: 'pharmacy_inactive',
  PHARMACY_NOT_ACTIVE: 'pharmacy_inactive',
  ACTIVATION_NOT_FOUND: 'activation_inactive',
  ACTIVATION_INACTIVE: 'activation_inactive',
  ACTIVATION_OTHER_DEVICE: 'activation_other_device',
};
export const SERVER_ANSWERS = [
  'valid', 'revoked', 'suspended', 'expired', 'pharmacy_suspended', 'pharmacy_deactivated',
  'pharmacy_pending', 'pharmacy_inactive', 'activation_inactive', 'activation_other_device', 'not_found',
];

// Licence enforcement (owner's decisions, 1.3.0). Answers that count as
// strikes; every other answer is a warning only (not_found: a mixed-up key
// or server must never downgrade every pharmacy; pharmacy_pending: new
// pharmacies start pending; activation_inactive: device binding comes later)
export const ENFORCEABLE = ['revoked', 'suspended', 'expired', 'pharmacy_suspended', 'pharmacy_deactivated'];
const DAY_MS = 24 * 60 * 60 * 1000;
export const ENFORCEMENT_POLICY = Object.freeze({
  // Days of grace from the first strike, shown to admins as a countdown
  GRACE_MS: 14 * DAY_MS,
  // At least this many strikes, the first and the last this far apart
  MIN_STRIKES: 2,
  STRIKE_SPAN_MS: DAY_MS,
  // A due downgrade waits for the first look after a start, or this hour
  DOWNGRADE_HOUR: 22,
  // Offline expiry: this long past the expiry (and past the update that
  // brought enforcement), after at least OFFLINE_MIN_ATTEMPTS checks in a row
  // over OFFLINE_MIN_SPAN_MS got no answer at all
  OFFLINE_GRACE_MS: 30 * DAY_MS,
  OFFLINE_MIN_ATTEMPTS: 3,
  OFFLINE_MIN_SPAN_MS: 7 * DAY_MS,
});
// database_info keys: when enforcement started on this database (migration
// 031), and the latest time the licence server's answers gave
export const ENFORCEMENT_SINCE_KEY = 'licence_enforcement_since';
export const SERVER_TIME_KEY = 'licence_server_time';

const settings = {
  apiUrl: () => process.env.LICENSE_API_URL || '',
  // null: relayed through Electron when the desktop app runs the backend,
  // else the global fetch (services/licenceTransport.js). Tests set a fake.
  fetchImpl: null,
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
      return {
        kind: 'valid',
        license: isObject(json.data.license) ? json.data.license : {},
        // The signed licence for this PC (servers before 1.4.0 send none)
        token: typeof json.data.token === 'string' ? json.data.token : null,
      };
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
async function addNotice(conn, organizationId, { features, planCode, source, at, reason = null }) {
  const existing = await readSetting(conn, organizationId, NOTICE_KEY);
  // A downgrade or a restore starts a new notice; plan changes add up
  const sameKind = existing && existing.source === source;
  const earlier = sameKind && Array.isArray(existing?.features) ? existing.features : [];
  await writeSetting(conn, organizationId, NOTICE_KEY, {
    id: generateId(),
    features: [...new Set([...earlier, ...features])],
    planCode: planCode || existing?.planCode || null,
    source,
    reason,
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

async function readInfo(conn, key) {
  if (!(await conn.schema.hasTable('database_info'))) return null;
  const row = await conn('database_info').where('key', key).first('value');
  return row ? row.value : null;
}

async function writeInfo(conn, key, value) {
  await conn('database_info').insert({ key, value, updated_at: nowIso() }).onConflict('key').merge();
}

/**
 * The latest time the licence server's answers gave (database_info), or null.
 * The PC clock can't move it: it only goes forward with real answers.
 */
async function readServerTime(conn = db) {
  return validDate(await readInfo(conn, SERVER_TIME_KEY));
}

async function noteServerTime(conn, serverTime) {
  if (!serverTime) return;
  const known = await readServerTime(conn);
  if (!known || serverTime > known) await writeInfo(conn, SERVER_TIME_KEY, serverTime);
}

function askLicenceServer({ apiUrl, licenseKey, deviceId, activationId }) {
  const url = `${apiUrl.replace(/\/+$/, '')}/api/public/license/verify`;
  // tokenVersion: answer a signed licence for this PC (and refuse another PC)
  const json = { licenseKey, tokenVersion: TOKEN_VERSION };
  if (deviceId) json.deviceId = deviceId;
  if (activationId) json.activationId = activationId;
  return licenceRequest(url, { method: 'POST', json, timeoutMs: settings.requestTimeoutMs }, { fetchImpl: settings.fetchImpl });
}

// The free plan from the licence server, at most once a day unless forced
// (Check now); any failure keeps the cached or built-in one
async function refreshFreePlan(apiUrl, organizationId, { force = false } = {}) {
  try {
    if (!organizationId) return;
    if (!force && !(await isFreePlanStale(db, organizationId, settings.clock()))) return;
    const url = `${apiUrl.replace(/\/+$/, '')}/api/public/license/plans`;
    const answer = await licenceRequest(url, { timeoutMs: settings.requestTimeoutMs }, { fetchImpl: settings.fetchImpl });
    if (answer.status !== 200 || answer.body?.success !== true) return;
    // Only the plan the server signed (an older server sends none: the built-in one stays)
    const plan = signedFreePlanFrom(answer.body.data, { fetchedAt: settings.clock().toISOString() });
    if (plan) await saveFreePlan(db, organizationId, plan, nowIso());
  } catch (error) {
    log.warn({ err: error }, 'Could not refresh the free plan');
  }
}

// A licence in these states keeps the free plan away (as routes/licenses.js)
const LIVE_STATUSES = ['active', 'suspended'];

/**
 * A PC without a licence follows the free plan (the licence server's, kept
 * by refreshFreePlan, else the built-in one): every check applies it to
 * feature_config with the plan rule (applyPlanToFeatureConfig: features
 * outside it off, features new in it on, the pharmacy's own switches for the
 * rest kept). The check runs whoever signs in, so a PC where only cashiers
 * sign in follows it too. Never touches a licensed PC (checked in the same
 * transaction). Resolves to { applied, changed, switchedOff }.
 */
export async function applyFreePlanIfUnlicensed(organizationId, at = nowIso()) {
  const none = { applied: false, changed: false, switchedOff: [] };
  if (!organizationId) return none;
  return db.transaction(async (trx) => {
    const licensed = await trx('licenses').where('organization_id', organizationId).whereIn('status', LIVE_STATUSES).first('id');
    if (licensed) return none;
    const free = await readFreePlan(trx, organizationId);
    const applied = await applyPlanToFeatureConfig(trx, {
      organizationId,
      plan: free.features,
      source: 'free',
      planCode: String(free.code).toLowerCase(),
      at,
    });
    return { applied: true, changed: applied.changed, switchedOff: applied.switchedOff };
  });
}

const later = (a, b) => (!a ? b : !b ? a : a > b ? a : b);
const plus = (iso, ms) => (iso ? new Date(new Date(iso).getTime() + ms).toISOString() : null);

/**
 * Where the licence stands with enforcement (pure). row: the licence row;
 * serverNow: the latest licence server time known (ISO, or null); localNow:
 * the PC clock (Date); since: when enforcement started on this database
 * (ISO, or null). Returns { state, kind, since, downgradeOn }:
 * - 'ok': nothing to say;
 * - 'warning': refused (kind) since `since`, downgraded from `downgradeOn`
 *   unless a valid answer comes (or, kind 'expired_offline', the licence
 *   expired and the PC hasn't reached the server);
 * - 'due': the downgrade can happen now (it waits for the evening or the
 *   next start: enforceIfDue);
 * - 'downgraded': on the free plan since `since` (kind: why).
 */
export function enforcementState(row, { serverNow = null, localNow = new Date(), since = null, policy = ENFORCEMENT_POLICY } = {}) {
  if (!row) return { state: 'ok', kind: null, since: null, downgradeOn: null };
  if (row.enforced_at) {
    return { state: 'downgraded', kind: row.enforcement_reason || null, since: row.enforced_at, downgradeOn: null };
  }

  const count = Number(row.rejection_count) || 0;
  if (count > 0 && row.rejected_since) {
    const downgradeOn = plus(row.rejected_since, policy.GRACE_MS);
    const span = new Date(row.last_rejected_at || row.rejected_since).getTime() - new Date(row.rejected_since).getTime();
    // Server time decides (a PC clock moved forward can't bring it closer)
    const now = serverNow || row.last_rejected_at;
    const due = count >= policy.MIN_STRIKES && span >= policy.STRIKE_SPAN_MS && now && now >= downgradeOn;
    return { state: due ? 'due' : 'warning', kind: row.rejection_kind || 'revoked', since: row.rejected_since, downgradeOn };
  }

  // Offline expiry: past the expiry, no valid answer since, and no answer
  // at all for a while
  const expiresAt = validDate(row.expires_at);
  const verifiedSinceExpiry = row.last_verified_at && validDate(row.last_verified_at) >= expiresAt;
  if (expiresAt && !verifiedSinceExpiry && (Number(row.unreachable_count) || 0) > 0) {
    const trustedNow = later(later(localNow.toISOString(), serverNow), validDate(row.last_checked_at));
    if (trustedNow >= expiresAt) {
      const downgradeOn = plus(later(expiresAt, since), policy.OFFLINE_GRACE_MS);
      const attempts = Number(row.unreachable_count) || 0;
      const quietFor = row.unreachable_since ? localNow.getTime() - new Date(row.unreachable_since).getTime() : 0;
      const due = trustedNow >= downgradeOn && attempts >= policy.OFFLINE_MIN_ATTEMPTS && quietFor >= policy.OFFLINE_MIN_SPAN_MS;
      return { state: due ? 'due' : 'warning', kind: 'expired_offline', since: expiresAt, downgradeOn };
    }
  }
  return { state: 'ok', kind: null, since: null, downgradeOn: null };
}

const parseFeatures = (value) => {
  const parsed = parseJson(value);
  return parsed && Object.keys(parsed).length ? parsed : null;
};

/**
 * Put the PC on the free plan (one transaction): its feature switches are
 * kept to restore later; features outside the free plan go off, except
 * backups (the pharmacy's own data stays safe); admins are told.
 */
async function downgrade(row, reason, at) {
  const stamp = at.toISOString();
  return db.transaction(async (trx) => {
    const current = await trx('licenses').where('id', row.id).first();
    if (!current || current.status !== 'active' || current.license_key !== row.license_key || current.enforced_at) {
      return { outcome: 'superseded' };
    }
    const organizationId = current.organization_id;
    const freePlan = await readFreePlan(trx, organizationId);
    const saved = (await readSetting(trx, organizationId, FEATURE_CONFIG_KEY)) || {};
    const licencePlan = parseFeatures(current.features) || saved;
    const next = mergePlanFeatures(saved, licencePlan, freePlan.features);
    // Backups keep running: losing the pharmacy's data is worse for everyone
    if (saved.backupRestore === true) next.backupRestore = true;
    const switchedOff = featuresSwitchedOff(saved, next);

    await writeSetting(trx, organizationId, FEATURE_CONFIG_KEY, next, stamp);
    await writeSetting(trx, organizationId, PLAN_RECORD_KEY, {
      source: 'enforced',
      licenceId: current.id,
      planCode: String(freePlan.code).toLowerCase(),
      features: freePlan.features,
      appliedAt: stamp,
    }, stamp);
    await addNotice(trx, organizationId, { features: switchedOff, planCode: String(freePlan.code).toLowerCase(), source: 'enforced', reason, at: stamp });
    await trx('licenses').where('id', current.id).update({
      enforced_at: stamp,
      enforcement_reason: reason,
      features_before_enforcement: JSON.stringify(saved),
      updated_at: stamp,
    });
    return { outcome: 'downgraded', reason, switchedOff, changed: switchedOff.length > 0 };
  });
}

/**
 * Apply a downgrade that is due (enforcementState), if now is a good time:
 * the first look after the app starts (atStart), or after DOWNGRADE_HOUR.
 * The scheduler calls it on every look; it never asks the licence server.
 */
export async function enforceIfDue({ atStart = false } = {}) {
  const row = await findActiveLicence(db);
  if (!row || row.enforced_at) return { outcome: 'none' };
  const localNow = settings.clock();
  const state = enforcementState(row, {
    serverNow: await readServerTime(),
    localNow,
    since: validDate(await readInfo(db, ENFORCEMENT_SINCE_KEY)),
  });
  if (state.state !== 'due') return { outcome: 'none', state };
  if (!atStart && localNow.getHours() < ENFORCEMENT_POLICY.DOWNGRADE_HOUR) return { outcome: 'waiting', state };
  const result = await downgrade(row, state.kind, localNow);
  if (result.outcome === 'downgraded') {
    log.warn({ licenceId: row.id, reason: state.kind, switchedOff: result.switchedOff }, 'Licence enforced: the PC is on the free plan');
  }
  return result;
}

/**
 * Write what an answer means (one transaction). Writes nothing if the
 * licence row was replaced or deactivated while the server was asked.
 * at: the PC clock; serverTime: the server's Date header (ISO, or null).
 */
async function applyVerdict(row, verdict, at, serverTime = null) {
  const stamp = at.toISOString();
  return db.transaction(async (trx) => {
    const current = await trx('licenses').where('id', row.id).first();
    if (!current || current.status !== 'active' || current.license_key !== row.license_key) {
      return { outcome: 'superseded' };
    }

    const update = { last_checked_at: stamp, updated_at: stamp };
    if (verdict.kind === 'unreachable') {
      update.check_error = shorten(verdict.reason);
      update.unreachable_since = current.unreachable_since || stamp;
      update.unreachable_count = (Number(current.unreachable_count) || 0) + 1;
      await trx('licenses').where('id', row.id).update(update);
      return { outcome: 'unreachable', reason: verdict.reason };
    }

    // An answer came: the server is reachable
    await noteServerTime(trx, serverTime);
    update.check_status = verdict.kind;
    update.check_error = null;
    update.unreachable_since = null;
    update.unreachable_count = 0;
    if (verdict.kind !== 'valid') {
      if (ENFORCEABLE.includes(verdict.kind)) {
        // A strike, dated by the server
        const when = serverTime || stamp;
        update.rejected_since = current.rejected_since || when;
        update.last_rejected_at = when;
        update.rejection_count = (Number(current.rejection_count) || 0) + 1;
        update.rejection_kind = verdict.kind;
      }
      // The licence and its features stay until a downgrade is due
      await trx('licenses').where('id', row.id).update(update);
      return { outcome: verdict.kind, message: verdict.message, strike: ENFORCEABLE.includes(verdict.kind) };
    }

    update.last_verified_at = stamp;
    // The signed licence: kept when it is good for this licence on this PC
    // (a new lease). The plan it signed is the one applied.
    const signed = verdict.token
      ? checkLicenceToken(verdict.token, { licenseKey: current.license_key, deviceId: getDeviceId(), now: at })
      : null;
    if (signed?.valid) {
      update.licence_token = verdict.token;
    } else if (verdict.token) {
      log.warn({ reason: signed?.reason }, 'The licence server sent a signed licence this PC cannot use');
    }
    // A valid answer ends any strikes
    update.rejected_since = null;
    update.last_rejected_at = null;
    update.rejection_count = 0;
    update.rejection_kind = null;
    const license = signed?.valid
      ? { ...verdict.license, features: signed.claims.features }
      : verdict.license || {};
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
    let restored = [];
    if (planKnown) {
      update.features = JSON.stringify(toAppFeatures(license.features));
      update.limits = JSON.stringify(planLimits(license.features));
    }

    if (current.enforced_at) {
      // Restore: the pharmacy's switches from before the downgrade, with the
      // plan as it is now (features new in it switched on)
      const organizationId = current.organization_id;
      const downgraded = (await readSetting(trx, organizationId, FEATURE_CONFIG_KEY)) || {};
      const before = parseJson(current.features_before_enforcement) || downgraded;
      const planAtDowngrade = parseFeatures(current.features) || before;
      const plan = planKnown ? toAppFeatures(license.features) : planAtDowngrade;
      const next = mergePlanFeatures(before, planAtDowngrade, plan);
      restored = featuresSwitchedOff(next, downgraded);
      await writeSetting(trx, organizationId, FEATURE_CONFIG_KEY, next, stamp);
      await writeSetting(trx, organizationId, PLAN_RECORD_KEY, {
        source: 'licence', licenceId: current.id, planCode, features: plan, appliedAt: stamp,
      }, stamp);
      await addNotice(trx, organizationId, { features: restored, planCode, source: 'restored', at: stamp });
      update.enforced_at = null;
      update.enforcement_reason = null;
      update.features_before_enforcement = null;
      changed = true;
    } else if (planKnown) {
      const applied = await applyPlanToFeatureConfig(trx, {
        organizationId: current.organization_id,
        plan: toAppFeatures(license.features),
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
    return { outcome: 'valid', planKnown, changed, switchedOff, restored, wasEnforced: Boolean(current.enforced_at) };
  });
}

async function runCheck({ id, force, maxAgeMs }) {
  const base = { id, ran: false, changed: false, switchedOff: [] };
  const apiUrl = settings.apiUrl();
  if (!apiUrl) return { ...base, outcome: 'disabled' };

  const row = await findActiveLicence(db);
  if (!row) {
    // No licence: the free plan, as the licence server has it now
    const organization = await db('organizations').first('id');
    await refreshFreePlan(apiUrl, organization?.id, { force });
    if (settings.isBusy()) return { ...base, outcome: 'busy' };
    const free = await applyFreePlanIfUnlicensed(organization?.id);
    if (free.changed) log.info({ switchedOff: free.switchedOff }, 'Free plan applied');
    return { ...base, outcome: 'unlicensed', changed: free.changed, switchedOff: free.switchedOff };
  }
  if (!force && !isCheckDue(row.last_checked_at, settings.clock(), maxAgeMs)) {
    return { ...base, outcome: 'throttled', licenceId: row.id };
  }

  const answer = await askLicenceServer({
    apiUrl,
    licenseKey: row.license_key,
    deviceId: getDeviceId(),
    activationId: row.activation_id || null,
  });
  const verdict = classifyVerifyAnswer(answer);
  if (settings.isBusy()) {
    // A restore started meanwhile: try again later
    return { ...base, outcome: 'busy', licenceId: row.id };
  }
  // The server's clock, from its own JSON answers only (not a proxy's page)
  const serverTime = answer.body && answer.date ? answer.date : null;
  const applied = await applyVerdict(row, verdict, settings.clock(), serverTime);
  if (verdict.kind !== 'unreachable') await refreshFreePlan(apiUrl, row.organization_id);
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
    enforcement: await getEnforcement(conn, row),
  };
}

/**
 * The enforcement state of a licence row, for the routes and the app:
 * { state, kind, since, downgradeOn } (enforcementState)
 */
export async function getEnforcement(conn, row) {
  return enforcementState(row, {
    serverNow: await readServerTime(conn),
    localNow: settings.clock(),
    since: validDate(await readInfo(conn, ENFORCEMENT_SINCE_KEY)),
  });
}

// ---------------------------------------------------------------------------
// Timer

let timer = null;
let looking = false;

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
  let atStart = true;
  const schedule = (delay, maxAgeMs) => {
    timer = setTimeout(async () => {
      looking = true;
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
          } else {
            // A downgrade that is due: at the first look after the app
            // starts, otherwise after DOWNGRADE_HOUR (never mid-shift)
            await enforceIfDue({ atStart });
            atStart = false;
          }
        }
      } catch (error) {
        log.error({ err: error }, 'Scheduled licence check failed');
      } finally {
        looking = false;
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

/**
 * A look of the timer is running (its check and the enforcement after it):
 * for tests, which wait for it to end before changing the licence row
 */
export function isLicenceCheckLookRunning() {
  return looking;
}
