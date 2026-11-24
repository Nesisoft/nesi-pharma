import express from 'express';
import db from '../config/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import {
  ApiError,
  generateId,
  handleRouteError,
  now,
  successResponse,
  errorResponse,
} from '../utils/helpers.js';
import { isCompletePlan, planLimits, toAppFeatures } from '../constants/features.js';
import { checkLicenceToken } from '../services/licenceToken.js';
import { maskLicenseKey } from '../utils/licenceKey.js';
import {
  FEATURE_CONFIG_KEY,
  NOTICE_KEY,
  PLAN_RECORD_KEY,
  applyPlanToFeatureConfig,
  deleteSetting,
  getCheckState,
  getEnforcement,
  getLicenceCheckSummary,
  getRouteWaitMs,
  readSetting,
  startLicenceCheck,
  writeSetting,
} from '../services/licenceCheck.js';
import { entitlement, effectiveFeatures } from '../services/entitlement.js';
import { getDeviceId } from '../services/deviceId.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('licenses');

// What licence enforcement keeps on a licence row: carried over when the
// same key is stored again (a re-activation must not reset a downgrade)
const ENFORCEMENT_COLUMNS = [
  'rejected_since', 'last_rejected_at', 'rejection_count', 'rejection_kind',
  'unreachable_since', 'unreachable_count', 'enforced_at', 'enforcement_reason', 'features_before_enforcement',
];

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// Activating, deactivating and forcing a licence check are for admins only
// (the permission catalogue has no licence permission)
const requireAdmin = requireRole('admin');
const isAdmin = (req) => req.user?.role === 'admin';

// Licences that still count: a new activation or a deactivation retires them
const LIVE_STATUSES = ['active', 'suspended'];

// Why /licenses/store refused a licence (checkLicenceToken's reasons)
const NOT_SIGNED_TEXTS = {
  missing: 'The licence server did not send a signed licence for this PC. Try activating again later.',
  other_device: 'The signed licence is for another PC. Activate the licence on this PC.',
  lease_ended: 'The signed licence has run out. Activate the licence again.',
  invalid: 'The signed licence from the licence server could not be checked. Try activating again.',
};

