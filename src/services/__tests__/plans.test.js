import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../licenseApi', () => ({
  getLicensePlans: vi.fn(),
}));

import { getLicensePlans } from '../licenseApi';
import {
  normalizePlans,
  builtinComparison,
  getPlanComparison,
  getPlanComparisonSync,
  getCachedPlan,
  getFreePlan,
  currentFreePlan,
  planDisplayName,
} from '../plans';
import { APP_FEATURE_KEYS } from '@/config/features';
import { BUILTIN_RECORDED_AT, builtinPlan } from '@/config/builtinPlans';

// What GET /api/public/license/plans answers (admin platform)
const serverResponse = {
  plans: [
    {
      code: 'BASIC',
      name: 'Starter',
      description: 'Starter',
      limits: { maxUsers: 1, maxBranches: 1, maxProducts: 500 },
      features: { backupRestore: false, customers: false, lowStockAlerts: true, prioritySupport: false, expiryTracking: true },
    },
    {
      code: 'GOLD_TIER',
      name: 'Gold',
      description: null,
      limits: { maxUsers: 10, maxBranches: 3, maxProducts: -1 },
      features: { backupRestore: true, customers: true, prioritySupport: false },
    },
    {
      code: 'ENTERPRISE',
      name: 'Enterprise',
      limits: { maxUsers: -1, maxBranches: -1, maxProducts: -1 },
      features: { backupRestore: true, customers: true, prioritySupport: true, auditLog: true },
    },
  ],
  features: [
    // Not features of this app: left out of the table
    { key: 'prioritySupport', name: 'Priority Support', description: '24/7 support', category: 'support' },
    { key: 'newThing', name: 'New Thing', category: 'loyalty_programs' },
    { key: 'backupRestore', name: 'Backup & Restore', description: 'Database backup and restore', category: 'system' },
    { key: 'customers', name: 'Customer Management', description: null, category: 'sales' },
    // An app feature the admin platform files under a category this app doesn't know
    { key: 'auditLog', name: 'Audit Log', category: 'compliance_tools' },
  ],
};

function useWorkingLocalStorage() {
  const store = {};
  localStorage.getItem.mockImplementation((key) => (key in store ? store[key] : null));
  localStorage.setItem.mockImplementation((key, value) => {
    store[key] = String(value);
  });
  return store;
}

