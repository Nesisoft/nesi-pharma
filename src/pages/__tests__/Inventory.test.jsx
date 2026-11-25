import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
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

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ userId: 'u1', branchId: 'b1', organizationId: 'o1', user: { id: 'u1' }, hasPermission: () => true }),
}));
vi.mock('@/hooks/useFeatures', () => ({
  useFeatures: () => ({ hasFefoRecommendations: false, isFeatureEnabled: () => true }),
}));
vi.mock('@/hooks/useBarcodeScanner', () => ({
  useBarcodeScanner: () => ({ isScanning: false, scannerEnabled: false, toggleScanner: vi.fn() }),
}));
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api, api }));
vi.mock('@/services/reports', () => ({ getFEFORecommendations: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import { Inventory } from '../Inventory';
import { clearRuntimeSettingsCache } from '@/services/runtimeSettings';

// GET /inventory rows: one per batch, with the product's sellable stock
const batch = (fields) => ({
  id: `${fields.product_id}-${fields.batch_number}`,
  generic_name: null,
  reorder_level: 10,
  expiry_date: '2099-12-31',
  cost_price: 5,
  selling_price: 10,
  ...fields,
});

// The page's batches: A has a nearly empty batch but 53 in all; B has 6 + 3 = 9, low
const ROWS = [
  batch({ product_id: 'a', product_name: 'Amoxicillin', batch_number: 'A1', quantity_in_stock: 3, product_stock: 53, product_stock_status: 'ok' }),
  batch({ product_id: 'a', product_name: 'Amoxicillin', batch_number: 'A2', quantity_in_stock: 50, product_stock: 53, product_stock_status: 'ok' }),
  batch({ product_id: 'b', product_name: 'Bisacodyl', batch_number: 'B1', quantity_in_stock: 6, product_stock: 9, product_stock_status: 'low' }),
  batch({ product_id: 'b', product_name: 'Bisacodyl', batch_number: 'B2', quantity_in_stock: 3, product_stock: 9, product_stock_status: 'low' }),
];

const inventoryCalls = () => api.get.mock.calls.filter(([path]) => path === '/inventory').map(([, params]) => params);

describe('Inventory page low stock', () => {
  beforeEach(() => {
    api.get.mockReset();
    clearRuntimeSettingsCache();
    // As the server answers: filters, totals over the whole branch, and the
    // low stock summary counted per product
    api.get.mockImplementation(async (path, params = {}) => {
      if (path === '/alerts/stock/summary') {
        return { success: true, data: { total: { count: 1 }, low: { count: 1 }, critical: { count: 0 }, out_of_stock: { count: 0 } } };
      }
      if (path === '/inventory') {
        if (params.status === 'expiring') return { success: true, data: [], total: 2 };
        const rows = params.status === 'low' ? ROWS.filter((row) => row.product_id === 'b') : ROWS;
        return { success: true, data: rows, total: rows.length };
      }
      return { success: true, data: [] };
    });
  });

  it("shows the server's counts of products to reorder and batches expiring soon", async () => {
    render(
      <MemoryRouter>
        <Inventory />
      </MemoryRouter>
    );

    expect(await screen.findByText('1 product is at or below the reorder level or out of stock.')).toBeInTheDocument();
    expect(await screen.findByText('2 batches will expire in the next 90 days.')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Low or Out of Stock (1)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Expiring Soon (2)' })).toBeInTheDocument();
    expect(inventoryCalls()).toContainEqual({ status: 'expiring', expiring_within_days: 90, limit: 1 });
  });

  it('counts and filters expiring batches over Settings > System "Expiring Soon (days)"', async () => {
    const answer = api.get.getMockImplementation();
    api.get.mockImplementation(async (path, params) =>
      path === '/settings/runtime'
        ? { success: true, data: { requireCashSession: false, receipt: {}, stock: { defaultReorderLevel: 10, expiryAlertDays: 45 } } }
        : answer(path, params)
    );
    const { container } = render(
      <MemoryRouter>
        <Inventory />
      </MemoryRouter>
    );

    expect(await screen.findByText('2 batches will expire in the next 45 days.')).toBeInTheDocument();
    expect(inventoryCalls()).toContainEqual({ status: 'expiring', expiring_within_days: 45, limit: 1 });

    const filter = [...container.querySelectorAll('select')].find((select) =>
      [...select.options].some((option) => option.value === 'expiring')
    );
    fireEvent.change(filter, { target: { value: 'expiring' } });
    await waitFor(() =>
      expect(inventoryCalls().at(-1)).toEqual({ status: 'expiring', expiring_within_days: 45, search: undefined, page: 1, limit: 50 })
    );
  });

  it("judges a batch on its product's stock in all batches, and filters on the server", async () => {
    const { container } = render(
      <MemoryRouter>
        <Inventory />
      </MemoryRouter>
    );

    const amoxicillin = (await screen.findByText('A1')).closest('tr');
    expect(within(amoxicillin).getByText('In Stock')).toBeInTheDocument();
    expect(within(amoxicillin).getByText('53 sellable in all batches')).toBeInTheDocument();

    const filter = [...container.querySelectorAll('select')].find((select) =>
      [...select.options].some((option) => option.value === 'low-stock')
    );
    fireEvent.change(filter, { target: { value: 'low-stock' } });

    await waitFor(() => expect(screen.queryByText('A1')).toBeNull());
    expect(screen.getByText('B1')).toBeInTheDocument();
    expect(screen.getByText('B2')).toBeInTheDocument();
    expect(inventoryCalls().at(-1)).toEqual({ status: 'low', search: undefined, page: 1, limit: 50 });
  });
});
