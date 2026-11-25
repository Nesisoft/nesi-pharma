import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// The common components pull in the theme store, which reads matchMedia at import time
vi.hoisted(() => {
  window.matchMedia ??= (query) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  });
});

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api, api }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: toast }));

import { NotificationSettings } from '../NotificationSettings';
import { getNotificationSettings } from '@/services/notifications';

// The test setup replaces localStorage with empty mocks: give them a store
function useMemoryStorage() {
  const store = new Map();
  localStorage.getItem.mockImplementation((key) => (store.has(key) ? store.get(key) : null));
  localStorage.setItem.mockImplementation((key, value) => store.set(key, String(value)));
  localStorage.removeItem.mockImplementation((key) => store.delete(key));
}

describe('Settings > Notifications', () => {
  beforeEach(() => {
    useMemoryStorage();
    api.post.mockReset();
    toast.success.mockReset();
    window.electronAPI = { isElectron: true, showNotification: vi.fn(async () => ({ success: true })) };
  });

  it('saves what a product must be before it is told about', () => {
    render(<NotificationSettings />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'low' } });
    expect(getNotificationSettings().stockAlerts.notifyAt).toBe('low');
  });

  it('saves the expiry days when the field is left, kept in range', () => {
    render(<NotificationSettings />);
    const [warning, critical] = screen.getAllByRole('spinbutton');
    fireEvent.change(warning, { target: { value: '45' } });
    fireEvent.blur(warning);
    expect(getNotificationSettings().expiryAlerts.warningDays).toBe(45);

    fireEvent.change(critical, { target: { value: '60' } });
    fireEvent.blur(critical);
    expect(getNotificationSettings().expiryAlerts.criticalDays).toBe(45);
    expect(critical).toHaveValue(45);
  });

  it('hides a kind of alert switched off, and everything with alerts off', () => {
    render(<NotificationSettings />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Stock Alerts' }));
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(getNotificationSettings().stockAlerts.enabled).toBe(false);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Alerts' }));
    expect(screen.queryByRole('checkbox', { name: 'Expiry Alerts' })).toBeNull();
    expect(getNotificationSettings().enabled).toBe(false);
  });

  it('checks now on request', async () => {
    api.post.mockResolvedValue({ success: true, data: { created: [{ id: 'n1', type: 'stock_out', title: 'x', message: 'y' }] } });
    render(<NotificationSettings />);
    fireEvent.click(screen.getByRole('button', { name: 'Check Now' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('1 new alert: see the bell'));
    expect(api.post).toHaveBeenCalledWith('/notifications/check', expect.objectContaining({ stock: { enabled: true, notifyAt: 'critical' } }));
  });
});
