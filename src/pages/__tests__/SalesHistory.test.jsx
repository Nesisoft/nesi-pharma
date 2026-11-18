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

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'u1', role: 'pharmacist' }, userId: 'u1', branchId: 'b1', organizationId: 'o1' }),
}));
vi.mock('@/hooks/useFeatures', () => ({ useFeatures: () => ({ hasSalesRefund: true }) }));
vi.mock('@/components/features', () => ({ Receipt: () => null }));
vi.mock('@/services/receipt', () => ({
  generateReceiptData: vi.fn(),
  printReceipt: vi.fn(),
  formatCurrency: (amount) => `GHS ${Number(amount).toFixed(2)}`,
  formatReceiptDate: () => ({ date: '18/11/2026', time: '10:00' }),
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

import api from '@/api/client';
import { Sales } from '../Sales';

const sale = (number, status, extra = {}) => ({
  id: `sale-${number}`,
  sale_number: `SL-2026-${String(number).padStart(4, '0')}`,
  sale_date: '2026-11-18T10:00:00.000Z',
  item_count: 2,
  payment_method: 'Cash',
  total_amount: 20,
  status,
  ...extra,
});

const SUMMARY = {
  period: 'today',
  own: false,
  transactions: 3,
  grossSales: 70,
  refunds: 30,
  netSales: 40,
  averageTransaction: 23.33,
  payments: { Cash: { amount: 35, count: 2 }, Card: { amount: 25, count: 1 }, 'Mobile Money': { amount: 20, count: 1 } },
};

// GET /sales answers with `rows` (total 120 unless given); /sales/summary with SUMMARY
function answer({ rows, total = 120, summary = SUMMARY } = {}) {
  api.get.mockImplementation(async (path) => {
    if (path === '/sales/summary') return { success: true, data: summary };
    return { success: true, data: rows, total, page: 1, limit: 50 };
  });
}

const listCalls = () => api.get.mock.calls.filter(([path]) => path === '/sales').map(([, params]) => params);
const summaryCalls = () => api.get.mock.calls.filter(([path]) => path === '/sales/summary');

function renderPage() {
  return render(
    <MemoryRouter>
      <Sales />
    </MemoryRouter>
  );
}

describe('Sales History', () => {
  beforeEach(() => {
    api.get.mockReset();
    answer({ rows: [sale(1, 'completed'), sale(2, 'partially_refunded'), sale(3, 'refunded')] });
  });

  it('asks the server for one page of today\'s sales, refunded ones included', async () => {
    renderPage();

    expect(await screen.findByText('SL-2026-0003')).toBeInTheDocument();
    const table = within(screen.getByRole('table'));
    expect(table.getByText('Refunded')).toBeInTheDocument();
    expect(table.getByText('Partial Refund')).toBeInTheDocument();
    expect(listCalls()[0]).toEqual({ page: 1, limit: 50, period: 'today', status: undefined, search: undefined });
    expect(screen.getByText('Showing 1-50 of 120')).toBeInTheDocument();
  });

  it('shows the period\'s totals from the server, not from the rows on the page', async () => {
    renderPage();

    expect(await screen.findByText('GHS 40.00')).toBeInTheDocument();
    expect(screen.getByText(/3 sales/)).toHaveTextContent('3 sales, GHS 30.00 refunded');
    expect(screen.getByText('GHS 35.00')).toBeInTheDocument();
    // Card and Mobile Money together (25 + 20)
    expect(screen.getByText('GHS 45.00')).toBeInTheDocument();
    expect(screen.getByText('GHS 23.33')).toBeInTheDocument();
    expect(screen.getByText('Today: all sales in this branch')).toBeInTheDocument();
  });

  it('says when the totals are only the user\'s own sales', async () => {
    answer({ rows: [sale(1, 'completed')], summary: { ...SUMMARY, own: true } });
    renderPage();

    expect(await screen.findByText('Today: your sales, and the refunds you gave')).toBeInTheDocument();
  });

  it('shows no totals for All Time and does not ask for them', async () => {
    renderPage();
    await screen.findByText('SL-2026-0001');
    const before = summaryCalls().length;

    fireEvent.click(screen.getByRole('button', { name: 'All Time' }));

    expect(await screen.findByText(/Totals are shown for Today, Last 7 Days and Last 30 Days/)).toBeInTheDocument();
    expect(screen.queryByText('Net Sales')).not.toBeInTheDocument();
    expect(summaryCalls().length).toBe(before);
    await waitFor(() => expect(listCalls().at(-1)).toMatchObject({ period: 'all', page: 1 }));
  });

  it('searches on the server once typing pauses, from the first page', async () => {
    renderPage();
    await screen.findByText('SL-2026-0001');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(listCalls().at(-1)).toMatchObject({ page: 2 }));

    fireEvent.change(screen.getByPlaceholderText(/Search by receipt number/), { target: { value: ' 0006 ' } });

    await waitFor(() => expect(listCalls().at(-1)).toMatchObject({ search: '0006', page: 1 }));
  });

  it('filters by status on the server', async () => {
    renderPage();
    await screen.findByText('SL-2026-0001');

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'refunded' } });

    await waitFor(() => expect(listCalls().at(-1)).toMatchObject({ status: 'refunded', page: 1 }));
  });

  it('keeps the newest answer when an older request answers last', async () => {
    let releaseFirst;
    api.get.mockImplementation((path, params) => {
      if (path === '/sales/summary') return Promise.resolve({ success: true, data: SUMMARY });
      if (params.period === 'today') {
        return new Promise((resolve) => {
          releaseFirst = () => resolve({ success: true, data: [sale(1, 'completed')], total: 1 });
        });
      }
      return Promise.resolve({ success: true, data: [sale(9, 'completed')], total: 1 });
    });
    renderPage();
    await waitFor(() => expect(releaseFirst).toBeDefined());

    fireEvent.click(screen.getByRole('button', { name: 'Last 7 Days' }));
    expect(await screen.findByText('SL-2026-0009')).toBeInTheDocument();
    releaseFirst();

    await waitFor(() => expect(screen.queryByText('SL-2026-0001')).not.toBeInTheDocument());
    expect(screen.getByText('SL-2026-0009')).toBeInTheDocument();
  });
});
