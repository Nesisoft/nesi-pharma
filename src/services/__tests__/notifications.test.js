import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock('../../api/client', () => ({ default: api, api }));

import {
  normalizeNotificationSettings,
  getNotificationSettings,
  updateNotificationSettings,
  runNotificationChecks,
  checkRequestBody,
  notificationLink,
  NOTIFICATIONS_CHANGED_EVENT,
  DEFAULT_SETTINGS,
} from '../notifications';

// The test setup replaces localStorage with empty mocks: give them a store
function useMemoryStorage() {
  const store = new Map();
  localStorage.getItem.mockImplementation((key) => (store.has(key) ? store.get(key) : null));
  localStorage.setItem.mockImplementation((key, value) => store.set(key, String(value)));
  localStorage.removeItem.mockImplementation((key) => store.delete(key));
}

describe('notification settings', () => {
  beforeEach(() => useMemoryStorage());

  it('drops the old keys and fills in the defaults', () => {
    const settings = normalizeNotificationSettings({
      stockAlerts: { enabled: true, criticalThreshold: 25 },
      actionConfirmations: { enabled: true },
    });
    expect(settings).toEqual({
      enabled: true,
      stockAlerts: { enabled: true, notifyAt: 'critical' },
      expiryAlerts: { enabled: true, warningDays: 30, criticalDays: 7 },
      cashSessionAlerts: { enabled: true, longSessionHours: 8, criticalSessionHours: 12 },
    });
  });

  it('keeps levels in range: critical days never past warning, critical hours at least long', () => {
    const settings = normalizeNotificationSettings({
      expiryAlerts: { warningDays: 10, criticalDays: 20 },
      cashSessionAlerts: { longSessionHours: 9, criticalSessionHours: 3 },
      stockAlerts: { notifyAt: 'nonsense' },
    });
    expect(settings.expiryAlerts).toEqual({ enabled: true, warningDays: 10, criticalDays: 10 });
    expect(settings.cashSessionAlerts).toEqual({ enabled: true, longSessionHours: 9, criticalSessionHours: 9 });
    expect(settings.stockAlerts.notifyAt).toBe('critical');
  });

  it('saves and reads them on this PC', () => {
    updateNotificationSettings({ ...DEFAULT_SETTINGS, stockAlerts: { enabled: true, notifyAt: 'low' } });
    expect(getNotificationSettings().stockAlerts.notifyAt).toBe('low');
  });
});

describe('notificationLink', () => {
  it('uses the link, else the page for its kind', () => {
    expect(notificationLink({ link: '/somewhere', type: 'stock_out' })).toBe('/somewhere');
    expect(notificationLink({ type: 'stock_low' })).toBe('/low-stock-alerts');
    expect(notificationLink({ type: 'expiry_soon' })).toBe('/expiry-alerts');
    expect(notificationLink({ type: 'cash_session_long' })).toBe('/cash-reconciliation');
    expect(notificationLink({ type: 'other' })).toBeNull();
  });
});

describe('runNotificationChecks', () => {
  const created = [
    { id: 'n1', type: 'stock_out', title: '2 products are out of stock', message: 'A and B', link: '/low-stock-alerts' },
    { id: 'n2', type: 'expiry_soon', title: '1 batch expires within 30 days', message: 'Syrup (batch X)', link: '/expiry-alerts' },
  ];
  let showNotification;
  let changed;

  beforeEach(() => {
    useMemoryStorage();
    api.post.mockReset();
    api.post.mockResolvedValue({ success: true, data: { created } });
    showNotification = vi.fn(async () => ({ success: true }));
    window.electronAPI = { isElectron: true, showNotification };
    changed = vi.fn();
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, changed);
  });

  afterEach(() => {
    delete window.electronAPI;
    window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, changed);
  });

  it('sends this PC\'s levels, shows each new notification and tells open screens', async () => {
    updateNotificationSettings({ ...DEFAULT_SETTINGS, expiryAlerts: { enabled: true, warningDays: 45, criticalDays: 5 } });
    expect(await runNotificationChecks()).toEqual(created);

    expect(api.post).toHaveBeenCalledWith('/notifications/check', {
      stock: { enabled: true, notifyAt: 'critical' },
      expiry: { enabled: true, warningDays: 45, criticalDays: 5 },
      cashSessions: { enabled: true, longHours: 8, criticalHours: 12 },
    });
    expect(showNotification).toHaveBeenCalledTimes(2);
    expect(showNotification).toHaveBeenCalledWith(
      expect.objectContaining({ title: '2 products are out of stock', body: 'A and B', clickAction: '/low-stock-alerts', urgency: 'critical' })
    );
    expect(showNotification).toHaveBeenCalledWith(expect.objectContaining({ clickAction: '/expiry-alerts', urgency: 'normal' }));
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('checks at most once an hour unless asked to', async () => {
    await runNotificationChecks();
    expect(await runNotificationChecks()).toBeNull();
    expect(api.post).toHaveBeenCalledTimes(1);
    await runNotificationChecks({ force: true });
    expect(api.post).toHaveBeenCalledTimes(2);
  });

  it('does nothing with alerts switched off, and shows nothing when nothing is new', async () => {
    updateNotificationSettings({ ...DEFAULT_SETTINGS, enabled: false });
    expect(await runNotificationChecks({ force: true })).toBeNull();
    expect(api.post).not.toHaveBeenCalled();

    updateNotificationSettings(DEFAULT_SETTINGS);
    api.post.mockResolvedValue({ success: true, data: { created: [] } });
    expect(await runNotificationChecks({ force: true })).toEqual([]);
    expect(showNotification).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });

  it('answers null when the server can\'t be asked, and tries again next time', async () => {
    api.post.mockRejectedValueOnce(new Error('Network error'));
    expect(await runNotificationChecks()).toBeNull();
    expect(await runNotificationChecks()).toEqual(created);
  });

  it('builds the request from the settings', () => {
    expect(checkRequestBody(normalizeNotificationSettings({ stockAlerts: { enabled: false } })).stock).toEqual({
      enabled: false,
      notifyAt: 'critical',
    });
  });
});
