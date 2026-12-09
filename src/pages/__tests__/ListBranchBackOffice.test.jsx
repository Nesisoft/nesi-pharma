import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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

// The back office lists on the cloud (cloud phase 4 step 3, second part;
// owner's decisions 2026-12-09): one branch at a time, the user's own by
// default; another branch's records are only looked at, so the buttons that
// change them are hidden and the cards follow the branch shown.

const auth = vi.hoisted(() => ({ permissions: [] }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    user: { id: 'u1', role: 'pharmacist' },
    userId: 'u1',
    branchId: 'b-main',
    organizationId: 'o1',
    hasPermission: (...required) => required.some((p) => auth.permissions.includes(p)),
  }),
}));
vi.mock('@/hooks/useFeatures', () => ({ useFeatures: () => ({ isFeatureEnabled: () => true }) }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
const http = vi.hoisted(() => ({ get: null }));
vi.mock('@/api/client', () => {
  const client = { get: (...args) => http.get(...args), post: vi.fn(), put: vi.fn(), delete: vi.fn() };
  return { api: client, default: client };
});
vi.mock('@/api/cloud', async (importOriginal) => ({ ...(await importOriginal()), isCloud: () => true }));
vi.mock('@/services/branches', () => ({
  listActiveBranches: vi.fn(async () => [
    { id: 'b-main', name: 'Main' },
    { id: 'b-ksi', name: 'Kumasi' },
  ]),
}));

import { PurchaseOrders } from '../PurchaseOrders';
import { Expenses } from '../Expenses';
import { StockTake } from '../StockTake';
import { AccountsPayable } from '../AccountsPayable';

const ANSWERS = {
  '/purchase-orders': { success: true, data: [{ id: 'po-1', po_number: 'PO-2026-0001', supplier_name: 'Ernest Chemists', status: 'draft', total_estimated_cost: 100, created_at: '2026-12-09T10:00:00.000Z' }], total: 1, page: 1, limit: 50 },
  '/purchase-orders/statistics': { success: true, data: { totalOrders: 1, pendingOrders: 1, receivedOrders: 0, totalValue: 100 } },
  '/expenses': { success: true, data: [{ id: 'e-1', expense_number: 'EXP-2026-0001', expense_date: '2026-12-09', category: 'rent', description: 'Rent', amount: 500, payment_method: 'cash', status: 'recorded' }], total: 1, page: 1, limit: 50 },
  '/expenses/summary': { success: true, data: { total: 500, count: 1, byCategory: [] } },
  '/stock-takes': { success: true, data: [{ id: 'st-1', stock_take_number: 'ST-2026-0001', status: 'counting', created_at: '2026-12-09T10:00:00.000Z', lines_counted: 0, lines_total: 3, lines_with_variance: null }], total: 1, page: 1, limit: 50 },
  '/supplier-invoices/aging': { success: true, data: { as_of: '2026-12-09', suppliers: [], totals: { total: 0, current: 0, over_90: 0 } } },
  '/supplier-returns': { success: true, data: [], total: 0, page: 1, limit: 50 },
};
const callsTo = (path) => http.calls.filter(([url]) => url === path).map(([, params]) => params || {});

function renderPage(Page) {
  return render(
    <MemoryRouter>
      <Page />
    </MemoryRouter>
  );
}

async function chooseKumasi() {
  const picker = await screen.findByRole('combobox', { name: 'Branch' });
  expect(picker).toHaveValue('b-main');
  fireEvent.change(picker, { target: { value: 'b-ksi' } });
}

describe('Back office lists: one branch at a time on the cloud', () => {
  let saved;
  beforeEach(() => {
    saved = {};
    localStorage.getItem.mockImplementation((key) => saved[key] ?? null);
    localStorage.setItem.mockImplementation((key, value) => {
      saved[key] = String(value);
    });
    auth.permissions = [
      'reports.view_all_branches',
      'purchasing.view',
      'purchasing.create',
      'purchasing.approve',
      'expenses.view',
      'expenses.manage',
      'inventory.stock_take',
      'inventory.approve_stock_take',
      'supplier_invoices.view',
      'supplier_returns.view',
      'supplier_returns.manage',
    ];
    http.calls = [];
    http.get = vi.fn(async (path, params) => {
      http.calls.push([path, params]);
      return ANSWERS[path] || { success: true, data: [] };
    });
  });

  it("Purchase Orders: lists and counts the branch picked, without its buttons", async () => {
    renderPage(PurchaseOrders);
    expect(await screen.findByTitle('Approve')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Create PO/ })).toBeInTheDocument();
    expect(callsTo('/purchase-orders')[0]).not.toHaveProperty('branch_id');
    expect(callsTo('/purchase-orders/statistics')[0]).toEqual({ period: 'month' });

    await chooseKumasi();
    await waitFor(() => expect(callsTo('/purchase-orders').at(-1)).toMatchObject({ branch_id: 'b-ksi' }));
    await waitFor(() => expect(callsTo('/purchase-orders/statistics').at(-1)).toEqual({ period: 'month', branch_id: 'b-ksi' }));
    expect(screen.getByText(/You're looking at Kumasi's purchase orders/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Create PO/ })).toBeNull();
    expect(screen.queryByTitle('Approve')).toBeNull();
    expect(screen.queryByTitle('Edit')).toBeNull();
    expect(screen.queryByTitle('Cancel')).toBeNull();
    expect(screen.getByTitle('View')).toBeInTheDocument();
  });

  it('Expenses: the list and the totals follow the branch; nothing to record or void', async () => {
    renderPage(Expenses);
    expect(await screen.findByRole('button', { name: /Void/ })).toBeInTheDocument();

    await chooseKumasi();
    await waitFor(() => expect(callsTo('/expenses').at(-1)).toMatchObject({ branch_id: 'b-ksi', period: 'month' }));
    await waitFor(() => expect(callsTo('/expenses/summary').at(-1)).toEqual({ period: 'month', branch_id: 'b-ksi' }));
    expect(screen.getByText(/You're looking at Kumasi's expenses/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Record Expense/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Void/ })).toBeNull();
  });

  it("Stock Take: another branch's counts open to look at, never to count", async () => {
    saved.list_branch = 'b-ksi';
    renderPage(StockTake);
    await waitFor(() => expect(callsTo('/stock-takes').at(-1)).toMatchObject({ branch_id: 'b-ksi' }));
    // Their own branch's open stock take doesn't open over another branch's list
    expect(callsTo('/stock-takes').some((params) => params.status === 'open')).toBe(false);
    expect(await screen.findByText(/You're looking at Kumasi's stock takes/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Start Stock Take/ })).toBeNull();
  });

  it('Accounts Payable: the aging and the returns of the branch picked', async () => {
    renderPage(AccountsPayable);
    await waitFor(() => expect(callsTo('/supplier-invoices/aging')).toHaveLength(1));
    expect(callsTo('/supplier-invoices/aging')[0]).toEqual({});

    await chooseKumasi();
    await waitFor(() => expect(callsTo('/supplier-invoices/aging').at(-1)).toEqual({ branch_id: 'b-ksi' }));
    fireEvent.click(screen.getByRole('button', { name: /Returns to Suppliers/ }));
    await waitFor(() => expect(callsTo('/supplier-returns').at(-1)).toMatchObject({ branch_id: 'b-ksi' }));
    expect(screen.queryByRole('button', { name: /Return Stock to a Supplier/ })).toBeNull();
    expect(screen.getByText(/You're looking at Kumasi's payables and returns to suppliers/)).toBeInTheDocument();
  });

  it('shows no picker, and sends no branch, to users who may not see every branch', async () => {
    auth.permissions = auth.permissions.filter((p) => p !== 'reports.view_all_branches');
    saved.list_branch = 'b-ksi';
    renderPage(PurchaseOrders);
    expect(await screen.findByTitle('Approve')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Branch' })).toBeNull();
    expect(callsTo('/purchase-orders').every((params) => !('branch_id' in params))).toBe(true);
    expect(callsTo('/purchase-orders/statistics').every((params) => !('branch_id' in params))).toBe(true);
  });
});
