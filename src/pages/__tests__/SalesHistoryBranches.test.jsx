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

// Another branch's sales on the cloud (cloud phase 4 step 3, owner's
// decisions 2026-12-09): a user who may see every branch picks one branch at
// a time; another branch's sales are only looked at, so no refunds.

const auth = vi.hoisted(() => ({ permissions: [] }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    user: { id: 'u1', role: 'accountant' },
    userId: 'u1',
    branchId: 'b-main',
    organizationId: 'o1',
    hasPermission: (...required) => required.some((p) => auth.permissions.includes(p)),
  }),
}));
vi.mock('@/hooks/useFeatures', () => ({ useFeatures: () => ({ hasSalesRefund: true }) }));
vi.mock('@/components/features', () => ({ Receipt: () => null }));
vi.mock('@/services/receipt', () => ({
  generateReceiptData: vi.fn(),
  printReceipt: vi.fn(),
  formatCurrency: (amount) => `GHS ${Number(amount).toFixed(2)}`,
  formatReceiptDate: () => ({ date: '09/12/2026', time: '10:00' }),
}));
vi.mock('@/services/returns', () => ({
  getSaleForRefund: vi.fn(),
  processRefund: vi.fn(),
  refundCashPaidOut: () => 0,
  REFUND_REASONS: {},
  REFUND_REASON_LABELS: {},
}));
vi.mock('@/api/client', () => ({ default: { get: vi.fn() } }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
const cloud = vi.hoisted(() => ({ on: true }));
vi.mock('@/api/cloud', async (importOriginal) => ({ ...(await importOriginal()), isCloud: () => cloud.on }));
vi.mock('@/services/branches', () => ({
  listActiveBranches: vi.fn(async () => [
    { id: 'b-main', name: 'Main' },
    { id: 'b-ksi', name: 'Kumasi' },
  ]),
}));

import api from '@/api/client';
import { Sales } from '../Sales';

const sale = (number) => ({
  id: `sale-${number}`,
  sale_number: `SL-KSI-2026-${String(number).padStart(4, '0')}`,
  sale_date: '2026-12-09T10:00:00.000Z',
  item_count: 1,
  payment_method: 'Cash',
  total_amount: 20,
  status: 'completed',
});

const listCalls = () => api.get.mock.calls.filter(([path]) => path === '/sales').map(([, params]) => params);
const summaryCalls = () => api.get.mock.calls.filter(([path]) => path === '/sales/summary').map(([, params]) => params);

function renderPage() {
  return render(
    <MemoryRouter>
      <Sales />
    </MemoryRouter>
  );
}

describe('Sales History: one branch at a time on the cloud', () => {
  let saved;
  beforeEach(() => {
    saved = {};
    localStorage.getItem.mockImplementation((key) => saved[key] ?? null);
    localStorage.setItem.mockImplementation((key, value) => {
      saved[key] = String(value);
    });
    cloud.on = true;
    auth.permissions = ['sales.view', 'sales.view_all', 'sales.process_refund', 'reports.view_all_branches'];
    api.get.mockReset();
    api.get.mockImplementation(async (path) => {
      if (path === '/sales/summary') return { success: true, data: { own: false, transactions: 1, grossSales: 20, refunds: 0, netSales: 20, averageTransaction: 20, payments: {} } };
      return { success: true, data: [sale(1)], total: 1, page: 1, limit: 50 };
    });
  });

  it("opens on the user's own branch, then shows the branch picked, without refunds", async () => {
    renderPage();
    const picker = await screen.findByRole('combobox', { name: 'Branch' });
    expect(picker).toHaveValue('b-main');
    expect(within(picker).getByRole('option', { name: 'Main (yours)' })).toBeInTheDocument();
    expect(within(picker).queryByRole('option', { name: 'All branches' })).toBeNull();
    // Nothing sent for their own branch: the server picks it
    await waitFor(() => expect(listCalls()).toHaveLength(1));
    expect(listCalls()[0]).not.toHaveProperty('branch_id');
    expect(summaryCalls()[0]).toEqual({ period: 'today' });
    expect(await screen.findByTitle('Process Refund')).toBeInTheDocument();

    fireEvent.change(picker, { target: { value: 'b-ksi' } });
    await waitFor(() => expect(listCalls().at(-1)).toMatchObject({ branch_id: 'b-ksi', page: 1 }));
    await waitFor(() => expect(summaryCalls().at(-1)).toEqual({ period: 'today', branch_id: 'b-ksi' }));
    expect(screen.getByText(/You're looking at Kumasi's sales/)).toBeInTheDocument();
    expect(await screen.findByText('Today: all sales in Kumasi')).toBeInTheDocument();
    expect(screen.queryByTitle('Process Refund')).toBeNull();
    // Still there to look at
    expect(screen.getByTitle('View Receipt')).toBeInTheDocument();
    expect(saved.list_branch).toBe('b-ksi');
  });

  it('shows no picker to users who may not see every branch', async () => {
    auth.permissions = ['sales.view', 'sales.view_all'];
    saved.list_branch = 'b-ksi';
    renderPage();
    await waitFor(() => expect(listCalls()).toHaveLength(1));
    expect(listCalls()[0]).not.toHaveProperty('branch_id');
    expect(screen.queryByRole('combobox', { name: 'Branch' })).toBeNull();
  });
});
