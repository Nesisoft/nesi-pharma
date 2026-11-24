import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock('../../api/client', () => ({ default: api, api }));

vi.mock('../licenseApi', () => ({
  getLicensePlans: vi.fn(),
  verifyLicense: vi.fn(),
  activateLicense: vi.fn(),
  deactivateLicense: vi.fn(),
  checkServerConnection: vi.fn(),
  getLicenseTiers: vi.fn(),
}));

import * as licenseApi from '../licenseApi';
import {
  activateLicense,
  deactivateLicense,
  finishPendingActivation,
  getCurrentLicense,
  applyFreePlanIfUnlicensed,
  verifyLicenseKey,
  runLicenceCheck,
  licenceWarnings,
  switchedOffMessage,
  getLicenceNotice,
  LICENCE_CHECKED_EVENT,
} from '../license';
import * as licenseService from '../license';
import { getPlanComparison } from '../plans';
import {
  APP_FEATURE_KEYS,
  LEGACY_BUILTIN_FREE_FEATURES,
  FEATURES_CHANGED_EVENT,
  clearFeatureCache,
  getFeatureConfig,
  mergePlanFeatures,
  sameAppFeatures,
  toAppFeatures,
} from '@/config/features';
import { builtinPlan } from '@/config/builtinPlans';

// A licence token as the licence server signs one ("v1.<payload>.<signature>";
// the app only passes it on, the backend checks the signature)
const fakeToken = (claims) => `v1.${btoa(JSON.stringify({ typ: 'licence', ...claims }))}.signature`;
const readFakeToken = (token) => {
  try {
    return JSON.parse(atob(String(token).split('.')[1]));
  } catch {
    return null;
  }
};

// Every feature switched on (a paid plan that has them all)
const ALL_FEATURES = Object.fromEntries(APP_FEATURE_KEYS.map((key) => [key, true]));

const CATALOGUE = [
  { key: 'stockAdjustments', name: 'Stock Adjustments', category: 'inventory' },
  { key: 'lowStockAlerts', name: 'Low Stock Alerts', category: 'inventory' },
  { key: 'barcodeScanning', name: 'Barcode Scanning', category: 'sales' },
  { key: 'customers', name: 'Customer Management', category: 'sales' },
  { key: 'backupRestore', name: 'Backup & Restore', category: 'system' },
  { key: 'apiAccess', name: 'API Access', category: 'enterprise' },
];

// GET /api/public/license/plans, with the admin platform's BASIC plan as given
function plansResponse(basicFeatures = { stockAdjustments: true, lowStockAlerts: true }, basicLimits = { maxUsers: 1, maxBranches: 1, maxProducts: 500 }) {
  return {
    plans: [
      { code: 'BASIC', name: 'Starter', limits: basicLimits, features: basicFeatures },
      {
        code: 'GOLD_TIER',
        name: 'Gold',
        limits: { maxUsers: 10, maxBranches: 3, maxProducts: -1 },
        features: { stockAdjustments: true, customers: true, backupRestore: true },
      },
    ],
    features: CATALOGUE,
  };
}

// A fake local backend: the stored licence, the saved feature config, the
// plan record the backend keeps, and what was written. The licence routes
// behave as backend/src/routes/licenses.js does (with the shared merge rule).
let backend;

function useBackend({ license = null, savedFeatures = null, role = 'admin', canSaveSettings = true } = {}) {
  backend = { license, savedFeatures, role, canSaveSettings, planRecord: null, writes: [], check: null, storeFails: false, clearFails: false };
  api.get.mockImplementation(async (path) => {
    if (path === '/auth/me') return { success: true, data: { user: { id: 'u1', role: backend.role } } };
    if (path === '/licenses/current') return { success: true, data: backend.license };
    if (path === '/licenses/history') return { success: true, data: [] };
    if (path === '/licenses/features') return { success: true, data: { features: backend.savedFeatures } };
    if (path === '/licenses/notice') return { success: true, data: backend.notice || null };
    if (path === '/licenses/device') return { success: true, data: { deviceId: 'backend-device-id' } };
    if (path === '/licenses/check') return { success: true, data: backend.check.poll() };
    throw new Error(`Unexpected GET ${path}`);
  });
  api.post.mockImplementation(async (path, body) => {
    backend.writes.push([path, body]);
    if (path === '/licenses/store') {
      if (backend.storeFails) throw Object.assign(new Error('Network down'), { status: 500 });
      if (backend.role !== 'admin') throw Object.assign(new Error('Forbidden'), { status: 403 });
      // The plan comes from the signed licence (the real backend checks its
      // signature; this fake only reads it)
      const signed = readFakeToken(body.licence_token);
      if (!signed) throw Object.assign(new Error('The licence server did not send a signed licence for this PC.'), { status: 400 });
      const plan = signed.features;
      backend.license = {
        id: 'l-new',
        status: 'active',
        license_key: body.license_key,
        tier: String(signed.tier).toLowerCase(),
        plan_code: signed.plan ? String(signed.plan).toLowerCase() : null,
        activation_id: signed.aid,
        expires_at: signed.exp,
        features: JSON.stringify(toAppFeatures(plan)),
        limits: JSON.stringify({ users: plan.maxUsers, branches: plan.maxBranches, products: plan.maxProducts }),
      };
      backend.savedFeatures = toAppFeatures(plan);
      return { success: true, data: backend.license };
    }
    if (path === '/licenses/clear') {
      if (backend.clearFails) throw Object.assign(new Error('Database is busy'), { status: 500 });
      backend.license = null;
      backend.savedFeatures = toAppFeatures(body.free_features);
      backend.planRecord = { source: 'free', features: backend.savedFeatures };
      return { success: true, data: { message: 'License deactivated successfully' } };
    }
    if (path === '/licenses/free-plan') {
      if (!backend.canSaveSettings) throw Object.assign(new Error('Forbidden'), { status: 403 });
      if (backend.license) return { success: true, data: { applied: false, changed: false, switchedOff: [] } };
      const plan = toAppFeatures(body.features);
      const previous = backend.planRecord?.source === 'free' ? backend.planRecord.features : body.previous ? toAppFeatures(body.previous) : plan;
      const saved = backend.savedFeatures;
      const next = saved ? mergePlanFeatures(saved, previous, plan) : { ...plan };
      const changed = !saved || !sameAppFeatures(saved, next);
      if (changed) backend.savedFeatures = next;
      backend.planRecord = { source: 'free', features: plan };
      return { success: true, data: { applied: true, changed, switchedOff: [] } };
    }
    if (path === '/licenses/check') return { success: true, data: backend.check.start(body) };
    throw new Error(`Unexpected POST ${path}`);
  });
}

