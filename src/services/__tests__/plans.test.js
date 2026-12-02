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
  planForFeature,
  featureLockReason,
  refreshStalePlans,
  resetStalePlansRefresh,
  STALE_PLANS_MS,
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
      // The free plan as recorded: 50 products, stock adjustments, no alerts
      expect(builtin.plans[0].limits).toEqual({ users: 1, branches: 1, products: 50 });
      const byKey = Object.fromEntries(builtin.groups.flatMap((g) => g.features).map((f) => [f.key, f.byPlan]));
      expect(byKey.stockAdjustments.basic).toBe(true);
      expect(byKey.expiryAlerts.basic).toBe(false);
      expect(byKey.lowStockAlerts).toEqual({ basic: false, standard: true, professional: true, enterprise: true });
      // Sales analytics from Standard up in the recorded plans
      expect(byKey.salesAnalytics).toEqual({ basic: false, standard: true, professional: true, enterprise: true });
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

      expect(free).toMatchObject({ code: 'BASIC', name: 'Basic', limits: { users: 1, branches: 1, products: 50 } });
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

  // The plans as the live licence server had them when the snapshot was
  // recorded: Standard (500) lacks the analytics, Professional (1200) has
  // everything, plus a custom plan
  const offer = (extra = []) =>
    normalizePlans({
      plans: [
        { code: 'BASIC', name: 'Basic', price: '0', features: { expiryAlerts: true, lowStockAlerts: true } },
        { code: 'STANDARD', name: 'Standard', price: '500', features: { expiryAlerts: true, dashboardAnalytics: true, salesRefund: true } },
        { code: 'PROFESSIONAL', name: 'Professional', price: '1200', features: { expiryAlerts: true, dashboardAnalytics: true, salesRefund: true, salesAnalytics: true, auditLog: true } },
        { code: 'ENTERPRISE', name: 'Enterprise', price: '3000', features: { expiryAlerts: true, dashboardAnalytics: true, salesRefund: true, salesAnalytics: true, auditLog: true } },
        ...extra,
      ],
      features: [],
    });

  describe('planForFeature', () => {
    it('names the cheapest plan that includes the feature', () => {
      expect(planForFeature('dashboardAnalytics', offer(), { currentPlanCode: 'basic' }).name).toBe('Standard');
      expect(planForFeature('salesAnalytics', offer(), { currentPlanCode: 'basic' }).name).toBe('Professional');
    });

    it('never names the pharmacy\'s own plan: a Standard pharmacy is pointed to Professional for sales analytics', () => {
      expect(planForFeature('salesAnalytics', offer(), { currentPlanCode: 'STANDARD' }).name).toBe('Professional');
      // Standard has dashboard analytics, but a Standard pharmacy can't be told to buy Standard
      expect(planForFeature('dashboardAnalytics', offer(), { currentPlanCode: 'standard' }).name).toBe('Professional');
    });

    it('prefers a plan that costs at least the current one over a cheaper plan that has the feature', () => {
      // A custom plan cheaper than Professional that has audit logs
      const comparison = offer([{ code: 'GOLD_TIER', name: 'Gold', price: '800', features: { auditLog: true } }]);

      // From Basic: the cheapest, Gold
      expect(planForFeature('auditLog', comparison, { currentPlanCode: 'basic' }).name).toBe('Gold');
      // From Professional (1200) without it (say the admin changed it): Enterprise, not the cheaper Gold
      const noAudit = offer([{ code: 'GOLD_TIER', name: 'Gold', price: '800', features: { auditLog: true } }]);
      noAudit.plans.find((plan) => plan.id === 'professional').features.auditLog = false;
      expect(planForFeature('auditLog', noAudit, { currentPlanCode: 'professional' }).name).toBe('Enterprise');
    });

    it('falls back to the cheapest plan when none costs at least the current plan', () => {
      const comparison = offer();
      comparison.plans.find((plan) => plan.id === 'enterprise').features.auditLog = false;

      expect(planForFeature('auditLog', comparison, { currentPlanCode: 'enterprise' }).name).toBe('Professional');
    });

    it('takes the admin platform\'s order for plans at the same price, and plans without a price last', () => {
      const comparison = normalizePlans({
        plans: [
          { code: 'BASIC', price: '0', features: {} },
          { code: 'ASK_US', name: 'Ask us', features: { auditLog: true } },
          { code: 'SILVER', name: 'Silver', price: '700', features: { auditLog: true } },
          { code: 'BRONZE', name: 'Bronze', price: '700', features: { auditLog: true } },
        ],
        features: [],
      });

      expect(planForFeature('auditLog', comparison, { currentPlanCode: 'basic' }).name).toBe('Silver');
      comparison.plans.splice(2, 2);
      expect(planForFeature('auditLog', comparison, { currentPlanCode: 'basic' }).name).toBe('Ask us');
    });

    it('is null when no other plan includes the feature, or there are no plans', () => {
      expect(planForFeature('backupRestore', offer(), { currentPlanCode: 'basic' })).toBeNull();
      expect(planForFeature('salesAnalytics', null)).toBeNull();
      expect(planForFeature('salesAnalytics', { plans: [] })).toBeNull();
    });

    it('works without knowing the current plan (any plan with the feature)', () => {
      expect(planForFeature('salesRefund', offer()).name).toBe('Standard');
    });

    it('names the cheapest plan with the feature above the pharmacy\'s own, on the built-in plans', () => {
      const builtin = builtinComparison();

      for (const key of ['inventoryReports', 'periodComparison', 'advancedReporting', 'fefoRecommendations', 'auditLog', 'dashboardAnalytics', 'salesRefund']) {
        expect(planForFeature(key, builtin, { currentPlanCode: 'standard' })?.name).toBe('Professional');
      }
      for (const key of ['salesAnalytics', 'barcodeScanning', 'cashReconciliation', 'expiryAlerts']) {
        expect(planForFeature(key, builtin, { currentPlanCode: 'basic' })?.name).toBe('Standard');
      }
      // The purchasing features are in Professional since 2026-12-02 (and in Enterprise)
      for (const key of ['purchaseOrders', 'suppliers', 'goodsReceiving', 'supplierInvoicing']) {
        expect(planForFeature(key, builtin, { currentPlanCode: 'standard' })?.name).toBe('Professional');
      }
    });
  });

  describe('featureLockReason', () => {
    it('says a feature the plan includes is switched off, and any other is not in the plan', () => {
      const entitlement = { known: true, features: { expiryAlerts: true, auditLog: false } };

      expect(featureLockReason('expiryAlerts', entitlement)).toBe('switched_off');
      expect(featureLockReason('auditLog', entitlement)).toBe('not_in_plan');
      expect(featureLockReason('salesAnalytics', entitlement)).toBe('not_in_plan');
    });

    it('is unknown while the plan loads, or when its features are not known', () => {
      expect(featureLockReason('expiryAlerts', undefined)).toBe('unknown');
      expect(featureLockReason('expiryAlerts', { known: false, features: { expiryAlerts: true } })).toBe('unknown');
      expect(featureLockReason('expiryAlerts', { known: true, features: null })).toBe('unknown');
    });
  });

  describe('refreshStalePlans', () => {
    beforeEach(() => {
      resetStalePlansRefresh();
    });

    const NOW = Date.parse('2026-11-17T12:00:00.000Z');
    const cacheFrom = (store, when) => {
      store.pms_plan_comparison = JSON.stringify({ fetchedAt: new Date(when).toISOString(), response: serverResponse });
    };

    it('leaves a copy of the plans younger than 7 days alone', async () => {
      const store = useWorkingLocalStorage();
      cacheFrom(store, NOW - STALE_PLANS_MS + 60 * 1000);

      expect(await refreshStalePlans(NOW)).toBeNull();
      expect(getLicensePlans).not.toHaveBeenCalled();
    });

    it('asks the licence server again for an old copy, a missing one or one dated in the future, once per session', async () => {
      const store = useWorkingLocalStorage();
      cacheFrom(store, NOW - STALE_PLANS_MS - 1);
      getLicensePlans.mockResolvedValue(serverResponse);

      const fresh = await refreshStalePlans(NOW);
      expect(fresh.source).toBe('server');
      expect(getLicensePlans).toHaveBeenCalledTimes(1);

      // Once per session, whatever happens next
      cacheFrom(store, NOW + 24 * 60 * 60 * 1000);
      await refreshStalePlans(NOW);
      expect(getLicensePlans).toHaveBeenCalledTimes(1);

      resetStalePlansRefresh();
      await refreshStalePlans(NOW);
      expect(getLicensePlans).toHaveBeenCalledTimes(2);

      resetStalePlansRefresh();
      delete store.pms_plan_comparison;
      await refreshStalePlans(NOW);
      expect(getLicensePlans).toHaveBeenCalledTimes(3);
    });

    it('resolves to null, without throwing, when the server can\'t be reached', async () => {
      useWorkingLocalStorage();
      getLicensePlans.mockRejectedValue(new Error('offline'));

      expect(await refreshStalePlans(NOW)).toBeNull();
    });
  });
});
