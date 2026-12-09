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

// Permissions of the signed-in user (role defaults from the catalogue)
const auth = vi.hoisted(() => ({ permissions: [], isAdmin: false, branchId: 'b1' }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    branchId: auth.branchId,
    hasPermission: (...required) => auth.isAdmin || required.some((p) => auth.permissions.includes(p)),
  }),
}));
// The pharmacy's feature switches (all on unless a test says otherwise)
const features = vi.hoisted(() => ({ current: {} }));
const ALL_REPORTS = {
  hasAdvancedReports: true,
  hasInventoryReports: true,
  hasPeriodComparison: true,
  hasSalesAnalytics: true,
  // The cloud's (Cloud Sync): the Branches report
  isFeatureEnabled: (feature) => feature === 'cloudSync',
};
vi.mock('@/hooks/useFeatures', () => ({
  useFeatures: () => features.current,
}));
// What the pharmacy's plan includes, for the locked tabs' messages
vi.mock('@/services/license', () => ({ getCurrentLicense: vi.fn() }));
vi.mock('@/services/licenseApi', () => ({ getLicensePlans: vi.fn(async () => { throw new Error('offline'); }) }));
vi.mock('@/api/client', () => ({ default: {}, api: {} }));
vi.mock('@/services/receipt', () => ({
  formatCurrency: (amount) => `GHS ${Number(amount).toFixed(2)}`,
}));
vi.mock('@/services/reports', () => ({
  getSalesSummary: vi.fn(),
  getTopSellingProducts: vi.fn(),
  getLowStockReport: vi.fn(),
  getExpiringProductsReport: vi.fn(),
  getOutOfStockReport: vi.fn(),
  getInventoryValueReport: vi.fn(),
  getSalesByHourReport: vi.fn(),
  getProfitMarginReport: vi.fn(),
  getSalesByCategoryReport: vi.fn(),
  getBatchWiseStockReport: vi.fn(),
  getPeriodComparisonReport: vi.fn(),
  getDeadStockReport: vi.fn(),
  getBranchesReport: vi.fn(),
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
// On the cloud, users who may see every branch pick the branch (cloud phase 4)
const cloud = vi.hoisted(() => ({ on: false }));
vi.mock('@/api/cloud', async (importOriginal) => ({ ...(await importOriginal()), isCloud: () => cloud.on }));
vi.mock('@/services/branches', () => ({ listActiveBranches: vi.fn() }));

import toast from 'react-hot-toast';
import * as reports from '@/services/reports';
import { ROLE_DEFAULT_PERMISSIONS } from '../../../backend/src/constants/permissions.js';
import { Reports } from '../Reports';
import { getCurrentLicense } from '@/services/license';
import { builtinPlan } from '@/config/builtinPlans';
import { clearPlanEntitlement } from '@/services/upgradeHints';
import { listActiveBranches } from '@/services/branches';

const periodStats = (label, netRevenue, extra = {}) => ({
  label,
  from: '2026-11-05',
  to: '2026-11-11',
  totalRevenue: netRevenue,
  totalRefunds: 0,
  netRevenue,
  transactions: 3,
  itemsSold: 4,
  avgTransaction: 10,
  ...extra,
});

// The Branches report at 10:00 on the cloud's clock: Kumasi's PC last heard
// from 5 minutes before, Tamale's 3 hours before; Main works on the cloud
const branchesAnswer = (financial = true) => {
  const sales = (transactions, gross, refunds) => ({
    transactions,
    grossSales: gross,
    refunds,
    netSales: gross - refunds,
    ...(financial ? { profit: (gross - refunds) / 2, profitMargin: '50.0' } : {}),
  });
  const stock = (retailValue, lowStock, outOfStock) => ({ retailValue, ...(financial ? { costValue: retailValue / 2 } : {}), lowStock, outOfStock });
  return {
    from: '2026-11-10',
    to: '2026-12-09',
    asOf: '2026-12-09T10:00:00.000Z',
    quietAfterMinutes: 60,
    branches: [
      { id: 'b2', name: 'Kumasi', code: 'KSI', sales: sales(4, 100, 10), stock: stock(500, 2, 1), openTills: 1, pcs: [{ name: 'KUMASI-PC', lastSeenAt: '2026-12-09T09:55:00.000Z' }] },
      { id: 'b1', name: 'Main', code: 'MAI', sales: sales(6, 300, 0), stock: stock(900, 0, 0), openTills: 0, pcs: [] },
      { id: 'b3', name: 'Tamale', code: null, sales: sales(1, 20, 0), stock: stock(80, 1, 0), openTills: 0, pcs: [{ name: 'TAMALE-PC', lastSeenAt: '2026-12-09T07:00:00.000Z' }] },
    ],
    totals: { sales: sales(11, 420, 10), stock: stock(1480, 3, 1), openTills: 1 },
  };
};

function mockReports() {
  reports.getBranchesReport.mockResolvedValue(branchesAnswer());
  reports.getSalesSummary.mockResolvedValue({
    totalRevenue: 40,
    totalRefunds: 15,
    refundCount: 2,
    netRevenue: 25,
    totalTransactions: 3,
    averageTransaction: 13.33,
    paymentBreakdown: { Cash: { amount: 40, count: 3 } },
    dailyTrend: [{ date: '2026-11-11', revenue: 25 }],
  });
  reports.getTopSellingProducts.mockResolvedValue([]);
  reports.getLowStockReport.mockResolvedValue([
    { id: 'p1', name: 'Paracetamol', genericName: null, currentStock: 2, reorderLevel: 10, status: 'critical' },
    { id: 'p2', name: 'Ibuprofen', genericName: null, currentStock: 9, reorderLevel: 10, status: 'low' },
  ]);
  reports.getExpiringProductsReport.mockResolvedValue([]);
  reports.getOutOfStockReport.mockResolvedValue([]);
  reports.getInventoryValueReport.mockResolvedValue({
    totalCostValue: 100,
    totalRetailValue: 200,
    potentialProfit: 100,
    expiredCostValue: 0,
    categoryBreakdown: {},
  });
  reports.getSalesByHourReport.mockResolvedValue(
    Array.from({ length: 24 }, (_, hour) => ({ hour, label: `${hour}:00`, transactions: 0, revenue: 0 }))
  );
  reports.getProfitMarginReport.mockResolvedValue({
    totalRevenue: 40,
    totalRefunds: 15,
    netRevenue: 25,
    totalCost: 10,
    grossProfit: 15,
    profitMargin: '60.00',
  });
  reports.getSalesByCategoryReport.mockResolvedValue({
    categories: [{ category: 'Analgesics', quantity: 2, grossSales: 40, refunds: 15, revenue: 25, revenuePercentage: '100.0' }],
    totalRevenue: 40,
    netRevenue: 25,
    totalQuantity: 2,
    totalCategories: 1,
  });
  reports.getBatchWiseStockReport.mockResolvedValue({ batches: [], summary: {} });
  reports.getPeriodComparisonReport.mockResolvedValue({
    period1: periodStats('Last 7 Days', 25),
    period2: periodStats('Previous 7 Days', 0),
    changes: { revenue: null, transactions: '50.0', itemsSold: null, avgTransaction: null },
  });
  reports.getDeadStockReport.mockResolvedValue({ products: [], summary: { totalProducts: 0, thresholdDays: 90 } });
}

function renderReports() {
  return render(
    <MemoryRouter>
      <Reports />
    </MemoryRouter>
  );
}

describe('Reports page', () => {
  beforeEach(() => {
    auth.isAdmin = false;
    auth.permissions = [];
    auth.branchId = 'b1';
    cloud.on = false;
    listActiveBranches.mockResolvedValue([
      { id: 'b1', name: 'Main' },
      { id: 'b2', name: 'Kumasi' },
    ]);
    features.current = { ...ALL_REPORTS };
    mockReports();
  });

  it('loads the reports for a user without a branch (the whole pharmacy)', async () => {
    auth.permissions = ROLE_DEFAULT_PERMISSIONS.accountant;
    auth.branchId = null;
    renderReports();

    // It used to wait for a branch and spin for ever
    expect(await screen.findByText('Gross Sales')).toBeInTheDocument();
    expect(reports.getSalesSummary).toHaveBeenCalledWith(null, 'month');
    expect(screen.getByText('60.00%')).toBeInTheDocument();
    expect(screen.queryByText('Loading reports...')).toBeNull();
  });

  it('shows a pharmacist the sales figures without cost or profit, and no error', async () => {
    auth.permissions = ROLE_DEFAULT_PERMISSIONS.pharmacist;
    renderReports();

    expect(await screen.findByText('Gross Sales')).toBeInTheDocument();
    expect(screen.getByText('GHS 40.00', { selector: 'p' })).toBeInTheDocument();
    expect(screen.getByText('Refunds')).toBeInTheDocument();
    expect(screen.getByText('GHS 15.00')).toBeInTheDocument();
    expect(screen.getByText('Gross sales less refunds')).toBeInTheDocument();
    expect(screen.getAllByText('GHS 25.00').length).toBeGreaterThan(0);
    expect(reports.getProfitMarginReport).not.toHaveBeenCalled();
    expect(screen.queryByText('Profit Margin')).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Profit' })).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('gives a technician no advanced or cost reports', async () => {
    auth.permissions = ROLE_DEFAULT_PERMISSIONS.technician;
    renderReports();

    expect(await screen.findByText('Gross Sales')).toBeInTheDocument();
    expect(screen.queryByText('Period Comparison')).toBeNull();
    expect(screen.queryByText('Sales by Hour')).toBeNull();
    expect(reports.getSalesByHourReport).not.toHaveBeenCalled();
    expect(reports.getPeriodComparisonReport).not.toHaveBeenCalled();
    expect(reports.getInventoryValueReport).not.toHaveBeenCalled();
    expect(reports.getProfitMarginReport).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('keeps the other reports when one fails', async () => {
    auth.isAdmin = true;
    reports.getSalesByHourReport.mockRejectedValue(new Error('offline'));
    renderReports();

    expect(await screen.findByText('Gross Sales')).toBeInTheDocument();
    expect(screen.getByText('60.00%')).toBeInTheDocument();
    expect(toast.error).toHaveBeenCalledWith('Could not load: Sales by hour');
  });

  it('reloads the comparison with the period just chosen', async () => {
    auth.isAdmin = true;
    const { container } = renderReports();
    fireEvent.click(await screen.findByText('Period Comparison'));

    await waitFor(() => expect(reports.getPeriodComparisonReport).toHaveBeenCalledWith(null, 'week', 'previous'));
    // Nothing earlier to compare with shows a dash, not 0% or 100%
    expect((await screen.findAllByTitle('Nothing to compare with in the earlier period')).length).toBeGreaterThan(0);

    fireEvent.change(container.querySelector('select[name="comparePeriod"]'), { target: { value: 'today' } });
    await waitFor(() => expect(reports.getPeriodComparisonReport).toHaveBeenLastCalledWith(null, 'today', 'previous'));

    fireEvent.change(container.querySelector('select[name="compareTo"]'), { target: { value: 'last_year' } });
    await waitFor(() => expect(reports.getPeriodComparisonReport).toHaveBeenLastCalledWith(null, 'today', 'last_year'));
  });

  it('says when the compared period is not over yet', async () => {
    auth.isAdmin = true;
    const { container } = renderReports();
    fireEvent.click(await screen.findByText('Period Comparison'));

    // Last 7 Days ends today, compared with 7 whole days
    expect(await screen.findByText('Last 7 Days includes today, which counts sales only up to now.')).toBeInTheDocument();

    fireEvent.change(container.querySelector('select[name="comparePeriod"]'), { target: { value: 'today' } });
    expect(await screen.findByText('Today is not over yet: it counts sales up to now, against a whole earlier day.')).toBeInTheDocument();

    // Yesterday is a whole day: no note
    fireEvent.change(container.querySelector('select[name="comparePeriod"]'), { target: { value: 'yesterday' } });
    await waitFor(() => expect(screen.queryByText(/up to now/)).toBeNull());
  });

  it('draws every day of the period in the net sales trend', async () => {
    auth.permissions = ROLE_DEFAULT_PERMISSIONS.pharmacist;
    // The last 30 days: 2 Oct to 31 Oct 2026, one refund-only day
    const days = Array.from({ length: 30 }, (_, index) => ({
      date: `2026-10-${String(index + 2).padStart(2, '0')}`,
      revenue: index === 5 ? -10 : index + 1,
    }));
    reports.getSalesSummary.mockResolvedValue({
      totalRevenue: 40,
      totalRefunds: 15,
      refundCount: 2,
      netRevenue: 25,
      totalTransactions: 3,
      averageTransaction: 13.33,
      paymentBreakdown: {},
      dailyTrend: days,
    });
    renderReports();

    // One bar per day, the first days included (it used to draw the last 14 only)
    const bars = await screen.findAllByTitle(/^\d+ Oct 2026: GHS/);
    expect(bars).toHaveLength(30);
    expect(screen.getByTitle('2 Oct 2026: GHS 1.00')).toBeInTheDocument();
    expect(screen.getByTitle('7 Oct 2026: GHS -10.00')).toBeInTheDocument();
    expect(screen.getByTitle('31 Oct 2026: GHS 30.00')).toBeInTheDocument();

    const chart = screen.getByRole('img', { name: 'Net sales per day, 2 Oct 2026 - 31 Oct 2026' });
    expect(within(chart).getAllByTitle(/^\d+ Oct 2026: GHS/)).toHaveLength(30);
    const labels = chart.nextElementSibling;
    expect(within(labels).getByText('2 Oct 2026')).toBeInTheDocument();
    expect(within(labels).getByText('31 Oct 2026')).toBeInTheDocument();
  });

  it('draws the net sales trend from a zero line, refund-only days below it', async () => {
    auth.permissions = ROLE_DEFAULT_PERMISSIONS.pharmacist;
    const trend = (revenues) =>
      reports.getSalesSummary.mockResolvedValue({
        totalRevenue: 40,
        totalRefunds: 15,
        refundCount: 2,
        netRevenue: 25,
        totalTransactions: 3,
        averageTransaction: 13.33,
        paymentBreakdown: {},
        dailyTrend: revenues.map((revenue, index) => ({ date: `2026-11-0${index + 1}`, revenue })),
      });
    const bar = (title) => screen.getByTitle(title).querySelector('[data-testid="trend-bar"]');

    // A day with sales, a day with nothing, a day with only a refund
    trend([10, 0, -10]);
    const { unmount } = renderReports();
    await screen.findByTitle('1 Nov 2026: GHS 10.00');
    // The empty day has no bar (it used to be drawn half height, like a day with sales)
    expect(bar('2 Nov 2026: GHS 0.00')).toBeNull();
    // The zero line is half way: the sale goes up from it, the refund down
    expect(bar('1 Nov 2026: GHS 10.00').style).toMatchObject({ bottom: '50%', height: '50%' });
    expect(bar('3 Nov 2026: GHS -10.00').style).toMatchObject({ top: '50%', height: '50%' });
    expect(bar('3 Nov 2026: GHS -10.00').style.backgroundColor).toBe('rgb(239, 68, 68)');
    unmount();

    // Without refund-only days the zero line is the bottom and the best day is full height
    trend([1000, 10, 500]);
    renderReports();
    await screen.findByTitle('1 Nov 2026: GHS 1000.00');
    expect(bar('1 Nov 2026: GHS 1000.00').style).toMatchObject({ bottom: '0%', height: '100%' });
    expect(bar('2 Nov 2026: GHS 10.00').style).toMatchObject({ bottom: '0%', height: '1%' });
    expect(bar('3 Nov 2026: GHS 500.00').style).toMatchObject({ bottom: '0%', height: '50%' });
  });

  it('shows the dead stock period selector and the card badges', async () => {
    auth.isAdmin = true;
    const { container } = renderReports();
    fireEvent.click(await screen.findByText('Inventory Reports'));

    const header = screen.getByText('Low Stock Alert').parentElement.parentElement;
    expect(within(header).getByText('2')).toBeInTheDocument();

    const select = container.querySelector('select[name="deadStockDays"]');
    expect(select).not.toBeNull();
    fireEvent.change(select, { target: { value: '30' } });
    await waitFor(() => expect(reports.getDeadStockReport).toHaveBeenLastCalledWith(null, 30));
  });

  it('says what the stock value leaves out, and lets the server pick the expiring window', async () => {
    auth.isAdmin = true;
    reports.getInventoryValueReport.mockResolvedValue({
      totalCostValue: 100,
      totalRetailValue: 200,
      potentialProfit: 100,
      expiredCostValue: 8,
      inactiveCostValue: 30,
      inactiveRetailValue: 50,
      inactiveUnits: 6,
      categoryBreakdown: {},
    });
    renderReports();
    fireEvent.click(await screen.findByText('Inventory Reports'));

    expect(await screen.findByTestId('inactive-stock-value')).toHaveTextContent(
      'Not counting stock of switched-off products (GHS 30.00 at cost)'
    );
    expect(screen.getByText('Not counting expired stock (GHS 8.00 at cost)')).toBeInTheDocument();
    // Settings > System "Expiring Soon (days)": the server's default, 90 here
    expect(reports.getExpiringProductsReport).toHaveBeenCalledWith(null);
    expect(screen.getByText('Batches expiring in the next 90 days')).toBeInTheDocument();
  });

  describe('on a plan without the report features', () => {
    beforeEach(() => {
      clearPlanEntitlement();
      // A paying Standard pharmacy: on the live plans Standard has none of
      // the report features, Professional has them all
      features.current = {
        hasAdvancedReports: false,
        hasInventoryReports: false,
        hasPeriodComparison: false,
        hasSalesAnalytics: false,
        isFeatureEnabled: () => false,
      };
      getCurrentLicense.mockResolvedValue({
        licensed: true,
        planCode: 'standard',
        features: builtinPlan('STANDARD').features,
        featuresKnown: true,
      });
    });

    it('names the plan that has each locked tab, never the pharmacy\'s own plan, and links to the plans', async () => {
      auth.isAdmin = true;
      renderReports();

      expect(await screen.findByText(/Product Performance is included in the Professional plan\./)).toBeInTheDocument();
      // Sales analytics is in the Standard plan as recorded: no other plan is named for it
      expect(screen.queryByText('Sales Analytics is included in the Professional plan.')).toBeNull();
      expect(screen.queryByText(/Standard plan or higher|Standard or Higher/i)).toBeNull();

      fireEvent.click(screen.getByText('Inventory Reports'));
      expect(await screen.findByText('Inventory Reports is included in the Professional plan.')).toBeInTheDocument();
      const links = screen.getAllByRole('link', { name: 'See plans' });
      expect(links.every((link) => link.getAttribute('href') === '/settings?tab=license')).toBe(true);
      fireEvent.click(screen.getByText('Period Comparison'));
      expect(await screen.findByText('Period Comparison is included in the Professional plan.')).toBeInTheDocument();
      expect(screen.queryByText(/or higher/i)).toBeNull();
    });

    it('asks the server for no report of a locked tab (it would refuse them) and shows no load error', async () => {
      auth.isAdmin = true;
      renderReports();
      await screen.findByText(/Product Performance is included in the Professional plan\./);

      for (const report of [
        'getSalesSummary',
        'getTopSellingProducts',
        'getLowStockReport',
        'getExpiringProductsReport',
        'getOutOfStockReport',
        'getInventoryValueReport',
        'getSalesByHourReport',
        'getProfitMarginReport',
        'getSalesByCategoryReport',
        'getBatchWiseStockReport',
        'getPeriodComparisonReport',
        'getDeadStockReport',
      ]) {
        expect(reports[report], report).not.toHaveBeenCalled();
      }
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('gives a user who can\'t open Settings no link, only what to ask the administrator', async () => {
      auth.permissions = ROLE_DEFAULT_PERMISSIONS.accountant.filter((key) => key !== 'settings.view');
      renderReports();

      expect(
        await screen.findByText(/Product Performance is included in the Professional plan\. Ask your administrator about the Professional plan\./)
      ).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'See plans' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'See plans' })).toBeNull();
    });
  });

  describe('on the cloud', () => {
    it('adds every branch up for an admin, and reports on the branch picked', async () => {
      cloud.on = true;
      auth.isAdmin = true;
      renderReports();
      expect(await screen.findByText(/Every branch added up/)).toBeInTheDocument();
      expect(reports.getSalesSummary).toHaveBeenCalledWith('all', 'month');
      expect(reports.getBatchWiseStockReport).toHaveBeenCalledWith('all');
      expect(reports.getSalesSummary).toHaveBeenCalledTimes(1);

      fireEvent.change(screen.getByRole('combobox', { name: 'Branch' }), { target: { value: 'b2' } });
      await waitFor(() => expect(reports.getSalesSummary).toHaveBeenLastCalledWith('b2', 'month'));
      fireEvent.click(await screen.findByText('Period Comparison'));
      await waitFor(() => expect(reports.getPeriodComparisonReport).toHaveBeenLastCalledWith('b2', 'week', 'previous'));
    });

    it("opens on every branch side by side, and shows a branch's own reports when chosen", async () => {
      cloud.on = true;
      auth.isAdmin = true;
      renderReports();
      const table = await screen.findByRole('table');
      expect(reports.getBranchesReport).toHaveBeenCalledWith('month');
      const rows = within(table).getAllByRole('row');
      // Head, three branches, the totals
      expect(rows).toHaveLength(5);
      expect(within(rows[1]).getByRole('button', { name: 'Kumasi' })).toBeInTheDocument();
      expect(within(rows[1]).getByText('KUMASI-PC')).toBeInTheDocument();
      expect(within(rows[1]).getByText('heard from 5 min ago')).toBeInTheDocument();
      expect(within(rows[2]).getByText('Works on the cloud')).toBeInTheDocument();
      expect(within(rows[3]).getByText('heard from 3 h ago')).toBeInTheDocument();
      expect(within(rows[4]).getByText('All branches')).toBeInTheDocument();
      expect(within(rows[4]).getByText('GHS 410.00')).toBeInTheDocument();
      expect(screen.getByRole('columnheader', { name: 'Profit' })).toBeInTheDocument();
      // A PC quiet for over an hour is named
      expect(screen.getByText(/Not heard from for over 60 minutes: Tamale\./)).toBeInTheDocument();

      fireEvent.click(within(rows[1]).getByRole('button', { name: 'Kumasi' }));
      await waitFor(() => expect(reports.getSalesSummary).toHaveBeenLastCalledWith('b2', 'month'));
      expect(screen.getByRole('combobox', { name: 'Branch' })).toHaveValue('b2');
      expect(await screen.findByText('Gross Sales')).toBeInTheDocument();

      fireEvent.change(screen.getByDisplayValue('Last 30 Days'), { target: { value: 'week' } });
      await waitFor(() => expect(reports.getBranchesReport).toHaveBeenLastCalledWith('week'));
    });

    it('leaves profit and stock at cost out when the server does', async () => {
      cloud.on = true;
      auth.permissions = [...ROLE_DEFAULT_PERMISSIONS.pharmacist, 'reports.view_all_branches'];
      reports.getBranchesReport.mockResolvedValue(branchesAnswer(false));
      renderReports();
      await screen.findByRole('table');
      expect(screen.queryByRole('columnheader', { name: 'Profit' })).toBeNull();
      expect(screen.queryByRole('columnheader', { name: 'Stock at cost' })).toBeNull();
      expect(screen.getByRole('columnheader', { name: 'Stock value' })).toBeInTheDocument();
    });

    it('keeps a user who may not see every branch on their own', async () => {
      cloud.on = true;
      auth.permissions = ROLE_DEFAULT_PERMISSIONS.accountant;
      renderReports();
      expect(await screen.findByText('Gross Sales')).toBeInTheDocument();
      expect(reports.getSalesSummary).toHaveBeenCalledWith(null, 'month');
      expect(screen.queryByRole('combobox', { name: 'Branch' })).toBeNull();
      expect(listActiveBranches).not.toHaveBeenCalled();
      expect(reports.getBranchesReport).not.toHaveBeenCalled();
      expect(screen.queryByText('Branches')).toBeNull();
    });
  });
});