const freePlanWrites = () => backend.writes.filter(([path]) => path === '/licenses/free-plan');

function useWorkingLocalStorage() {
  const store = {};
  localStorage.getItem.mockImplementation((key) => (key in store ? store[key] : null));
  localStorage.setItem.mockImplementation((key, value) => {
    store[key] = String(value);
  });
  localStorage.removeItem.mockImplementation((key) => {
    delete store[key];
  });
  return store;
}

// This PC has reached the licence server once (its plans are cached)
async function reachServer(response = plansResponse()) {
  licenseApi.getLicensePlans.mockResolvedValue(response);
  await getPlanComparison();
}

// An error from licenseApi, shaped as its apiRequest throws them
const serverError = (status, message, extra = {}) =>
  Object.assign(new Error(message), { status, body: { success: false, error: message }, network: false, unexpected: false, ...extra });
const networkError = () =>
  Object.assign(new Error('Could not reach the licence server. Check the internet connection and try again.'), { network: true });

const goldRow = (extra = {}) => ({
  id: 'l1',
  tier: 'basic',
  plan_code: 'gold_tier',
  status: 'active',
  license_key: 'GOLD-AAAA-BBBB-CCCC-DDDD',
  activation_id: 'act-1',
  activated_at: '2026-11-01T08:00:00.000Z',
  features: { customers: true, backupRestore: true },
  limits: { users: 10, branches: 3, products: -1 },
  ...extra,
});

