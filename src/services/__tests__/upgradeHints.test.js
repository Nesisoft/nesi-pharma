import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../license', () => ({ getCurrentLicense: vi.fn() }));

import { getCurrentLicense } from '../license';
import {
  FEATURES_LINK,
  PLANS_LINK,
  clearPlanEntitlement,
  getPlanEntitlement,
  planTitle,
  upgradeHint,
} from '../upgradeHints';
import { builtinComparison, normalizePlans } from '../plans';
import { FEATURES_CHANGED_EVENT } from '@/config/features';

// The plans recorded from the licence server (backend/src/constants/plansSnapshot.json):
// Standard has no sales analytics, Professional has everything
const comparison = builtinComparison();
const standard = { planCode: 'standard', known: true, features: { salesRefund: true, dashboardAnalytics: true, expiryAlerts: true, auditLog: false } };
const admin = { canSeePlans: true, canSwitchOn: true };
const cashier = { canSeePlans: false, canSwitchOn: false };

describe('Upgrade messages', () => {
  describe('a feature the plan does not include', () => {
    it('names the plan that includes it, for a paying Standard pharmacy too, and links an admin to the plans', () => {
      const hint = upgradeHint('salesAnalytics', { entitlement: standard, comparison, ...admin });

      expect(hint).toMatchObject({
        reason: 'not_in_plan',
        pending: false,
        planName: 'Professional',
        message: 'Sales Analytics is included in the Professional plan.',
        action: { label: 'See plans', to: PLANS_LINK },
        note: null,
      });
      expect(hint.text).toBe('Sales Analytics is included in the Professional plan. Compare the plans in Settings > License.');
      expect(hint.text).not.toMatch(/or higher|upgrade/i);
    });

    it('tells a user who can\'t open Settings what to ask, with no link', () => {
      const hint = upgradeHint('dashboardAnalytics', { entitlement: { ...standard, planCode: 'basic', features: {} }, comparison, ...cashier });

      expect(hint.message).toBe('Dashboard Analytics is included in the Professional plan.');
      expect(hint.action).toBeNull();
      expect(hint.note).toBe('Ask your administrator about the Professional plan.');
      expect(hint.text).toBe('Dashboard Analytics is included in the Professional plan. Ask your administrator about the Professional plan.');
    });

    it('uses the plans table\'s name for the feature, and the page\'s name when it has its own', () => {
      expect(upgradeHint('auditLog', { entitlement: standard, comparison, ...admin }).message).toBe(
        'Audit Log is included in the Professional plan.'
      );
      expect(
        upgradeHint('advancedReporting', { entitlement: standard, comparison, ...admin, subject: 'Product Performance' }).message
      ).toBe('Product Performance is included in the Professional plan.');
    });

    it('blames the licence, not the plan, while licence enforcement has the pharmacy on the free plan', () => {
      const downgraded = { planCode: 'professional', known: true, downgraded: true, features: { stockAdjustments: true } };

      const hint = upgradeHint('salesAnalytics', { entitlement: downgraded, comparison, ...admin });
      expect(hint).toMatchObject({
        reason: 'not_in_plan',
        message: 'Sales Analytics is switched off while this pharmacy\'s licence is on the free plan.',
        action: { label: 'Open licence settings', to: PLANS_LINK },
        note: null,
      });
      expect(upgradeHint('salesAnalytics', { entitlement: downgraded, comparison, ...cashier }).note).toBe('Ask your administrator about the licence.');
    });

    it('says "a higher plan" when no plan on offer includes it', () => {
      const hint = upgradeHint('salesAnalytics', { entitlement: standard, comparison: { plans: [], groups: [] }, ...cashier });

      expect(hint.planName).toBeNull();
      expect(hint.message).toBe('Sales Analytics is included in a higher plan.');
      expect(hint.note).toBe('Ask your administrator about a higher plan.');
    });

    it('does not say "plan" twice for a plan named "... Plan"', () => {
      const custom = normalizePlans({
        plans: [{ code: 'PREMIUM', name: 'Premium Plan', price: '900', features: { salesAnalytics: true } }],
        features: [],
      });

      expect(upgradeHint('salesAnalytics', { entitlement: standard, comparison: custom, ...admin }).message).toBe(
        'Sales Analytics is included in the Premium Plan.'
      );
      expect(planTitle('Gold')).toBe('Gold plan');
      expect(planTitle('Premium Plan')).toBe('Premium Plan');
    });
  });

  describe('a feature the plan includes but that is switched off', () => {
    const plan = { planCode: 'professional', known: true, features: { auditLog: true, advancedReporting: true, expiryAlerts: true } };

    it('sends an admin to switch it on in Settings > Features, instead of asking them to upgrade', () => {
      const hint = upgradeHint('auditLog', { entitlement: plan, comparison, ...admin });

      expect(hint).toMatchObject({
        reason: 'switched_off',
        planName: null,
        message: 'Audit Logging is switched off in Settings > Features.',
        action: { label: 'Switch it on', to: FEATURES_LINK },
      });
      expect(hint.text).not.toMatch(/plan/i);
    });

    it('offers the switch only to users who can save it (settings.edit_general)', () => {
      // settings.manage_features alone can't save the features yet
      const hint = upgradeHint('auditLog', { entitlement: plan, comparison, canSeePlans: true, canSwitchOn: false });

      expect(hint.action).toBeNull();
      expect(hint.note).toBe('Ask your administrator to switch it on.');
    });

    it('names the feature a page needs when the page has its own name', () => {
      expect(
        upgradeHint('advancedReporting', { entitlement: plan, comparison, ...admin, subject: 'Product Performance' }).message
      ).toBe('Product Performance needs Advanced Reporting, which is switched off in Settings > Features.');
    });

    it('never sends anyone to Settings > Features for a feature that has no switch there', () => {
      // The free plan includes expiry alerts; Settings > Features has no switch
      // for them. Off on a PC that hasn't applied the free plan from the
      // licence server yet: Settings > License does that while online.
      const hint = upgradeHint('expiryAlerts', { entitlement: plan, comparison, ...admin, subject: 'Expiry Alerts' });

      expect(hint.reason).toBe('switched_off');
      expect(hint.message).toBe('Expiry Alerts is included in your plan but is switched off on this PC.');
      expect(hint.action).toEqual({ label: 'Open Settings > License', to: PLANS_LINK });
      expect(hint.note).toBe(
        'Open Settings > License while this PC is connected to the internet to bring your plan\'s features up to date. If it stays off, contact support.'
      );
      expect(hint.text).not.toMatch(/Settings > Features|upgrade|Standard/i);

      const others = upgradeHint('expiryAlerts', { entitlement: plan, comparison, ...cashier, subject: 'Expiry Alerts' });
      expect(others.action).toBeNull();
      expect(others.note).toBe('Ask your administrator to open Settings > License while this PC is connected to the internet.');
    });
  });

  describe('a plan that is not known', () => {
    it('never names a plan while the pharmacy\'s plan is loading, and says it is pending', () => {
      const hint = upgradeHint('salesAnalytics', { entitlement: undefined, comparison, ...admin });

      expect(hint).toMatchObject({
        reason: 'unknown',
        pending: true,
        planName: null,
        message: 'Sales Analytics is not switched on for this pharmacy.',
        action: { label: 'See plans', to: PLANS_LINK },
      });
    });

    it('never names a plan for a custom plan this PC has never seen', () => {
      const hint = upgradeHint('salesAnalytics', {
        entitlement: { planCode: 'gold_tier', known: false, features: {} },
        comparison,
        ...cashier,
      });

      expect(hint.pending).toBe(false);
      expect(hint.message).not.toMatch(/Professional|Standard|plan\./);
      expect(hint.note).toBe('Ask your administrator about it.');
    });
  });
});

