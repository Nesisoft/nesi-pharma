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
      ] = await Promise.all([
        getSalesSummary(branchId, period),
        getTopSellingProducts(branchId, period, 10),
        getLowStockReport(branchId, 10),
        getExpiringProductsReport(branchId, 90),
        getOutOfStockReport(branchId),
        getInventoryValueReport(branchId),
        getSalesByHourReport(branchId, period),
        getProfitMarginReport(branchId, period),
      ]);

      setSalesSummary(summaryData);
      setTopProducts(topProductsData);
      setLowStock(lowStockData);
      setExpiringProducts(expiringData);
      setOutOfStock(outOfStockData);
      setInventoryValue(inventoryData);
      setSalesByHour(hourlyData);
      setProfitMargin(marginData);
    } catch (error) {
      console.error('Error loading reports:', error);
      toast.error('Failed to load reports');
    } finally {
      setLoading(false);
    }
  };

  const tabs = [
    { id: 'sales', label: 'Sales Analytics', icon: BarChart3 },
    { id: 'inventory', label: 'Inventory Reports', icon: Package },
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