describe('License service', () => {
  let store;

  beforeEach(() => {
    store = useWorkingLocalStorage();
    clearFeatureCache();
    Object.values(licenseApi).forEach((fn) => fn.mockReset?.());
    api.get.mockReset();
    api.post.mockReset();
    useBackend();
  });

  describe('activation', () => {
    // The Gold plan as the licence server sends it: the limits come with the
    // features (-1 = unlimited)
    const GOLD_PLAN = { customers: true, backupRestore: true, apiAccess: true, maxUsers: 10, maxBranches: 3, maxProducts: -1 };
    const goldActivation = (features = GOLD_PLAN, { token = fakeToken({ tier: 'BASIC', plan: 'GOLD_TIER', features, aid: 'act-1', exp: '2027-11-10T08:00:00Z' }) } = {}) => ({
      success: true,
      activation: { id: 'act-1', activatedAt: '2026-11-10T08:00:00Z' },
      license: {
        // Custom plans have the legacy tier BASIC (lowercased by licenseApi)
        tier: 'basic',
        tierCode: 'GOLD_TIER',
        features,
        expiresAt: '2027-11-10T08:00:00Z',
      },
      // The licence signed for this PC
      token,
    });
    const goldVerification = (features = GOLD_PLAN) => ({
      valid: true,
      tier: 'basic',
      license: { tier: 'BASIC', tierCode: 'GOLD_TIER', status: 'ACTIVE', features },
    });

    it('stores the real plan of a custom plan, with the limits and features the server sends', async () => {
      await reachServer();
      licenseApi.verifyLicense.mockResolvedValue(goldVerification());
      licenseApi.activateLicense.mockResolvedValue(goldActivation());

      const result = await activateLicense('gold-aaaa-bbbb-cccc-dddd');

      // The backend gets the key and the signed licence; the plan is the signed one
      const stored = backend.writes.find(([path]) => path === '/licenses/store')[1];
      expect(stored.license_key).toBe('GOLD-AAAA-BBBB-CCCC-DDDD');
      expect(stored.licence_token).toBe(goldActivation().token);
      expect(stored.features).toBeUndefined();
      expect(stored.plan_code).toBeUndefined();
      expect(backend.license.plan_code).toBe('gold_tier');
      expect(JSON.parse(backend.license.limits)).toEqual({ users: 10, branches: 3, products: -1 });
      const features = JSON.parse(backend.license.features);
      expect(Object.keys(features).sort()).toEqual([...APP_FEATURE_KEYS].sort());
      expect(features).toMatchObject({ customers: true, backupRestore: true, auditLog: false });
      // The backend saved the plan's features with the licence; this session uses them
      expect(await getFeatureConfig()).toEqual(features);
      expect(result).toMatchObject({ planCode: 'gold_tier', tierName: 'Gold' });
      // The database is the record of the licence, not localStorage
      expect(store.pms_license_key).toBeUndefined();
    });

    it.each([
      ['features {}', {}],
      ['no limits', { customers: true, backupRestore: true }],
      ['only some limits', { customers: true, maxUsers: 10, maxBranches: 3 }],
    ])('refuses before activating when the licence server could not send the plan (%s)', async (_, features) => {
      useBackend({ savedFeatures: { customers: true, backupRestore: true } });
      licenseApi.verifyLicense.mockResolvedValue(goldVerification(features));

      await expect(activateLicense('GOLD-AAAA-BBBB-CCCC-DDDD')).rejects.toThrow(
        'The licence server could not send your plan. Try again in a few minutes.'
      );

      // No activation used up, nothing saved, the features as they were
      expect(licenseApi.activateLicense).not.toHaveBeenCalled();
      expect(backend.writes.find(([path]) => path === '/licenses/store')).toBeUndefined();
      expect(backend.savedFeatures).toEqual({ customers: true, backupRestore: true });
    });

    it('activates with the backend\'s device id, the one its signed licence is checked against', async () => {
      await reachServer();
      licenseApi.verifyLicense.mockResolvedValue(goldVerification());
      licenseApi.activateLicense.mockResolvedValue(goldActivation());
      // An id an earlier version kept in the browser is no longer used
      store.pms_device_id = 'earlier-device-id';

      await activateLicense('GOLD-AAAA-BBBB-CCCC-DDDD');
      expect(licenseApi.activateLicense.mock.calls[0][2]).toEqual({ deviceId: 'backend-device-id' });
    });

    it('does not activate when the backend can\'t say which PC this is', async () => {
      await reachServer();
      licenseApi.verifyLicense.mockResolvedValue(goldVerification());
      const get = api.get.getMockImplementation();
      api.get.mockImplementation(async (path, ...rest) => {
        if (path === '/licenses/device') throw Object.assign(new Error('Service unavailable'), { status: 503 });
        return get(path, ...rest);
      });

      await expect(activateLicense('GOLD-AAAA-BBBB-CCCC-DDDD')).rejects.toThrow(/Could not read this PC's id/);
      expect(licenseApi.activateLicense).not.toHaveBeenCalled();
    });

    it('stores nothing when the licence server sends no signed licence', async () => {
      useBackend({ savedFeatures: { stockAdjustments: true } });
      licenseApi.verifyLicense.mockResolvedValue(goldVerification());
      licenseApi.activateLicense.mockResolvedValue(goldActivation(GOLD_PLAN, { token: null }));

      await expect(activateLicense('GOLD-AAAA-BBBB-CCCC-DDDD')).rejects.toThrow(/sent no signed licence/);
      expect(backend.writes.find(([path]) => path === '/licenses/store')).toBeUndefined();
      expect(backend.savedFeatures).toEqual({ stockAdjustments: true });
      expect(store.pms_pending_licence_store).toBeUndefined();
    });

    it('refuses a user who is not an admin before contacting the licence server', async () => {
      useBackend({ role: 'pharmacist' });

      await expect(activateLicense('GOLD-AAAA-BBBB-CCCC-DDDD')).rejects.toThrow(/Only an administrator/);

      expect(licenseApi.verifyLicense).not.toHaveBeenCalled();
      expect(licenseApi.activateLicense).not.toHaveBeenCalled();
    });

    it('asks to try again, without blaming the role, when it cannot tell who is signed in', async () => {
      api.get.mockImplementation(async (path) => {
        if (path === '/auth/me') throw Object.assign(new Error('Service unavailable'), { status: 503 });
        throw new Error(`Unexpected GET ${path}`);
      });

      await expect(activateLicense('GOLD-AAAA-BBBB-CCCC-DDDD')).rejects.toThrow('Could not check who is signed in. Try again.');
      await expect(deactivateLicense()).rejects.toThrow('Could not check who is signed in. Try again.');

      expect(licenseApi.verifyLicense).not.toHaveBeenCalled();
      expect(licenseApi.activateLicense).not.toHaveBeenCalled();
      expect(licenseApi.deactivateLicense).not.toHaveBeenCalled();
    });

    it('does not carry on when this PC cannot save the licence, and saves it later without activating again', async () => {
      licenseApi.verifyLicense.mockResolvedValue(goldVerification());
      licenseApi.activateLicense.mockResolvedValue(goldActivation());
      backend.storeFails = true;

      await expect(activateLicense('GOLD-AAAA-BBBB-CCCC-DDDD')).rejects.toThrow(/could not save it/);
      expect(backend.savedFeatures).toBeNull();
      expect(backend.license).toBeNull();

      // Activate again: the licence server already activated it
      backend.storeFails = false;
      const result = await activateLicense('GOLD-AAAA-BBBB-CCCC-DDDD');

      expect(result.success).toBe(true);
      expect(licenseApi.activateLicense).toHaveBeenCalledTimes(1);
      expect(backend.license.license_key).toBe('GOLD-AAAA-BBBB-CCCC-DDDD');
      expect(backend.savedFeatures.customers).toBe(true);
      expect(store.pms_pending_licence_store).toBeUndefined();
    });

    it('saves a licence left unsaved at the next admin sign-in', async () => {
      licenseApi.verifyLicense.mockResolvedValue(goldVerification());
      licenseApi.activateLicense.mockResolvedValue(goldActivation());
      backend.storeFails = true;
      await expect(activateLicense('GOLD-AAAA-BBBB-CCCC-DDDD')).rejects.toThrow();

      backend.storeFails = false;
      expect(await finishPendingActivation()).toBe(true);
      expect(backend.license.plan_code).toBe('gold_tier');
      expect(await finishPendingActivation()).toBe(false);
    });
  });

  describe('verifyLicenseKey (Settings > License > Verify)', () => {
    it.each([
      [403, 'License has been revoked'],
      [403, 'License has been suspended'],
      [403, 'License has expired'],
      [403, 'Pharmacy account is not active'],
      [404, 'License key not found'],
      [400, 'Invalid license key checksum'],
    ])('reports the server\'s answer %i "%s" as not valid', async (status, message) => {
      licenseApi.verifyLicense.mockRejectedValue(serverError(status, message));

      const result = await verifyLicenseKey('BQ2W-ABCD-EFGH-JKLM-NPQR');

      expect(result).toEqual({ valid: false, error: message });
    });

    it.each([
      ['no network', networkError()],
      ['too many requests', serverError(429, 'Too many verification requests, please try again later.')],
      ['a server error', serverError(500, 'License verification failed')],
      ['a server waking up', serverError(503, 'Service unavailable')],
      ['an HTML error page', Object.assign(new Error('The licence server answered with an error (502)'), { status: 502, body: null, unexpected: true })],
    ])('checks only the key\'s format when the server is unavailable (%s)', async (_, error) => {
      licenseApi.verifyLicense.mockRejectedValue(error);

      const result = await verifyLicenseKey('BQ2W-ABCD-EFGH-JKLM-NPQR');

      expect(result).toMatchObject({ valid: true, offlineValidation: true });
    });

    it('gives the plan name for a valid key', async () => {
      await reachServer();
      licenseApi.verifyLicense.mockResolvedValue({ valid: true, tier: 'basic', license: { tier: 'BASIC', tierCode: 'GOLD_TIER', status: 'ACTIVE' } });

      expect(await verifyLicenseKey('GOLD-AAAA-BBBB-CCCC-DDDD')).toMatchObject({ valid: true, tierName: 'Gold', status: 'active' });
    });

    it('no longer has the check that put a PC on the free plan without its licence', () => {
      expect(licenseService.verifyLicenseWithServer).toBeUndefined();
      expect(licenseService.default.verifyLicenseWithServer).toBeUndefined();
    });
  });

  describe('getCurrentLicense', () => {
    it('gives the real plan and its name for a custom-plan licence', async () => {
      await reachServer();
      useBackend({
        license: { id: 'l1', tier: 'basic', plan_code: 'gold_tier', status: 'active', license_key: 'GOLD-AAAA-BBBB-CCCC-DDDD', features: {}, limits: {} },
      });

      const info = await getCurrentLicense();

      expect(info).toMatchObject({ active: true, licensed: true, tier: 'basic', planCode: 'gold_tier', tierName: 'Gold' });
    });

    it('uses the tier as the plan for licences stored before plan codes', async () => {
      useBackend({ license: { id: 'l2', tier: 'professional', plan_code: null, status: 'active', features: {}, limits: {} } });

      expect(await getCurrentLicense()).toMatchObject({ planCode: 'professional', tierName: 'Professional' });
    });

    it('gives what the last licence check found', async () => {
      useBackend({
        license: goldRow({
          last_checked_at: '2026-11-11T08:00:00.000Z',
          last_verified_at: '2026-11-10T08:00:00.000Z',
          check_status: 'revoked',
          check_error: null,
        }),
      });

      expect(await getCurrentLicense()).toMatchObject({
        lastCheckedAt: '2026-11-11T08:00:00.000Z',
        lastVerifiedAt: '2026-11-10T08:00:00.000Z',
        checkStatus: 'revoked',
        // Warn only: still active
        active: true,
      });
    });

    it('gives the free plan\'s features and limits while licence enforcement has the licence on it', async () => {
      await reachServer();
      const enforcement = { state: 'downgraded', kind: 'revoked', since: '2026-11-10T22:00:00.000Z', downgradeOn: null };
      useBackend({
        license: goldRow({
          enforcement,
          // The backend's entitlement: the free plan, plus backups that were on
          entitlement: { features: { stockAdjustments: true, lowStockAlerts: true, backupRestore: true }, source: 'enforced', planCode: 'basic' },
        }),
      });

      expect(await getCurrentLicense()).toMatchObject({
        planCode: 'gold_tier',
        downgraded: true,
        enforcement,
        featuresKnown: true,
        features: { stockAdjustments: true, lowStockAlerts: true, backupRestore: true },
        limits: { users: 1, branches: 1, products: 500 },
      });
    });

    it('gives the free plan while the licence server hasn\'t confirmed the licence for this PC (signed licences)', async () => {
      await reachServer();
      const trust = { state: 'other_device', until: '2027-01-01T00:00:00.000Z' };
      useBackend({
        license: goldRow({
          entitlement: { features: { stockAdjustments: true, backupRestore: true }, source: 'unconfirmed', planCode: 'basic', trust },
        }),
      });

      expect(await getCurrentLicense()).toMatchObject({
        planCode: 'gold_tier',
        downgraded: false,
        unconfirmed: true,
        onFreePlan: true,
        trust,
        features: { stockAdjustments: true, backupRestore: true },
        limits: { users: 1, branches: 1, products: 500 },
      });
    });

    it('keeps the plan of a licence signed for this PC', async () => {
      await reachServer();
      const trust = { state: 'signed', until: '2027-01-01T00:00:00.000Z' };
      useBackend({ license: goldRow({ entitlement: { features: { customers: true }, source: 'licence', planCode: 'gold_tier', trust } }) });

      expect(await getCurrentLicense()).toMatchObject({ unconfirmed: false, onFreePlan: false, trust });
    });

    it('keeps the licence\'s plan during the countdown', async () => {
      await reachServer();
      const enforcement = { state: 'warning', kind: 'revoked', since: '2026-11-10T08:00:00.000Z', downgradeOn: '2026-11-24T08:00:00.000Z' };
      useBackend({ license: goldRow({ enforcement, entitlement: { features: { customers: true }, source: 'licence', planCode: 'gold_tier' } }) });

      const info = await getCurrentLicense();

      expect(info).toMatchObject({ downgraded: false, enforcement });
      expect(info.limits).not.toEqual({ users: 1, branches: 1, products: 500 });
    });

    it('shows an expired licence as a licence that expired, not as no licence', async () => {
      useBackend({ license: goldRow({ expires_at: '2020-01-01T00:00:00.000Z' }) });

      expect(await getCurrentLicense()).toMatchObject({ active: false, licensed: true, isExpired: true });
    });

    it.each([
      ['empty', {}],
      ['from the old mock route', { max_users: 10, max_branches: 5, max_products: 10000 }],
    ])('uses the built-in limits when the stored ones are %s', async (_, limits) => {
      useBackend({ license: goldRow({ tier: 'standard', limits }) });

      expect((await getCurrentLicense()).limits).toEqual({ users: 2, branches: 1, products: 250 });
    });

    it('describes a PC without a licence with the admin platform\'s free plan', async () => {
      await reachServer();

      const info = await getCurrentLicense();

      expect(info).toMatchObject({
        active: false,
        licensed: false,
        planCode: 'basic',
        tierName: 'Starter (Free)',
        limits: { users: 1, branches: 1, products: 500 },
      });
      expect(info.features).toMatchObject({ lowStockAlerts: true, backupRestore: false });
    });

    it('uses the built-in BASIC plan (the plans snapshot) before the PC first reaches the server', async () => {
      const info = await getCurrentLicense();

      expect(info).toMatchObject({
        planCode: 'basic',
        tierName: 'Basic (Free)',
        limits: { users: 1, branches: 1, products: 50 },
        featuresKnown: true,
      });
      expect(info.features).toEqual(builtinPlan('BASIC').features);
      // The free plan as recorded: stock adjustments only
      expect(info.features).toMatchObject({ stockAdjustments: true, expiryAlerts: false });
    });

    it('gives a licence stored without its features its plan\'s from the plans list', async () => {
      await reachServer();
      useBackend({ license: goldRow({ features: null, limits: null }) });

      const info = await getCurrentLicense();

      // GOLD_TIER from the licence server's last answer, not the Basic row of its legacy tier
      expect(info.featuresKnown).toBe(true);
      expect(info.features).toMatchObject({ customers: true, backupRestore: true, auditLog: false });
      expect(info.limits).toEqual({ users: 10, branches: 3, products: -1 });
    });

    it('says the features are not known for a custom plan this PC has never seen', async () => {
      useBackend({ license: goldRow({ features: null, limits: null }) });

      const info = await getCurrentLicense();

      expect(info.featuresKnown).toBe(false);
      // Something to show meanwhile: the built-in plan of its legacy tier
      expect(info.features).toEqual(builtinPlan('BASIC').features);
      expect(info.limits).toEqual({ users: 1, branches: 1, products: 50 });
    });

    it('says the features are not known when the licence can\'t be read', async () => {
      api.get.mockRejectedValue(new Error('Backend not ready'));

      expect(await getCurrentLicense()).toMatchObject({ licensed: false, featuresKnown: false });
    });
  });

  describe('licenceWarnings', () => {
    const now = new Date('2026-11-11T12:00:00.000Z');
    const licensed = (extra = {}) => ({ licensed: true, activatedAt: '2026-11-01T00:00:00.000Z', lastVerifiedAt: '2026-11-10T00:00:00.000Z', ...extra });

    describe('signed licences', () => {
      const trusted = (state, until) => licensed({ checkStatus: 'valid', trust: { state, until } });

      it('says nothing while a signed licence has more than 14 days left, then counts down', () => {
        expect(licenceWarnings(trusted('signed', '2026-12-31T12:00:00.000Z'), now)).toEqual([]);
        const [soon] = licenceWarnings(trusted('signed', '2026-11-21T12:00:00.000Z'), now);
        expect(soon).toMatchObject({ kind: 'licence_lease_ending', severity: 'warning', daysLeft: 10, dismissible: true });
        expect(soon.message).toMatch(/Connect it to the internet before .* \(in 10 days\)/);
        const [last] = licenceWarnings(trusted('signed', '2026-11-13T12:00:00.000Z'), now);
        expect(last).toMatchObject({ daysLeft: 2, dismissible: false });
      });

      it.each([
        ['unsigned', 'licence_unconfirmed', /hasn't confirmed this licence for this PC yet/],
        ['other_device', 'licence_other_device', /activated on another PC/],
        ['lease_ended', 'licence_lease_ended', /hasn't reached the licence server since/],
        ['invalid', 'licence_invalid', /could not be checked/],
      ])('%s: an error that stays on screen', (state, kind, text) => {
        const [warning] = licenceWarnings(trusted(state, '2026-11-01T00:00:00.000Z'), now);
        expect(warning).toMatchObject({ kind, severity: 'error', dismissible: false });
        expect(warning.message).toMatch(text);
        expect(warning.message).toMatch(/Features outside the free plan are switched off on this PC/);
      });

      it('says nothing more about it while enforcement has the licence on the free plan', () => {
        const info = { ...trusted('unsigned'), downgraded: true, enforcement: { state: 'downgraded', kind: 'revoked', since: '2026-11-10T22:00:00.000Z' } };
        expect(licenceWarnings(info, now).map((warning) => warning.kind)).toEqual(['downgraded']);
      });

      it('says only that the licence is not confirmed here, not that the features still work', () => {
        const info = { ...trusted('other_device', '2027-01-01T00:00:00.000Z'), checkStatus: 'activation_other_device' };
        expect(licenceWarnings(info, now).map((warning) => warning.kind)).toEqual(['licence_other_device']);
      });

      it('still gives the licence server\'s answer (a key it doesn\'t know), without "your features still work"', () => {
        const info = { ...trusted('unsigned'), checkStatus: 'not_found', unconfirmed: true, onFreePlan: true };
        const warnings = licenceWarnings(info, now);
        expect(warnings.map((warning) => warning.kind)).toEqual(['licence_unconfirmed', 'not_found']);
        expect(warnings[1].message).toBe('The licence server does not recognise this licence key. Contact Adurofie support.');
      });

      it('"activated on another PC" from the licence server says to activate it here', () => {
        const [warning] = licenceWarnings(licensed({ checkStatus: 'activation_other_device' }), now);
        expect(warning.message).toMatch(/activated on another PC\. Your features still work\. Activate it on this PC in Settings > License\./);
      });
    });

    it('has nothing to say about a licence verified recently, or a PC without one', () => {
      expect(licenceWarnings(licensed({ checkStatus: 'valid' }), now)).toEqual([]);
      expect(licenceWarnings({ licensed: false, checkStatus: 'revoked' }, now)).toEqual([]);
    });

    it.each(['revoked', 'suspended', 'expired', 'pharmacy_inactive'])('warns about a licence the server says is %s', (status) => {
      // An answer recorded before licence enforcement: no countdown
      const [warning, ...rest] = licenceWarnings(licensed({ checkStatus: status }), now);

      expect(rest).toEqual([]);
      expect(warning).toMatchObject({ kind: status, severity: 'error', dismissible: true });
      expect(warning.message).toMatch(/Your features still work\./);
    });

    it.each([
      ['pharmacy_pending', 'warning', /waiting for approval/],
      ['activation_inactive', 'error', /no longer activated on this PC/],
      ['pharmacy_suspended', 'error', /account has been suspended/],
    ])('warns about the answer "%s" without a countdown when there is none', (status, severity, text) => {
      const [warning] = licenceWarnings(licensed({ checkStatus: status }), now);

      expect(warning).toMatchObject({ kind: status, severity, dismissible: true });
      expect(warning.message).toMatch(text);
      expect(warning.message).toMatch(/Your features still work\./);
    });

    describe('licence enforcement', () => {
      const countdown = (downgradeOn, extra = {}) =>
        licensed({ checkStatus: 'revoked', enforcement: { state: 'warning', kind: 'revoked', since: '2026-11-05T00:00:00.000Z', downgradeOn }, ...extra });

      it('counts down to the day features outside the free plan are switched off', () => {
        const [warning, ...rest] = licenceWarnings(countdown('2026-11-19T00:00:00.000Z'), now);

        expect(rest).toEqual([]);
        expect(warning).toMatchObject({ kind: 'revoked', severity: 'error', state: 'warning', daysLeft: 8, dismissible: true });
        expect(warning.message).toMatch(
          /^The licence server says this licence has been revoked\. Unless it is sorted out, features outside the free plan will be switched off on .+ \(in 8 days\)\. Contact Adurofie to sort it out\.$/
        );
      });

      it('keeps the last days of the countdown on screen', () => {
        expect(licenceWarnings(countdown('2026-11-15T00:00:00.000Z'), now)[0]).toMatchObject({ daysLeft: 4, dismissible: true });
        expect(licenceWarnings(countdown('2026-11-14T00:00:00.000Z'), now)[0]).toMatchObject({ daysLeft: 3, dismissible: false });
        expect(licenceWarnings(countdown('2026-11-12T00:00:00.000Z'), now)[0].message).toMatch(/\(in 1 day\)/);
        // Past the date, but not confirmed by a second refusal yet
        expect(licenceWarnings(countdown('2026-11-10T00:00:00.000Z'), now)[0].message).toMatch(/will be switched off soon\./);
      });

      it('says when the switch-off is due', () => {
        const [warning] = licenceWarnings(
          licensed({ checkStatus: 'suspended', enforcement: { state: 'due', kind: 'suspended', since: '2026-10-20T00:00:00.000Z', downgradeOn: '2026-11-03T00:00:00.000Z' } }),
          now
        );

        expect(warning).toMatchObject({ kind: 'suspended', state: 'due', dismissible: false });
        expect(warning.message).toMatch(/will be switched off tonight, or the next time Adurofie starts\./);
      });

      it('says features outside the free plan were switched off, and that they come back', () => {
        const warnings = licenceWarnings(
          licensed({
            checkStatus: 'pharmacy_suspended',
            downgraded: true,
            enforcement: { state: 'downgraded', kind: 'pharmacy_suspended', since: '2026-11-10T22:00:00.000Z', downgradeOn: null },
          }),
          now
        );

        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toMatchObject({ kind: 'downgraded', reason: 'pharmacy_suspended', severity: 'error', dismissible: true });
        expect(warnings[0].message).toMatch(
          /^The licence server says your pharmacy's account has been suspended\. Features outside the free plan were switched off on .+\. Your data is kept and backups still run\./
        );
        expect(warnings[0].message).toMatch(/come back on as soon as the licence server confirms the licence\.$/);
      });

      it('counts down, in one warning, for a licence past its expiry that this PC cannot check', () => {
        const warnings = licenceWarnings(
          licensed({
            isExpired: true,
            expiresAt: '2026-10-01T00:00:00.000Z',
            lastVerifiedAt: '2026-09-01T00:00:00.000Z',
            lastCheckedAt: '2026-11-11T11:00:00.000Z',
            checkError: 'Could not reach the licence server (ENOTFOUND)',
            enforcement: { state: 'warning', kind: 'expired_offline', since: '2026-10-01T00:00:00.000Z', downgradeOn: '2026-11-30T00:00:00.000Z' },
          }),
          now
        );

        expect(warnings.map((warning) => warning.kind)).toEqual(['expired_offline']);
        expect(warnings[0].message).toMatch(/^This licence expired on .+ and this PC has not reached the licence server since\. Connect it to the internet/);
        expect(warnings[0].message).toMatch(/otherwise features outside the free plan will be switched off on .+ \(in 19 days\)\.$/);
      });
    });

    it('warns about a key the server does not recognise', () => {
      expect(licenceWarnings(licensed({ checkStatus: 'not_found' }), now)[0]).toMatchObject({ kind: 'not_found', severity: 'warning' });
    });

    it('warns once the licence has not been verified for 30 days', () => {
      // The last check (an hour ago) got no answer
      const unreachable = (extra) =>
        licensed({ lastCheckedAt: '2026-11-11T11:00:00.000Z', checkError: 'Could not reach the licence server (ENOTFOUND)', ...extra });
      expect(licenceWarnings(unreachable({ lastVerifiedAt: '2026-10-13T00:00:00.000Z' }), now)).toEqual([]);
      const [warning] = licenceWarnings(unreachable({ lastVerifiedAt: '2026-10-11T00:00:00.000Z' }), now);
      expect(warning).toMatchObject({ kind: 'unverified', severity: 'warning' });
      expect(warning.message).toMatch(/^The licence server has not confirmed this licence since .+\. Connect this PC to the internet/);
      // Never verified: counted from the activation
      expect(licenceWarnings(unreachable({ lastVerifiedAt: null, activatedAt: '2026-09-01T00:00:00.000Z' }), now)[0].message).toMatch(/since it was activated/);
    });

    it('does not warn before a check was tried (a PC updated to this version)', () => {
      // Activated months ago, never checked: the first check is on its way
      expect(
        licenceWarnings(
          licensed({ activatedAt: '2026-09-01T00:00:00.000Z', lastVerifiedAt: null, lastCheckedAt: null, checkStatus: null, checkError: null }),
          now
        )
      ).toEqual([]);
    });

    it('says when the last check could not reach the server', () => {
      const [warning] = licenceWarnings(
        licensed({
          checkStatus: 'valid',
          lastVerifiedAt: '2026-09-01T00:00:00.000Z',
          lastCheckedAt: '2026-11-11T11:00:00.000Z',
          checkError: 'Could not reach the licence server (ENOTFOUND)',
        }),
        now
      );
      expect(warning.kind).toBe('unverified');
      expect(warning.message).toMatch(/could not reach the licence server at its last check/);
    });

    it.each(['revoked', 'suspended', 'expired', 'pharmacy_inactive', 'not_found'])(
      'does not tell a PC whose last check got the answer "%s" to connect to the internet',
      (status) => {
        const warnings = licenceWarnings(
          licensed({
            checkStatus: status,
            checkError: null,
            lastCheckedAt: '2026-11-11T11:59:00.000Z',
            lastVerifiedAt: '2026-09-01T00:00:00.000Z',
          }),
          now
        );

        expect(warnings.map((warning) => warning.kind)).toEqual([status]);
        expect(warnings[0].message).not.toMatch(/internet/);
      }
    );

    it('still warns about the connection when the server answered once and has not been reached since', () => {
      const warnings = licenceWarnings(
        licensed({
          checkStatus: 'revoked',
          checkError: 'The licence server took too long to answer',
          lastCheckedAt: '2026-11-11T11:00:00.000Z',
          lastVerifiedAt: '2026-09-01T00:00:00.000Z',
        }),
        now
      );

      expect(warnings.map((warning) => warning.kind)).toEqual(['revoked', 'unverified']);
    });

    it('warns about a licence past its expiry date on this PC', () => {
      const [warning] = licenceWarnings(licensed({ isExpired: true, expiresAt: '2026-11-01T00:00:00.000Z' }), now);
      expect(warning).toMatchObject({ kind: 'expired_locally', severity: 'error' });
    });
  });

  describe('runLicenceCheck', () => {
    function useCheck({ result, pollsBeforeDone = 0 }) {
      let polls = 0;
      backend.check = {
        start: () => (pollsBeforeDone ? { checking: true, runId: 7, result: null, licence: null } : { checking: false, runId: 7, result, licence: { checkStatus: result.outcome } }),
        poll: () => {
          polls += 1;
          return polls >= pollsBeforeDone
            ? { checking: false, runId: 7, result, licence: { checkStatus: result.outcome } }
            : { checking: true, runId: 7, result: { id: 6, outcome: 'valid' }, licence: null };
        },
      };
    }

    it('refreshes this session\'s features when the check changed them, and tells listeners', async () => {
      useBackend({ license: goldRow(), savedFeatures: { customers: true, backupRestore: true } });
      expect((await getFeatureConfig()).backupRestore).toBe(true);
      useCheck({ result: { id: 7, ran: true, outcome: 'valid', changed: true, switchedOff: ['backupRestore'] } });
      backend.savedFeatures = { customers: true, backupRestore: false };
      const featuresChanged = vi.fn();
      const checked = vi.fn();
      window.addEventListener(FEATURES_CHANGED_EVENT, featuresChanged);
      window.addEventListener(LICENCE_CHECKED_EVENT, checked);

      try {
        const outcome = await runLicenceCheck();

        expect(outcome.result.outcome).toBe('valid');
        expect((await getFeatureConfig()).backupRestore).toBe(false);
        expect(featuresChanged).toHaveBeenCalledTimes(1);
        expect(featuresChanged.mock.calls[0][0].detail).toEqual({ customers: true, backupRestore: false });
        expect(checked).toHaveBeenCalledTimes(1);
        expect(backend.writes).toContainEqual(['/licenses/check', {}]);
      } finally {
        window.removeEventListener(FEATURES_CHANGED_EVENT, featuresChanged);
        window.removeEventListener(LICENCE_CHECKED_EVENT, checked);
      }
    });

    it('keeps the session\'s features when nothing changed', async () => {
      useBackend({ license: goldRow(), savedFeatures: { customers: true } });
      await getFeatureConfig();
      useCheck({ result: { id: 7, ran: false, outcome: 'throttled', changed: false } });
      const featuresChanged = vi.fn();
      window.addEventListener(FEATURES_CHANGED_EVENT, featuresChanged);

      try {
        await runLicenceCheck();
        expect(featuresChanged).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener(FEATURES_CHANGED_EVENT, featuresChanged);
      }
    });

    it('waits for a slow licence server, and asks for a forced check when told to', async () => {
      useBackend({ license: goldRow() });
      useCheck({ result: { id: 7, ran: true, outcome: 'unreachable', changed: false }, pollsBeforeDone: 2 });

      const outcome = await runLicenceCheck({ force: true, pollMs: 1 });

      expect(outcome.result).toMatchObject({ id: 7, outcome: 'unreachable' });
      expect(backend.writes).toContainEqual(['/licenses/check', { force: true }]);
    });

    it('gives up waiting after a while and says it is still checking', async () => {
      useBackend({ license: goldRow() });
      useCheck({ result: { id: 7, outcome: 'valid' }, pollsBeforeDone: 1000 });

      const outcome = await runLicenceCheck({ pollMs: 1, maxWaitMs: 20 });

      expect(outcome).toMatchObject({ result: null, checking: true });
    });
  });

  describe('licence notice', () => {
    it('names the features that were switched off', async () => {
      await reachServer();
      backend.notice = { id: 'n1', features: ['backupRestore', 'customers'], planCode: 'gold_tier', source: 'licence' };

      const notice = await getLicenceNotice();

      expect(notice.featureNames).toEqual(['Backup & Restore', 'Customer Management']);
      expect(switchedOffMessage(notice)).toBe('Backup & Restore and Customer Management are not in your plan (Gold) and were switched off.');
      expect(switchedOffMessage({ features: ['customers', 'barcodeScanning'], source: 'enforced', reason: 'revoked' })).toBe(
        'Customer Management and Barcode Scanning were switched off because the licence server said this licence has been revoked. The pharmacy is on the free plan until it is sorted out.'
      );
      expect(switchedOffMessage({ features: ['customers'], source: 'enforced', reason: 'expired_offline' })).toBe(
        'Customer Management was switched off because this licence expired and this PC could not reach the licence server to check it. The pharmacy is on the free plan until it is sorted out.'
      );
      expect(switchedOffMessage({ features: ['customers'], source: 'restored' })).toBe(
        'The licence server confirmed your licence: Customer Management is switched on again.'
      );
      expect(switchedOffMessage({ features: ['barcodeScanning'], planCode: 'basic', source: 'free' })).toBe(
        'Barcode Scanning is not in the free plan (Starter) and was switched off.'
      );
    });
  });

  describe('applyFreePlanIfUnlicensed', () => {
    it('gives a PC without a licence the free plan from the admin platform', async () => {
      licenseApi.getLicensePlans.mockResolvedValue(plansResponse());

      expect(await applyFreePlanIfUnlicensed()).toBe(true);

      expect(backend.savedFeatures).toMatchObject({ stockAdjustments: true, lowStockAlerts: true, backupRestore: false });
      expect(Object.keys(backend.savedFeatures).sort()).toEqual([...APP_FEATURE_KEYS].sort());
      // The whole plan is sent, limits included; the first time with the
      // built-in Basic plan as the plan applied before
      const [, body] = freePlanWrites()[0];
      expect(body.limits).toEqual({ users: 1, branches: 1, products: 500 });
      expect(body.plan_code).toBe('BASIC');
      expect(body.previous).toEqual(LEGACY_BUILTIN_FREE_FEATURES);
      // This session has the new features
      expect((await getFeatureConfig()).lowStockAlerts).toBe(true);
      // Nothing more to do next time
      expect(await applyFreePlanIfUnlicensed()).toBe(false);
    });

    it('switches off features outside the free plan and keeps the pharmacy\'s own switches', async () => {
      // Built-in Basic, with Customers and Backups switched on and Stock Adjustments off
      useBackend({ savedFeatures: { ...LEGACY_BUILTIN_FREE_FEATURES, customers: true, backupRestore: true, stockAdjustments: false } });
      licenseApi.getLicensePlans.mockResolvedValue(plansResponse({ stockAdjustments: true, lowStockAlerts: true }));

      await applyFreePlanIfUnlicensed();

      // Low stock alerts are new in the free plan; the pharmacy's off-switch
      // stays; features outside the plan go off
      expect(backend.savedFeatures).toMatchObject({ lowStockAlerts: true, stockAdjustments: false, customers: false, backupRestore: false });

      // Later the admin platform adds Barcode Scanning to BASIC
      licenseApi.getLicensePlans.mockResolvedValue(
        plansResponse({ stockAdjustments: true, lowStockAlerts: true, barcodeScanning: true })
      );
      await applyFreePlanIfUnlicensed();

      expect(backend.savedFeatures).toMatchObject({ barcodeScanning: true, lowStockAlerts: true, stockAdjustments: false, customers: false });
    });

    it('never touches a PC with an active licence, even an expired one', async () => {
      useBackend({ license: { id: 'l1', tier: 'professional', status: 'active', expires_at: '2020-01-01T00:00:00Z' } });
      licenseApi.getLicensePlans.mockResolvedValue(plansResponse());

      expect(await applyFreePlanIfUnlicensed()).toBe(false);

      expect(freePlanWrites()).toHaveLength(0);
      // Licensed PCs don't ask the licence server for the plans either
      expect(licenseApi.getLicensePlans).not.toHaveBeenCalled();
    });

    it('is not blocked by a licence key an earlier version left without a licence row, and clears it', async () => {
      store.pms_license_key = 'GOLD-AAAA-BBBB-CCCC-DDDD';
      useBackend({ savedFeatures: { ...LEGACY_BUILTIN_FREE_FEATURES, customers: true } });
      licenseApi.getLicensePlans.mockResolvedValue(plansResponse());

      expect(await applyFreePlanIfUnlicensed()).toBe(true);

      expect(backend.savedFeatures).toMatchObject({ customers: false, lowStockAlerts: true });
      expect(store.pms_license_key).toBeUndefined();
    });

    it('does nothing when the licence can\'t be read or the free plan can\'t be saved', async () => {
      licenseApi.getLicensePlans.mockResolvedValue(plansResponse());
      api.get.mockRejectedValueOnce(new Error('Backend not ready'));
      expect(await applyFreePlanIfUnlicensed()).toBe(false);

      useBackend({ canSaveSettings: false, savedFeatures: { customers: true } });
      expect(await applyFreePlanIfUnlicensed()).toBe(false);
      expect(backend.savedFeatures).toEqual({ customers: true });
    });

    it('does nothing before the PC first reaches the licence server', async () => {
      licenseApi.getLicensePlans.mockRejectedValue(new Error('Failed to fetch'));

      expect(await applyFreePlanIfUnlicensed()).toBe(false);
      expect(freePlanWrites()).toHaveLength(0);
    });

    it('does nothing with a free plan whose limits the server did not send', async () => {
      licenseApi.getLicensePlans.mockResolvedValue(plansResponse({ stockAdjustments: true }, { maxUsers: 1 }));

      expect(await applyFreePlanIfUnlicensed()).toBe(false);
      expect(freePlanWrites()).toHaveLength(0);
    });

    it('can use the plans already fetched instead of asking the server again', async () => {
      await reachServer();
      licenseApi.getLicensePlans.mockClear();

      expect(await applyFreePlanIfUnlicensed({ refresh: false })).toBe(true);
      expect(licenseApi.getLicensePlans).not.toHaveBeenCalled();
    });

    it('does not write if a licence is activated while the plans are loading', async () => {
      let answer;
      licenseApi.getLicensePlans.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      const applying = applyFreePlanIfUnlicensed();
      await vi.waitFor(() => expect(licenseApi.getLicensePlans).toHaveBeenCalled());

      // Activation stores the licence and its features meanwhile
      backend.license = { id: 'l1', tier: 'professional', status: 'active' };
      backend.savedFeatures = { ...ALL_FEATURES };
      answer(plansResponse({ lowStockAlerts: true }));

      expect(await applying).toBe(false);
      expect(freePlanWrites()).toHaveLength(0);
      expect(backend.savedFeatures).toEqual(ALL_FEATURES);
    });

    it.each([
      ['unreadable', '{"customers":tr'],
      ['not a list of features', '[]'],
    ])('keeps the pharmacy\'s switches for the plan\'s features when its old record of the free plan is %s', async (_, damaged) => {
      store.pms_free_plan_applied = damaged;
      const mine = { ...LEGACY_BUILTIN_FREE_FEATURES, customers: true, barcodeScanning: false };
      useBackend({ savedFeatures: mine });
      licenseApi.getLicensePlans.mockResolvedValue(plansResponse({ stockAdjustments: true, barcodeScanning: true }));

      await applyFreePlanIfUnlicensed();

      // The plan itself counts as applied before: only features outside it change
      expect(freePlanWrites()[0][1].previous).toMatchObject({ stockAdjustments: true, barcodeScanning: true });
      expect(backend.savedFeatures).toMatchObject({ barcodeScanning: false, stockAdjustments: true, customers: false });
    });

    it('sends the free plan an earlier version applied, the first time', async () => {
      store.pms_free_plan_applied = JSON.stringify({ ...LEGACY_BUILTIN_FREE_FEATURES, lowStockAlerts: true });
      useBackend({ savedFeatures: { ...LEGACY_BUILTIN_FREE_FEATURES, lowStockAlerts: false } });
      licenseApi.getLicensePlans.mockResolvedValue(plansResponse({ stockAdjustments: true, lowStockAlerts: true }));

      await applyFreePlanIfUnlicensed();

      // Low stock alerts were in the plan before and the pharmacy switched them off: they stay off
      expect(backend.savedFeatures.lowStockAlerts).toBe(false);
    });
  });

  describe('deactivation', () => {
    it('puts the PC back on the free plan from the admin platform', async () => {
      await reachServer();
      store.pms_license_key = 'OLD-KEY';
      useBackend({ license: goldRow(), savedFeatures: { customers: true, backupRestore: true } });
      licenseApi.deactivateLicense.mockResolvedValue({ success: true });

      await deactivateLicense();

      // The key and activation come from this PC's database
      expect(licenseApi.deactivateLicense).toHaveBeenCalledWith('GOLD-AAAA-BBBB-CCCC-DDDD', 'act-1');
      const [, body] = backend.writes.find(([path]) => path === '/licenses/clear');
      expect(body.free_features).toMatchObject({ lowStockAlerts: true, customers: false, backupRestore: false });
      expect(backend.savedFeatures).toMatchObject({ lowStockAlerts: true, customers: false, backupRestore: false });
      expect((await getFeatureConfig()).customers).toBe(false);
      expect(store.pms_license_key).toBeUndefined();
      // Already on the free plan: nothing to change at the next start
      expect(await applyFreePlanIfUnlicensed({ refresh: false })).toBe(false);
    });

    it.each([
      [404, 'Active activation not found'],
      [404, 'License key not found'],
      [403, 'License has been revoked'],
    ])('still clears a licence the server no longer has active (%i %s)', async (status, message) => {
      useBackend({ license: goldRow() });
      licenseApi.deactivateLicense.mockRejectedValue(serverError(status, message));

      await deactivateLicense();

      expect(backend.license).toBeNull();
    });

    it.each([
      ['Deactivation failed'],
      // An answer is an answer, whatever its words (it is not "no connection")
      ['Failed to fetch the activation record'],
      ['CORS policy check failed'],
    ])('keeps the licence when the licence server had a problem (500 %s)', async (message) => {
      useBackend({ license: goldRow() });
      licenseApi.deactivateLicense.mockRejectedValue(serverError(500, message));

      await expect(deactivateLicense()).rejects.toThrow(message);

      expect(backend.writes.find(([path]) => path === '/licenses/clear')).toBeUndefined();
      expect(backend.license).not.toBeNull();
    });

    it('still removes the licence from this PC when the licence server can\'t be reached', async () => {
      useBackend({ license: goldRow() });
      licenseApi.deactivateLicense.mockRejectedValue(networkError());

      await deactivateLicense();

      expect(backend.writes.find(([path]) => path === '/licenses/clear')).toBeDefined();
      expect(backend.license).toBeNull();
    });

    it('says so when this PC could not remove the licence', async () => {
      useBackend({ license: goldRow() });
      licenseApi.deactivateLicense.mockResolvedValue({ success: true });
      backend.clearFails = true;

      await expect(deactivateLicense()).rejects.toThrow(/could not remove it/);
    });

    it('refuses a user who is not an admin before contacting the licence server', async () => {
      useBackend({ license: goldRow(), role: 'pharmacist' });

      await expect(deactivateLicense()).rejects.toThrow(/Only an administrator/);
      expect(licenseApi.deactivateLicense).not.toHaveBeenCalled();
    });
  });
});

afterEach(() => {
  clearFeatureCache();
});
