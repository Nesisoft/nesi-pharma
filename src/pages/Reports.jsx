import React, { useState, useEffect } from 'react';
import { Card, Button, Badge, Select } from '@/components/common';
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
} from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useFeatures } from '@/hooks/useFeatures';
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
} from '@/services/reports';
import { formatCurrency } from '@/services/receipt';
import { useNavigate, Link } from 'react-router-dom';
import toast from 'react-hot-toast';

export const Reports = () => {
  const { branchId } = useAuth();
  const navigate = useNavigate();
  const {
    hasAdvancedReports: advancedReportsEnabled,
    hasInventoryReports,
    hasPeriodComparison,
    hasSalesAnalytics,
  } = useFeatures();
  const [activeTab, setActiveTab] = useState('sales');
  const [period, setPeriod] = useState('month');
  const [loading, setLoading] = useState(true);

  // Report Data States
  const [salesSummary, setSalesSummary] = useState(null);
  const [topProducts, setTopProducts] = useState([]);
  const [lowStock, setLowStock] = useState([]);
  const [expiringProducts, setExpiringProducts] = useState([]);
  const [outOfStock, setOutOfStock] = useState([]);
  const [inventoryValue, setInventoryValue] = useState(null);
  const [salesByHour, setSalesByHour] = useState([]);
  const [profitMargin, setProfitMargin] = useState(null);

  // New report states
  const [salesByCategory, setSalesByCategory] = useState(null);
  const [batchWiseStock, setBatchWiseStock] = useState(null);
  const [periodComparison, setPeriodComparison] = useState(null);
  const [deadStock, setDeadStock] = useState(null);
  const [comparePeriod1, setComparePeriod1] = useState('week');
  const [comparePeriod2, setComparePeriod2] = useState('month');
  const [deadStockThreshold, setDeadStockThreshold] = useState(90);

  useEffect(() => {
    if (branchId) {
      loadReports();
    }
  }, [branchId, period]);

  const loadReports = async () => {
    setLoading(true);
    try {
      const [
        summaryData,
        topProductsData,
        lowStockData,
        expiringData,
        outOfStockData,
        inventoryData,
        hourlyData,
        marginData,
        categoryData,
        batchData,
        comparisonData,
        deadStockData,
      ] = await Promise.all([
        getSalesSummary(branchId, period),
        getTopSellingProducts(branchId, period, 10),
        getLowStockReport(branchId, 10),
        getExpiringProductsReport(branchId, 90),
        getOutOfStockReport(branchId),
        getInventoryValueReport(branchId),
        getSalesByHourReport(branchId, period),
        getProfitMarginReport(branchId, period),
        getSalesByCategoryReport(branchId, period),
        getBatchWiseStockReport(branchId),
        getPeriodComparisonReport(branchId, comparePeriod1, comparePeriod2),
        getDeadStockReport(branchId, deadStockThreshold),
      ]);

      setSalesSummary(summaryData);
      setTopProducts(topProductsData);
      setLowStock(lowStockData);
      setExpiringProducts(expiringData);
      setOutOfStock(outOfStockData);
      setInventoryValue(inventoryData);
      setSalesByHour(hourlyData);
      setProfitMargin(marginData);
      setSalesByCategory(categoryData);
      setBatchWiseStock(batchData);
      setPeriodComparison(comparisonData);
      setDeadStock(deadStockData);
    } catch (error) {
      console.error('Error loading reports:', error);
      toast.error('Failed to load reports');
    } finally {
      setLoading(false);
    }
  };

  // Load period comparison when comparison periods change
  const loadPeriodComparison = async () => {
    try {
      const comparisonData = await getPeriodComparisonReport(branchId, comparePeriod1, comparePeriod2);
      setPeriodComparison(comparisonData);
    } catch (error) {
      console.error('Error loading period comparison:', error);
    }
  };

  // Load dead stock when threshold changes
  const loadDeadStock = async () => {
    try {
      const deadStockData = await getDeadStockReport(branchId, deadStockThreshold);
      setDeadStock(deadStockData);
    } catch (error) {
      console.error('Error loading dead stock:', error);
    }
  };

  const tabs = [
    { id: 'sales', label: 'Sales Analytics', icon: BarChart3 },
    { id: 'inventory', label: 'Inventory Reports', icon: Package },
    { id: 'comparison', label: 'Period Comparison', icon: ArrowLeftRight },
    // Product Performance is only available in Professional+ plans
    ...(advancedReportsEnabled ? [{ id: 'products', label: 'Product Performance', icon: TrendingUp }] : []),
  ];

  const periodOptions = [
    { value: 'today', label: 'Today' },
    { value: 'yesterday', label: 'Yesterday' },
    { value: 'week', label: 'Last 7 Days' },
    { value: 'month', label: 'Last 30 Days' },
    { value: 'quarter', label: 'Last 90 Days' },
    { value: 'year', label: 'Last Year' },
  ];

  // Trend sparkline component
  const TrendSparkline = ({ data, color = 'blue' }) => {
    if (!data || data.length === 0) return null;
    const max = Math.max(...data.map(d => d.revenue));
    const min = Math.min(...data.map(d => d.revenue));
    const range = max - min || 1;

    return (
      <div className="flex items-end gap-1 h-16">
        {data.slice(-14).map((d, i) => (
          <div
            key={i}
            className={`flex-1 bg-${color}-500 rounded-t transition-all duration-300 min-w-[4px]`}
            style={{
              height: `${((d.revenue - min) / range) * 100}%`,
              minHeight: '4px',
              backgroundColor: color === 'blue' ? '#3b82f6' : '#22c55e',
            }}
            title={`${d.date}: ${formatCurrency(d.revenue)}`}
          />
        ))}
      </div>
    );
  };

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

  return (
    <div>
      <div className="mb-6 flex justify-between items-start">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Reports & Analytics</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">Insights into your pharmacy performance</p>
        </div>
        <div className="flex gap-3">
          <Select
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
            options={periodOptions}
          />
          <Button variant="outline" icon={RefreshCw} onClick={loadReports}>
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
                activeTab === tab.id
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

      {/* Upgrade Notice for Basic Tier */}
      {!advancedReportsEnabled && (
        <Card className="mb-6 bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-blue-900/20 dark:to-indigo-900/20 border-blue-200 dark:border-blue-800">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4">
              <div className="p-3 bg-blue-100 dark:bg-blue-900/40 rounded-lg">
                <Lock className="w-6 h-6 text-blue-600 dark:text-blue-400" />
              </div>
              <div>
                <h3 className="font-semibold text-slate-900 dark:text-white">Unlock Advanced Reports</h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
                  Get detailed product performance analytics, profit margin reports, hourly sales patterns, and export capabilities with Standard plan or higher.
                </p>
              </div>
            </div>
            <Button
              variant="primary"
              onClick={() => navigate('/settings')}
            >
              Upgrade Plan
            </Button>
          </div>
        </Card>
      )}

      {/* Sales Analytics Tab */}
      {activeTab === 'sales' && (
        <div className="space-y-6">
          {!hasSalesAnalytics ? (
            <Card>
              <div className="bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-slate-800 dark:to-slate-700 rounded-lg p-8 text-center">
                <div className="w-16 h-16 bg-blue-100 dark:bg-blue-900 rounded-full flex items-center justify-center mx-auto mb-4">
                  <Lock className="w-8 h-8 text-blue-600 dark:text-blue-400" />
                </div>
                <h3 className="text-xl font-semibold text-slate-900 dark:text-white mb-2">
                  Sales Analytics
                </h3>
                <p className="text-slate-600 dark:text-slate-300 mb-2">
                  Sales by Category, Revenue Trend, Payment Methods, and detailed sales analysis
                </p>
                <p className="text-sm text-slate-500 dark:text-slate-400 mb-6">
                  Unlock comprehensive sales analytics to understand your business performance better.
                </p>
                <Link
                  to="/settings"
                  className="inline-flex items-center px-6 py-3 bg-blue-600 text-white font-medium rounded-lg hover:bg-blue-700 transition-colors"
                >
                  Upgrade to Standard or Higher
                </Link>
              </div>
            </Card>
          ) : (
          <>
          {/* Summary Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <Card className="bg-gradient-to-br from-blue-500 to-blue-600 text-white">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-blue-100 text-sm">Total Revenue</p>
                  <p className="text-2xl font-bold mt-1">
                    {formatCurrency(salesSummary?.totalRevenue || 0)}
                  </p>
                </div>
                <DollarSign className="w-10 h-10 text-blue-200" />
              </div>
            </Card>

            <Card className="bg-gradient-to-br from-green-500 to-green-600 text-white">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-green-100 text-sm">Transactions</p>
                  <p className="text-2xl font-bold mt-1">
                    {salesSummary?.totalTransactions || 0}
                  </p>
                </div>
                <ShoppingCart className="w-10 h-10 text-green-200" />
              </div>
            </Card>

            <Card className="bg-gradient-to-br from-purple-500 to-purple-600 text-white">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-purple-100 text-sm">Avg. Transaction</p>
                  <p className="text-2xl font-bold mt-1">
                    {formatCurrency(salesSummary?.averageTransaction || 0)}
                  </p>
                </div>
                <Activity className="w-10 h-10 text-purple-200" />
              </div>
            </Card>

            <Card className="bg-gradient-to-br from-orange-500 to-orange-600 text-white">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-orange-100 text-sm">Profit Margin</p>
                  <p className="text-2xl font-bold mt-1">
                    {profitMargin?.profitMargin || 0}%
                  </p>
                </div>
                <TrendingUp className="w-10 h-10 text-orange-200" />
              </div>
            </Card>
          </div>

          {/* Charts Row */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Revenue Trend */}
            <Card title="Revenue Trend" subtitle="Daily revenue over selected period">
              {salesSummary?.dailyTrend?.length > 0 ? (
                <div>
                  <TrendSparkline data={salesSummary.dailyTrend} color="blue" />
                  <div className="mt-4 flex justify-between text-xs text-slate-500">
                    <span>{salesSummary.dailyTrend[0]?.date}</span>
                    <span>{salesSummary.dailyTrend[salesSummary.dailyTrend.length - 1]?.date}</span>
                  </div>
                </div>
              ) : (
                <p className="text-slate-500 text-center py-8">No data available</p>
              )}
            </Card>

            {/* Payment Methods */}
            <Card title="Payment Methods" subtitle="Breakdown by payment type">
              {salesSummary?.paymentBreakdown && Object.keys(salesSummary.paymentBreakdown).length > 0 ? (
                <div className="space-y-3">
                  {Object.entries(salesSummary.paymentBreakdown).map(([method, data]) => {
                    // data can be {amount, count} object or just a number
                    const amount = typeof data === 'object' ? (data.amount || 0) : (data || 0);
                    const percentage = salesSummary.totalRevenue > 0
                      ? ((amount / salesSummary.totalRevenue) * 100).toFixed(1)
                      : 0;
                    const colors = {
                      'Cash': 'bg-green-500',
                      'Card': 'bg-blue-500',
                      'Mobile Money': 'bg-purple-500',
                      'Bank Transfer': 'bg-cyan-500',
                    };
                    return (
                      <div key={method} className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <div className={`w-3 h-3 rounded-full ${colors[method] || 'bg-slate-400'}`} />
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

          {/* Sales by Hour */}
          <Card title="Sales by Hour" subtitle="Peak hours analysis">
            <div className="h-48 flex items-end gap-1">
              {salesByHour.map((hour, index) => {
                const maxRevenue = Math.max(...salesByHour.map(h => h.revenue));
                const height = maxRevenue > 0 ? (hour.revenue / maxRevenue) * 100 : 0;
                return (
                  <div
                    key={index}
                    className="flex-1 flex flex-col items-center group relative"
                  >
                    <div
                      className="w-full bg-blue-500 rounded-t hover:bg-blue-600 transition-colors cursor-pointer"
                      style={{ height: `${height}%`, minHeight: hour.revenue > 0 ? '4px' : '0' }}
                    />
                    {index % 3 === 0 && (
                      <span className="text-xs text-slate-500 mt-1">{hour.label}</span>
                    )}
                    <div className="absolute bottom-full mb-2 hidden group-hover:block bg-slate-800 text-white text-xs py-1 px-2 rounded whitespace-nowrap z-10">
                      {hour.label}: {formatCurrency(hour.revenue)} ({hour.transactions} sales)
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>

          {/* Profit Analysis */}
          <Card title="Profit Analysis" subtitle="Revenue vs Cost breakdown">
            <div className="grid grid-cols-3 gap-4">
              <div className="text-center p-4 bg-blue-50 rounded-lg">
                <p className="text-sm text-blue-600">Total Revenue</p>
                <p className="text-xl font-bold text-blue-900">
                  {formatCurrency(profitMargin?.totalRevenue || 0)}
                </p>
              </div>
              <div className="text-center p-4 bg-red-50 rounded-lg">
                <p className="text-sm text-red-600">Total Cost</p>
                <p className="text-xl font-bold text-red-900">
                  {formatCurrency(profitMargin?.totalCost || 0)}
                </p>
              </div>
              <div className="text-center p-4 bg-green-50 rounded-lg">
                <p className="text-sm text-green-600">Gross Profit</p>
                <p className="text-xl font-bold text-green-900">
                  {formatCurrency(profitMargin?.grossProfit || 0)}
                </p>
              </div>
            </div>
          </Card>

          {/* Sales by Category */}
          <Card title="Sales by Category" subtitle="Revenue breakdown by product category">
            {salesByCategory?.categories?.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-700">
                      <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Category</th>
                      <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Qty Sold</th>
                      <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Revenue</th>
                      <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Profit</th>
                      <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Margin</th>
                      <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Share</th>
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
                          <span className="font-bold text-blue-600">{formatCurrency(cat.revenue)}</span>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <span className={`font-medium ${cat.profit >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                            {formatCurrency(cat.profit)}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <Badge variant={parseFloat(cat.profitMargin) >= 20 ? 'success' : parseFloat(cat.profitMargin) >= 10 ? 'warning' : 'danger'}>
                            {cat.profitMargin}%
                          </Badge>
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-2">
                            <div className="w-24 bg-slate-100 rounded-full h-2 overflow-hidden">
                              <div
                                className="h-full bg-blue-500 rounded-full"
                                style={{ width: `${cat.revenuePercentage}%` }}
                              />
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
                      <td className="py-3 px-4 text-right text-blue-600">{formatCurrency(salesByCategory.totalRevenue)}</td>
                      <td colSpan="3"></td>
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
          </>
          )}
        </div>
      )}

      {/* Inventory Reports Tab */}
      {activeTab === 'inventory' && (
        <div className="space-y-6">
          {!hasInventoryReports ? (
            <Card>
              <div className="bg-gradient-to-r from-green-50 to-emerald-50 dark:from-slate-800 dark:to-slate-700 rounded-lg p-8 text-center">
                <div className="w-16 h-16 bg-green-100 dark:bg-green-900 rounded-full flex items-center justify-center mx-auto mb-4">
                  <Lock className="w-8 h-8 text-green-600 dark:text-green-400" />
                </div>
                <h3 className="text-xl font-semibold text-slate-900 dark:text-white mb-2">
                  Inventory Reports
                </h3>
                <p className="text-slate-600 dark:text-slate-300 mb-2">
                  Inventory Value, Low Stock, Expiring Products, and Stock Analysis
                </p>
                <p className="text-sm text-slate-500 dark:text-slate-400 mb-6">
                  Get detailed insights into your inventory levels, values, and stock health.
                </p>
                <Link
                  to="/settings"
                  className="inline-flex items-center px-6 py-3 bg-green-600 text-white font-medium rounded-lg hover:bg-green-700 transition-colors"
                >
                  Upgrade to Standard or Higher
                </Link>
              </div>
            </Card>
          ) : (
          <>
          {/* Inventory Value Summary */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <Card className="bg-gradient-to-br from-blue-500 to-blue-600 text-white">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-blue-100 text-sm">Total Retail Value</p>
                  <p className="text-2xl font-bold mt-1">
                    {formatCurrency(inventoryValue?.totalRetailValue || 0)}
                  </p>
                </div>
                <DollarSign className="w-10 h-10 text-blue-200" />
              </div>
            </Card>

            <Card className="bg-gradient-to-br from-green-500 to-green-600 text-white">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-green-100 text-sm">Potential Profit</p>
                  <p className="text-2xl font-bold mt-1">
                    {formatCurrency(inventoryValue?.potentialProfit || 0)}
                  </p>
                </div>
                <TrendingUp className="w-10 h-10 text-green-200" />
              </div>
            </Card>

            <Card className="bg-gradient-to-br from-orange-500 to-orange-600 text-white">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-orange-100 text-sm">Low Stock Items</p>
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
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Low Stock Alert */}
            <Card
              title="Low Stock Alert"
              subtitle={`${lowStock.length} items need attention`}
              headerAction={
                <Badge variant="warning">{lowStock.length}</Badge>
              }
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
                        <Badge variant="warning">{item.currentStock} left</Badge>
                        <p className="text-xs text-slate-500 mt-1">
                          Reorder at {item.reorderLevel}
                        </p>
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
              subtitle="Products expiring in next 90 days"
              headerAction={
                <Badge variant={expiringProducts.length > 0 ? 'danger' : 'success'}>
                  {expiringProducts.length}
                </Badge>
              }
            >
              {expiringProducts.length > 0 ? (
                <div className="space-y-3 max-h-80 overflow-y-auto">
                  {expiringProducts.slice(0, 10).map((item) => (
                    <div
                      key={item.id}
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
                        <Badge
                          variant={
                            item.isExpired ? 'danger' :
                            item.daysUntilExpiry <= 30 ? 'warning' : 'default'
                          }
                        >
                          {item.isExpired
                            ? 'EXPIRED'
                            : `${item.daysUntilExpiry} days`}
                        </Badge>
                        <p className="text-xs text-slate-500 mt-1">
                          {new Date(item.expiryDate).toLocaleDateString()}
                        </p>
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

          {/* Category Breakdown */}
          <Card title="Inventory by Category" subtitle="Value breakdown by product category">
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
                          <div
                            className="h-full bg-blue-500 rounded-full"
                            style={{ width: `${percentage}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
              </div>
            ) : (
              <p className="text-slate-500 text-center py-8">No inventory data available</p>
            )}
          </Card>

          {/* Batch-wise Stock Report */}
          <Card
            title="Batch-wise Stock Report"
            subtitle={`${batchWiseStock?.summary?.totalBatches || 0} batches across ${batchWiseStock?.summary?.totalProducts || 0} products`}
            headerAction={
              <div className="flex gap-2">
                {batchWiseStock?.summary?.expiredBatches > 0 && (
                  <Badge variant="danger">{batchWiseStock.summary.expiredBatches} expired</Badge>
                )}
                {batchWiseStock?.summary?.criticalBatches > 0 && (
                  <Badge variant="warning">{batchWiseStock.summary.criticalBatches} critical</Badge>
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
                      <th className="text-right py-2 px-3 font-medium text-slate-600 dark:text-slate-300">Cost</th>
                      <th className="text-right py-2 px-3 font-medium text-slate-600 dark:text-slate-300">Selling</th>
                      <th className="text-left py-2 px-3 font-medium text-slate-600 dark:text-slate-300">Expiry</th>
                      <th className="text-left py-2 px-3 font-medium text-slate-600 dark:text-slate-300">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {batchWiseStock.batches.slice(0, 20).map((batch) => (
                      <tr key={batch.id} className={`border-b border-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 ${
                        batch.expiryStatus === 'expired' ? 'bg-red-50' :
                        batch.expiryStatus === 'critical' ? 'bg-orange-50' :
                        batch.expiryStatus === 'warning' ? 'bg-yellow-50' : ''
                      }`}>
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
                        <td className="py-2 px-3 text-right text-slate-600">{formatCurrency(batch.costPrice)}</td>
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
                              batch.expiryStatus === 'warning' ? 'default' : 'success'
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

          {/* Dead Stock Report */}
          <Card
            title="Dead Stock Report"
            subtitle={`Products with no sales in the last ${deadStockThreshold} days`}
            headerAction={
              <div className="flex items-center gap-3">
                <Select
                  value={deadStockThreshold.toString()}
                  onChange={(e) => {
                    setDeadStockThreshold(parseInt(e.target.value));
                    setTimeout(loadDeadStock, 100);
                  }}
                  options={[
                    { value: '30', label: '30 days' },
                    { value: '60', label: '60 days' },
                    { value: '90', label: '90 days' },
                    { value: '180', label: '180 days' },
                  ]}
                />
                {deadStock?.summary?.totalProducts > 0 && (
                  <Badge variant="danger">{deadStock.summary.totalProducts} products</Badge>
                )}
              </div>
            }
          >
            {/* Dead Stock Summary */}
            {deadStock?.summary && deadStock.summary.totalProducts > 0 && (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
                <div className="p-4 bg-red-50 rounded-lg border border-red-200">
                  <p className="text-sm text-red-600">Total Dead Stock</p>
                  <p className="text-2xl font-bold text-red-900">{deadStock.summary.totalProducts}</p>
                  <p className="text-xs text-red-500">{deadStock.summary.totalUnits} units</p>
                </div>
                <div className="p-4 bg-orange-50 rounded-lg border border-orange-200">
                  <p className="text-sm text-orange-600">Capital Tied Up</p>
                  <p className="text-2xl font-bold text-orange-900">{formatCurrency(deadStock.summary.totalCostValue)}</p>
                </div>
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
                          <p className="text-sm text-slate-500">Value</p>
                          <p className="font-bold text-orange-600">{formatCurrency(product.totalCostValue)}</p>
                        </div>
                        <div>
                          <p className="text-sm text-slate-500">Last Sale</p>
                          <p className="font-medium text-slate-700">
                            {product.lastSaleDate
                              ? `${product.daysSinceLastSale} days ago`
                              : 'Never sold'}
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
          </>
          )}
        </div>
      )}

      {/* Period Comparison Tab */}
      {activeTab === 'comparison' && (
        <div className="space-y-6">
          {!hasPeriodComparison ? (
            <Card>
              <div className="bg-gradient-to-r from-purple-50 to-violet-50 dark:from-slate-800 dark:to-slate-700 rounded-lg p-8 text-center">
                <div className="w-16 h-16 bg-purple-100 dark:bg-purple-900 rounded-full flex items-center justify-center mx-auto mb-4">
                  <Lock className="w-8 h-8 text-purple-600 dark:text-purple-400" />
                </div>
                <h3 className="text-xl font-semibold text-slate-900 dark:text-white mb-2">
                  Period Comparison
                </h3>
                <p className="text-slate-600 dark:text-slate-300 mb-2">
                  Compare sales, revenue, and performance across different time periods
                </p>
                <p className="text-sm text-slate-500 dark:text-slate-400 mb-6">
                  Identify trends and patterns by comparing different periods side by side.
                </p>
                <Link
                  to="/settings"
                  className="inline-flex items-center px-6 py-3 bg-purple-600 text-white font-medium rounded-lg hover:bg-purple-700 transition-colors"
                >
                  Upgrade to Standard or Higher
                </Link>
              </div>
            </Card>
          ) : (
          <>
          {/* Period Selection */}
          <Card>
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-slate-700 dark:text-slate-300">Compare</span>
                <Select
                  value={comparePeriod1}
                  onChange={(e) => {
                    setComparePeriod1(e.target.value);
                    setTimeout(loadPeriodComparison, 100);
                  }}
                  options={periodOptions}
                />
              </div>
              <ArrowLeftRight className="w-5 h-5 text-slate-400" />
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-slate-700 dark:text-slate-300">vs</span>
                <Select
                  value={comparePeriod2}
                  onChange={(e) => {
                    setComparePeriod2(e.target.value);
                    setTimeout(loadPeriodComparison, 100);
                  }}
                  options={periodOptions}
                />
              </div>
              <Button variant="outline" icon={RefreshCw} onClick={loadPeriodComparison}>
                Compare
              </Button>
            </div>
          </Card>

          {periodComparison && (
            <>
              {/* Comparison Summary Cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
                {/* Revenue */}
                <Card className="bg-gradient-to-br from-blue-50 to-blue-100 border-blue-200">
                  <div className="text-center">
                    <p className="text-sm text-blue-600 mb-1">Revenue</p>
                    <div className="flex items-center justify-center gap-2">
                      <span className={`text-sm font-medium px-2 py-0.5 rounded ${
                        parseFloat(periodComparison.changes.revenue) > 0
                          ? 'bg-green-100 text-green-700'
                          : parseFloat(periodComparison.changes.revenue) < 0
                          ? 'bg-red-100 text-red-700'
                          : 'bg-slate-100 text-slate-700'
                      }`}>
                        {parseFloat(periodComparison.changes.revenue) > 0 ? '+' : ''}{periodComparison.changes.revenue}%
                      </span>
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
                      <div>
                        <p className="text-slate-500">{periodComparison.period1.label}</p>
                        <p className="font-bold text-blue-900">{formatCurrency(periodComparison.period1.revenue)}</p>
                      </div>
                      <div>
                        <p className="text-slate-500">{periodComparison.period2.label}</p>
                        <p className="font-bold text-blue-700">{formatCurrency(periodComparison.period2.revenue)}</p>
                      </div>
                    </div>
                  </div>
                </Card>

                {/* Transactions */}
                <Card className="bg-gradient-to-br from-green-50 to-green-100 border-green-200">
                  <div className="text-center">
                    <p className="text-sm text-green-600 mb-1">Transactions</p>
                    <div className="flex items-center justify-center gap-2">
                      <span className={`text-sm font-medium px-2 py-0.5 rounded ${
                        parseFloat(periodComparison.changes.transactions) > 0
                          ? 'bg-green-100 text-green-700'
                          : parseFloat(periodComparison.changes.transactions) < 0
                          ? 'bg-red-100 text-red-700'
                          : 'bg-slate-100 text-slate-700'
                      }`}>
                        {parseFloat(periodComparison.changes.transactions) > 0 ? '+' : ''}{periodComparison.changes.transactions}%
                      </span>
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
                      <div>
                        <p className="text-slate-500">{periodComparison.period1.label}</p>
                        <p className="font-bold text-green-900">{periodComparison.period1.transactions}</p>
                      </div>
                      <div>
                        <p className="text-slate-500">{periodComparison.period2.label}</p>
                        <p className="font-bold text-green-700">{periodComparison.period2.transactions}</p>
                      </div>
                    </div>
                  </div>
                </Card>

                {/* Items Sold */}
                <Card className="bg-gradient-to-br from-purple-50 to-purple-100 border-purple-200">
                  <div className="text-center">
                    <p className="text-sm text-purple-600 mb-1">Items Sold</p>
                    <div className="flex items-center justify-center gap-2">
                      <span className={`text-sm font-medium px-2 py-0.5 rounded ${
                        parseFloat(periodComparison.changes.itemsSold) > 0
                          ? 'bg-green-100 text-green-700'
                          : parseFloat(periodComparison.changes.itemsSold) < 0
                          ? 'bg-red-100 text-red-700'
                          : 'bg-slate-100 text-slate-700'
                      }`}>
                        {parseFloat(periodComparison.changes.itemsSold) > 0 ? '+' : ''}{periodComparison.changes.itemsSold}%
                      </span>
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
                      <div>
                        <p className="text-slate-500">{periodComparison.period1.label}</p>
                        <p className="font-bold text-purple-900">{periodComparison.period1.itemsSold}</p>
                      </div>
                      <div>
                        <p className="text-slate-500">{periodComparison.period2.label}</p>
                        <p className="font-bold text-purple-700">{periodComparison.period2.itemsSold}</p>
                      </div>
                    </div>
                  </div>
                </Card>

                {/* Profit */}
                <Card className="bg-gradient-to-br from-orange-50 to-orange-100 border-orange-200">
                  <div className="text-center">
                    <p className="text-sm text-orange-600 mb-1">Gross Profit</p>
                    <div className="flex items-center justify-center gap-2">
                      <span className={`text-sm font-medium px-2 py-0.5 rounded ${
                        parseFloat(periodComparison.changes.profit) > 0
                          ? 'bg-green-100 text-green-700'
                          : parseFloat(periodComparison.changes.profit) < 0
                          ? 'bg-red-100 text-red-700'
                          : 'bg-slate-100 text-slate-700'
                      }`}>
                        {parseFloat(periodComparison.changes.profit) > 0 ? '+' : ''}{periodComparison.changes.profit}%
                      </span>
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
                      <div>
                        <p className="text-slate-500">{periodComparison.period1.label}</p>
                        <p className="font-bold text-orange-900">{formatCurrency(periodComparison.period1.profit)}</p>
                      </div>
                      <div>
                        <p className="text-slate-500">{periodComparison.period2.label}</p>
                        <p className="font-bold text-orange-700">{formatCurrency(periodComparison.period2.profit)}</p>
                      </div>
                    </div>
                  </div>
                </Card>

                {/* Avg Transaction */}
                <Card className="bg-gradient-to-br from-cyan-50 to-cyan-100 border-cyan-200">
                  <div className="text-center">
                    <p className="text-sm text-cyan-600 mb-1">Avg Transaction</p>
                    <div className="flex items-center justify-center gap-2">
                      <span className={`text-sm font-medium px-2 py-0.5 rounded ${
                        parseFloat(periodComparison.changes.avgTransaction) > 0
                          ? 'bg-green-100 text-green-700'
                          : parseFloat(periodComparison.changes.avgTransaction) < 0
                          ? 'bg-red-100 text-red-700'
                          : 'bg-slate-100 text-slate-700'
                      }`}>
                        {parseFloat(periodComparison.changes.avgTransaction) > 0 ? '+' : ''}{periodComparison.changes.avgTransaction}%
                      </span>
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
                      <div>
                        <p className="text-slate-500">{periodComparison.period1.label}</p>
                        <p className="font-bold text-cyan-900">{formatCurrency(periodComparison.period1.avgTransaction)}</p>
                      </div>
                      <div>
                        <p className="text-slate-500">{periodComparison.period2.label}</p>
                        <p className="font-bold text-cyan-700">{formatCurrency(periodComparison.period2.avgTransaction)}</p>
                      </div>
                    </div>
                  </div>
                </Card>
              </div>

              {/* Detailed Comparison Table */}
              <Card title="Detailed Comparison" subtitle={`${periodComparison.period1.label} vs ${periodComparison.period2.label}`}>
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-700">
                        <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Metric</th>
                        <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">{periodComparison.period1.label}</th>
                        <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">{periodComparison.period2.label}</th>
                        <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Change</th>
                        <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Trend</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr className="border-b border-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800">
                        <td className="py-3 px-4 font-medium text-slate-900 dark:text-white">Revenue</td>
                        <td className="py-3 px-4 text-right">{formatCurrency(periodComparison.period1.revenue)}</td>
                        <td className="py-3 px-4 text-right">{formatCurrency(periodComparison.period2.revenue)}</td>
                        <td className={`py-3 px-4 text-right font-medium ${
                          parseFloat(periodComparison.changes.revenue) >= 0 ? 'text-green-600' : 'text-red-600'
                        }`}>
                          {parseFloat(periodComparison.changes.revenue) > 0 ? '+' : ''}{periodComparison.changes.revenue}%
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center">
                            <TrendingUp className={`w-4 h-4 ${
                              parseFloat(periodComparison.changes.revenue) >= 0 ? 'text-green-500' : 'text-red-500 rotate-180'
                            }`} />
                          </div>
                        </td>
                      </tr>
                      <tr className="border-b border-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800">
                        <td className="py-3 px-4 font-medium text-slate-900 dark:text-white">Transactions</td>
                        <td className="py-3 px-4 text-right">{periodComparison.period1.transactions}</td>
                        <td className="py-3 px-4 text-right">{periodComparison.period2.transactions}</td>
                        <td className={`py-3 px-4 text-right font-medium ${
                          parseFloat(periodComparison.changes.transactions) >= 0 ? 'text-green-600' : 'text-red-600'
                        }`}>
                          {parseFloat(periodComparison.changes.transactions) > 0 ? '+' : ''}{periodComparison.changes.transactions}%
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center">
                            <TrendingUp className={`w-4 h-4 ${
                              parseFloat(periodComparison.changes.transactions) >= 0 ? 'text-green-500' : 'text-red-500 rotate-180'
                            }`} />
                          </div>
                        </td>
                      </tr>
                      <tr className="border-b border-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800">
                        <td className="py-3 px-4 font-medium text-slate-900 dark:text-white">Items Sold</td>
                        <td className="py-3 px-4 text-right">{periodComparison.period1.itemsSold}</td>
                        <td className="py-3 px-4 text-right">{periodComparison.period2.itemsSold}</td>
                        <td className={`py-3 px-4 text-right font-medium ${
                          parseFloat(periodComparison.changes.itemsSold) >= 0 ? 'text-green-600' : 'text-red-600'
                        }`}>
                          {parseFloat(periodComparison.changes.itemsSold) > 0 ? '+' : ''}{periodComparison.changes.itemsSold}%
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center">
                            <TrendingUp className={`w-4 h-4 ${
                              parseFloat(periodComparison.changes.itemsSold) >= 0 ? 'text-green-500' : 'text-red-500 rotate-180'
                            }`} />
                          </div>
                        </td>
                      </tr>
                      <tr className="border-b border-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800">
                        <td className="py-3 px-4 font-medium text-slate-900 dark:text-white">Cost of Goods</td>
                        <td className="py-3 px-4 text-right">{formatCurrency(periodComparison.period1.cost)}</td>
                        <td className="py-3 px-4 text-right">{formatCurrency(periodComparison.period2.cost)}</td>
                        <td className="py-3 px-4 text-right text-slate-500">-</td>
                        <td className="py-3 px-4">-</td>
                      </tr>
                      <tr className="border-b border-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800">
                        <td className="py-3 px-4 font-medium text-slate-900 dark:text-white">Gross Profit</td>
                        <td className="py-3 px-4 text-right">{formatCurrency(periodComparison.period1.profit)}</td>
                        <td className="py-3 px-4 text-right">{formatCurrency(periodComparison.period2.profit)}</td>
                        <td className={`py-3 px-4 text-right font-medium ${
                          parseFloat(periodComparison.changes.profit) >= 0 ? 'text-green-600' : 'text-red-600'
                        }`}>
                          {parseFloat(periodComparison.changes.profit) > 0 ? '+' : ''}{periodComparison.changes.profit}%
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center">
                            <TrendingUp className={`w-4 h-4 ${
                              parseFloat(periodComparison.changes.profit) >= 0 ? 'text-green-500' : 'text-red-500 rotate-180'
                            }`} />
                          </div>
                        </td>
                      </tr>
                      <tr className="border-b border-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800">
                        <td className="py-3 px-4 font-medium text-slate-900 dark:text-white">Profit Margin</td>
                        <td className="py-3 px-4 text-right">{periodComparison.period1.profitMargin}%</td>
                        <td className="py-3 px-4 text-right">{periodComparison.period2.profitMargin}%</td>
                        <td className="py-3 px-4 text-right text-slate-500">-</td>
                        <td className="py-3 px-4">-</td>
                      </tr>
                      <tr className="hover:bg-slate-50 dark:hover:bg-slate-800">
                        <td className="py-3 px-4 font-medium text-slate-900 dark:text-white">Avg Transaction</td>
                        <td className="py-3 px-4 text-right">{formatCurrency(periodComparison.period1.avgTransaction)}</td>
                        <td className="py-3 px-4 text-right">{formatCurrency(periodComparison.period2.avgTransaction)}</td>
                        <td className={`py-3 px-4 text-right font-medium ${
                          parseFloat(periodComparison.changes.avgTransaction) >= 0 ? 'text-green-600' : 'text-red-600'
                        }`}>
                          {parseFloat(periodComparison.changes.avgTransaction) > 0 ? '+' : ''}{periodComparison.changes.avgTransaction}%
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center">
                            <TrendingUp className={`w-4 h-4 ${
                              parseFloat(periodComparison.changes.avgTransaction) >= 0 ? 'text-green-500' : 'text-red-500 rotate-180'
                            }`} />
                          </div>
                        </td>
                      </tr>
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
      {activeTab === 'products' && (
        <div className="space-y-6">
          {/* Top Selling Products */}
          <Card title="Top Selling Products" subtitle={`Best performers for selected period`}>
            {topProducts.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-700">
                      <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">#</th>
                      <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Product</th>
                      <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Qty Sold</th>
                      <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Revenue</th>
                      <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Performance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {topProducts.map((product, index) => {
                      const maxRevenue = topProducts[0]?.revenue || 1;
                      const percentage = (product.revenue / maxRevenue) * 100;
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
                              {product.genericName && (
                                <p className="text-sm text-slate-500">{product.genericName}</p>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <span className="font-medium">{product.quantity}</span>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <span className="font-bold text-green-600">
                              {formatCurrency(product.revenue)}
                            </span>
                          </td>
                          <td className="py-3 px-4">
                            <div className="w-32 bg-slate-100 rounded-full h-2 overflow-hidden">
                              <div
                                className="h-full bg-green-500 rounded-full"
                                style={{ width: `${percentage}%` }}
                              />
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

          {/* Out of Stock Products */}
          <Card
            title="Out of Stock"
            subtitle="Products that need restocking"
            headerAction={
              <Badge variant="danger">{outOfStock.length} items</Badge>
            }
          >
            {outOfStock.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {outOfStock.slice(0, 12).map((product) => (
                  <div
                    key={product.id}
                    className="p-4 bg-red-50 border border-red-200 rounded-lg"
                  >
                    <p className="font-medium text-slate-900 dark:text-white">{product.name}</p>
                    {product.genericName && (
                      <p className="text-sm text-slate-500">{product.genericName}</p>
                    )}
                    <p className="text-xs text-red-600 mt-2">
                      Reorder Level: {product.reorderLevel}
                    </p>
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
        </div>
      )}
    </div>
  );
};
