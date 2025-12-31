import React, { useState, useEffect } from 'react';
import { Card, Button, Badge, Select, ExportButton } from '@/components/common';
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
  ArrowUpDown,
  Archive,
  ChevronDown,
  ChevronUp,
  TrendingDown,
} from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useFeature } from '@/hooks/useFeature';
import { FEATURES } from '@/config/features';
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
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

export const Reports = () => {
  const { branchId } = useAuth();
  const navigate = useNavigate();
  const { isEnabled: advancedReportsEnabled } = useFeature(FEATURES.MODULES.ADVANCED_REPORTS);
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
  const [salesByCategory, setSalesByCategory] = useState([]);
  const [batchWiseStock, setBatchWiseStock] = useState(null);
  const [periodComparison, setPeriodComparison] = useState(null);
  const [deadStock, setDeadStock] = useState(null);
  const [comparisonPeriod1, setComparisonPeriod1] = useState('month');
  const [comparisonPeriod2, setComparisonPeriod2] = useState('quarter');
  const [deadStockDays, setDeadStockDays] = useState(90);
  const [expandedCategories, setExpandedCategories] = useState({});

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
        getPeriodComparisonReport(branchId, comparisonPeriod1, comparisonPeriod2),
        getDeadStockReport(branchId, deadStockDays),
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

  // Load period comparison when periods change
  const loadPeriodComparison = async () => {
    try {
      const data = await getPeriodComparisonReport(branchId, comparisonPeriod1, comparisonPeriod2);
      setPeriodComparison(data);
    } catch (error) {
      console.error('Error loading period comparison:', error);
    }
  };

  // Load dead stock when threshold changes
  const loadDeadStock = async () => {
    try {
      const data = await getDeadStockReport(branchId, deadStockDays);
      setDeadStock(data);
    } catch (error) {
      console.error('Error loading dead stock:', error);
    }
  };

  const toggleCategory = (category) => {
    setExpandedCategories(prev => ({
      ...prev,
      [category]: !prev[category],
    }));
  };

  const tabs = [
    { id: 'sales', label: 'Sales Analytics', icon: BarChart3 },
    { id: 'inventory', label: 'Inventory Reports', icon: Package },
    { id: 'comparison', label: 'Period Comparison', icon: ArrowUpDown },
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
                  {Object.entries(salesSummary.paymentBreakdown).map(([method, amount]) => {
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
            {salesByCategory.length > 0 ? (
              <div className="space-y-4">
                {/* Summary Stats */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
                  <div className="text-center p-3 bg-slate-50 dark:bg-slate-800 rounded-lg">
                    <p className="text-sm text-slate-500">Categories</p>
                    <p className="text-xl font-bold text-slate-900 dark:text-white">{salesByCategory.length}</p>
                  </div>
                  <div className="text-center p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg">
                    <p className="text-sm text-blue-600">Total Revenue</p>
                    <p className="text-xl font-bold text-blue-900 dark:text-blue-400">
                      {formatCurrency(salesByCategory.reduce((sum, c) => sum + c.totalRevenue, 0))}
                    </p>
                  </div>
                  <div className="text-center p-3 bg-green-50 dark:bg-green-900/20 rounded-lg">
                    <p className="text-sm text-green-600">Total Profit</p>
                    <p className="text-xl font-bold text-green-900 dark:text-green-400">
                      {formatCurrency(salesByCategory.reduce((sum, c) => sum + c.grossProfit, 0))}
                    </p>
                  </div>
                  <div className="text-center p-3 bg-purple-50 dark:bg-purple-900/20 rounded-lg">
                    <p className="text-sm text-purple-600">Avg Margin</p>
                    <p className="text-xl font-bold text-purple-900 dark:text-purple-400">
                      {(salesByCategory.reduce((sum, c) => sum + parseFloat(c.profitMargin), 0) / salesByCategory.length || 0).toFixed(1)}%
                    </p>
                  </div>
                </div>

                {/* Category List */}
                <div className="space-y-3">
                  {salesByCategory.map((category) => {
                    const totalRevenue = salesByCategory.reduce((sum, c) => sum + c.totalRevenue, 0);
                    const percentage = totalRevenue > 0 ? (category.totalRevenue / totalRevenue * 100).toFixed(1) : 0;
                    const isExpanded = expandedCategories[category.category];

                    return (
                      <div key={category.category} className="border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden">
                        <div
                          className="p-4 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                          onClick={() => toggleCategory(category.category)}
                        >
                          <div className="flex items-center justify-between mb-2">
                            <div className="flex items-center gap-3">
                              <Layers className="w-5 h-5 text-blue-500" />
                              <span className="font-medium text-slate-900 dark:text-white">{category.category}</span>
                              <Badge variant="default" size="sm">{category.products.length} products</Badge>
                            </div>
                            <div className="flex items-center gap-4">
                              <div className="text-right">
                                <p className="font-bold text-slate-900 dark:text-white">{formatCurrency(category.totalRevenue)}</p>
                                <p className="text-xs text-slate-500">{percentage}% of total</p>
                              </div>
                              {isExpanded ? (
                                <ChevronUp className="w-5 h-5 text-slate-400" />
                              ) : (
                                <ChevronDown className="w-5 h-5 text-slate-400" />
                              )}
                            </div>
                          </div>
                          {/* Progress bar */}
                          <div className="h-2 bg-slate-100 dark:bg-slate-700 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-blue-500 rounded-full transition-all duration-300"
                              style={{ width: `${percentage}%` }}
                            />
                          </div>
                          {/* Quick stats */}
                          <div className="flex gap-6 mt-2 text-sm">
                            <span className="text-slate-500">
                              Qty: <span className="font-medium text-slate-700 dark:text-slate-300">{category.totalQuantity}</span>
                            </span>
                            <span className="text-slate-500">
                              Profit: <span className="font-medium text-green-600">{formatCurrency(category.grossProfit)}</span>
                            </span>
                            <span className="text-slate-500">
                              Margin: <span className="font-medium text-purple-600">{category.profitMargin}%</span>
                            </span>
                          </div>
                        </div>

                        {/* Expanded product details */}
                        {isExpanded && (
                          <div className="border-t border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-4">
                            <p className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-3">Top Products in Category</p>
                            <div className="space-y-2">
                              {category.products.slice(0, 5).map((product, idx) => (
                                <div key={idx} className="flex items-center justify-between p-2 bg-white dark:bg-slate-900 rounded-lg">
                                  <div className="flex items-center gap-2">
                                    <span className="text-xs font-bold text-slate-400 w-5">{idx + 1}.</span>
                                    <span className="text-sm text-slate-700 dark:text-slate-300">{product.name}</span>
                                  </div>
                                  <div className="flex items-center gap-4 text-sm">
                                    <span className="text-slate-500">{product.quantity} sold</span>
                                    <span className="font-medium text-green-600">{formatCurrency(product.revenue)}</span>
                                  </div>
                                </div>
                              ))}
                              {category.products.length > 5 && (
                                <p className="text-xs text-slate-500 text-center pt-2">
                                  + {category.products.length - 5} more products
                                </p>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <p className="text-slate-500 text-center py-8">No sales data for this period</p>
            )}
          </Card>
        </div>
      )}

      {/* Inventory Reports Tab */}
      {activeTab === 'inventory' && (
        <div className="space-y-6">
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
            subtitle="Detailed stock breakdown by batch"
            action={
              batchWiseStock?.batches && (
                <ExportButton
                  data={batchWiseStock.batches.map(b => ({
                    'Product': b.productName,
                    'Generic Name': b.genericName,
                    'Category': b.category,
                    'Batch Number': b.batchNumber,
                    'Quantity': b.quantity,
                    'Expiry Date': b.expiryDate ? new Date(b.expiryDate).toLocaleDateString() : 'N/A',
                    'Days Until Expiry': b.daysUntilExpiry ?? 'N/A',
                    'Cost Price': b.costPrice,
                    'Selling Price': b.sellingPrice,
                    'Cost Value': b.costValue,
                    'Retail Value': b.retailValue,
                    'Supplier': b.supplier,
                    'Status': b.expiryStatus,
                  }))}
                  filename="batch-wise-stock-report"
                  sheetName="Batch Stock"
                />
              )
            }
          >
            {batchWiseStock?.batches?.length > 0 ? (
              <div>
                {/* Summary Stats */}
                <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3 mb-4">
                  <div className="text-center p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg">
                    <p className="text-xs text-blue-600">Total Batches</p>
                    <p className="text-lg font-bold text-blue-900 dark:text-blue-400">{batchWiseStock.summary.totalBatches}</p>
                  </div>
                  <div className="text-center p-3 bg-green-50 dark:bg-green-900/20 rounded-lg">
                    <p className="text-xs text-green-600">Products</p>
                    <p className="text-lg font-bold text-green-900 dark:text-green-400">{batchWiseStock.summary.totalProducts}</p>
                  </div>
                  <div className="text-center p-3 bg-purple-50 dark:bg-purple-900/20 rounded-lg">
                    <p className="text-xs text-purple-600">Retail Value</p>
                    <p className="text-lg font-bold text-purple-900 dark:text-purple-400">{formatCurrency(batchWiseStock.summary.totalRetailValue)}</p>
                  </div>
                  <div className="text-center p-3 bg-slate-50 dark:bg-slate-800 rounded-lg">
                    <p className="text-xs text-slate-600">Cost Value</p>
                    <p className="text-lg font-bold text-slate-900 dark:text-slate-300">{formatCurrency(batchWiseStock.summary.totalCostValue)}</p>
                  </div>
                  <div className="text-center p-3 bg-red-50 dark:bg-red-900/20 rounded-lg">
                    <p className="text-xs text-red-600">Expired</p>
                    <p className="text-lg font-bold text-red-900 dark:text-red-400">{batchWiseStock.summary.expiredBatches}</p>
                  </div>
                  <div className="text-center p-3 bg-orange-50 dark:bg-orange-900/20 rounded-lg">
                    <p className="text-xs text-orange-600">Critical (30d)</p>
                    <p className="text-lg font-bold text-orange-900 dark:text-orange-400">{batchWiseStock.summary.criticalBatches}</p>
                  </div>
                  <div className="text-center p-3 bg-yellow-50 dark:bg-yellow-900/20 rounded-lg">
                    <p className="text-xs text-yellow-600">Warning (90d)</p>
                    <p className="text-lg font-bold text-yellow-900 dark:text-yellow-400">{batchWiseStock.summary.warningBatches}</p>
                  </div>
                </div>

                {/* Batch Table */}
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800">
                        <th className="text-left py-2 px-3 font-medium text-slate-600 dark:text-slate-300">Product</th>
                        <th className="text-left py-2 px-3 font-medium text-slate-600 dark:text-slate-300">Batch</th>
                        <th className="text-right py-2 px-3 font-medium text-slate-600 dark:text-slate-300">Qty</th>
                        <th className="text-left py-2 px-3 font-medium text-slate-600 dark:text-slate-300">Expiry</th>
                        <th className="text-right py-2 px-3 font-medium text-slate-600 dark:text-slate-300">Retail Value</th>
                        <th className="text-left py-2 px-3 font-medium text-slate-600 dark:text-slate-300">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {batchWiseStock.batches.slice(0, 15).map((batch) => (
                        <tr key={batch.id} className="border-b border-slate-100 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800">
                          <td className="py-2 px-3">
                            <p className="font-medium text-slate-900 dark:text-white">{batch.productName}</p>
                            <p className="text-xs text-slate-500">{batch.category}</p>
                          </td>
                          <td className="py-2 px-3 font-mono text-slate-700 dark:text-slate-300">{batch.batchNumber}</td>
                          <td className="py-2 px-3 text-right font-medium">{batch.quantity}</td>
                          <td className="py-2 px-3">
                            {batch.expiryDate ? (
                              <div>
                                <p className="text-slate-700 dark:text-slate-300">{new Date(batch.expiryDate).toLocaleDateString()}</p>
                                <p className={`text-xs ${
                                  batch.daysUntilExpiry <= 0 ? 'text-red-600' :
                                  batch.daysUntilExpiry <= 30 ? 'text-orange-600' :
                                  batch.daysUntilExpiry <= 90 ? 'text-yellow-600' : 'text-green-600'
                                }`}>
                                  {batch.daysUntilExpiry <= 0 ? 'Expired' : `${batch.daysUntilExpiry} days left`}
                                </p>
                              </div>
                            ) : (
                              <span className="text-slate-400">N/A</span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-right font-medium text-green-600">{formatCurrency(batch.retailValue)}</td>
                          <td className="py-2 px-3">
                            <Badge
                              variant={
                                batch.expiryStatus === 'expired' ? 'danger' :
                                batch.expiryStatus === 'critical' ? 'warning' :
                                batch.expiryStatus === 'warning' ? 'default' : 'success'
                              }
                              size="sm"
                            >
                              {batch.expiryStatus === 'no-expiry' ? 'No Expiry' :
                               batch.expiryStatus === 'expired' ? 'Expired' :
                               batch.expiryStatus === 'critical' ? 'Critical' :
                               batch.expiryStatus === 'warning' ? 'Warning' : 'Good'}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {batchWiseStock.batches.length > 15 && (
                    <p className="text-sm text-center text-slate-500 py-3">
                      Showing 15 of {batchWiseStock.batches.length} batches. Export for full report.
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-slate-500 text-center py-8">No batch data available</p>
            )}
          </Card>

          {/* Dead Stock Report */}
          <Card
            title="Dead Stock Report"
            subtitle={`Products with no sales in last ${deadStockDays} days`}
            action={
              <div className="flex items-center gap-3">
                <Select
                  value={deadStockDays.toString()}
                  onChange={(e) => {
                    setDeadStockDays(parseInt(e.target.value));
                    setTimeout(loadDeadStock, 100);
                  }}
                  options={[
                    { value: '30', label: '30 days' },
                    { value: '60', label: '60 days' },
                    { value: '90', label: '90 days' },
                    { value: '180', label: '180 days' },
                  ]}
                />
                {deadStock?.items && (
                  <ExportButton
                    data={deadStock.items.map(item => ({
                      'Product': item.productName,
                      'Generic Name': item.genericName,
                      'Category': item.category,
                      'Stock': item.totalStock,
                      'Cost Value': item.totalCostValue,
                      'Retail Value': item.totalRetailValue,
                      'Last Sale': item.lastSaleDate ? new Date(item.lastSaleDate).toLocaleDateString() : 'Never',
                      'Days Since Last Sale': item.daysSinceLastSale ?? 'Never sold',
                      'Recommendation': item.recommendation,
                    }))}
                    filename="dead-stock-report"
                    sheetName="Dead Stock"
                  />
                )}
              </div>
            }
          >
            {deadStock?.items?.length > 0 ? (
              <div>
                {/* Summary */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
                  <div className="text-center p-3 bg-red-50 dark:bg-red-900/20 rounded-lg border border-red-200 dark:border-red-800">
                    <Archive className="w-6 h-6 mx-auto text-red-500 mb-1" />
                    <p className="text-xs text-red-600">Dead Stock Items</p>
                    <p className="text-xl font-bold text-red-900 dark:text-red-400">{deadStock.summary.totalItems}</p>
                  </div>
                  <div className="text-center p-3 bg-orange-50 dark:bg-orange-900/20 rounded-lg border border-orange-200 dark:border-orange-800">
                    <Package className="w-6 h-6 mx-auto text-orange-500 mb-1" />
                    <p className="text-xs text-orange-600">Total Units</p>
                    <p className="text-xl font-bold text-orange-900 dark:text-orange-400">{deadStock.summary.totalUnits}</p>
                  </div>
                  <div className="text-center p-3 bg-purple-50 dark:bg-purple-900/20 rounded-lg border border-purple-200 dark:border-purple-800">
                    <DollarSign className="w-6 h-6 mx-auto text-purple-500 mb-1" />
                    <p className="text-xs text-purple-600">Value at Risk</p>
                    <p className="text-xl font-bold text-purple-900 dark:text-purple-400">{formatCurrency(deadStock.summary.totalRetailValue)}</p>
                  </div>
                  <div className="text-center p-3 bg-slate-50 dark:bg-slate-800 rounded-lg border border-slate-200 dark:border-slate-700">
                    <AlertTriangle className="w-6 h-6 mx-auto text-slate-500 mb-1" />
                    <p className="text-xs text-slate-600">Potential Loss</p>
                    <p className="text-xl font-bold text-slate-900 dark:text-slate-300">{formatCurrency(deadStock.summary.potentialLoss)}</p>
                  </div>
                </div>

                {/* Dead Stock List */}
                <div className="space-y-3 max-h-96 overflow-y-auto">
                  {deadStock.items.slice(0, 10).map((item) => (
                    <div
                      key={item.productId}
                      className="p-4 border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/10 rounded-lg"
                    >
                      <div className="flex items-center justify-between mb-2">
                        <div>
                          <h4 className="font-medium text-slate-900 dark:text-white">{item.productName}</h4>
                          {item.genericName && (
                            <p className="text-sm text-slate-500">{item.genericName}</p>
                          )}
                          <p className="text-xs text-slate-400">{item.category}</p>
                        </div>
                        <div className="text-right">
                          <p className="font-bold text-red-600">{formatCurrency(item.totalRetailValue)}</p>
                          <p className="text-sm text-slate-500">{item.totalStock} units</p>
                        </div>
                      </div>
                      <div className="flex items-center justify-between text-sm border-t border-red-200 dark:border-red-800 pt-2 mt-2">
                        <span className="text-slate-500">
                          Last sold: {item.lastSaleDate
                            ? `${new Date(item.lastSaleDate).toLocaleDateString()} (${item.daysSinceLastSale} days ago)`
                            : 'Never sold'}
                        </span>
                        <Badge variant="warning" size="sm">{item.recommendation}</Badge>
                      </div>
                    </div>
                  ))}
                </div>

                {deadStock.items.length > 10 && (
                  <p className="text-sm text-center text-slate-500 pt-3">
                    Showing 10 of {deadStock.items.length} dead stock items. Export for full report.
                  </p>
                )}

                {/* Category Breakdown */}
                {Object.keys(deadStock.summary.byCategory).length > 0 && (
                  <div className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-700">
                    <p className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">Dead Stock by Category</p>
                    <div className="flex flex-wrap gap-2">
                      {Object.entries(deadStock.summary.byCategory).map(([category, data]) => (
                        <div key={category} className="px-3 py-1 bg-slate-100 dark:bg-slate-800 rounded-full text-sm">
                          <span className="text-slate-700 dark:text-slate-300">{category}:</span>
                          <span className="font-medium text-slate-900 dark:text-white ml-1">{data.count} items</span>
                          <span className="text-slate-500 ml-1">({formatCurrency(data.value)})</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="text-center py-8">
                <TrendingUp className="w-12 h-12 text-green-500 mx-auto mb-2" />
                <p className="text-green-600">No dead stock detected!</p>
                <p className="text-sm text-slate-500 mt-1">All products have been sold in the last {deadStockDays} days.</p>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* Period Comparison Tab */}
      {activeTab === 'comparison' && (
        <div className="space-y-6">
          {/* Period Selectors */}
          <Card>
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-slate-700 dark:text-slate-300">Compare</span>
                <Select
                  value={comparisonPeriod1}
                  onChange={(e) => {
                    setComparisonPeriod1(e.target.value);
                    setTimeout(loadPeriodComparison, 100);
                  }}
                  options={periodOptions}
                />
              </div>
              <ArrowUpDown className="w-5 h-5 text-slate-400" />
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-slate-700 dark:text-slate-300">vs</span>
                <Select
                  value={comparisonPeriod2}
                  onChange={(e) => {
                    setComparisonPeriod2(e.target.value);
                    setTimeout(loadPeriodComparison, 100);
                  }}
                  options={periodOptions}
                />
              </div>
              <Button variant="outline" size="sm" onClick={loadPeriodComparison}>
                Compare
              </Button>
            </div>
          </Card>

          {periodComparison && (
            <>
              {/* Comparison Summary */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
                {[
                  {
                    label: 'Revenue',
                    current: periodComparison.period1.stats.totalRevenue,
                    previous: periodComparison.period2.stats.totalRevenue,
                    change: periodComparison.comparison.revenueChange,
                    format: formatCurrency,
                    color: 'blue',
                  },
                  {
                    label: 'Transactions',
                    current: periodComparison.period1.stats.totalTransactions,
                    previous: periodComparison.period2.stats.totalTransactions,
                    change: periodComparison.comparison.transactionsChange,
                    format: (v) => v.toString(),
                    color: 'green',
                  },
                  {
                    label: 'Items Sold',
                    current: periodComparison.period1.stats.totalItemsSold,
                    previous: periodComparison.period2.stats.totalItemsSold,
                    change: periodComparison.comparison.itemsSoldChange,
                    format: (v) => v.toString(),
                    color: 'purple',
                  },
                  {
                    label: 'Gross Profit',
                    current: periodComparison.period1.stats.grossProfit,
                    previous: periodComparison.period2.stats.grossProfit,
                    change: periodComparison.comparison.profitChange,
                    format: formatCurrency,
                    color: 'orange',
                  },
                  {
                    label: 'Avg Transaction',
                    current: periodComparison.period1.stats.averageTransaction,
                    previous: periodComparison.period2.stats.averageTransaction,
                    change: periodComparison.comparison.avgTransactionChange,
                    format: formatCurrency,
                    color: 'cyan',
                  },
                ].map((metric) => {
                  const changeNum = parseFloat(metric.change);
                  const isPositive = changeNum > 0;
                  const isNeutral = changeNum === 0;

                  return (
                    <Card key={metric.label} className="relative overflow-hidden">
                      <div className="flex items-start justify-between">
                        <div>
                          <p className="text-sm text-slate-500 dark:text-slate-400">{metric.label}</p>
                          <p className="text-2xl font-bold text-slate-900 dark:text-white mt-1">
                            {metric.format(metric.current)}
                          </p>
                          <p className="text-xs text-slate-400 mt-1">
                            vs {metric.format(metric.previous)}
                          </p>
                        </div>
                        <div className={`flex items-center gap-1 px-2 py-1 rounded-full text-sm font-medium ${
                          isNeutral
                            ? 'bg-slate-100 text-slate-600'
                            : isPositive
                            ? 'bg-green-100 text-green-700'
                            : 'bg-red-100 text-red-700'
                        }`}>
                          {isPositive ? (
                            <TrendingUp className="w-4 h-4" />
                          ) : !isNeutral ? (
                            <TrendingDown className="w-4 h-4" />
                          ) : null}
                          {isPositive ? '+' : ''}{metric.change}%
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>

              {/* Side by Side Comparison */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Period 1 Details */}
                <Card title={`${comparisonPeriod1.charAt(0).toUpperCase() + comparisonPeriod1.slice(1)} Details`}>
                  <div className="space-y-4">
                    <div className="flex justify-between items-center py-2 border-b border-slate-100 dark:border-slate-700">
                      <span className="text-slate-600 dark:text-slate-400">Total Revenue</span>
                      <span className="font-bold text-slate-900 dark:text-white">
                        {formatCurrency(periodComparison.period1.stats.totalRevenue)}
                      </span>
                    </div>
                    <div className="flex justify-between items-center py-2 border-b border-slate-100 dark:border-slate-700">
                      <span className="text-slate-600 dark:text-slate-400">Total Cost</span>
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        {formatCurrency(periodComparison.period1.stats.totalCost)}
                      </span>
                    </div>
                    <div className="flex justify-between items-center py-2 border-b border-slate-100 dark:border-slate-700">
                      <span className="text-slate-600 dark:text-slate-400">Gross Profit</span>
                      <span className="font-bold text-green-600">
                        {formatCurrency(periodComparison.period1.stats.grossProfit)}
                      </span>
                    </div>
                    <div className="flex justify-between items-center py-2 border-b border-slate-100 dark:border-slate-700">
                      <span className="text-slate-600 dark:text-slate-400">Profit Margin</span>
                      <span className="font-medium text-purple-600">
                        {periodComparison.period1.stats.profitMargin}%
                      </span>
                    </div>
                    <div className="flex justify-between items-center py-2 border-b border-slate-100 dark:border-slate-700">
                      <span className="text-slate-600 dark:text-slate-400">Transactions</span>
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        {periodComparison.period1.stats.totalTransactions}
                      </span>
                    </div>
                    <div className="flex justify-between items-center py-2">
                      <span className="text-slate-600 dark:text-slate-400">Avg Transaction</span>
                      <span className="font-medium text-blue-600">
                        {formatCurrency(periodComparison.period1.stats.averageTransaction)}
                      </span>
                    </div>
                  </div>
                </Card>

                {/* Period 2 Details */}
                <Card title={`${comparisonPeriod2.charAt(0).toUpperCase() + comparisonPeriod2.slice(1)} Details`}>
                  <div className="space-y-4">
                    <div className="flex justify-between items-center py-2 border-b border-slate-100 dark:border-slate-700">
                      <span className="text-slate-600 dark:text-slate-400">Total Revenue</span>
                      <span className="font-bold text-slate-900 dark:text-white">
                        {formatCurrency(periodComparison.period2.stats.totalRevenue)}
                      </span>
                    </div>
                    <div className="flex justify-between items-center py-2 border-b border-slate-100 dark:border-slate-700">
                      <span className="text-slate-600 dark:text-slate-400">Total Cost</span>
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        {formatCurrency(periodComparison.period2.stats.totalCost)}
                      </span>
                    </div>
                    <div className="flex justify-between items-center py-2 border-b border-slate-100 dark:border-slate-700">
                      <span className="text-slate-600 dark:text-slate-400">Gross Profit</span>
                      <span className="font-bold text-green-600">
                        {formatCurrency(periodComparison.period2.stats.grossProfit)}
                      </span>
                    </div>
                    <div className="flex justify-between items-center py-2 border-b border-slate-100 dark:border-slate-700">
                      <span className="text-slate-600 dark:text-slate-400">Profit Margin</span>
                      <span className="font-medium text-purple-600">
                        {periodComparison.period2.stats.profitMargin}%
                      </span>
                    </div>
                    <div className="flex justify-between items-center py-2 border-b border-slate-100 dark:border-slate-700">
                      <span className="text-slate-600 dark:text-slate-400">Transactions</span>
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        {periodComparison.period2.stats.totalTransactions}
                      </span>
                    </div>
                    <div className="flex justify-between items-center py-2">
                      <span className="text-slate-600 dark:text-slate-400">Avg Transaction</span>
                      <span className="font-medium text-blue-600">
                        {formatCurrency(periodComparison.period2.stats.averageTransaction)}
                      </span>
                    </div>
                  </div>
                </Card>
              </div>

              {/* Payment Method Comparison */}
              <Card title="Payment Method Comparison">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div>
                    <p className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-3">
                      {comparisonPeriod1.charAt(0).toUpperCase() + comparisonPeriod1.slice(1)}
                    </p>
                    {Object.entries(periodComparison.period1.stats.paymentBreakdown).length > 0 ? (
                      <div className="space-y-2">
                        {Object.entries(periodComparison.period1.stats.paymentBreakdown).map(([method, amount]) => (
                          <div key={method} className="flex justify-between items-center">
                            <span className="text-slate-600 dark:text-slate-400">{method}</span>
                            <span className="font-medium">{formatCurrency(amount)}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-slate-400 text-sm">No payment data</p>
                    )}
                  </div>
                  <div>
                    <p className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-3">
                      {comparisonPeriod2.charAt(0).toUpperCase() + comparisonPeriod2.slice(1)}
                    </p>
                    {Object.entries(periodComparison.period2.stats.paymentBreakdown).length > 0 ? (
                      <div className="space-y-2">
                        {Object.entries(periodComparison.period2.stats.paymentBreakdown).map(([method, amount]) => (
                          <div key={method} className="flex justify-between items-center">
                            <span className="text-slate-600 dark:text-slate-400">{method}</span>
                            <span className="font-medium">{formatCurrency(amount)}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-slate-400 text-sm">No payment data</p>
                    )}
                  </div>
                </div>
              </Card>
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
