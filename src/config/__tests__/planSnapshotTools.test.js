import { describe, it, expect } from 'vitest';

// The helpers behind `npm run plans:check` / `npm run plans:snapshot`
// (scripts/refresh-plans-snapshot.js). Pure: no network here.
import {
  buildSnapshot,
  canonical,
  describePlanChanges,
  plansDataProblems,
  samePlansData,
  snapshotText,
} from '../planSnapshotTools';
import { APP_FEATURE_KEYS } from '../features';

const catalogue = () => APP_FEATURE_KEYS.map((key) => ({ key, name: key, category: 'sales' }));

const plansData = () => ({
  plans: [
    {
      code: 'BASIC',
      name: 'Basic',
      price: '0',
      currency: 'GHS',
      limits: { maxUsers: 1, maxBranches: 1, maxProducts: 500 },
      features: { stockAdjustments: true, lowStockAlerts: true, apiAccess: false },
    },
    {
      code: 'STANDARD',
      name: 'Standard',
      price: '500',
      currency: 'GHS',
      limits: { maxUsers: 3, maxBranches: 1, maxProducts: 5000 },
      features: { stockAdjustments: true, lowStockAlerts: true, salesRefund: true },
    },
  ],
  features: [...catalogue(), { key: 'apiAccess', name: 'API Access', category: 'enterprise' }],
});

describe('Plans snapshot tools', () => {
  describe('canonical / snapshotText', () => {
    it('sorts object keys but keeps the order of lists (the admin platform\'s display order)', () => {
      expect(JSON.stringify(canonical({ b: 1, a: { d: 1, c: 2 }, list: [{ z: 1, y: 2 }, 3] }))).toBe(
        '{"a":{"c":2,"d":1},"b":1,"list":[{"y":2,"z":1},3]}'
      );
    });

    it('writes "\\n" line endings and a final newline', () => {
      const text = snapshotText(buildSnapshot({ plans: [] }, { source: 'x', recordedAt: 'y' }));

      expect(text).not.toContain('\r');
      expect(text.endsWith('}\n')).toBe(true);
      expect(JSON.parse(text)).toEqual({ source: 'x', recordedAt: 'y', data: { plans: [] } });
    });

    it('treats the same plans with keys in another order as the same', () => {
      const data = plansData();
      const reordered = JSON.parse(JSON.stringify(canonical(data)));

      expect(samePlansData(data, reordered)).toBe(true);
      reordered.plans[1].features.salesRefund = false;
      expect(samePlansData(data, reordered)).toBe(false);
    });
  });

  describe('plansDataProblems', () => {
    it('accepts a whole answer', () => {
      expect(plansDataProblems(plansData())).toEqual([]);
    });

    it('refuses an answer without plans, without the free plan, or with a plan missing a limit', () => {
      expect(plansDataProblems(null)).toEqual(['The answer has no data.']);
      expect(plansDataProblems({ plans: [], features: catalogue() })).toContain('The answer has no plans.');

      const noFree = plansData();
      noFree.plans.shift();
      expect(plansDataProblems(noFree)).toEqual(['The free plan (BASIC) is missing.']);

      const noLimit = plansData();
      delete noLimit.plans[1].limits.maxProducts;
      noLimit.plans[1].limits.maxUsers = '3';
      expect(plansDataProblems(noLimit)).toEqual([
        'STANDARD has no maxUsers limit.',
        'STANDARD has no maxProducts limit.',
      ]);
    });

    it('refuses a catalogue missing a feature this app has (renamed or dropped on the admin platform)', () => {
      const data = plansData();
      data.features = data.features.filter((feature) => feature.key !== 'salesRefund');

      expect(plansDataProblems(data)).toEqual([
        'The feature catalogue is missing features this app has: salesRefund.',
      ]);
    });

    it('refuses plans without a code, name or features, and plans listed twice', () => {
      const data = plansData();
      data.plans.push({ name: 'No code' }, { ...data.plans[1], name: '', features: null });

      expect(plansDataProblems(data)).toEqual([
        'Plan 3 has no code.',
        'STANDARD is listed twice.',
        'STANDARD has no name.',
        'STANDARD has no features.',
      ]);
    });
  });

  describe('describePlanChanges', () => {
    it('has nothing to say when the plans are the same', () => {
      expect(describePlanChanges(plansData(), plansData())).toEqual([]);
    });

    it('lists what a person must review: plans, names, prices, limits and app features', () => {
      const after = plansData();
      after.plans[0].limits.maxProducts = 50;
      after.plans[1].name = 'Silver';
      after.plans[1].price = '650';
      after.plans[1].features.salesRefund = false;
      after.plans[1].features.salesAnalytics = true;
      after.plans.push({ code: 'GOLD_TIER', name: 'Gold', limits: {}, features: {} });

      expect(describePlanChanges(plansData(), after)).toEqual([
        'New plan: Gold (GOLD_TIER)',
        'Basic (BASIC): maxProducts 500 -> 50',
        'Silver (STANDARD): name "Standard" -> "Silver"; price 500 GHS -> 650 GHS; now includes salesAnalytics; no longer includes salesRefund',
      ]);
    });

    it('notices removed and reordered plans', () => {
      const before = plansData();
      before.plans.push({ code: 'PRO', name: 'Pro', limits: {}, features: {} });
      const after = plansData();
      after.plans.reverse();

      expect(describePlanChanges(before, after)).toEqual([
        'Plan removed: Pro (PRO)',
        'Plan order: BASIC, STANDARD -> STANDARD, BASIC',
      ]);
    });

    it('says when only details this app does not use changed', () => {
      const after = plansData();
      after.plans[0].color = '#000000';
      after.plans[0].features.apiAccess = true;

      expect(describePlanChanges(plansData(), after)).toEqual([
        'Only details this app does not use changed (colours, durations or features this app does not have).',
      ]);
    });
  });
});
