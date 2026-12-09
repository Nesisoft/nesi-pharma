import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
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

const auth = vi.hoisted(() => ({ permissions: [], branchId: 'b1' }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    branchId: auth.branchId,
    hasPermission: (...required) => required.some((p) => auth.permissions.includes(p)),
  }),
}));
vi.mock('@/hooks/useFeature', () => ({
  useFeature: () => ({ isEnabled: true, loading: false }),
}));
vi.mock('@/api/client', () => ({ default: {}, api: {} }));
vi.mock('@/services/lowStockAlerts', async (importOriginal) => ({
  ...(await importOriginal()),
  getLowStockAlerts: vi.fn(),
  getLowStockSummary: vi.fn(),
  generateReorderList: vi.fn(),
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/services/export', () => ({
  saveCSVNative: vi.fn(async () => ({ canceled: false })),
  saveExcelNative: vi.fn(async () => ({ canceled: false })),
  isNativeSaveAvailable: () => false,
}));

import toast from 'react-hot-toast';
import { saveCSVNative } from '@/services/export';
import { getLowStockAlerts, getLowStockSummary, generateReorderList } from '@/services/lowStockAlerts';
import { ROLE_DEFAULT_PERMISSIONS } from '../../../backend/src/constants/permissions.js';
import { LowStockAlerts } from '../LowStockAlerts';

// Rows as GET /alerts/stock returns them (see backend/test/stockAlerts.test.js)
const row = (fields) => ({
  product_generic: null,
  expired_stock: 0,
  reorder_level: 10,
  batch_count: 1,
  unit_cost: 5,
  ...fields,
});

const ROWS = [
  row({ product_id: 'd', product_name: 'Doxycycline', current_stock: 0, expired_stock: 50, batch_count: 0, units_needed: 10, restock_cost: 50, stock_status: 'out_of_stock' }),
  row({ product_id: 'k', product_name: 'Ketoconazole', current_stock: 2, units_needed: 8, restock_cost: 40, stock_status: 'critical' }),
  row({ product_id: 'b', product_name: 'Bisacodyl', current_stock: 9, batch_count: 2, units_needed: 1, restock_cost: 5, stock_status: 'low' }),
];

const SUMMARY = {
  out_of_stock: { count: 1, restock_cost: 50 },
  critical: { count: 1, restock_cost: 40 },
  low: { count: 1, restock_cost: 5 },
  total: { count: 3, restock_cost: 95 },
};

const withoutCosts = (object) => ({ ...object, unit_cost: null, restock_cost: null, estimated_cost: null });

function renderPage() {
  return render(
    <MemoryRouter>
      <LowStockAlerts />
    </MemoryRouter>
  );
}

