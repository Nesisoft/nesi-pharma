import React, { useState, useEffect } from 'react';
import { Card, Button, Badge, Select, FeatureLockedHint } from '@/components/common';
import {
  BarChart3,
  TrendingUp,
  Package,
  AlertTriangle,
  Clock,
  DollarSign,
  ShoppingCart,
  RefreshCw,
  Activity,
  Lock,
  Layers,
  ArrowLeftRight,
  Archive,
  Tag,
  RotateCcw,
  Store,
} from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useFeatures } from '@/hooks/useFeatures';
import { useStockSettings } from '@/hooks/useStockSettings';
import {
  getSalesSummary,
  getTopSellingProducts,
  getLowStockReport,
  getExpiringProductsReport,
  getOutOfStockReport,
  getInventoryValueReport,
  getSalesByHourReport,
  getProfitMarginReport,
  getSalesByCategoryReport,
  getBatchWiseStockReport,
  getPeriodComparisonReport,
  getDeadStockReport,
  getBranchesReport,
} from '@/services/reports';
import BranchesReport from '@/components/reports/BranchesReport';
import { formatCurrency } from '@/services/receipt';
import { useNavigate } from 'react-router-dom';
import { useUpgradeHint } from '@/hooks/useUpgradeHint';
import { useReportBranch } from '@/hooks/useReportBranch';
import { ALL_BRANCHES } from '@/utils/branchScope';
import ReportBranchPicker from '@/components/reports/ReportBranchPicker';
import toast from 'react-hot-toast';

const PERIOD_OPTIONS = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'week', label: 'Last 7 Days' },
  { value: 'month', label: 'Last 30 Days' },
  { value: 'quarter', label: 'Last 90 Days' },
  { value: 'year', label: 'Last 12 Months' },
];

const COMPARE_OPTIONS = [
  { value: 'previous', label: 'the same number of days before' },
  { value: 'last_year', label: 'the same dates last year' },
];

const DEAD_STOCK_OPTIONS = [
  { value: '30', label: '30 days' },
  { value: '60', label: '60 days' },
  { value: '90', label: '90 days' },
  { value: '180', label: '180 days' },
];

// Whole class names, so Tailwind finds them
const COMPARISON_TONES = {
  blue: { card: 'bg-gradient-to-br from-blue-50 to-blue-100 border-blue-200', title: 'text-blue-600', current: 'text-blue-900', previous: 'text-blue-700' },
  green: { card: 'bg-gradient-to-br from-green-50 to-green-100 border-green-200', title: 'text-green-600', current: 'text-green-900', previous: 'text-green-700' },
  purple: { card: 'bg-gradient-to-br from-purple-50 to-purple-100 border-purple-200', title: 'text-purple-600', current: 'text-purple-900', previous: 'text-purple-700' },
  orange: { card: 'bg-gradient-to-br from-orange-50 to-orange-100 border-orange-200', title: 'text-orange-600', current: 'text-orange-900', previous: 'text-orange-700' },
  cyan: { card: 'bg-gradient-to-br from-cyan-50 to-cyan-100 border-cyan-200', title: 'text-cyan-600', current: 'text-cyan-900', previous: 'text-cyan-700' },
};

const PAYMENT_COLORS = {
  Cash: 'bg-green-500',
  Card: 'bg-blue-500',
  'Mobile Money': 'bg-purple-500',
  'Bank Transfer': 'bg-cyan-500',
};

// A YYYY-MM-DD local day as "4 Nov 2026"
const formatDay = (key) => {
  if (!key) return '';
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};

const formatRange = (from, to) => (from === to ? formatDay(from) : `${formatDay(from)} - ${formatDay(to)}`);

const changeClass = (value) => {
  const change = parseFloat(value);
  if (value === null || value === undefined || Number.isNaN(change) || change === 0) return 'bg-slate-100 text-slate-700';
  return change > 0 ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700';
};

// A percentage change, or a dash when the earlier period had nothing to compare with
const ChangeBadge = ({ value }) => (
  <span
    className={`text-sm font-medium px-2 py-0.5 rounded ${changeClass(value)}`}
    title={value === null || value === undefined ? 'Nothing to compare with in the earlier period' : undefined}
  >
    {value === null || value === undefined ? '-' : `${parseFloat(value) > 0 ? '+' : ''}${value}%`}
  </span>
);

// One bar per day of the period, the bars thinner for long periods. Bars start
// at a zero line: sales go up from it, a day with more refunds than sales (red)
// goes down from it, and a day with nothing has no bar.
const TrendSparkline = ({ data }) => {
  if (!data || data.length === 0) return null;
  const values = data.map((day) => Number(day.revenue) || 0);
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const range = max - min || 1;
  // Where the zero line is, as a share of the height from the top
  const zeroLine = (max / range) * 100;
  const gap = data.length <= 31 ? 'gap-1' : data.length <= 120 ? 'gap-px' : 'gap-0';

  return (
    <div
      role="img"
      aria-label={`Net sales per day, ${formatRange(data[0].date, data[data.length - 1].date)}`}
      className={`relative flex ${gap} h-16`}
    >
      {min < 0 && (
        <div className="absolute inset-x-0 border-t border-slate-300 dark:border-slate-600" style={{ top: `${zeroLine}%` }} />
      )}
      {data.map((day, index) => {
        const value = values[index];
        const height = `${(Math.abs(value) / range) * 100}%`;
        return (
          <div key={day.date} className="relative flex-1 min-w-0 h-full" title={`${formatDay(day.date)}: ${formatCurrency(day.revenue)}`}>
            {value !== 0 && (
              <div
                data-testid="trend-bar"
                className={`absolute inset-x-0 transition-all duration-300 ${value < 0 ? 'rounded-b' : 'rounded-t'}`}
                style={
                  value < 0
                    ? { top: `${zeroLine}%`, height, minHeight: '2px', backgroundColor: '#ef4444' }
                    : { bottom: `${100 - zeroLine}%`, height, minHeight: '2px', backgroundColor: '#3b82f6' }
                }
              />
            )}
          </div>
        );
      })}
    </div>
  );
};

