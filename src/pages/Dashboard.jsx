import React, { useEffect, useState } from 'react';
import {
  FeatureLockedHint,
  StatCard,
  Card,
  Alert,
  Badge,
  Table,
  SalesTrendChart,
  RevenueProfitChart,
  CategoryPieChart,
  ProfitGauge,
} from '@/components/common';
import {
  DollarSign,
  Package,
  AlertTriangle,
  Calendar,
  TrendingUp,
  TrendingDown,
  RefreshCw,
  Lock,
} from 'lucide-react';
import api from '@/api/client';
import { useAuth } from '@/hooks/useAuth';
import { useFeatures } from '@/hooks/useFeatures';
import {
  getDailySalesTrend,
  getProfitAnalysis,
  getCategoryBreakdown,
} from '@/services/reports';
import { STOCK_STATUS, STOCK_STATUS_LABELS } from '@/services/lowStockAlerts';
import { formatCurrency } from '@/utils/money';
import { useReportBranch } from '@/hooks/useReportBranch';
import ReportBranchPicker from '@/components/reports/ReportBranchPicker';
import { ALL_BRANCHES } from '@/utils/branchScope';

const SALE_STATUS = {
  completed: { label: 'Completed', variant: 'success' },
  partially_refunded: { label: 'Part refunded', variant: 'warning' },
  refunded: { label: 'Refunded', variant: 'danger' },
};


const Spinner = () => (
  <div className="flex items-center justify-center h-64">
    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
  </div>
);

