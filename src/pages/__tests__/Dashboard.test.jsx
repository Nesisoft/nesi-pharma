import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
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
const auth = vi.hoisted(() => ({ permissions: [], branchId: 'b1' }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    branchId: auth.branchId,
    hasPermission: (...required) => required.some((p) => auth.permissions.includes(p)),
  }),
}));
const features = vi.hoisted(() => ({ current: { hasDashboardAnalytics: true } }));
vi.mock('@/hooks/useFeatures', () => ({
  useFeatures: () => features.current,
}));
// What the pharmacy's plan includes, for the locked card's message
vi.mock('@/services/license', () => ({ getCurrentLicense: vi.fn() }));
vi.mock('@/services/licenseApi', () => ({ getLicensePlans: vi.fn(async () => { throw new Error('offline'); }) }));
const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api, api }));
vi.mock('@/services/reports', () => ({
  getDailySalesTrend: vi.fn(),
  getProfitAnalysis: vi.fn(),
  getCategoryBreakdown: vi.fn(),
}));
// Charts need a real layout; show what they were given instead
vi.mock('@/components/common', async (importOriginal) => ({
  ...(await importOriginal()),
  SalesTrendChart: ({ data }) => <div data-testid="sales-trend">{data.length} days</div>,
  RevenueProfitChart: () => <div data-testid="revenue-profit" />,
  CategoryPieChart: ({ data }) => <div data-testid="category-pie">{data.length} categories</div>,
  ProfitGauge: ({ current }) => <div data-testid="profit-gauge">{current}</div>,
}));

import * as reports from '@/services/reports';
import { ROLE_DEFAULT_PERMISSIONS } from '../../../backend/src/constants/permissions.js';
import { Dashboard } from '../Dashboard';
import { getCurrentLicense } from '@/services/license';
import { builtinPlan } from '@/config/builtinPlans';
import { clearPlanEntitlement } from '@/services/upgradeHints';

const stockStats = {
  totalProducts: 12,
  lowStock: 3,
  outOfStock: 1,
  expiringSoon: 0,
  lowStockItems: [{ productId: 'p1', name: 'Paracetamol', stock: 0, reorder_level: 10, status: 'out_of_stock' }],
};

const salesStats = {
  todaySales: 25,
  todayGrossSales: 40,
  todayRefunds: 15,
  todayTransactions: 3,
  recentSales: [
    { id: 's1', sale_number: 'SL-1', sale_date: '2026-11-11T09:00:00.000Z', total_amount: 20, payment_method: 'Cash', status: 'partially_refunded' },
  ],
};

function renderDashboard() {
  return render(
    <MemoryRouter>
      <Dashboard />
    </MemoryRouter>
  );
}

