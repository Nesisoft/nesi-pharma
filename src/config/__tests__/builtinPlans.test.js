import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

// The built-in plans are the licence server's answer recorded in
// backend/src/constants/plansSnapshot.json (`npm run plans:snapshot`). Nothing here uses
// the network: `npm run plans:check` compares the snapshot with the live plans.
import { BUILTIN_PLANS_RESPONSE, BUILTIN_RECORDED_AT, builtinPlan } from '../builtinPlans';
import {
  DEFAULT_LICENCE_SERVER,
  PLANS_PATH,
  plansDataProblems,
  snapshotText,
} from '../planSnapshotTools';
import { APP_FEATURE_KEYS, isCompletePlan } from '../features';
import { builtinComparison, normalizePlans } from '@/services/plans';

// Vitest runs from the repository root (vitest.config.js)
const SNAPSHOT_FILE = path.resolve('backend/src/constants/plansSnapshot.json');

const appFeaturesOn = (plan) => APP_FEATURE_KEYS.filter((key) => plan.features[key] === true).sort();

// Features of this app newer than the recorded plans: the admin platform gets
// them in its feature catalogue and Tier Configs first.
// Once it has them, run `npm run plans:snapshot` and empty this list.
const NOT_YET_RECORDED = [];
const RECORDED_APP_FEATURES = APP_FEATURE_KEYS.filter((key) => !NOT_YET_RECORDED.includes(key));

function envProductionValue(name) {
  const file = fs.readFileSync(path.resolve('.env.production'), 'utf8');
  const line = file.split(/\r?\n/).find((entry) => entry.trim().startsWith(`${name}=`));
  return line ? line.slice(line.indexOf('=') + 1).trim() : null;
}

describe('Built-in plans (the plans snapshot)', () => {
  it('is a whole answer this app can use: plans with all three limits, the free plan, every app feature', () => {
    expect(plansDataProblems(BUILTIN_PLANS_RESPONSE)).toEqual(
      NOT_YET_RECORDED.length ? [`The feature catalogue is missing features this app has: ${NOT_YET_RECORDED.join(', ')}.`] : []
    );
    for (const plan of BUILTIN_PLANS_RESPONSE.plans) {
      expect(isCompletePlan(plan.limits)).toBe(true);
    }
    const catalogue = BUILTIN_PLANS_RESPONSE.features.map((feature) => feature.key);
    expect(APP_FEATURE_KEYS.filter((key) => !catalogue.includes(key))).toEqual(NOT_YET_RECORDED);
  });

  it('was recorded from the licence server installed apps use, and says when', () => {
    expect(DEFAULT_LICENCE_SERVER).toBe(envProductionValue('VITE_LICENSE_API_URL'));
    const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8'));
    expect(snapshot.source).toBe(`${DEFAULT_LICENCE_SERVER}${PLANS_PATH}`);
    expect(Number.isNaN(new Date(BUILTIN_RECORDED_AT).getTime())).toBe(false);
  });

  it('is written by the refresh script, not by hand (sorted keys, so a refresh shows only real changes)', () => {
    const text = fs.readFileSync(SNAPSHOT_FILE, 'utf8').replace(/\r\n/g, '\n');
    expect(snapshotText(JSON.parse(text))).toBe(text);
  });

  it('is shown in Settings > License the way a server answer is', () => {
    const builtin = builtinComparison();

    expect(builtin).toEqual({ ...normalizePlans(BUILTIN_PLANS_RESPONSE), source: 'builtin', fetchedAt: BUILTIN_RECORDED_AT });
  });

  // Pins the recorded plans: a refresh of the snapshot changes this test, so
  // the new plans are reviewed (they decide what an offline PC can use and
  // which plan the upgrade messages name)
  it('holds the plans as recorded', () => {
    const summary = Object.fromEntries(
      BUILTIN_PLANS_RESPONSE.plans.map((plan) => {
        const app = builtinPlan(plan.code);
        // pcs: the plan's PC limit on the shop network (maxPcs, -1 = unlimited)
        return [plan.code, { name: app.name, price: plan.price, limits: app.limits, pcs: plan.limits.maxPcs, features: appFeaturesOn(app) }];
      })
    );

    expect(summary).toEqual({
      BASIC: {
        name: 'Basic',
        price: '0',
        limits: { users: 1, branches: 1, products: 50 },
        pcs: -1,
        features: ['stockAdjustments'],
      },
      STANDARD: {
        name: 'Standard',
        price: '999',
        limits: { users: 2, branches: 1, products: 250 },
        pcs: -1,
        features: [
          'backupRestore',
          'barcodeScanning',
          'cashReconciliation',
          'expiryAlerts',
          'lowStockAlerts',
          'multiUser',
          'salesAnalytics',
          'stockAdjustments',
        ],
      },
      // Every feature this app has but Cloud Sync: the purchasing features too
      // since 2026-12-02 and Multi-PC (LAN) since 2026-12-03 (owner's changes
      // in Tier Configs)
      PROFESSIONAL: {
        name: 'Professional',
        price: '2999',
        limits: { users: 9, branches: 3, products: 500 },
        pcs: -1,
        features: RECORDED_APP_FEATURES.filter((key) => key !== 'cloudSync').sort(),
      },
      // Every feature this app has: Cloud Sync (2026-12-08, Enterprise only)
      // and the features this app doesn't have yet
      ENTERPRISE: {
        name: 'Enterprise',
        price: '3999',
        limits: { users: -1, branches: -1, products: -1 },
        pcs: -1,
        features: [...RECORDED_APP_FEATURES].sort(),
      },
    });
  });

  describe('builtinPlan', () => {
    it('gives a plan by code in any case, with every app feature and the limits as the app stores them', () => {
      const basic = builtinPlan('basic');

      expect(basic).toMatchObject({ id: 'basic', code: 'BASIC', name: 'Basic', limits: { users: 1, branches: 1, products: 50 } });
      expect(Object.keys(basic.features).sort()).toEqual([...APP_FEATURE_KEYS].sort());
      // The free plan includes stock adjustments only
      expect(basic.features).toMatchObject({ stockAdjustments: true, expiryAlerts: false, lowStockAlerts: false, backupRestore: false });
      expect(builtinPlan('BASIC')).toEqual(basic);
    });

    it('has no plan the snapshot doesn\'t have', () => {
      expect(builtinPlan('GOLD_TIER')).toBeNull();
      expect(builtinPlan('')).toBeNull();
      expect(builtinPlan(null)).toBeNull();
    });

    it('gives a fresh copy each time, so nobody can change the built-in plans', () => {
      builtinPlan('BASIC').features.customers = true;

      expect(builtinPlan('BASIC').features.customers).toBe(false);
    });
  });

});