function parseJsonField(value) {
  if (!value || typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

// The full key and activation id only for admins (deactivation needs them)
function forViewer(req, license) {
  const { licence_token: _signed, ...row } = license;
  const result = { ...row, features: parseJsonField(row.features), limits: parseJsonField(row.limits) };
  if (!isAdmin(req)) {
    result.license_key = maskLicenseKey(result.license_key);
    result.activation_id = null;
  }
  return result;
}

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function featuresFromBody(value) {
  if (isObject(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return isObject(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

// GET /api/v1/licenses/current
router.get('/current', async (req, res, next) => {
  try {
    const license = await db('licenses')
      .where('organization_id', req.organizationId)
      .where('status', 'active')
      .orderBy('activated_at', 'desc')
      .first();

    if (!license) {
      return res.json(successResponse(null));
    }

    res.json(successResponse({
      ...forViewer(req, license),
      // Licence enforcement: { state: ok | warning | due | downgraded, kind, since, downgradeOn }
      enforcement: await getEnforcement(db, license),
      // What Settings > Features may switch on (null: not known)
      entitlement: await entitlement(db, req.organizationId),
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/licenses/features
// The pharmacy's feature switches (system_settings.feature_config) within
// what its licence lets it use (services/entitlement.js), for every
// signed-in role: the till needs the real flags too
router.get('/features', async (req, res, next) => {
  try {
    const row = await db('system_settings')
      .where('organization_id', req.organizationId)
      .where('setting_key', FEATURE_CONFIG_KEY)
      .first();
    let features = null;
    if (row?.setting_value) {
      try {
        const parsed = typeof row.setting_value === 'string' ? JSON.parse(row.setting_value) : row.setting_value;
        features = isObject(parsed) ? parsed : null;
      } catch {
        features = null;
      }
    }
    res.json(successResponse({
      features: await effectiveFeatures(db, req.organizationId, features),
      updatedAt: row?.updated_at || null,
    }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/licenses/store
// Stores a licence that was just activated on the licence server, and gives
// the pharmacy its plan's features, in one transaction. Body: license_key and
// licence_token, the licence the server signed for this PC (activation's
// answer; services/licenceToken.js), and optionally activated_at, valid_from
// and duration. The plan, tier, expiry and activation come from the signed
// licence only: anything else in the body is not used.
router.post('/store', requireAdmin, async (req, res, next) => {
  try {
    const { license_key, licence_token, activated_at, valid_from, duration } = req.body;

    if (!license_key || typeof license_key !== 'string') {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'License key is required'));
    }
    const signed = checkLicenceToken(licence_token, { licenseKey: license_key, deviceId: getDeviceId() });
    if (!signed.valid) {
      return res.status(400).json(errorResponse('LICENCE_NOT_SIGNED', NOT_SIGNED_TEXTS[signed.reason] || NOT_SIGNED_TEXTS.invalid));
    }
    const { claims } = signed;

    // The plan is applied only when it is whole: its features and all three
    // limits (the licence server signs only whole plans)
    const planComplete = isCompletePlan(claims.features);
    const planFeatures = planComplete ? toAppFeatures(claims.features) : null;
    const limits = planComplete ? planLimits(claims.features) : null;
    const planCode = typeof claims.plan === 'string' && claims.plan ? claims.plan.slice(0, 100).toLowerCase() : null;

    const at = now();
    const license = {
      id: generateId(),
      organization_id: req.organizationId,
      license_key,
      tier: typeof claims.tier === 'string' && claims.tier ? claims.tier.toLowerCase() : 'basic',
      // The real plan (custom plans have a legacy tier of 'basic')
      plan_code: planCode,
      status: 'active',
      activation_id: claims.aid || null,
      duration: duration || null,
      valid_from: valid_from || at,
      activated_at: activated_at || at,
      expires_at: claims.exp || null,
      features: planComplete ? JSON.stringify(planFeatures) : '{}',
      limits: planComplete ? JSON.stringify(limits) : '{}',
      licence_token,
      created_at: at,
      updated_at: at
    };

    const carried = await db.transaction(async (trx) => {
      // The same key stored again (a re-activation) keeps its strikes and
      // any downgrade: only a valid answer from the licence server ends them
      const sameKey = await trx('licenses')
        .where('organization_id', req.organizationId)
        .whereIn('status', LIVE_STATUSES)
        .where('license_key', license_key)
        .orderBy('activated_at', 'desc')
        .first();
      if (sameKey) {
        for (const column of ENFORCEMENT_COLUMNS) {
          if (sameKey[column] !== undefined && sameKey[column] !== null) license[column] = sameKey[column];
        }
      }

      // Retire the licence this one replaces
      await trx('licenses')
        .where('organization_id', req.organizationId)
        .whereIn('status', LIVE_STATUSES)
        .update({ status: 'replaced', deactivated_at: at, updated_at: at });

      await trx('licenses').insert(license);

      // The licence row is the record of the key; earlier versions also
      // copied it here, where every role could read it
      await trx('organizations')
        .where('id', req.organizationId)
        .update({ subscription_tier: license.tier, license_key: null, updated_at: at });

      if (planComplete && !license.enforced_at) {
        // A new licence starts from its plan as it is
        const plan = planFeatures;
        await writeSetting(trx, req.organizationId, FEATURE_CONFIG_KEY, plan, at);
        await writeSetting(trx, req.organizationId, PLAN_RECORD_KEY, {
          source: 'licence',
          licenceId: license.id,
          planCode: license.plan_code || license.tier,
          features: plan,
          appliedAt: at,
        }, at);
      }
      return Boolean(sameKey && (license.enforced_at || license.rejected_since));
    });

    // A licence carrying enforcement: ask the server now (a valid answer
    // puts everything back)
    if (carried) {
      startLicenceCheck({ force: true }).promise.catch((error) => log.warn({ err: error }, 'Licence check after storing failed'));
    }

    res.status(201).json(successResponse(forViewer(req, license)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/licenses/clear
// Clears the licence from this PC (after the licence server deactivated it)
// and puts the pharmacy on the free plan (free_features: the free plan's
// features; without them the features stay as they are)
router.post('/clear', requireAdmin, async (req, res, next) => {
  try {
    const freeFeatures = featuresFromBody(req.body?.free_features);
    const freePlanCode = typeof req.body?.free_plan_code === 'string' ? req.body.free_plan_code.slice(0, 100).toLowerCase() : 'basic';
    const at = now();

    const result = await db.transaction(async (trx) => {
      const deactivated = await trx('licenses')
        .where('organization_id', req.organizationId)
        .whereIn('status', LIVE_STATUSES)
        .update({ status: 'deactivated', deactivated_at: at, updated_at: at });

      if (!deactivated) {
        return { deactivated: 0, features: null };
      }

      await trx('organizations')
        .where('id', req.organizationId)
        .update({ subscription_tier: 'basic', license_key: null, updated_at: at });

      if (!freeFeatures) {
        await deleteSetting(trx, req.organizationId, PLAN_RECORD_KEY);
        return { deactivated, features: null };
      }
      // Back to the free plan as it is (as activation starts from its plan)
      const plan = toAppFeatures(freeFeatures);
      await writeSetting(trx, req.organizationId, FEATURE_CONFIG_KEY, plan, at);
      await writeSetting(trx, req.organizationId, PLAN_RECORD_KEY, {
        source: 'free',
        licenceId: null,
        planCode: freePlanCode,
        features: plan,
        appliedAt: at,
      }, at);
      return { deactivated, features: plan };
    });

    if (!result.deactivated) {
      return res.json(successResponse({ message: 'No active license found', features: null }));
    }
    res.json(successResponse({ message: 'License deactivated successfully', features: result.features }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/licenses/free-plan
// A PC without a licence follows the admin platform's free plan (BASIC):
// features the plan doesn't include are switched off, features new in the
// plan are switched on, the pharmacy's own switches for the rest stay.
// Body: { features, limits: { users, branches, products }, plan_code,
// previous } - the plan as the licence server sent it (features: this app's
// keys; all three limits, so a partial answer is never applied) and, for the
// first time, the free plan this PC applied before (kept in the renderer by
// earlier versions). Same permission as saving settings.
router.post('/free-plan', requirePermission('settings.edit_general'), async (req, res, next) => {
  try {
    const features = featuresFromBody(req.body?.features);
    const limits = req.body?.limits;
    const complete =
      features &&
      isCompletePlan({
        maxUsers: limits?.users,
        maxBranches: limits?.branches,
        maxProducts: limits?.products,
      });
    if (!complete) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'The free plan must have its features and its user, branch and product limits');
    }
    const planCode = typeof req.body?.plan_code === 'string' ? req.body.plan_code.slice(0, 100).toLowerCase() : 'basic';
    const previous = featuresFromBody(req.body?.previous);
    const at = now();

    const result = await db.transaction(async (trx) => {
      // Never touch a licensed PC (an activation may have just finished)
      const licensed = await trx('licenses')
        .where('organization_id', req.organizationId)
        .whereIn('status', LIVE_STATUSES)
        .first();
      if (licensed) {
        return { applied: false, changed: false, switchedOff: [] };
      }
      const applied = await applyPlanToFeatureConfig(trx, {
        organizationId: req.organizationId,
        plan: toAppFeatures(features),
        source: 'free',
        planCode,
        fallbackPrevious: previous ? toAppFeatures(previous) : null,
        at,
      });
      return { applied: true, ...applied };
    });

    res.json(successResponse(result));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/licenses/check
// Ask the licence server about this PC's licence now (any signed-in user;
// it runs at most once an hour unless an admin forces it with
// { force: true }). Nothing else in the body is used. Answers within a few
// seconds: { checking: true, runId } means it is still waiting for the
// server - ask GET /licenses/check until checking is false.
router.post('/check', async (req, res, next) => {
  try {
    const force = req.body?.force === true && isAdmin(req);
    const { runId, promise } = startLicenceCheck({ force });
    let waitTimer;
    const waited = new Promise((resolve) => {
      waitTimer = setTimeout(() => resolve(null), getRouteWaitMs());
      waitTimer.unref?.();
    });
    const result = await Promise.race([promise, waited]);
    clearTimeout(waitTimer);
    res.json(successResponse({
      checking: !result,
      runId,
      result: result || null,
      licence: await getLicenceCheckSummary(db, req.organizationId),
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/licenses/check
// The state of the licence check: { checking, runId, result, licence }
router.get('/check', async (req, res, next) => {
  try {
    const state = getCheckState();
    res.json(successResponse({ ...state, licence: await getLicenceCheckSummary(db, req.organizationId) }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/licenses/device
// This PC's device id (services/deviceId.js), sent with an activation so
// the licence server knows this PC by the id its checks send. Admins only,
// like activation itself.
router.get('/device', requireAdmin, async (req, res, next) => {
  try {
    res.json(successResponse({ deviceId: getDeviceId() }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/licenses/notice
// Features switched off because the plan doesn't include them, until an
// admin dismisses the notice (null when there is nothing to tell)
router.get('/notice', requireAdmin, async (req, res, next) => {
  try {
    const notice = await readSetting(db, req.organizationId, NOTICE_KEY);
    res.json(successResponse(Array.isArray(notice?.features) && notice.features.length ? notice : null));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/licenses/notice/dismiss { id }
router.post('/notice/dismiss', requireAdmin, async (req, res, next) => {
  try {
    const id = req.body?.id;
    await db.transaction(async (trx) => {
      const notice = await readSetting(trx, req.organizationId, NOTICE_KEY);
      // A newer notice (more features switched off since) stays
      if (notice && (!id || notice.id === id)) {
        await deleteSetting(trx, req.organizationId, NOTICE_KEY);
      }
    });
    res.json(successResponse({ dismissed: true }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/licenses/limits
// Returns current usage counts for license limit checking
router.get('/limits', async (req, res, next) => {
  try {
    // Count users for this organization
    const usersCount = await db('users')
      .where('organization_id', req.organizationId)
      .where('is_deleted', false)
      .count('id as count')
      .first();

    // Count branches for this organization
    const branchesCount = await db('branches')
      .where('organization_id', req.organizationId)
      .where('is_deleted', false)
      .count('id as count')
      .first();

    // Count products for this organization
    const productsCount = await db('products')
      .where('organization_id', req.organizationId)
      .where('is_deleted', false)
      .count('id as count')
      .first();

    res.json(successResponse({
      users: parseInt(usersCount?.count || 0),
      branches: parseInt(branchesCount?.count || 0),
      products: parseInt(productsCount?.count || 0)
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/licenses/history
// Returns license activation history for this organization
router.get('/history', async (req, res, next) => {
  try {
    const licenses = await db('licenses')
      .where('organization_id', req.organizationId)
      .orderBy('created_at', 'desc')
      .limit(50);

    res.json(successResponse(licenses.map((license) => forViewer(req, license))));
  } catch (error) {
    next(error);
  }
});

export default router;