describe('Plans service', () => {
  beforeEach(() => {
    getLicensePlans.mockReset();
  });

  describe('normalizePlans', () => {
    it('shows the server\'s plans, in its order, with any plan code', () => {
      const { plans } = normalizePlans(serverResponse);

      expect(plans.map((p) => [p.id, p.name])).toEqual([
        ['basic', 'Starter'],
        ['gold_tier', 'Gold'],
        ['enterprise', 'Enterprise'],
      ]);
      expect(plans[2].limits).toEqual({ users: -1, branches: -1, products: -1 });
      expect(plans[1].description).toBe('');
    });

    it('treats a missing limit as unknown, not as zero', () => {
      const { plans } = normalizePlans({ plans: [{ code: 'BASIC', limits: { maxUsers: null } }] });

      expect(plans[0].limits).toEqual({ users: null, branches: null, products: null });
    });

    it('lists only features this app has, grouped by category, known categories first', () => {
      const { groups } = normalizePlans(serverResponse);

      expect(groups.map((g) => [g.id, g.name])).toEqual([
        ['sales', 'Sales & POS'],
        ['system', 'Security & system'],
        ['compliance_tools', 'Compliance Tools'],
      ]);
      const keys = groups.flatMap((g) => g.features).map((f) => f.key);
      expect(keys).not.toContain('prioritySupport');
      expect(keys).not.toContain('newThing');
      expect(keys.every((key) => APP_FEATURE_KEYS.includes(key))).toBe(true);
    });

    it('marks each feature for each plan, and anything not switched on as not included', () => {
      const { groups } = normalizePlans(serverResponse);
      const byKey = Object.fromEntries(groups.flatMap((g) => g.features).map((f) => [f.key, f.byPlan]));

      expect(byKey.backupRestore).toEqual({ basic: false, gold_tier: true, enterprise: true });
      // Missing from a plan's switches: not included
      expect(byKey.auditLog).toEqual({ basic: false, gold_tier: false, enterprise: true });
    });

    it('refuses an answer with no plans, so the page falls back', () => {
      expect(() => normalizePlans({ plans: [], features: [] })).toThrow();
      expect(() => normalizePlans(null)).toThrow();
      expect(() => normalizePlans({ plans: [{ name: 'No code' }] })).toThrow();
    });
  });

  describe('builtinComparison', () => {
    it('is the plans recorded from the licence server, with the date they were recorded', () => {
      const builtin = builtinComparison();

      expect(builtin.source).toBe('builtin');
      expect(builtin.fetchedAt).toBe(BUILTIN_RECORDED_AT);
      expect(builtin.plans.map((p) => p.id)).toEqual(['basic', 'standard', 'professional', 'enterprise']);
      // The free plan has 500 products and the alerts (the old built-in rows said 50, and no alerts)
      expect(builtin.plans[0].limits).toEqual({ users: 1, branches: 1, products: 500 });
      const byKey = Object.fromEntries(builtin.groups.flatMap((g) => g.features).map((f) => [f.key, f.byPlan]));
      expect(byKey.expiryAlerts.basic).toBe(true);
      expect(byKey.lowStockAlerts.basic).toBe(true);
      // Standard has no sales analytics in the recorded plans
      expect(byKey.salesAnalytics).toEqual({ basic: false, standard: false, professional: true, enterprise: true });
    });
  });

  describe('normalizePlans prices', () => {
    it('keeps each plan\'s price, currency and the admin platform\'s order', () => {
      const { plans } = normalizePlans({
        plans: [
          { code: 'BASIC', price: '0', currency: 'GHS' },
          { code: 'STANDARD', price: '500.50', currency: 'GHS' },
          { code: 'CUSTOM', price: 'call us' },
          { code: 'OTHER' },
        ],
      });

      expect(plans.map((p) => [p.code, p.price, p.currency, p.order])).toEqual([
        ['BASIC', 0, 'GHS', 0],
        ['STANDARD', 500.5, 'GHS', 1],
        ['CUSTOM', null, '', 2],
        ['OTHER', null, '', 3],
      ]);
    });
  });

  describe('currentFreePlan', () => {
    it('is the built-in BASIC plan before the PC first reaches the server', () => {
      useWorkingLocalStorage();

      const free = currentFreePlan();

      expect(free).toMatchObject({ code: 'BASIC', name: 'Basic', limits: { users: 1, branches: 1, products: 500 } });
      expect(free.features).toEqual(builtinPlan('BASIC').features);
    });

    it('is the licence server\'s last answer once there is one, however old (never the built-in plan over it)', async () => {
      const store = useWorkingLocalStorage();
      getLicensePlans.mockResolvedValue(serverResponse);
      await getPlanComparison();
      // An old answer
      const cached = JSON.parse(store.pms_plan_comparison);
      store.pms_plan_comparison = JSON.stringify({ ...cached, fetchedAt: '2020-01-01T00:00:00.000Z' });

      const free = currentFreePlan();

      expect(free).toMatchObject({ code: 'BASIC', name: 'Starter' });
      // The server's BASIC (Starter) has no expiry alerts; the built-in one has
      expect(free.features.expiryAlerts).toBe(false);
      expect(getPlanComparisonSync().source).toBe('cache');
    });
  });

  describe('getPlanComparison', () => {
    it('uses the licence server and keeps its answer for offline use', async () => {
      const store = useWorkingLocalStorage();
      getLicensePlans.mockResolvedValue(serverResponse);

      const comparison = await getPlanComparison();

      expect(comparison.source).toBe('server');
      expect(comparison.plans).toHaveLength(3);
      expect(JSON.parse(store.pms_plan_comparison).response).toEqual(serverResponse);
    });

    it('falls back to the last answer when the server can\'t be reached', async () => {
      useWorkingLocalStorage();
      getLicensePlans.mockResolvedValueOnce(serverResponse);
      await getPlanComparison();
      getLicensePlans.mockRejectedValueOnce(new Error('Failed to fetch'));

      const comparison = await getPlanComparison();

      expect(comparison.source).toBe('cache');
      expect(comparison.fetchedAt).toBeTruthy();
      expect(comparison.plans.map((p) => p.id)).toEqual(['basic', 'gold_tier', 'enterprise']);
    });

    it('falls back to the built-in table when the PC has never reached the server', async () => {
      useWorkingLocalStorage();
      getLicensePlans.mockRejectedValue(new Error('Failed to fetch'));

      const comparison = await getPlanComparison();

      expect(comparison.source).toBe('builtin');
    });

    it('does not keep an answer without plans, and ignores a damaged copy', async () => {
      const store = useWorkingLocalStorage();
      getLicensePlans.mockResolvedValue({ plans: [], features: [] });

      expect((await getPlanComparison()).source).toBe('builtin');
      expect(store.pms_plan_comparison).toBeUndefined();

      store.pms_plan_comparison = '{not json';
      expect(getPlanComparisonSync().source).toBe('builtin');
      expect(getFreePlan()).toBeNull();
    });
  });

  describe('plans from the last answer', () => {
    it('finds any plan by code, whatever its case', async () => {
      useWorkingLocalStorage();
      getLicensePlans.mockResolvedValue(serverResponse);
      await getPlanComparison();

      expect(getCachedPlan('GOLD_TIER').name).toBe('Gold');
      expect(getCachedPlan('gold_tier').name).toBe('Gold');
      expect(getCachedPlan('SILVER')).toBeNull();
      expect(getCachedPlan(null)).toBeNull();
    });

    it('names plans as the admin platform does, else built-in, else from the code', async () => {
      useWorkingLocalStorage();
      expect(planDisplayName('gold_tier')).toBe('Gold Tier');
      expect(planDisplayName('professional')).toBe('Professional');
      expect(planDisplayName('')).toBe('');

      getLicensePlans.mockResolvedValue(serverResponse);
      await getPlanComparison();
      expect(planDisplayName('gold_tier')).toBe('Gold');
      expect(planDisplayName('basic')).toBe('Starter');
    });

    it('takes the free plan from the admin platform\'s BASIC plan, with this app\'s features', async () => {
      useWorkingLocalStorage();
      getLicensePlans.mockResolvedValue(serverResponse);
      await getPlanComparison();

      const free = getFreePlan();

      expect(free).toMatchObject({ code: 'BASIC', name: 'Starter', limits: { users: 1, branches: 1, products: 500 } });
      expect(Object.keys(free.features).sort()).toEqual([...APP_FEATURE_KEYS].sort());
      expect(free.features.lowStockAlerts).toBe(true);
      expect(free.features.backupRestore).toBe(false);
      // Features this app doesn't have are left out
      expect(free.features).not.toHaveProperty('expiryTracking');
    });

    it('has no free plan before the PC first reaches the server, or if BASIC is not on offer', async () => {
      useWorkingLocalStorage();
      expect(getFreePlan()).toBeNull();

      getLicensePlans.mockResolvedValue({ ...serverResponse, plans: serverResponse.plans.slice(1) });
      await getPlanComparison();
      expect(getFreePlan()).toBeNull();
    });
  });
});
