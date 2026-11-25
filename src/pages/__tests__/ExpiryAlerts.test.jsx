// Expiry alerts: the value at risk (stock at cost) only for users who may see costs
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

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

const auth = vi.hoisted(() => ({ permissions: [] }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    branchId: 'b1',
    user: { id: 'u1', role: 'cashier' },
    hasPermission: (...required) => required.some((permission) => auth.permissions.includes(permission)),
  }),
}));
vi.mock('@/hooks/useFeature', () => ({ useFeature: () => ({ isEnabled: true, loading: false }) }));
vi.mock('@/api/client', () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
const data = vi.hoisted(() => ({ alerts: [], summary: null }));
vi.mock('@/services/expiryAlerts', async (importOriginal) => ({
  ...(await importOriginal()),
  getExpiryAlerts: vi.fn(async () => data.alerts),
  getExpirySummary: vi.fn(async () => data.summary),
  markForDisposal: vi.fn(),
}));

import { ExpiryAlerts } from '../ExpiryAlerts';

const item = (fields) => ({
  id: 'i1', product_name: 'Amoxicillin 500mg', batch_number: 'B1', quantity_in_stock: 18,
  expiry_date: '2026-12-05', expiry_date_formatted: '05/12/2026', days_until_expiry: 10,
  expiry_category: 'warning', selling_price: 10, ...fields,
});
const bucket = (count, value) => ({ count, units: count * 18, value });

describe('Expiry alerts and costs', () => {
  beforeEach(() => {
    auth.permissions = ['inventory.view'];
  });

  it('a cashier sees what expires, without its value at risk', async () => {
    data.alerts = [item({ cost_price: null, total_value: null })];
    data.summary = { expired: bucket(0, null), critical: bucket(0, null), warning: bucket(1, null), upcoming: bucket(0, null), total: bucket(1, null) };
    render(<MemoryRouter><ExpiryAlerts /></MemoryRouter>);

    expect(await screen.findByText('Amoxicillin 500mg')).toBeInTheDocument();
    expect(screen.queryByText('Value at Risk')).not.toBeInTheDocument();
    expect(screen.queryByText(/at risk$/)).not.toBeInTheDocument();
    expect(screen.queryByText('Total Value at Risk')).not.toBeInTheDocument();
    expect(screen.queryByText(/GHS/)).not.toBeInTheDocument();
  });

  it('someone who may see costs sees the value at risk', async () => {
    auth.permissions = ['inventory.view', 'inventory.view_cost_prices'];
    data.alerts = [item({ cost_price: 6.4, total_value: 115.2 })];
    data.summary = { expired: bucket(0, 0), critical: bucket(0, 0), warning: bucket(1, 115.2), upcoming: bucket(0, 0), total: bucket(1, 115.2) };
    render(<MemoryRouter><ExpiryAlerts /></MemoryRouter>);

    expect(await screen.findByText('Value at Risk')).toBeInTheDocument();
    expect(screen.getAllByText('GHS 115.20 at risk')).toHaveLength(1);
    expect(screen.getByText('Total Value at Risk')).toBeInTheDocument();
  });
});