describe('Dashboard', () => {
  beforeEach(() => {
    auth.branchId = 'b1';
    features.current = { hasDashboardAnalytics: true };
    api.get.mockResolvedValue({ success: true, data: { ...stockStats, ...salesStats } });
    reports.getDailySalesTrend.mockResolvedValue([
      { date: '2026-11-11', shortLabel: 'Wed', revenue: 25, transactions: 3 },
    ]);
    reports.getCategoryBreakdown.mockResolvedValue([{ name: 'Analgesics', value: 40, percentage: '100.0' }]);
    reports.getProfitAnalysis.mockResolvedValue({
      netRevenue: 25,
      grossProfit: 15,
      profitMargin: '60.0',
      revenueGrowth: null,
      profitGrowth: '-10.0',
      transactions: 3,
      itemsSold: 4,
    });
  });

  it('counts expiring batches over the days the server used (Settings > System)', async () => {
    auth.permissions = ROLE_DEFAULT_PERMISSIONS.pharmacist;
    api.get.mockResolvedValue({ success: true, data: { ...stockStats, ...salesStats, expiringSoon: 3, expiringWithinDays: 45 } });
    renderDashboard();

    expect(await screen.findByText('3 batches will expire in the next 45 days.')).toBeInTheDocument();
  });

  it('shows a pharmacist the sales trend without the profit figures', async () => {
    auth.permissions = ROLE_DEFAULT_PERMISSIONS.pharmacist;
    renderDashboard();

    expect(await screen.findByText("Today's Sales (net of refunds)")).toBeInTheDocument();
    expect(screen.getByText('GHS 25.00')).toBeInTheDocument();
    expect(await screen.findByTestId('sales-trend')).toHaveTextContent('1 days');
    expect(await screen.findByTestId('category-pie')).toBeInTheDocument();
    expect(reports.getProfitAnalysis).not.toHaveBeenCalled();
    expect(screen.queryByText('Profit Analysis')).toBeNull();
    expect(screen.queryByTestId('revenue-profit')).toBeNull();
    // A refunded sale stays in the list, with its status
    expect(screen.getByText('Part refunded')).toBeInTheDocument();
  });

  it('shows a cashier stock alerts but no takings', async () => {
    auth.permissions = ROLE_DEFAULT_PERMISSIONS.cashier;
    api.get.mockResolvedValue({
      success: true,
      data: { ...stockStats, todaySales: null, todayGrossSales: null, todayRefunds: null, todayTransactions: null, recentSales: null },
    });
    renderDashboard();

    expect(await screen.findByText('Low Stock Products')).toBeInTheDocument();
    expect(screen.getByText('3 products are at or below the reorder level and 1 product is out of stock. Please restock soon.')).toBeInTheDocument();
    expect(screen.queryByText(/Today's Sales/)).toBeNull();
    expect(screen.queryByText('Recent Sales')).toBeNull();
    expect(screen.queryByText('GHS 0.00')).toBeNull();
    expect(reports.getDailySalesTrend).not.toHaveBeenCalled();
    expect(reports.getProfitAnalysis).not.toHaveBeenCalled();
    expect(screen.getByText('Out of Stock')).toBeInTheDocument();
  });

  it('shows an accountant the profit analysis, with a dash for no earlier figures', async () => {
    auth.permissions = ROLE_DEFAULT_PERMISSIONS.accountant;
    renderDashboard();

    expect(await screen.findByText('Profit Analysis')).toBeInTheDocument();
    expect(await screen.findByTestId('profit-gauge')).toHaveTextContent('60');
    expect(screen.getByTitle('Nothing to compare with in the 30 days before')).toHaveTextContent('-');
    expect(screen.getByText('-10.0%')).toBeInTheDocument();
    expect(screen.getByTestId('revenue-profit')).toBeInTheDocument();
  });

  it('loads for a user without a branch (the whole pharmacy)', async () => {
    auth.permissions = ROLE_DEFAULT_PERMISSIONS.accountant;
    auth.branchId = undefined;
    renderDashboard();

    // It used to wait for a branch and spin for ever
    expect(await screen.findByText("Today's Sales (net of refunds)")).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/reports/dashboard-stats', {});
    expect(await screen.findByTestId('sales-trend')).toHaveTextContent('1 days');
    expect(await screen.findByText('Profit Analysis')).toBeInTheDocument();
  });

  it('keeps the other charts when one fails', async () => {
    auth.permissions = ROLE_DEFAULT_PERMISSIONS.accountant;
    reports.getCategoryBreakdown.mockRejectedValue(new Error('offline'));
    renderDashboard();

    expect(await screen.findByTestId('sales-trend')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('No category data available')).toBeInTheDocument());
    expect(screen.getByText('Profit Analysis')).toBeInTheDocument();
  });

  it('names the plan with dashboard analytics on the free plan, and tells a cashier to ask the administrator', async () => {
    auth.permissions = ROLE_DEFAULT_PERMISSIONS.cashier;
    features.current = { hasDashboardAnalytics: false };
    clearPlanEntitlement();
    getCurrentLicense.mockResolvedValue({ licensed: false, planCode: 'basic', features: builtinPlan('BASIC').features, featuresKnown: true });
    renderDashboard();

    expect(
      await screen.findByText('Dashboard Analytics is included in the Professional plan. Ask your administrator about the Professional plan.')
    ).toBeInTheDocument();
    // A cashier can't open Settings: no link to it
    expect(screen.queryByRole('link', { name: /see plans|upgrade/i })).toBeNull();
    expect(screen.queryByText(/or higher/i)).toBeNull();
  });
});