const Growth = ({ value }) => {
  if (value === null || value === undefined) {
    return <div className="text-xs text-slate-500" title="Nothing to compare with in the 30 days before">-</div>;
  }
  const up = parseFloat(value) >= 0;
  return (
    <div className={`flex items-center justify-center gap-1 text-xs ${up ? 'text-green-600' : 'text-red-600'}`}>
      {up ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
      {value}%
    </div>
  );
};

export const Dashboard = () => {
  const { branchId, hasPermission } = useAuth();
  const { hasDashboardAnalytics } = useFeatures();
  // On the cloud: one branch or every branch added up (null: the user's own)
  const reportBranch = useReportBranch();
  const scope = reportBranch.branch;
  const ready = reportBranch.ready;

  // What this user may see (the backend enforces the same keys)
  const canSeeSales = hasPermission('reports.view_basic', 'dashboard.view_analytics');
  const canSeeStats = canSeeSales || hasPermission('inventory.view');
  const canSeeTrend = hasPermission('reports.view_basic');
  const canSeeFinancial = hasPermission('reports.view_financial');
  const showAnalytics = hasDashboardAnalytics && (canSeeTrend || canSeeFinancial);

  const [refreshCount, setRefreshCount] = useState(0);
  const [stats, setStats] = useState(null);
  const [statsKey, setStatsKey] = useState(null);

  // Analytics data
  const [salesTrend, setSalesTrend] = useState([]);
  const [profitAnalysis, setProfitAnalysis] = useState(null);
  const [categoryBreakdown, setCategoryBreakdown] = useState([]);
  const [analyticsKey, setAnalyticsKey] = useState(null);

  const loadKey = `${branchId}|${scope}|${refreshCount}`;
  const loading = canSeeStats && statsKey !== loadKey;
  const analyticsLoading = analyticsKey !== loadKey;

  // The server picks the branch (a user without one gets every branch of the
  // pharmacy), so the dashboard loads without a branch too
  useEffect(() => {
    if (!canSeeStats || !ready) return undefined;
    let cancelled = false;
    const key = `${branchId}|${scope}|${refreshCount}`;
    api
      .get('/reports/dashboard-stats', scope ? { branch_id: scope } : {})
      .then((response) => {
        if (!cancelled) setStats(response?.success ? response.data : null);
      })
      .catch((error) => {
        console.error('Error loading dashboard data:', error);
        if (!cancelled) setStats(null);
      })
      .finally(() => {
        if (!cancelled) setStatsKey(key);
      });
    return () => {
      cancelled = true;
    };
  }, [branchId, scope, ready, canSeeStats, refreshCount]);

  // Each chart loads on its own, and only if the user may see it
  useEffect(() => {
    if (!showAnalytics || !ready) return undefined;
    let cancelled = false;
    const key = `${branchId}|${scope}|${refreshCount}`;
    const requests = [
      [canSeeTrend, () => getDailySalesTrend(scope, 7), setSalesTrend, []],
      [canSeeFinancial, () => getProfitAnalysis(scope, 'month'), setProfitAnalysis, null],
      [canSeeTrend, () => getCategoryBreakdown(scope, 'month'), setCategoryBreakdown, []],
    ];
    Promise.allSettled(requests.map(([allowed, load]) => (allowed ? load() : Promise.resolve(undefined)))).then(
      (results) => {
        if (cancelled) return;
        results.forEach((result, index) => {
          const [allowed, , set, empty] = requests[index];
          if (allowed && result.status === 'fulfilled') {
            set(result.value ?? empty);
          } else {
            if (allowed) console.error('Error loading analytics data:', result.reason);
            set(empty);
          }
        });
        setAnalyticsKey(key);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [branchId, scope, ready, showAnalytics, canSeeTrend, canSeeFinancial, refreshCount]);

  const salesColumns = [
    { header: 'Sale #', accessor: 'sale_number' },
    // Every branch together: whose sale each is
    ...(scope === ALL_BRANCHES ? [{ header: 'Branch', accessor: 'branch_name' }] : []),
    {
      header: 'Date',
      accessor: 'sale_date',
      render: (row) => new Date(row.sale_date).toLocaleString()
    },
    {
      header: 'Amount',
      accessor: 'total_amount',
      render: (row) => formatCurrency(row.total_amount)
    },
    {
      header: 'Payment',
      accessor: 'payment_method',
      render: (row) => (
        <Badge variant="primary">{row.payment_method}</Badge>
      )
    },
    {
      header: 'Status',
      accessor: 'status',
      render: (row) => {
        const status = SALE_STATUS[row.status] || { label: row.status, variant: 'gray' };
        return <Badge variant={status.variant}>{status.label}</Badge>;
      },
    },
  ];

  const lowStockColumns = [
    { header: 'Product', accessor: 'name' },
    { header: 'Sellable Stock', accessor: 'stock' },
    { header: 'Reorder Level', accessor: 'reorder_level' },
    {
      header: 'Status',
      render: (row) => (
        <Badge variant={row.status === STOCK_STATUS.LOW ? 'warning' : 'danger'}>
          {STOCK_STATUS_LABELS[row.status] || row.status}
        </Badge>
      ),
    },
  ];

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  const showSales = stats && stats.todaySales !== null && stats.todaySales !== undefined;
  const lowStockCount = stats?.lowStock || 0;
  const outOfStockCount = stats?.outOfStock || 0;
  const stockAlert = [
    lowStockCount > 0 && `${lowStockCount} product${lowStockCount === 1 ? ' is' : 's are'} at or below the reorder level`,
    outOfStockCount > 0 && `${outOfStockCount} product${outOfStockCount === 1 ? ' is' : 's are'} out of stock`,
  ].filter(Boolean);

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Dashboard</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">
            {scope === ALL_BRANCHES
              ? "Every branch added up: stock levels are the pharmacy's whole stock"
              : "Welcome back! Here's what's happening today."}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <ReportBranchPicker {...reportBranch} />
          <button
            onClick={() => setRefreshCount((count) => count + 1)}
            className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-600 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700 dark:hover:bg-slate-700"
          >
            <RefreshCw className="w-4 h-4" />
            Refresh
          </button>
        </div>
      </div>

      {/* Stats */}
      {stats && (
        <div className={`grid grid-cols-1 md:grid-cols-2 ${showSales ? 'lg:grid-cols-4' : 'lg:grid-cols-3'} gap-6 mb-6`}>
          {showSales && (
            <StatCard
              title="Today's Sales (net of refunds)"
              value={formatCurrency(stats.todaySales)}
              icon={DollarSign}
              color="blue"
            />
          )}
          <StatCard
            title="Total Products"
            value={stats.totalProducts || 0}
            icon={Package}
            color="green"
          />
          <StatCard
            title="Low Stock Products"
            value={lowStockCount}
            icon={AlertTriangle}
            color="orange"
          />
          <StatCard
            title="Expiring Soon"
            value={stats.expiringSoon || 0}
            icon={Calendar}
            color="red"
          />
        </div>
      )}

      {/* Alerts */}
      {stockAlert.length > 0 && (
        <div className="mb-6">
          <Alert
            type="warning"
            title="Low Stock Alert"
            message={`${stockAlert.join(' and ')}. Please restock soon.`}
          />
        </div>
      )}

      {stats?.expiringSoon > 0 && (
        <div className="mb-6">
          <Alert
            type="info"
            title="Expiring Products"
            message={`${stats.expiringSoon} batch${stats.expiringSoon === 1 ? '' : 'es'} will expire in the next ${stats.expiringWithinDays ?? 90} days.`}
          />
        </div>
      )}

      {/* Analytics Section */}
      {showAnalytics ? (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-6">
            {/* Sales Trend Chart */}
            {canSeeTrend && (
              <Card
                title="Sales Trend"
                subtitle="Net sales over the last 7 days"
                className={canSeeFinancial ? 'lg:col-span-2' : 'lg:col-span-3'}
              >
                {analyticsLoading ? <Spinner /> : <SalesTrendChart data={salesTrend} height={280} />}
              </Card>
            )}

            {/* Profit Analysis */}
            {canSeeFinancial && (
              <Card
                title="Profit Analysis"
                subtitle="Last 30 days, against the 30 days before"
                className={canSeeTrend ? '' : 'lg:col-span-3'}
              >
                {analyticsLoading ? (
                  <Spinner />
                ) : profitAnalysis ? (
                  <div className="space-y-4">
                    <div className="flex justify-center">
                      <ProfitGauge
                        current={Math.max(0, parseFloat(profitAnalysis.profitMargin) || 0)}
                        target={100}
                        label="Profit Margin"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div className="p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg text-center">
                        <p className="text-xs text-blue-600 dark:text-blue-400">Net Sales</p>
                        <p className="text-lg font-bold text-blue-900 dark:text-blue-100">
                          {formatCurrency(profitAnalysis.netRevenue)}
                        </p>
                        <Growth value={profitAnalysis.revenueGrowth} />
                      </div>

                      <div className="p-3 bg-green-50 dark:bg-green-900/20 rounded-lg text-center">
                        <p className="text-xs text-green-600 dark:text-green-400">Gross Profit</p>
                        <p className="text-lg font-bold text-green-900 dark:text-green-100">
                          {formatCurrency(profitAnalysis.grossProfit)}
                        </p>
                        <Growth value={profitAnalysis.profitGrowth} />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div className="p-3 bg-slate-50 dark:bg-slate-700 rounded-lg text-center">
                        <p className="text-xs text-slate-600 dark:text-slate-400">Sales</p>
                        <p className="text-lg font-bold text-slate-900 dark:text-white">
                          {profitAnalysis.transactions}
                        </p>
                      </div>
                      <div className="p-3 bg-slate-50 dark:bg-slate-700 rounded-lg text-center">
                        <p className="text-xs text-slate-600 dark:text-slate-400">Items Sold</p>
                        <p className="text-lg font-bold text-slate-900 dark:text-white">
                          {profitAnalysis.itemsSold}
                        </p>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-8 text-slate-500">
                    No profit data available
                  </div>
                )}
              </Card>
            )}
          </div>

          {/* Revenue vs Profit and Category Breakdown */}
          {canSeeTrend && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
              {/* Revenue vs Profit */}
              {canSeeFinancial && (
                <Card title="Net Sales vs Profit" subtitle="Daily comparison (last 7 days)">
                  {analyticsLoading ? (
                    <Spinner />
                  ) : (
                    <RevenueProfitChart
                      data={salesTrend.map((d) => ({
                        label: d.shortLabel,
                        revenue: d.revenue,
                        profit: d.profit,
                      }))}
                      height={280}
                    />
                  )}
                </Card>
              )}

              {/* Category Breakdown */}
              <Card
                title="Sales by Category"
                subtitle="Share of sales over the last 30 days"
                className={canSeeFinancial ? '' : 'lg:col-span-2'}
              >
                {analyticsLoading ? (
                  <Spinner />
                ) : categoryBreakdown.length > 0 ? (
                  <CategoryPieChart data={categoryBreakdown} height={280} />
                ) : (
                  <div className="text-center py-8 text-slate-500">
                    No category data available
                  </div>
                )}
              </Card>
            </div>
          )}
        </>
      ) : !hasDashboardAnalytics ? (
        <div className="mb-6">
          <Card>
            <div className="bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-slate-800 dark:to-slate-700 rounded-lg p-8 text-center">
              <div className="w-16 h-16 bg-blue-100 dark:bg-blue-900 rounded-full flex items-center justify-center mx-auto mb-4">
                <Lock className="w-8 h-8 text-blue-600 dark:text-blue-400" />
              </div>
              <h3 className="text-xl font-semibold text-slate-900 dark:text-white mb-2">
                Advanced Analytics
              </h3>
              <p className="text-slate-600 dark:text-slate-300 mb-2">
                Sales Trend, Profit Analysis, Revenue vs Profit, and Sales by Category
              </p>
              <FeatureLockedHint
                feature="dashboardAnalytics"
                messageClassName="text-sm text-slate-500 dark:text-slate-400 mb-6"
                linkClassName="inline-flex items-center px-6 py-3 bg-blue-600 text-white font-medium rounded-lg hover:bg-blue-700 transition-colors"
              />
            </div>
          </Card>
        </div>
      ) : null}

      {/* Recent Sales and Low Stock */}
      {stats && (
        <div className={`grid grid-cols-1 ${showSales ? 'lg:grid-cols-2' : ''} gap-6`}>
          {showSales && (
            <Card title="Recent Sales" subtitle="Latest transactions">
              {!stats.recentSales || stats.recentSales.length === 0 ? (
                <p className="text-slate-500 text-center py-8">No sales yet</p>
              ) : (
                <Table columns={salesColumns} data={stats.recentSales} />
              )}
            </Card>
          )}

          <Card title="Low Stock Alert" subtitle="Products that need restocking">
            {!stats.lowStockItems || stats.lowStockItems.length === 0 ? (
              <p className="text-slate-500 text-center py-8">All products well stocked</p>
            ) : (
              <Table columns={lowStockColumns} data={stats.lowStockItems} />
            )}
          </Card>
        </div>
      )}
    </div>
  );
};