// A report tab the plan doesn't include (or that is switched off). The plan
// named comes from the plans list (FeatureLockedHint), never typed in here.
const UpgradeCard = ({ title, description, feature, tone }) => (
  <Card>
    <div className={`bg-gradient-to-r ${tone.background} dark:from-slate-800 dark:to-slate-700 rounded-lg p-8 text-center`}>
      <div className={`w-16 h-16 ${tone.circle} rounded-full flex items-center justify-center mx-auto mb-4`}>
        <Lock className={`w-8 h-8 ${tone.icon}`} />
      </div>
      <h3 className="text-xl font-semibold text-slate-900 dark:text-white mb-2">{title}</h3>
      <p className="text-slate-600 dark:text-slate-300 mb-2">{description}</p>
      <FeatureLockedHint
        feature={feature}
        messageClassName="text-sm text-slate-500 dark:text-slate-400 mb-6"
        linkClassName={`inline-flex items-center px-6 py-3 ${tone.button} text-white font-medium rounded-lg transition-colors`}
      />
    </div>
  </Card>
);

export const Reports = () => {
  const { branchId, hasPermission } = useAuth();
  // On the cloud: one branch or every branch added up (null: the user's own)
  const reportBranch = useReportBranch();
  const scope = reportBranch.branch;
  const { expiryAlertDays } = useStockSettings();
  const navigate = useNavigate();
  const {
    hasAdvancedReports: advancedReportsEnabled,
    hasInventoryReports,
    hasPeriodComparison,
    hasSalesAnalytics,
    isFeatureEnabled,
  } = useFeatures();
  // The Product Performance tab needs Advanced Reporting: which plan has it
  const advancedHint = useUpgradeHint('advancedReporting', {
    active: !advancedReportsEnabled,
    subject: 'Product Performance',
  });

  // What this user may see (the backend enforces the same keys)
  const canBasic = hasPermission('reports.view_basic');
  const canAdvanced = hasPermission('reports.view_advanced');
  const canFinancial = hasPermission('reports.view_financial');
  const canStock = hasPermission('reports.view_basic', 'inventory.view');
  const canStockValue = hasPermission('reports.view_financial', 'inventory.view_cost_prices');
  const canDeadStock = hasPermission('reports.view_advanced', 'inventory.view');

  const [activeTab, setActiveTab] = useState(null);
  const [period, setPeriod] = useState('month');
  const [refreshCount, setRefreshCount] = useState(0);
  // The reports on screen are for this branch, period and refresh
  const reportsKey = `${branchId}|${scope}|${period}|${refreshCount}`;
  const [loadedKey, setLoadedKey] = useState(null);
  const loading = loadedKey !== reportsKey;

  // Report data
  const [salesSummary, setSalesSummary] = useState(null);
  const [topProducts, setTopProducts] = useState([]);
  const [lowStock, setLowStock] = useState([]);
  const [expiringProducts, setExpiringProducts] = useState([]);
  const [outOfStock, setOutOfStock] = useState([]);
  const [inventoryValue, setInventoryValue] = useState(null);
  const [salesByHour, setSalesByHour] = useState([]);
  const [profitMargin, setProfitMargin] = useState(null);
  const [salesByCategory, setSalesByCategory] = useState(null);
  const [batchWiseStock, setBatchWiseStock] = useState(null);
  const [periodComparison, setPeriodComparison] = useState(null);
  const [deadStock, setDeadStock] = useState(null);
  const [comparePeriod, setComparePeriod] = useState('week');
  const [compareTo, setCompareTo] = useState('previous');
  const [deadStockThreshold, setDeadStockThreshold] = useState(90);
  // Every branch side by side (the cloud, for users who may see every branch)
  const showBranches = reportBranch.canPick && canBasic && isFeatureEnabled('cloudSync');
  const [branchesReport, setBranchesReport] = useState(null);

  // Each report loads on its own: one the user may not see is not asked
  // for, and one that fails leaves the others on the page. The server picks
  // the branch (a user without one gets every branch of the pharmacy), so
  // the reports load without a branch too.
  useEffect(() => {
    if (!reportBranch.ready) return undefined;
    let cancelled = false;
    const key = `${branchId}|${scope}|${period}|${refreshCount}`;
    // Only the reports of the tabs the plan includes: the server refuses the
    // others (a report needs its tab's plan feature, as on the server)
    const sales = hasSalesAnalytics;
    const stock = hasInventoryReports;
    const requests = [
      [sales && canBasic, 'Sales summary', () => getSalesSummary(scope, period), setSalesSummary, null],
      [advancedReportsEnabled && canBasic, 'Top products', () => getTopSellingProducts(scope, period, 10), setTopProducts, []],
      [stock && canStock, 'Low stock', () => getLowStockReport(scope), setLowStock, []],
      // Within Settings > System "Expiring Soon (days)", which the server reads
      [stock && canStock, 'Expiring products', () => getExpiringProductsReport(scope), setExpiringProducts, []],
      [(stock || advancedReportsEnabled) && canStock, 'Out of stock', () => getOutOfStockReport(scope), setOutOfStock, []],
      [stock && canStockValue, 'Inventory value', () => getInventoryValueReport(scope), setInventoryValue, null],
      [sales && canAdvanced, 'Sales by hour', () => getSalesByHourReport(scope, period), setSalesByHour, []],
      [sales && canFinancial, 'Profit margin', () => getProfitMarginReport(scope, period), setProfitMargin, null],
      [sales && canBasic, 'Sales by category', () => getSalesByCategoryReport(scope, period), setSalesByCategory, null],
      [stock && canStock, 'Batch stock', () => getBatchWiseStockReport(scope), setBatchWiseStock, null],
    ];

    Promise.allSettled(requests.map(([allowed, , load]) => (allowed ? load() : Promise.resolve(undefined)))).then(
      (results) => {
        if (cancelled) return;
        const failed = [];
        results.forEach((result, index) => {
          const [allowed, label, , set, empty] = requests[index];
          if (allowed && result.status === 'fulfilled') {
            set(result.value ?? empty);
          } else {
            set(empty);
            if (allowed) {
              console.error(`Error loading ${label}:`, result.reason);
              failed.push(label);
            }
          }
        });
        if (failed.length > 0) {
          toast.error(`Could not load: ${failed.join(', ')}`);
        }
        setLoadedKey(key);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [
    branchId,
    scope,
    reportBranch.ready,
    period,
    refreshCount,
    canBasic,
    canStock,
    canStockValue,
    canAdvanced,
    canFinancial,
    hasSalesAnalytics,
    hasInventoryReports,
    advancedReportsEnabled,
  ]);

  // These reload with the values just chosen (not the ones from the
  // previous render); a slower, older answer never replaces a newer one
  useEffect(() => {
    if (!canAdvanced || !hasPeriodComparison || !reportBranch.ready) return undefined;
    let cancelled = false;
    getPeriodComparisonReport(scope, comparePeriod, compareTo)
      .then((data) => {
        if (!cancelled) setPeriodComparison(data);
      })
      .catch((error) => {
        if (cancelled) return;
        console.error('Error loading period comparison:', error);
        setPeriodComparison(null);
        toast.error('Could not load the period comparison');
      });
    return () => {
      cancelled = true;
    };
  }, [scope, reportBranch.ready, canAdvanced, hasPeriodComparison, comparePeriod, compareTo, refreshCount]);

  useEffect(() => {
    if (!canDeadStock || !hasInventoryReports || !reportBranch.ready) return undefined;
    let cancelled = false;
    getDeadStockReport(scope, deadStockThreshold)
      .then((data) => {
        if (!cancelled) setDeadStock(data);
      })
      .catch((error) => {
        if (cancelled) return;
        console.error('Error loading dead stock:', error);
        setDeadStock(null);
        toast.error('Could not load the dead stock report');
      });
    return () => {
      cancelled = true;
    };
  }, [scope, reportBranch.ready, canDeadStock, hasInventoryReports, deadStockThreshold, refreshCount]);

  useEffect(() => {
    if (!showBranches) return undefined;
    let cancelled = false;
    getBranchesReport(period)
      .then((data) => {
        if (!cancelled) setBranchesReport(data);
      })
      .catch((error) => {
        if (cancelled) return;
        console.error('Error loading the branches report:', error);
        setBranchesReport(null);
        toast.error('Could not load the branches report');
      });
    return () => {
      cancelled = true;
    };
  }, [showBranches, period, refreshCount]);

  // A branch chosen in the Branches report: its own reports
  const showBranch = (id) => {
    reportBranch.setBranch(id);
    setActiveTab('sales');
  };

  const tabs = [
    // The owner's overview first, on the cloud
    ...(showBranches ? [{ id: 'branches', label: 'Branches', icon: Store }] : []),
    ...(canBasic || canAdvanced || canFinancial ? [{ id: 'sales', label: 'Sales Analytics', icon: BarChart3 }] : []),
    ...(canStock || canStockValue || canDeadStock ? [{ id: 'inventory', label: 'Inventory Reports', icon: Package }] : []),
    ...(canAdvanced ? [{ id: 'comparison', label: 'Period Comparison', icon: ArrowLeftRight }] : []),
    // Product Performance needs the Advanced Reporting feature
    ...(advancedReportsEnabled && (canBasic || canStock)
      ? [{ id: 'products', label: 'Product Performance', icon: TrendingUp }]
      : []),
  ];
  const currentTab = tabs.some((tab) => tab.id === activeTab) ? activeTab : tabs[0]?.id;

  if (loading) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto" />
          <p className="mt-4 text-slate-600 dark:text-slate-300">Loading reports...</p>
        </div>
      </div>
    );
  }

  const salesCardCount = canFinancial ? 'lg:grid-cols-5' : 'lg:grid-cols-4';

  return (
    <div>
      <div className="mb-6 flex justify-between items-start">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Reports & Analytics</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">
            {scope === ALL_BRANCHES
              ? "Every branch added up: stock levels are the pharmacy's whole stock"
              : 'Insights into your pharmacy performance'}
          </p>
        </div>
        <div className="flex gap-3">
          <ReportBranchPicker {...reportBranch} />
          <Select value={period} onChange={(e) => setPeriod(e.target.value)} options={PERIOD_OPTIONS} />
          <Button variant="outline" icon={RefreshCw} onClick={() => setRefreshCount((count) => count + 1)}>
            Refresh
          </Button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-2 mb-6 border-b border-slate-200 dark:border-slate-700 pb-2">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg transition-colors ${
                currentTab === tab.id
                  ? 'bg-blue-100 text-blue-700'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100'
              }`}
            >
              <Icon className="w-4 h-4" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Product Performance needs Advanced Reporting: which plan has it */}
      {!advancedReportsEnabled && (
        <Card className="mb-6 bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-blue-900/20 dark:to-indigo-900/20 border-blue-200 dark:border-blue-800">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4">
              <div className="p-3 bg-blue-100 dark:bg-blue-900/40 rounded-lg">
                <Lock className="w-6 h-6 text-blue-600 dark:text-blue-400" />
              </div>
              <div>
                <h3 className="font-semibold text-slate-900 dark:text-white">Product Performance</h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
                  Your top-selling products, by units sold.
                  {!advancedHint.pending && ` ${advancedHint.message}${advancedHint.note ? ` ${advancedHint.note}` : ''}`}
                </p>
              </div>
            </div>
            {!advancedHint.pending && advancedHint.action && (
              <Button variant="primary" onClick={() => navigate(advancedHint.action.to)}>
                {advancedHint.action.label}
              </Button>
            )}
          </div>
        </Card>
      )}

      {/* Branches Tab */}
      {currentTab === 'branches' && (
        <div className="space-y-6">
          {branchesReport ? (
            <BranchesReport report={branchesReport} onShow={showBranch} />
          ) : (
            <Card>
              <p className="text-sm text-slate-500 dark:text-slate-400">The branches report isn&apos;t here yet. Choose Refresh to try again.</p>
            </Card>
          )}
        </div>
      )}

      {/* Sales Analytics Tab */}
      {currentTab === 'sales' && (
        <div className="space-y-6">
          {!hasSalesAnalytics ? (
            <UpgradeCard
              title="Sales Analytics"
              description="Sales by Category, Revenue Trend, Payment Methods, and detailed sales analysis"
              feature="salesAnalytics"
              tone={{
                background: 'from-blue-50 to-indigo-50',
                circle: 'bg-blue-100 dark:bg-blue-900',
                icon: 'text-blue-600 dark:text-blue-400',
                button: 'bg-blue-600 hover:bg-blue-700',
              }}
            />
          ) : (
          <>
          {/* Summary Cards */}
          {canBasic && salesSummary && (
            <div className={`grid grid-cols-1 md:grid-cols-2 ${salesCardCount} gap-4`}>
              <Card className="bg-gradient-to-br from-blue-500 to-blue-600 text-white">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-blue-100 text-sm">Gross Sales</p>
                    <p className="text-2xl font-bold mt-1">{formatCurrency(salesSummary.totalRevenue || 0)}</p>
                    <p className="text-blue-100 text-xs mt-1">{salesSummary.totalTransactions || 0} sales</p>
                  </div>
                  <DollarSign className="w-10 h-10 text-blue-200" />
                </div>
              </Card>

              <Card className="bg-gradient-to-br from-red-500 to-red-600 text-white">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-red-100 text-sm">Refunds</p>
                    <p className="text-2xl font-bold mt-1">{formatCurrency(salesSummary.totalRefunds || 0)}</p>
                    <p className="text-red-100 text-xs mt-1">
                      {salesSummary.refundCount || 0} refund{salesSummary.refundCount === 1 ? '' : 's'} made in this period
                    </p>
                  </div>
                  <RotateCcw className="w-10 h-10 text-red-200" />
                </div>
              </Card>

              <Card className="bg-gradient-to-br from-green-500 to-green-600 text-white">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-green-100 text-sm">Net Sales</p>
                    <p className="text-2xl font-bold mt-1">{formatCurrency(salesSummary.netRevenue || 0)}</p>
                    <p className="text-green-100 text-xs mt-1">Gross sales less refunds</p>
                  </div>
                  <ShoppingCart className="w-10 h-10 text-green-200" />
                </div>
              </Card>

              <Card className="bg-gradient-to-br from-purple-500 to-purple-600 text-white">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-purple-100 text-sm">Avg. Sale</p>
                    <p className="text-2xl font-bold mt-1">{formatCurrency(salesSummary.averageTransaction || 0)}</p>
                  </div>
                  <Activity className="w-10 h-10 text-purple-200" />
                </div>
              </Card>

              {canFinancial && (
                <Card className="bg-gradient-to-br from-orange-500 to-orange-600 text-white">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-orange-100 text-sm">Profit Margin</p>
                      <p className="text-2xl font-bold mt-1">
                        {profitMargin?.profitMargin === null || profitMargin?.profitMargin === undefined
                          ? '-'
                          : `${profitMargin.profitMargin}%`}
                      </p>
                    </div>
                    <TrendingUp className="w-10 h-10 text-orange-200" />
                  </div>
                </Card>
              )}
            </div>
          )}

          {canBasic && salesSummary && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Revenue Trend */}
              <Card title="Net Sales Trend" subtitle="Net sales per day over the selected period">
                {salesSummary.dailyTrend?.length > 0 ? (
                  <div>
                    <TrendSparkline data={salesSummary.dailyTrend} />
                    <div className="mt-4 flex justify-between text-xs text-slate-500">
                      <span>{formatDay(salesSummary.dailyTrend[0]?.date)}</span>
                      <span>{formatDay(salesSummary.dailyTrend[salesSummary.dailyTrend.length - 1]?.date)}</span>
                    </div>
                  </div>
                ) : (
                  <p className="text-slate-500 text-center py-8">No data available</p>
                )}
              </Card>

              {/* Payment Methods */}
              <Card title="Payment Methods" subtitle="Sales in the period by how they were paid">
                {salesSummary.paymentBreakdown && Object.keys(salesSummary.paymentBreakdown).length > 0 ? (
                  <div className="space-y-3">
                    {Object.entries(salesSummary.paymentBreakdown).map(([method, data]) => {
                      const amount = typeof data === 'object' ? (data.amount || 0) : (data || 0);
                      const percentage = salesSummary.totalRevenue > 0
                        ? ((amount / salesSummary.totalRevenue) * 100).toFixed(1)
                        : 0;
                      return (
                        <div key={method} className="flex items-center justify-between">
                          <div className="flex items-center gap-3">
                            <div className={`w-3 h-3 rounded-full ${PAYMENT_COLORS[method] || 'bg-slate-400'}`} />
                            <span className="text-slate-700 dark:text-slate-300">{method}</span>
                          </div>
                          <div className="text-right">
                            <span className="font-medium">{formatCurrency(amount)}</span>
                            <span className="text-slate-500 text-sm ml-2">({percentage}%)</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-slate-500 text-center py-8">No data available</p>
                )}
              </Card>
            </div>
          )}

          {/* Sales by Hour */}
          {canAdvanced && (
            <Card title="Sales by Hour" subtitle="Peak hours analysis (local time)">
              <div className="h-48 flex items-end gap-1">
                {salesByHour.map((hour) => {
                  const maxRevenue = Math.max(...salesByHour.map((h) => h.revenue));
                  const height = maxRevenue > 0 ? (hour.revenue / maxRevenue) * 100 : 0;
                  return (
                    <div key={hour.hour} className="flex-1 flex flex-col items-center group relative">
                      <div
                        className="w-full bg-blue-500 rounded-t hover:bg-blue-600 transition-colors cursor-pointer"
                        style={{ height: `${height}%`, minHeight: hour.revenue > 0 ? '4px' : '0' }}
                      />
                      {hour.hour % 3 === 0 && <span className="text-xs text-slate-500 mt-1">{hour.label}</span>}
                      <div className="absolute bottom-full mb-2 hidden group-hover:block bg-slate-800 text-white text-xs py-1 px-2 rounded whitespace-nowrap z-10">
                        {hour.label}: {formatCurrency(hour.revenue)} ({hour.transactions} sales)
                      </div>
                    </div>
                  );
                })}
              </div>
            </Card>
          )}

          {/* Profit Analysis */}
          {canFinancial && profitMargin && (
            <Card title="Profit Analysis" subtitle="Net sales against the cost of the goods sold">
              <div className="grid grid-cols-3 gap-4">
                <div className="text-center p-4 bg-blue-50 rounded-lg">
                  <p className="text-sm text-blue-600">Net Sales</p>
                  <p className="text-xl font-bold text-blue-900">{formatCurrency(profitMargin.netRevenue || 0)}</p>
                </div>
                <div className="text-center p-4 bg-red-50 rounded-lg">
                  <p className="text-sm text-red-600">Cost of Goods</p>
                  <p className="text-xl font-bold text-red-900">{formatCurrency(profitMargin.totalCost || 0)}</p>
                </div>
                <div className="text-center p-4 bg-green-50 rounded-lg">
                  <p className="text-sm text-green-600">Gross Profit</p>
                  <p className="text-xl font-bold text-green-900">{formatCurrency(profitMargin.grossProfit || 0)}</p>
                </div>
              </div>
            </Card>
          )}

          {/* Sales by Category */}
          {canBasic && (
            <Card title="Sales by Category" subtitle="Net sales per product category">
              {salesByCategory?.categories?.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-700">
                        <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Category</th>
                        <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Qty Sold</th>
                        <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Net Sales</th>
                        {canFinancial && (
                          <>
                            <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Profit</th>
                            <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Margin</th>
                          </>
                        )}
                        <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Share of Sales</th>
                      </tr>
                    </thead>
                    <tbody>
                      {salesByCategory.categories.map((cat) => (
                        <tr key={cat.category} className="border-b border-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800">
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-2">
                              <Tag className="w-4 h-4 text-blue-500" />
                              <span className="font-medium text-slate-900 dark:text-white">{cat.category}</span>
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <span className="font-medium">{cat.quantity}</span>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <span className={`font-bold ${cat.revenue < 0 ? 'text-red-600' : 'text-blue-600'}`}>{formatCurrency(cat.revenue)}</span>
                          </td>
                          {canFinancial && (
                            <>
                              <td className="py-3 px-4 text-right">
                                <span className={`font-medium ${cat.profit >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                                  {formatCurrency(cat.profit)}
                                </span>
                              </td>
                              <td className="py-3 px-4 text-right">
                                {cat.profitMargin === null || cat.profitMargin === undefined ? (
                                  <span className="text-slate-400">-</span>
                                ) : (
                                  <Badge variant={parseFloat(cat.profitMargin) >= 20 ? 'success' : parseFloat(cat.profitMargin) >= 10 ? 'warning' : 'danger'}>
                                    {cat.profitMargin}%
                                  </Badge>
                                )}
                              </td>
                            </>
                          )}
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-2">
                              <div className="w-24 bg-slate-100 rounded-full h-2 overflow-hidden">
                                <div className="h-full bg-blue-500 rounded-full" style={{ width: `${cat.revenuePercentage}%` }} />
                              </div>
                              <span className="text-sm text-slate-500">{cat.revenuePercentage}%</span>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="bg-slate-50 dark:bg-slate-800 font-medium">
                        <td className="py-3 px-4 text-slate-900 dark:text-white">Total</td>
                        <td className="py-3 px-4 text-right text-slate-900 dark:text-white">{salesByCategory.totalQuantity}</td>
                        <td className="py-3 px-4 text-right text-blue-600">{formatCurrency(salesByCategory.netRevenue)}</td>
                        <td colSpan={canFinancial ? 3 : 1}></td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              ) : (
                <div className="text-center py-8">
                  <Tag className="w-12 h-12 text-slate-400 mx-auto mb-2" />
                  <p className="text-slate-500">No sales data by category for this period</p>
                </div>
              )}
            </Card>
          )}
          </>
          )}
        </div>
      )}

      {/* Inventory Reports Tab */}
      {currentTab === 'inventory' && (
        <div className="space-y-6">
          {!hasInventoryReports ? (
            <UpgradeCard
              title="Inventory Reports"
              description="Inventory Value, Low Stock, Expiring Products, and Stock Analysis"
              feature="inventoryReports"
              tone={{
                background: 'from-green-50 to-emerald-50',
                circle: 'bg-green-100 dark:bg-green-900',
                icon: 'text-green-600 dark:text-green-400',
                button: 'bg-green-600 hover:bg-green-700',
              }}
            />
          ) : (
          <>
          {/* Inventory Value Summary */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {canStockValue && (
              <Card className="bg-gradient-to-br from-blue-500 to-blue-600 text-white">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-blue-100 text-sm">Total Retail Value</p>
                    <p className="text-2xl font-bold mt-1">{formatCurrency(inventoryValue?.totalRetailValue || 0)}</p>
                    {inventoryValue?.expiredCostValue > 0 && (
                      <p className="text-blue-100 text-xs mt-1">
                        Not counting expired stock ({formatCurrency(inventoryValue.expiredCostValue)} at cost)
                      </p>
                    )}
                    {inventoryValue?.inactiveUnits > 0 && (
                      <p className="text-blue-100 text-xs mt-1" data-testid="inactive-stock-value">
                        Not counting stock of switched-off products ({formatCurrency(inventoryValue.inactiveCostValue)} at cost)
                      </p>
                    )}
                  </div>
                  <DollarSign className="w-10 h-10 text-blue-200" />
                </div>
              </Card>
            )}

            {canFinancial && canStockValue && (
              <Card className="bg-gradient-to-br from-green-500 to-green-600 text-white">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-green-100 text-sm">Potential Profit</p>
                    <p className="text-2xl font-bold mt-1">{formatCurrency(inventoryValue?.potentialProfit || 0)}</p>
                  </div>
                  <TrendingUp className="w-10 h-10 text-green-200" />
                </div>
              </Card>
            )}

            {canStock && (
              <>
                <Card className="bg-gradient-to-br from-orange-500 to-orange-600 text-white">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-orange-100 text-sm">Low Stock Products</p>
                      <p className="text-2xl font-bold mt-1">{lowStock.length}</p>
                    </div>
                    <AlertTriangle className="w-10 h-10 text-orange-200" />
                  </div>
                </Card>

                <Card className="bg-gradient-to-br from-red-500 to-red-600 text-white">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-red-100 text-sm">Out of Stock</p>
                      <p className="text-2xl font-bold mt-1">{outOfStock.length}</p>
                    </div>
                    <Package className="w-10 h-10 text-red-200" />
                  </div>
                </Card>
              </>
            )}
          </div>

          {canStock && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Low Stock Alert */}
              <Card
                title="Low Stock Alert"
                subtitle={`${lowStock.length} products at or below their reorder level`}
                action={<Badge variant="warning">{lowStock.length}</Badge>}
              >
                {lowStock.length > 0 ? (
                  <div className="space-y-3 max-h-80 overflow-y-auto">
                    {lowStock.slice(0, 10).map((item) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between p-3 bg-orange-50 rounded-lg border border-orange-200"
                      >
                        <div>
                          <p className="font-medium text-slate-900 dark:text-white">{item.name}</p>
                          <p className="text-sm text-slate-500">{item.genericName}</p>
                        </div>
                        <div className="text-right">
                          <Badge variant={item.status === 'critical' ? 'danger' : 'warning'}>{item.currentStock} left</Badge>
                          <p className="text-xs text-slate-500 mt-1">Reorder at {item.reorderLevel}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-center py-8">
                    <Package className="w-12 h-12 text-green-500 mx-auto mb-2" />
                    <p className="text-green-600">All items are well stocked!</p>
                  </div>
                )}
              </Card>

              {/* Expiring Products */}
              <Card
                title="Expiring Soon"
                subtitle={`Batches expiring in the next ${expiryAlertDays} days`}
                action={
                  <Badge variant={expiringProducts.length > 0 ? 'danger' : 'success'}>{expiringProducts.length}</Badge>
                }
              >
                {expiringProducts.length > 0 ? (
                  <div className="space-y-3 max-h-80 overflow-y-auto">
                    {expiringProducts.slice(0, 10).map((item) => (
                      <div
                        key={item.batchId || `${item.id}-${item.batchNumber}`}
                        className={`flex items-center justify-between p-3 rounded-lg border ${
                          item.isExpired
                            ? 'bg-red-50 border-red-200'
                            : item.daysUntilExpiry <= 30
                            ? 'bg-orange-50 border-orange-200'
                            : 'bg-yellow-50 border-yellow-200'
                        }`}
                      >
                        <div>
                          <p className="font-medium text-slate-900 dark:text-white">{item.name}</p>
                          <p className="text-sm text-slate-500">
                            Batch: {item.batchNumber} | Qty: {item.currentStock}
                          </p>
                        </div>
                        <div className="text-right">
                          <Badge variant={item.isExpired ? 'danger' : item.daysUntilExpiry <= 30 ? 'warning' : 'gray'}>
                            {item.isExpired ? 'EXPIRED' : `${item.daysUntilExpiry} days`}
                          </Badge>
                          <p className="text-xs text-slate-500 mt-1">{new Date(item.expiryDate).toLocaleDateString()}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-center py-8">
                    <Clock className="w-12 h-12 text-green-500 mx-auto mb-2" />
                    <p className="text-green-600">No products expiring soon!</p>
                  </div>
                )}
              </Card>
            </div>
          )}

          {/* Category Breakdown */}
          {canStockValue && (
            <Card title="Inventory by Category" subtitle="Value of sellable stock per product category">
              {inventoryValue?.categoryBreakdown && Object.keys(inventoryValue.categoryBreakdown).length > 0 ? (
                <div className="space-y-3">
                  {Object.entries(inventoryValue.categoryBreakdown)
                    .sort((a, b) => b[1].retailValue - a[1].retailValue)
                    .map(([category, data]) => {
                      const percentage = inventoryValue.totalRetailValue > 0
                        ? ((data.retailValue / inventoryValue.totalRetailValue) * 100).toFixed(1)
                        : 0;
                      return (
                        <div key={category}>
                          <div className="flex justify-between items-center mb-1">
                            <span className="text-sm font-medium text-slate-700 dark:text-slate-300">{category}</span>
                            <span className="text-sm text-slate-500">
                              {formatCurrency(data.retailValue)} ({percentage}%)
                            </span>
                          </div>
                          <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                            <div className="h-full bg-blue-500 rounded-full" style={{ width: `${percentage}%` }} />
                          </div>
                        </div>
                      );
                    })}
                </div>
              ) : (
                <p className="text-slate-500 text-center py-8">No inventory data available</p>
              )}
            </Card>
          )}

          {/* Batch-wise Stock Report */}
          {canStock && (
            <Card
              title="Batch-wise Stock Report"
              subtitle={`${batchWiseStock?.summary?.totalBatches || 0} batches across ${batchWiseStock?.summary?.totalProducts || 0} products`}
              action={
                <div className="flex gap-2">
                  {batchWiseStock?.summary?.expiredBatches > 0 && (
                    <Badge variant="danger">{batchWiseStock.summary.expiredBatches} expired</Badge>
                  )}
                  {batchWiseStock?.summary?.criticalBatches > 0 && (
                    <Badge variant="warning">{batchWiseStock.summary.criticalBatches} expiring within 30 days</Badge>
                  )}
                </div>
              }
            >
              {batchWiseStock?.batches?.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-700">
                        <th className="text-left py-2 px-3 font-medium text-slate-600 dark:text-slate-300">Product</th>
                        <th className="text-left py-2 px-3 font-medium text-slate-600 dark:text-slate-300">Batch</th>
                        <th className="text-right py-2 px-3 font-medium text-slate-600 dark:text-slate-300">Qty</th>
                        {canStockValue && (
                          <th className="text-right py-2 px-3 font-medium text-slate-600 dark:text-slate-300">Cost</th>
                        )}
                        <th className="text-right py-2 px-3 font-medium text-slate-600 dark:text-slate-300">Selling</th>
                        <th className="text-left py-2 px-3 font-medium text-slate-600 dark:text-slate-300">Expiry</th>
                        <th className="text-left py-2 px-3 font-medium text-slate-600 dark:text-slate-300">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {batchWiseStock.batches.slice(0, 20).map((batch) => (
                        <tr
                          key={batch.id}
                          className={`border-b border-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 ${
                            batch.expiryStatus === 'expired' ? 'bg-red-50' :
                            batch.expiryStatus === 'critical' ? 'bg-orange-50' :
                            batch.expiryStatus === 'warning' ? 'bg-yellow-50' : ''
                          }`}
                        >
                          <td className="py-2 px-3">
                            <div>
                              <p className="font-medium text-slate-900 dark:text-white">{batch.productName}</p>
                              <p className="text-xs text-slate-500">{batch.category}</p>
                            </div>
                          </td>
                          <td className="py-2 px-3">
                            <span className="font-mono text-slate-700 dark:text-slate-300">{batch.batchNumber}</span>
                          </td>
                          <td className="py-2 px-3 text-right font-medium">{batch.quantity}</td>
                          {canStockValue && (
                            <td className="py-2 px-3 text-right text-slate-600">{formatCurrency(batch.costPrice || 0)}</td>
                          )}
                          <td className="py-2 px-3 text-right text-slate-600">{formatCurrency(batch.sellingPrice)}</td>
                          <td className="py-2 px-3">
                            {batch.expiryDate ? (
                              <span className="text-slate-600">{new Date(batch.expiryDate).toLocaleDateString()}</span>
                            ) : (
                              <span className="text-slate-400">N/A</span>
                            )}
                          </td>
                          <td className="py-2 px-3">
                            <Badge
                              variant={
                                batch.expiryStatus === 'expired' ? 'danger' :
                                batch.expiryStatus === 'critical' ? 'warning' :
                                batch.expiryStatus === 'warning' ? 'gray' : 'success'
                              }
                              size="sm"
                            >
                              {batch.expiryStatus === 'expired' ? 'Expired' :
                               batch.expiryStatus === 'critical' ? `${batch.daysUntilExpiry}d` :
                               batch.expiryStatus === 'warning' ? `${batch.daysUntilExpiry}d` : 'Good'}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {batchWiseStock.batches.length > 20 && (
                    <p className="text-center text-sm text-slate-500 mt-4">
                      Showing 20 of {batchWiseStock.batches.length} batches
                    </p>
                  )}
                </div>
              ) : (
                <div className="text-center py-8">
                  <Layers className="w-12 h-12 text-slate-400 mx-auto mb-2" />
                  <p className="text-slate-500">No batch data available</p>
                </div>
              )}
            </Card>
          )}

          {/* Dead Stock Report */}
          {canDeadStock && (
            <Card
              title="Dead Stock Report"
              subtitle={`Products with no sales in the last ${deadStockThreshold} days`}
              action={
                <div className="flex items-center gap-3">
                  <Select
                    name="deadStockDays"
                    value={deadStockThreshold.toString()}
                    onChange={(e) => setDeadStockThreshold(parseInt(e.target.value, 10))}
                    options={DEAD_STOCK_OPTIONS}
                  />
                  {deadStock?.summary?.totalProducts > 0 && (
                    <Badge variant="danger">{deadStock.summary.totalProducts} products</Badge>
                  )}
                </div>
              }
            >
              {deadStock?.summary && deadStock.summary.totalProducts > 0 && (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
                  <div className="p-4 bg-red-50 rounded-lg border border-red-200">
                    <p className="text-sm text-red-600">Total Dead Stock</p>
                    <p className="text-2xl font-bold text-red-900">{deadStock.summary.totalProducts}</p>
                    <p className="text-xs text-red-500">{deadStock.summary.totalUnits} units</p>
                  </div>
                  {canStockValue && (
                    <div className="p-4 bg-orange-50 rounded-lg border border-orange-200">
                      <p className="text-sm text-orange-600">Capital Tied Up</p>
                      <p className="text-2xl font-bold text-orange-900">{formatCurrency(deadStock.summary.totalCostValue || 0)}</p>
                    </div>
                  )}
                  <div className="p-4 bg-blue-50 rounded-lg border border-blue-200">
                    <p className="text-sm text-blue-600">Retail Value</p>
                    <p className="text-2xl font-bold text-blue-900">{formatCurrency(deadStock.summary.totalRetailValue)}</p>
                  </div>
                  <div className="p-4 bg-slate-50 rounded-lg border border-slate-200">
                    <p className="text-sm text-slate-600">No Sales In</p>
                    <p className="text-2xl font-bold text-slate-900">{deadStock.summary.thresholdDays} days</p>
                  </div>
                </div>
              )}

              {deadStock?.products?.length > 0 ? (
                <div className="space-y-3 max-h-96 overflow-y-auto">
                  {deadStock.products.map((product) => (
                    <div
                      key={product.productId}
                      className="flex items-center justify-between p-4 bg-slate-50 rounded-lg border border-slate-200 hover:border-slate-300 transition-colors"
                    >
                      <div className="flex-1">
                        <div className="flex items-center gap-2">
                          <Archive className="w-4 h-4 text-slate-400" />
                          <p className="font-medium text-slate-900 dark:text-white">{product.productName}</p>
                        </div>
                        <p className="text-sm text-slate-500 mt-1">
                          {product.genericName && <span>{product.genericName} • </span>}
                          {product.category} • {product.batches.length} batch{product.batches.length > 1 ? 'es' : ''}
                        </p>
                      </div>
                      <div className="text-right">
                        <div className="flex items-center gap-4">
                          <div>
                            <p className="text-sm text-slate-500">Quantity</p>
                            <p className="font-bold text-slate-900">{product.totalQuantity}</p>
                          </div>
                          <div>
                            <p className="text-sm text-slate-500">{canStockValue ? 'Value at cost' : 'Retail value'}</p>
                            <p className="font-bold text-orange-600">
                              {formatCurrency(canStockValue ? product.totalCostValue || 0 : product.totalRetailValue)}
                            </p>
                          </div>
                          <div>
                            <p className="text-sm text-slate-500">Last Sale</p>
                            <p className="font-medium text-slate-700">
                              {product.lastSaleDate ? `${product.daysSinceLastSale} days ago` : 'Never sold'}
                            </p>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-center py-8">
                  <TrendingUp className="w-12 h-12 text-green-500 mx-auto mb-2" />
                  <p className="text-green-600">Great! No dead stock found.</p>
                  <p className="text-sm text-slate-500 mt-1">All products have been sold within {deadStockThreshold} days</p>
                </div>
              )}
            </Card>
          )}
          </>
          )}
        </div>
      )}

      {/* Period Comparison Tab */}
      {currentTab === 'comparison' && (
        <div className="space-y-6">
          {!hasPeriodComparison ? (
            <UpgradeCard
              title="Period Comparison"
              description="Compare sales, revenue, and performance across different time periods"
              feature="periodComparison"
              tone={{
                background: 'from-purple-50 to-violet-50',
                circle: 'bg-purple-100 dark:bg-purple-900',
                icon: 'text-purple-600 dark:text-purple-400',
                button: 'bg-purple-600 hover:bg-purple-700',
              }}
            />
          ) : (
          <>
          {/* Period Selection */}
          <Card>
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-slate-700 dark:text-slate-300">Compare</span>
                <Select
                  name="comparePeriod"
                  value={comparePeriod}
                  onChange={(e) => setComparePeriod(e.target.value)}
                  options={PERIOD_OPTIONS}
                />
              </div>
              <ArrowLeftRight className="w-5 h-5 text-slate-400" />
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-slate-700 dark:text-slate-300">with</span>
                <Select
                  name="compareTo"
                  value={compareTo}
                  onChange={(e) => setCompareTo(e.target.value)}
                  options={COMPARE_OPTIONS}
                />
              </div>
            </div>
            {/* Every period but Yesterday ends today, which is compared as a whole day */}
            {comparePeriod !== 'yesterday' && (
              <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">
                {comparePeriod === 'today'
                  ? 'Today is not over yet: it counts sales up to now, against a whole earlier day.'
                  : `${PERIOD_OPTIONS.find((option) => option.value === comparePeriod)?.label} includes today, which counts sales only up to now.`}
              </p>
            )}
          </Card>

          {periodComparison && (
            <>
              <div className={`grid grid-cols-1 md:grid-cols-2 ${canFinancial ? 'lg:grid-cols-5' : 'lg:grid-cols-4'} gap-4`}>
                {[
                  { key: 'revenue', field: 'netRevenue', title: 'Net Sales', money: true, tone: COMPARISON_TONES.blue },
                  { key: 'transactions', field: 'transactions', title: 'Sales', tone: COMPARISON_TONES.green },
                  { key: 'itemsSold', field: 'itemsSold', title: 'Items Sold', tone: COMPARISON_TONES.purple },
                  ...(canFinancial
                    ? [{ key: 'profit', field: 'profit', title: 'Gross Profit', money: true, tone: COMPARISON_TONES.orange }]
                    : []),
                  { key: 'avgTransaction', field: 'avgTransaction', title: 'Avg Sale', money: true, tone: COMPARISON_TONES.cyan },
                ].map((metric) => (
                  <Card key={metric.key} className={metric.tone.card}>
                    <div className="text-center">
                      <p className={`text-sm mb-1 ${metric.tone.title}`}>{metric.title}</p>
                      <div className="flex items-center justify-center gap-2">
                        <ChangeBadge value={periodComparison.changes?.[metric.key]} />
                      </div>
                      <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
                        {[periodComparison.period1, periodComparison.period2].map((stats, index) => (
                          <div key={index}>
                            <p className="text-slate-500">{stats.label}</p>
                            <p className={`font-bold ${index === 0 ? metric.tone.current : metric.tone.previous}`}>
                              {metric.money ? formatCurrency(stats[metric.field] || 0) : stats[metric.field]}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  </Card>
                ))}
              </div>

              {/* Detailed Comparison Table */}
              <Card
                title="Detailed Comparison"
                subtitle={`${periodComparison.period1.label} (${formatRange(periodComparison.period1.from, periodComparison.period1.to)}) vs ${periodComparison.period2.label} (${formatRange(periodComparison.period2.from, periodComparison.period2.to)})`}
              >
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-700">
                        <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Metric</th>
                        <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">{periodComparison.period1.label}</th>
                        <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">{periodComparison.period2.label}</th>
                        <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Change</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[
                        { title: 'Gross Sales', field: 'totalRevenue', money: true },
                        { title: 'Refunds', field: 'totalRefunds', money: true },
                        { title: 'Net Sales', field: 'netRevenue', money: true, change: 'revenue' },
                        { title: 'Sales', field: 'transactions', change: 'transactions' },
                        { title: 'Items Sold', field: 'itemsSold', change: 'itemsSold' },
                        ...(canFinancial
                          ? [
                              { title: 'Cost of Goods', field: 'cost', money: true },
                              { title: 'Gross Profit', field: 'profit', money: true, change: 'profit' },
                              { title: 'Profit Margin', field: 'profitMargin', percent: true },
                            ]
                          : []),
                        { title: 'Avg Sale', field: 'avgTransaction', money: true, change: 'avgTransaction' },
                      ].map((row) => {
                        const show = (stats) => {
                          const value = stats[row.field];
                          if (row.percent) return value === null || value === undefined ? '-' : `${value}%`;
                          return row.money ? formatCurrency(value || 0) : value;
                        };
                        return (
                          <tr key={row.title} className="border-b border-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800">
                            <td className="py-3 px-4 font-medium text-slate-900 dark:text-white">{row.title}</td>
                            <td className="py-3 px-4 text-right">{show(periodComparison.period1)}</td>
                            <td className="py-3 px-4 text-right">{show(periodComparison.period2)}</td>
                            <td className="py-3 px-4 text-right">
                              {row.change ? <ChangeBadge value={periodComparison.changes?.[row.change]} /> : <span className="text-slate-500">-</span>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </Card>
            </>
          )}
          </>
          )}
        </div>
      )}

      {/* Product Performance Tab */}
      {currentTab === 'products' && (
        <div className="space-y-6">
          {/* Top Selling Products */}
          {canBasic && (
            <Card title="Top Selling Products" subtitle="Units sold in the selected period, less units returned">
              {topProducts.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-700">
                        <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">#</th>
                        <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Product</th>
                        <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Qty Sold</th>
                        <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Net Sales</th>
                        <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Performance</th>
                      </tr>
                    </thead>
                    <tbody>
                      {topProducts.map((product, index) => {
                        const maxRevenue = Math.max(...topProducts.map((p) => p.revenue), 1);
                        const percentage = Math.max(0, (product.revenue / maxRevenue) * 100);
                        return (
                          <tr key={product.productId} className="border-b border-slate-100 hover:bg-slate-50 dark:bg-slate-800">
                            <td className="py-3 px-4">
                              <span className={`inline-flex items-center justify-center w-6 h-6 rounded-full text-xs font-bold ${
                                index === 0 ? 'bg-yellow-100 text-yellow-700' :
                                index === 1 ? 'bg-slate-200 text-slate-700' :
                                index === 2 ? 'bg-orange-100 text-orange-700' :
                                'bg-slate-100 text-slate-500'
                              }`}>
                                {index + 1}
                              </span>
                            </td>
                            <td className="py-3 px-4">
                              <div>
                                <p className="font-medium text-slate-900 dark:text-white">{product.name}</p>
                                {product.genericName && <p className="text-sm text-slate-500">{product.genericName}</p>}
                              </div>
                            </td>
                            <td className="py-3 px-4 text-right">
                              <span className="font-medium">{product.quantity}</span>
                            </td>
                            <td className="py-3 px-4 text-right">
                              <span className="font-bold text-green-600">{formatCurrency(product.revenue)}</span>
                            </td>
                            <td className="py-3 px-4">
                              <div className="w-32 bg-slate-100 rounded-full h-2 overflow-hidden">
                                <div className="h-full bg-green-500 rounded-full" style={{ width: `${percentage}%` }} />
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="text-center py-8">
                  <ShoppingCart className="w-12 h-12 text-slate-400 mx-auto mb-2" />
                  <p className="text-slate-500">No sales data for this period</p>
                </div>
              )}
            </Card>
          )}

          {/* Out of Stock Products */}
          {canStock && (
            <Card
              title="Out of Stock"
              subtitle="Products with no sellable stock left"
              action={<Badge variant="danger">{outOfStock.length} products</Badge>}
            >
              {outOfStock.length > 0 ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {outOfStock.slice(0, 12).map((product) => (
                    <div key={product.id} className="p-4 bg-red-50 border border-red-200 rounded-lg">
                      <p className="font-medium text-slate-900 dark:text-white">{product.name}</p>
                      {product.genericName && <p className="text-sm text-slate-500">{product.genericName}</p>}
                      <p className="text-xs text-red-600 mt-2">Reorder Level: {product.reorderLevel}</p>
                      {product.expiredStock > 0 && (
                        <p className="text-xs text-red-600">{product.expiredStock} expired units still on the shelf</p>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-center py-8">
                  <Package className="w-12 h-12 text-green-500 mx-auto mb-2" />
                  <p className="text-green-600">All products are in stock!</p>
                </div>
              )}
            </Card>
          )}
        </div>
      )}
    </div>
  );
};
