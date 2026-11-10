import { describe, it, expect, vi, beforeEach } from 'vitest';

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
  getCurrentLicense,
  applyFreePlanIfUnlicensed,
  mergeFreePlanChanges,
} from '../license';
import { getPlanComparison } from '../plans';
import { APP_FEATURE_KEYS, TIER_FEATURES, clearFeatureCache } from '@/config/features';

const CATALOGUE = [
  { key: 'stockAdjustments', name: 'Stock Adjustments', category: 'inventory' },
  { key: 'lowStockAlerts', name: 'Low Stock Alerts', category: 'inventory' },
  { key: 'barcodeScanning', name: 'Barcode Scanning', category: 'sales' },
  { key: 'customers', name: 'Customer Management', category: 'sales' },
  { key: 'backupRestore', name: 'Backup & Restore', category: 'system' },
  { key: 'apiAccess', name: 'API Access', category: 'enterprise' },
];

// GET /api/public/license/plans, with the admin platform's BASIC plan as given
function plansResponse(basicFeatures = { stockAdjustments: true, lowStockAlerts: true }) {
  return {
    plans: [
      { code: 'BASIC', name: 'Starter', limits: { maxUsers: 1, maxBranches: 1, maxProducts: 500 }, features: basicFeatures },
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

// The local backend: the stored licence, the saved feature config and what was written
let backend;

function useBackend({ license = null, savedFeatures = null, canReadSettings = true, canSaveSettings = true } = {}) {
  backend = { license, savedFeatures, canReadSettings, canSaveSettings, writes: [] };
  api.get.mockImplementation(async (path) => {
    if (path === '/licenses/current') return { success: true, data: backend.license };
    if (path === '/licenses/history') return { success: true, data: [] };
    if (path === '/system-settings/feature_config') {
      if (!backend.canReadSettings) throw Object.assign(new Error('Forbidden'), { status: 403 });
      return { success: true, data: backend.savedFeatures ? { setting_value: backend.savedFeatures } : null };
    }
    throw new Error(`Unexpected GET ${path}`);
  });
  api.post.mockImplementation(async (path, body) => {
    backend.writes.push([path, body]);
    if (path === '/system-settings' && body.setting_key === 'feature_config') {
      if (!backend.canSaveSettings) throw Object.assign(new Error('Forbidden'), { status: 403 });
      backend.savedFeatures = JSON.parse(body.setting_value);
    }
    return { success: true, data: {} };
  });
}

const featureWrites = () => backend.writes.filter(([path, body]) => path === '/system-settings' && body.setting_key === 'feature_config');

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
    it('stores the real plan of a custom plan, with the limits and features the server sends', async () => {
      await reachServer();
      licenseApi.verifyLicense.mockResolvedValue({ valid: true, tier: 'basic', license: { tier: 'basic', tierCode: 'GOLD_TIER' } });
      licenseApi.activateLicense.mockResolvedValue({
        success: true,
        activation: { id: 'act-1', activatedAt: '2026-11-10T08:00:00Z' },
        license: {
          // Custom plans have the legacy tier BASIC (lowercased by licenseApi)
          tier: 'basic',
          tierCode: 'GOLD_TIER',
          // The server sends the limits with the features (-1 = unlimited)
          features: { customers: true, backupRestore: true, apiAccess: true, maxUsers: 10, maxBranches: 3, maxProducts: -1 },
          expiresAt: '2027-11-10T08:00:00Z',
        },
      });

      const result = await activateLicense('gold-aaaa-bbbb-cccc-dddd');

      const stored = backend.writes.find(([path]) => path === '/licenses/store')[1];
      expect(stored.tier).toBe('basic');
      expect(stored.plan_code).toBe('gold_tier');
      expect(JSON.parse(stored.limits)).toEqual({ users: 10, branches: 3, products: -1 });
      const features = JSON.parse(stored.features);
      expect(Object.keys(features).sort()).toEqual([...APP_FEATURE_KEYS].sort());
      expect(features).toMatchObject({ customers: true, backupRestore: true, auditLog: false });
      // The feature config the app and the backend read
      expect(backend.savedFeatures).toEqual(features);
      expect(result).toMatchObject({ planCode: 'gold_tier', tierName: 'Gold' });
    });

    it('falls back to the built-in limits when the server sends none', async () => {
      licenseApi.verifyLicense.mockResolvedValue({ valid: true, tier: 'standard' });
      licenseApi.activateLicense.mockResolvedValue({
        success: true,
        activation: { id: 'act-2' },
        license: { tier: 'standard', features: { customers: true } },
      });

      await activateLicense('STAN-AAAA-BBBB-CCCC-DDDD');

      const stored = backend.writes.find(([path]) => path === '/licenses/store')[1];
      expect(stored.plan_code).toBe('standard');
      expect(JSON.parse(stored.limits)).toEqual({ users: 3, branches: 1, products: 5000 });
    });
  });

  describe('getCurrentLicense', () => {
    it('gives the real plan and its name for a custom-plan licence', async () => {
      await reachServer();
      useBackend({
        license: { id: 'l1', tier: 'basic', plan_code: 'gold_tier', status: 'active', license_key: 'GOLD-AAAA-BBBB-CCCC-DDDD', features: {}, limits: {} },
      });

      const info = await getCurrentLicense();

      expect(info).toMatchObject({ active: true, tier: 'basic', planCode: 'gold_tier', tierName: 'Gold' });
    });

    it('uses the tier as the plan for licences stored before plan codes', async () => {
      useBackend({ license: { id: 'l2', tier: 'professional', plan_code: null, status: 'active', features: {}, limits: {} } });

      expect(await getCurrentLicense()).toMatchObject({ planCode: 'professional', tierName: 'Professional' });
    });

    it('describes a PC without a licence with the admin platform\'s free plan', async () => {
      await reachServer();

      const info = await getCurrentLicense();

      expect(info).toMatchObject({
        active: false,
        planCode: 'basic',
        tierName: 'Starter (Free)',
        limits: { users: 1, branches: 1, products: 500 },
      });
      expect(info.features).toMatchObject({ lowStockAlerts: true, backupRestore: false });
    });

    it('uses the built-in Basic plan before the PC first reaches the server', async () => {
      const info = await getCurrentLicense();

      expect(info).toMatchObject({ planCode: 'basic', tierName: 'Basic (Free)', limits: { users: 1, branches: 1, products: 50 } });
      expect(info.features).toEqual(TIER_FEATURES.basic);
    });
  });

  describe('applyFreePlanIfUnlicensed', () => {
    it('gives a PC without a licence the free plan from the admin platform', async () => {
      licenseApi.getLicensePlans.mockResolvedValue(plansResponse());

      expect(await applyFreePlanIfUnlicensed()).toBe(true);

      expect(backend.savedFeatures).toMatchObject({ stockAdjustments: true, lowStockAlerts: true, backupRestore: false });
      expect(Object.keys(backend.savedFeatures).sort()).toEqual([...APP_FEATURE_KEYS].sort());
      // Nothing more to do next time
      expect(await applyFreePlanIfUnlicensed()).toBe(false);
      expect(featureWrites()).toHaveLength(1);
    });

    it('keeps features the pharmacy switched on or off, and applies only what the admin platform changed', async () => {
      // Built-in Basic, with Customers switched on and Stock Adjustments off in Settings > Features
      useBackend({ savedFeatures: { ...TIER_FEATURES.basic, customers: true, stockAdjustments: false } });
      licenseApi.getLicensePlans.mockResolvedValue(plansResponse({ stockAdjustments: true, lowStockAlerts: true }));

      await applyFreePlanIfUnlicensed();

      // Low stock alerts are new in the free plan; the pharmacy's own choices stay
      expect(backend.savedFeatures).toMatchObject({ lowStockAlerts: true, customers: true, stockAdjustments: false });

      // Later the admin platform adds Barcode Scanning to BASIC
      licenseApi.getLicensePlans.mockResolvedValue(
        plansResponse({ stockAdjustments: true, lowStockAlerts: true, barcodeScanning: true })
      );
      await applyFreePlanIfUnlicensed();

      expect(backend.savedFeatures).toMatchObject({ barcodeScanning: true, lowStockAlerts: true, customers: true, stockAdjustments: false });
    });

    it('never touches a PC with an active licence, even an expired one', async () => {
      useBackend({ license: { id: 'l1', tier: 'professional', status: 'active', expires_at: '2020-01-01T00:00:00Z' } });
      licenseApi.getLicensePlans.mockResolvedValue(plansResponse());

      expect(await applyFreePlanIfUnlicensed()).toBe(false);

      expect(featureWrites()).toHaveLength(0);
      // Licensed PCs don't ask the licence server for the plans either
      expect(licenseApi.getLicensePlans).not.toHaveBeenCalled();
    });

    it('never touches a PC holding a licence key, even if its licence row is missing', async () => {
      store.pms_license_key = 'GOLD-AAAA-BBBB-CCCC-DDDD';
      licenseApi.getLicensePlans.mockResolvedValue(plansResponse());

      expect(await applyFreePlanIfUnlicensed()).toBe(false);

      expect(api.get).not.toHaveBeenCalled();
      expect(featureWrites()).toHaveLength(0);
    });

    it('does nothing when the licence or the saved features can\'t be read', async () => {
      licenseApi.getLicensePlans.mockResolvedValue(plansResponse());
      api.get.mockRejectedValueOnce(new Error('Backend not ready'));
      expect(await applyFreePlanIfUnlicensed()).toBe(false);

      useBackend({ canReadSettings: false });
      expect(await applyFreePlanIfUnlicensed()).toBe(false);
      expect(featureWrites()).toHaveLength(0);
    });

    it('does nothing before the PC first reaches the licence server', async () => {
      licenseApi.getLicensePlans.mockRejectedValue(new Error('Failed to fetch'));

      expect(await applyFreePlanIfUnlicensed()).toBe(false);
      expect(featureWrites()).toHaveLength(0);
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
      backend.savedFeatures = { ...TIER_FEATURES.professional };
      answer(plansResponse({ lowStockAlerts: true }));

      expect(await applying).toBe(false);
      expect(featureWrites()).toHaveLength(0);
      expect(backend.savedFeatures).toEqual(TIER_FEATURES.professional);
    });

    it('does not write if the licence key is stored just before the write', async () => {
      licenseApi.getLicensePlans.mockResolvedValue(plansResponse());
      const answer = api.get.getMockImplementation();
      api.get.mockImplementation(async (path) => {
        // Activation stores the key while the saved features are being read
        if (path === '/system-settings/feature_config') store.pms_license_key = 'GOLD-AAAA-BBBB-CCCC-DDDD';
        return answer(path);
      });

      expect(await applyFreePlanIfUnlicensed()).toBe(false);
      expect(featureWrites()).toHaveLength(0);
    });

    it('records a free plan the pharmacy already matched, so its later switch stays', async () => {
      // Applied before: BASIC without Customers. The pharmacy switched Customers on.
      store.pms_free_plan_applied = JSON.stringify({ ...TIER_FEATURES.basic, lowStockAlerts: true });
      useBackend({ savedFeatures: { ...TIER_FEATURES.basic, lowStockAlerts: true, customers: true } });
      // The admin platform adds Customers to BASIC: nothing to write
      licenseApi.getLicensePlans.mockResolvedValue(plansResponse({ stockAdjustments: true, lowStockAlerts: true, customers: true }));
      expect(await applyFreePlanIfUnlicensed()).toBe(false);

      // The pharmacy then switches Customers off, and it stays off
      backend.savedFeatures.customers = false;
      expect(await applyFreePlanIfUnlicensed()).toBe(false);
      expect(backend.savedFeatures.customers).toBe(false);
      expect(featureWrites()).toHaveLength(0);
    });

    it.each([
      ['unreadable', '{"customers":tr'],
      ['not a list of features', '[]'],
    ])('leaves the pharmacy\'s features alone when its record of the last free plan is %s', async (_, damaged) => {
      store.pms_free_plan_applied = damaged;
      const mine = { ...TIER_FEATURES.basic, customers: true, barcodeScanning: false };
      useBackend({ savedFeatures: mine });
      licenseApi.getLicensePlans.mockResolvedValue(plansResponse({ stockAdjustments: true, barcodeScanning: true }));

      expect(await applyFreePlanIfUnlicensed()).toBe(false);

      expect(featureWrites()).toHaveLength(0);
      expect(backend.savedFeatures).toEqual(mine);
      // It starts again from today's free plan
      expect(JSON.parse(store.pms_free_plan_applied).barcodeScanning).toBe(true);
    });

    it('still gives a PC with no saved features the free plan when that record is damaged', async () => {
      store.pms_free_plan_applied = '{"customers":tr';
      licenseApi.getLicensePlans.mockResolvedValue(plansResponse());

      expect(await applyFreePlanIfUnlicensed()).toBe(true);
      expect(backend.savedFeatures).toMatchObject({ lowStockAlerts: true });
    });

    it('tries again later if the features could not be saved', async () => {
      useBackend({ canSaveSettings: false });
      licenseApi.getLicensePlans.mockResolvedValue(plansResponse());

      // This session gets the free plan, but it was not saved
      expect(await applyFreePlanIfUnlicensed()).toBe(true);
      expect(backend.savedFeatures).toBeNull();

      backend.canSaveSettings = true;
      await applyFreePlanIfUnlicensed();
      expect(backend.savedFeatures).toMatchObject({ lowStockAlerts: true });
    });
  });

  describe('deactivation', () => {
    it('puts the PC back on the free plan from the admin platform', async () => {
      await reachServer();
      store.pms_license_key = 'GOLD-AAAA-BBBB-CCCC-DDDD';
      useBackend({ license: { id: 'l1', tier: 'basic', plan_code: 'gold_tier', status: 'active', activation_id: 'act-1' } });
      licenseApi.deactivateLicense.mockResolvedValue({ success: true });

      await deactivateLicense();

      expect(backend.savedFeatures).toMatchObject({ lowStockAlerts: true, customers: false, backupRestore: false });
      expect(store.pms_license_key).toBeUndefined();
      // Already on the free plan: nothing to change at the next start
      backend.license = null;
      expect(await applyFreePlanIfUnlicensed({ refresh: false })).toBe(false);
    });
  });

  describe('mergeFreePlanChanges', () => {
    it('changes only the features the free plan changed, and adds missing ones', () => {
      const previous = { customers: false, lowStockAlerts: false };
      const plan = { customers: false, lowStockAlerts: true };
      const stored = { customers: true };

      const next = mergeFreePlanChanges(stored, previous, plan);

      expect(next.customers).toBe(true);
      expect(next.lowStockAlerts).toBe(true);
      expect(next.backupRestore).toBe(false);
      expect(stored).toEqual({ customers: true });
    });
  });
});
