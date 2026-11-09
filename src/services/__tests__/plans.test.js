import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../licenseApi', () => ({
  getLicensePlans: vi.fn(),
}));

import { getLicensePlans } from '../licenseApi';
import { normalizePlans, builtinComparison, getPlanComparison, getPlanComparisonSync } from '../plans';

// What GET /api/public/license/plans answers (admin platform)
const serverResponse = {
  plans: [
    {
      code: 'BASIC',
      name: 'Basic',
      description: 'Starter',
      limits: { maxUsers: 1, maxBranches: 1, maxProducts: 500 },
      features: { backupRestore: false, customers: false, prioritySupport: false },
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
      features: { backupRestore: true, customers: true, prioritySupport: true },
    },
  ],
  features: [
    { key: 'prioritySupport', name: 'Priority Support', description: '24/7 support', category: 'support' },
    { key: 'backupRestore', name: 'Backup & Restore', description: 'Database backup and restore', category: 'system' },
    { key: 'customers', name: 'Customer Management', description: null, category: 'sales' },
    { key: 'newThing', name: 'New Thing', category: 'loyalty_programs' },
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
        ['basic', 'Basic'],
        ['gold_tier', 'Gold'],
        ['enterprise', 'Enterprise'],
      ]);
      expect(plans[2].limits).toEqual({ users: -1, branches: -1, products: -1 });
      expect(plans[1].description).toBe('');
    });

    it('groups the features by category, known categories first', () => {
      const { groups } = normalizePlans(serverResponse);

      expect(groups.map((g) => [g.id, g.name])).toEqual([
        ['sales', 'Sales & POS'],
        ['system', 'Security & system'],
        ['support', 'Support'],
        ['loyalty_programs', 'Loyalty Programs'],
      ]);
    });

    it('marks each feature for each plan, and anything not switched on as not included', () => {
      const { groups } = normalizePlans(serverResponse);
      const byKey = Object.fromEntries(groups.flatMap((g) => g.features).map((f) => [f.key, f.byPlan]));

      expect(byKey.backupRestore).toEqual({ basic: false, gold_tier: true, enterprise: true });
      expect(byKey.prioritySupport).toEqual({ basic: false, gold_tier: false, enterprise: true });
      // Not in any plan's switches at all
      expect(byKey.newThing).toEqual({ basic: false, gold_tier: false, enterprise: false });
    });

    it('refuses an answer with no plans, so the page falls back', () => {
      expect(() => normalizePlans({ plans: [], features: [] })).toThrow();
      expect(() => normalizePlans(null)).toThrow();
      expect(() => normalizePlans({ plans: [{ name: 'No code' }] })).toThrow();
    });
  });

  describe('builtinComparison', () => {
    it('is the four built-in plans with their rows', () => {
      const builtin = builtinComparison();

      expect(builtin.source).toBe('builtin');
      expect(builtin.plans.map((p) => p.id)).toEqual(['basic', 'standard', 'professional', 'enterprise']);
      const core = builtin.groups.find((g) => g.id === 'core');
      expect(core.features[0].byPlan).toEqual({ basic: true, standard: true, professional: true, enterprise: true });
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
    });
  });
});