describe('Low Stock Alerts page', () => {
  beforeEach(() => {
    auth.branchId = 'b1';
    getLowStockAlerts.mockResolvedValue(ROWS);
    getLowStockSummary.mockResolvedValue(SUMMARY);
    generateReorderList.mockResolvedValue(ROWS);
  });

  it('shows the counts, statuses, units needed and restock costs', async () => {
    auth.permissions = ROLE_DEFAULT_PERMISSIONS.pharmacist;
    renderPage();

    const table = (await screen.findByText('Ketoconazole')).closest('table');
    expect(screen.getByRole('button', { name: 'Out of Stock (1)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Critical (1)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Low Stock (1)' })).toBeInTheDocument();
    expect(screen.getByText('25% of reorder level or less')).toBeInTheDocument();
    expect(screen.getAllByText('GHS 95.00').length).toBeGreaterThan(0);

    const ketoconazole = within(table).getByText('Ketoconazole').closest('tr');
    expect(within(ketoconazole).getByText('Critical')).toBeInTheDocument();
    expect(within(ketoconazole).getByText('+8')).toBeInTheDocument();
    expect(within(ketoconazole).getByText('GHS 40.00')).toBeInTheDocument();
    expect(within(ketoconazole).getByText('1 batch')).toBeInTheDocument();

    const bisacodyl = within(table).getByText('Bisacodyl').closest('tr');
    expect(within(bisacodyl).getByText('Low Stock')).toBeInTheDocument();
    expect(within(bisacodyl).getByText('2 batches')).toBeInTheDocument();

    const doxycycline = within(table).getByText('Doxycycline').closest('tr');
    expect(within(doxycycline).getByText('Out of Stock')).toBeInTheDocument();
    expect(within(doxycycline).getByText('50 expired units not counted')).toBeInTheDocument();
    expect(within(table).queryByText('Adequate')).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('says there is no reorder level for an out-of-stock product with a level of 0', async () => {
    auth.permissions = ROLE_DEFAULT_PERMISSIONS.pharmacist;
    // As the API returns it: nothing to count up to, so 0 needed and 0 cost
    const jellyRow = row({
      product_id: 'j',
      product_name: 'Jelly Bandage',
      current_stock: 0,
      reorder_level: 0,
      units_needed: 0,
      suggested_order: 0,
      restock_cost: 0,
      estimated_cost: 0,
      stock_status: 'out_of_stock',
      priority: 'Out of Stock',
    });
    getLowStockAlerts.mockResolvedValue([...ROWS, jellyRow]);
    generateReorderList.mockResolvedValue([...ROWS, jellyRow]);
    renderPage();

    const jelly = (await screen.findByText('Jelly Bandage')).closest('tr');
    expect(within(jelly).getByText('Out of Stock')).toBeInTheDocument();
    expect(within(jelly).getByText('No reorder level')).toBeInTheDocument();
    // Not a green "0", as if nothing were needed, nor a restock cost of GHS 0.00
    expect(jelly.querySelector('.text-green-600')).toBeNull();
    expect(within(jelly).queryByText(/GHS/)).toBeNull();
    const ketoconazole = screen.getByText('Ketoconazole').closest('tr');
    expect(within(ketoconazole).getByText('+8')).toBeInTheDocument();
    expect(within(ketoconazole).getByText('GHS 40.00')).toBeInTheDocument();

    // The exported files say so too, instead of an order quantity of 0
    const exported = async (button) => {
      fireEvent.click(screen.getByRole('button', { name: button }));
      fireEvent.click(screen.getByRole('button', { name: 'Export as CSV' }));
      await waitFor(() => expect(saveCSVNative).toHaveBeenCalled());
      const [data] = saveCSVNative.mock.lastCall;
      saveCSVNative.mockClear();
      return Object.fromEntries(data.map((line) => [line.product_name, line]));
    };
    const reorder = await exported('Export Reorder List');
    expect(reorder['Jelly Bandage']).toMatchObject({ suggested_order: 'No reorder level', estimated_cost: null });
    expect(reorder.Ketoconazole).toMatchObject({ units_needed: 8 });
    const alertRows = await exported('Export Alerts');
    expect(alertRows['Jelly Bandage']).toMatchObject({ units_needed: 'No reorder level', restock_cost: null });
    expect(alertRows.Ketoconazole).toMatchObject({ units_needed: 8, restock_cost: 40 });
  });

  it('loads for a user without a branch (the whole pharmacy)', async () => {
    auth.permissions = ROLE_DEFAULT_PERMISSIONS.pharmacist;
    auth.branchId = null;
    renderPage();

    // It used to wait for a branch and spin for ever
    expect(await screen.findByText('Ketoconazole')).toBeInTheDocument();
    expect(screen.queryByText('Loading alerts...')).toBeNull();
    expect(getLowStockAlerts).toHaveBeenCalledWith(null, { status: 'all', searchTerm: '' });
  });

  it('filters by status', async () => {
    auth.permissions = ROLE_DEFAULT_PERMISSIONS.pharmacist;
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Critical (1)' }));
    await waitFor(() =>
      // null: the user's own branch (the server picks it)
      expect(getLowStockAlerts).toHaveBeenLastCalledWith(null, { status: 'critical', searchTerm: '' })
    );
  });

  it('hides restock costs from users who cannot see cost prices', async () => {
    auth.permissions = ROLE_DEFAULT_PERMISSIONS.cashier;
    getLowStockAlerts.mockResolvedValue(ROWS.map(withoutCosts));
    getLowStockSummary.mockResolvedValue(
      Object.fromEntries(Object.entries(SUMMARY).map(([key, tally]) => [key, { ...tally, restock_cost: null }]))
    );
    renderPage();

    expect(await screen.findByText('Ketoconazole')).toBeInTheDocument();
    expect(screen.queryByText('Restock Cost')).toBeNull();
    expect(screen.queryByText('Est. Restock Cost')).toBeNull();
    expect(screen.queryByText(/GHS/)).toBeNull();
  });
});
