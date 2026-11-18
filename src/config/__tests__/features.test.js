import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// This session's features: kept until the backend changes them, and sent to
// the feature hooks (sidebar, till) only when they really changed
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api, api }));

import {
  FEATURES_CHANGED_EVENT,
  clearFeatureCache,
  getFeatureConfig,
  refreshFeatureConfig,
  updateFeatureConfig,
} from '../features';
import { builtinPlan } from '../builtinPlans';

const PAID = { barcodeScanning: true, cartHolding: true, customers: true };
const featuresAnswer = (features) => ({ success: true, data: { features } });
const unavailable = () => Object.assign(new Error('The backend is busy'), { status: 503 });

describe('Features in this session', () => {
  let events;
  const onChanged = (event) => events.push(event.detail);

  beforeEach(async () => {
    clearFeatureCache();
    api.get.mockReset();
    api.post.mockReset();
    // The session started with a paid plan's features
    api.get.mockResolvedValue(featuresAnswer(PAID));
    expect(await getFeatureConfig()).toEqual(PAID);
    api.get.mockReset();
    events = [];
    window.addEventListener(FEATURES_CHANGED_EVENT, onChanged);
  });

  afterEach(() => {
    window.removeEventListener(FEATURES_CHANGED_EVENT, onChanged);
    clearFeatureCache();
  });

  describe('refreshFeatureConfig (after a licence check, the free plan, an activation)', () => {
    it('sends the new features to the feature hooks', async () => {
      api.get.mockResolvedValue(featuresAnswer({ ...PAID, cartHolding: false }));

      expect(await refreshFeatureConfig()).toEqual({ ...PAID, cartHolding: false });

      expect(events).toEqual([{ ...PAID, cartHolding: false }]);
      expect(await getFeatureConfig()).toEqual({ ...PAID, cartHolding: false });
    });

    it('keeps the session\'s features when they can\'t be read (never the built-in Basic plan)', async () => {
      api.get.mockRejectedValue(unavailable());

      expect(await refreshFeatureConfig()).toEqual(PAID);

      expect(events).toEqual([]);
      expect(await getFeatureConfig()).toEqual(PAID);
      // Answered from the session's copy, without asking the backend again
      expect(api.get).toHaveBeenCalledTimes(1);
    });

    it('keeps the session\'s features when the answer has none', async () => {
      api.get.mockResolvedValue({ success: true, data: {} });

      expect(await refreshFeatureConfig()).toEqual(PAID);

      expect(events).toEqual([]);
      expect(await getFeatureConfig()).toEqual(PAID);
    });

    it('sends nothing when the session has no features yet and they can\'t be read', async () => {
      clearFeatureCache();
      api.get.mockRejectedValue(unavailable());

      await refreshFeatureConfig();

      expect(events).toEqual([]);
    });
  });

  describe('updateFeatureConfig (Settings > Features > Save)', () => {
    it('uses the new switches in this session once they are saved', async () => {
      api.post.mockResolvedValue({ success: true, data: {} });

      expect(await updateFeatureConfig({ ...PAID, cartHolding: false })).toBe(true);

      expect(api.post).toHaveBeenCalledWith('/system-settings', {
        setting_key: 'feature_config',
        setting_value: JSON.stringify({ ...PAID, cartHolding: false }),
        setting_type: 'json',
      });
      expect(events).toEqual([{ ...PAID, cartHolding: false }]);
      expect(await getFeatureConfig()).toEqual({ ...PAID, cartHolding: false });
    });

    it('changes nothing in this session when the save is refused', async () => {
      // A pharmacist can open the Features tab (settings.view) but may not
      // save it (no settings.edit_general)
      api.post.mockRejectedValue(Object.assign(new Error('Forbidden'), { status: 403 }));

      expect(await updateFeatureConfig({ cartHolding: false, barcodeScanning: true })).toBe(false);

      expect(events).toEqual([]);
      expect(await getFeatureConfig()).toEqual(PAID);
      expect(api.get).not.toHaveBeenCalled();
    });
  });

  describe('a pharmacy whose features were never saved (a new PC)', () => {
    beforeEach(() => {
      clearFeatureCache();
      api.get.mockResolvedValue(featuresAnswer(null));
    });

    it('uses the built-in free plan (the plans snapshot) until the PC reaches the licence server', async () => {
      const features = await getFeatureConfig();

      expect(features).toEqual(builtinPlan('BASIC').features);
      // The free plan includes expiry and low-stock alerts: their pages must not be locked
      expect(features).toMatchObject({ expiryAlerts: true, lowStockAlerts: true, stockAdjustments: true, backupRestore: false });
    });

    it('uses the licence server\'s last answer for the free plan once the PC has one', async () => {
      const cached = {
        fetchedAt: '2026-11-01T00:00:00.000Z',
        response: {
          plans: [{ code: 'BASIC', name: 'Starter', limits: { maxUsers: 1, maxBranches: 1, maxProducts: 100 }, features: { stockAdjustments: true } }],
          features: [],
        },
      };
      localStorage.getItem.mockImplementation((key) => (key === 'pms_plan_comparison' ? JSON.stringify(cached) : null));

      expect(await getFeatureConfig()).toMatchObject({ stockAdjustments: true, expiryAlerts: false, lowStockAlerts: false });
    });
  });
});
