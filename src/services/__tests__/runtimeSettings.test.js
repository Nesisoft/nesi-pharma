import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../api/client', () => ({ default: { get: vi.fn() } }));

import api from '../../api/client';
import {
  getRuntimeSettings,
  clearRuntimeSettingsCache,
  notifySettingsChanged,
  SETTINGS_CHANGED_EVENT,
} from '../runtimeSettings';

const RUNTIME = {
  requireCashSession: true,
  receipt: { pharmacyName: 'Test Pharmacy', receiptFooter: 'Get well soon' },
};

// The signed-in user's token (localStorage is a mock in the test setup)
let token;

describe('runtime settings', () => {
  beforeEach(() => {
    clearRuntimeSettingsCache();
    api.get.mockReset();
    api.get.mockResolvedValue({ success: true, data: RUNTIME });
    token = 'token-1';
    localStorage.getItem.mockImplementation((key) => (key === 'auth_token' ? token : null));
  });

  afterEach(() => {
    localStorage.getItem.mockReset();
  });

  it('reads GET /settings/runtime, which every signed-in role may read', async () => {
    expect(await getRuntimeSettings()).toEqual(RUNTIME);
    expect(api.get).toHaveBeenCalledWith('/settings/runtime');
  });

  it('asks the server once for the same user, and again when asked to refresh', async () => {
    await getRuntimeSettings();
    await getRuntimeSettings();
    expect(api.get).toHaveBeenCalledTimes(1);

    await getRuntimeSettings({ refresh: true });
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it('shares one request between screens asking at the same time', async () => {
    const [a, b] = await Promise.all([getRuntimeSettings(), getRuntimeSettings()]);
    expect(a).toEqual(RUNTIME);
    expect(b).toEqual(RUNTIME);
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it('asks again for another signed-in user', async () => {
    await getRuntimeSettings();
    token = 'token-2';
    await getRuntimeSettings();
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it('throws when the settings cannot be loaded, and keeps nothing', async () => {
    api.get.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { status: 403 }));
    await expect(getRuntimeSettings()).rejects.toThrow('Forbidden');

    api.get.mockResolvedValueOnce({ success: false });
    await expect(getRuntimeSettings()).rejects.toThrow("The pharmacy's settings could not be loaded");

    expect(await getRuntimeSettings()).toEqual(RUNTIME);
    expect(api.get).toHaveBeenCalledTimes(3);
  });

  it('reads them again after Settings saved, and tells open screens', async () => {
    const listener = vi.fn();
    window.addEventListener(SETTINGS_CHANGED_EVENT, listener);
    try {
      await getRuntimeSettings();
      notifySettingsChanged();
      expect(listener).toHaveBeenCalledTimes(1);

      await getRuntimeSettings();
      expect(api.get).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener(SETTINGS_CHANGED_EVENT, listener);
    }
  });
});