describe('The pharmacy\'s plan for the messages', () => {
  beforeEach(() => {
    clearPlanEntitlement();
    getCurrentLicense.mockReset();
  });

  it('is read once per session from the licence, and again after the features change', async () => {
    getCurrentLicense.mockResolvedValue({ planCode: 'standard', features: { salesRefund: true }, featuresKnown: true });

    expect(await getPlanEntitlement()).toEqual({ planCode: 'standard', features: { salesRefund: true }, known: true, downgraded: false });
    await getPlanEntitlement();
    expect(getCurrentLicense).toHaveBeenCalledTimes(1);

    // An activation, a licence check or the free plan changed the features
    getCurrentLicense.mockResolvedValue({ planCode: 'professional', features: { salesAnalytics: true }, featuresKnown: true });
    window.dispatchEvent(new CustomEvent(FEATURES_CHANGED_EVENT, { detail: {} }));

    expect((await getPlanEntitlement()).planCode).toBe('professional');
    expect(getCurrentLicense).toHaveBeenCalledTimes(2);
  });

  it('asks again next time when the plan could not be known (e.g. the backend was busy)', async () => {
    getCurrentLicense.mockResolvedValueOnce({ planCode: 'basic', features: {}, featuresKnown: false });
    getCurrentLicense.mockResolvedValueOnce({ planCode: 'basic', features: { expiryAlerts: true }, featuresKnown: true });

    expect((await getPlanEntitlement()).known).toBe(false);
    expect((await getPlanEntitlement()).known).toBe(true);
    expect(getCurrentLicense).toHaveBeenCalledTimes(2);
  });

  it('is not known, without throwing, when the licence can\'t be read', async () => {
    getCurrentLicense.mockRejectedValue(new Error('Backend not ready'));

    expect(await getPlanEntitlement()).toEqual({ planCode: null, features: null, known: false, downgraded: false });
  });
});
