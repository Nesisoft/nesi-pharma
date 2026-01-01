import React, { useEffect, useState } from 'react';
import {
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
import db from '@/services/database/db';
import { useAuth } from '@/hooks/useAuth';
import { useFeatures } from '@/hooks/useFeatures';
import {
  getDailySalesTrend,
  getProfitAnalysis,
  getCategoryBreakdown,
} from '@/services/reports';

export const Dashboard = () => {
  const { branchId } = useAuth();
  const { hasDashboardAnalytics } = useFeatures();
  const [stats, setStats] = useState({
    todaySales: 0,
    totalProducts: 0,
    lowStock: 0,
    expiringSoon: 0,
  });
  const [recentSales, setRecentSales] = useState([]);
  const [lowStockItems, setLowStockItems] = useState([]);
  const [loading, setLoading] = useState(true);

  // Analytics data
  const [salesTrend, setSalesTrend] = useState([]);
  const [profitAnalysis, setProfitAnalysis] = useState(null);
  const [categoryBreakdown, setCategoryBreakdown] = useState([]);
  const [analyticsLoading, setAnalyticsLoading] = useState(true);

  useEffect(() => {
    if (branchId) {
      loadDashboardData();
      if (hasDashboardAnalytics) {
        loadAnalyticsData();
      } else {
        setAnalyticsLoading(false);
      }
    }
  }, [branchId, hasDashboardAnalytics]);

  const loadDashboardData = async () => {
    if (!branchId) {
      setLoading(false);
      return;
    }

    try {
      // Get today's sales
      const today = new Date().toISOString().split('T')[0];
      const sales = await db.sales
        .where('branch_id')
        .equals(branchId)
        .and(sale => sale.sale_date.startsWith(today) && sale.status === 'completed')
        .toArray();

      const todaySalesTotal = sales.reduce((sum, sale) => sum + sale.total_amount, 0);

      // Get total products
      const products = await db.products
        .where('organization_id')
        .equals(branchId)
        .filter(p => !p.deleted_at)
        .toArray();

      // Get low stock items
      const inventory = await db.inventory
        .where('branch_id')
        .equals(branchId)
        .toArray();

      const lowStock = [];
      for (const inv of inventory) {
        const product = await db.products.get(inv.product_id);
        if (product && inv.quantity_in_stock <= product.reorder_level) {
          lowStock.push({
            ...product,
            stock: inv.quantity_in_stock,
          });
        }
      }

      // Get expiring soon (next 90 days)
      const ninetyDaysFromNow = new Date();
      ninetyDaysFromNow.setDate(ninetyDaysFromNow.getDate() + 90);

      const expiring = await db.inventory
        .where('branch_id')
        .equals(branchId)
        .and(inv => {
          const expiryDate = new Date(inv.expiry_date);
          return expiryDate <= ninetyDaysFromNow && expiryDate > new Date();
        })
        .count();

      // Get recent sales
      const recent = await db.sales
        .where('branch_id')
        .equals(branchId)
        .reverse()
        .limit(5)
        .toArray();

      setStats({
        todaySales: todaySalesTotal,
        totalProducts: products.length,
        lowStock: lowStock.length,
        expiringSoon: expiring,
      });

      setRecentSales(recent);
      setLowStockItems(lowStock.slice(0, 5));
    } catch (error) {
      console.error('Error loading dashboard data:', error);
    } finally {
      setLoading(false);
    }
  };

  const loadAnalyticsData = async () => {
    if (!branchId) {
      setAnalyticsLoading(false);
      return;
    }

    try {
      const [trendData, profitData, categoryData] = await Promise.all([
        getDailySalesTrend(branchId, 7),
        getProfitAnalysis(branchId, 'month'),
        getCategoryBreakdown(branchId, 'month'),
      ]);

      setSalesTrend(trendData);
      setProfitAnalysis(profitData);
      setCategoryBreakdown(categoryData);
    } catch (error) {
      console.error('Error loading analytics data:', error);
    } finally {
      setAnalyticsLoading(false);
    }
  };

  const handleRefresh = () => {
    setLoading(true);
    loadDashboardData();
    if (hasDashboardAnalytics) {
      setAnalyticsLoading(true);
      loadAnalyticsData();
    }
  };

  const salesColumns = [
    { header: 'Sale #', accessor: 'sale_number' },
    {
      header: 'Date',
      accessor: 'sale_date',
      render: (row) => new Date(row.sale_date).toLocaleString()
    },
    {
      header: 'Amount',
      accessor: 'total_amount',
      render: (row) => `GHS ${row.total_amount.toFixed(2)}`
    },
    {
      header: 'Payment',
      accessor: 'payment_method',
      render: (row) => (
        <Badge variant="primary">{row.payment_method}</Badge>
      )
    },
  ];

  const lowStockColumns = [
    { header: 'Product', accessor: 'name' },
    { header: 'Current Stock', accessor: 'stock' },
    { header: 'Reorder Level', accessor: 'reorder_level' },
    {
      header: 'Status',
      render: (row) => (
        <Badge variant={row.stock === 0 ? 'danger' : 'warning'}>
          {row.stock === 0 ? 'Out of Stock' : 'Low Stock'}
        </Badge>
      ),
    },
  ];

  const formatCurrency = (val) => `GHS ${(val || 0).toFixed(2)}`;

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Dashboard</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">Welcome back! Here's what's happening today.</p>
        </div>
        <button
          onClick={handleRefresh}
          className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-600 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700 dark:hover:bg-slate-700"
        >
          <RefreshCw className="w-4 h-4" />
          Refresh
        </button>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-6">
        <StatCard
          title="Today's Sales"
          value={`GHS ${stats.todaySales.toFixed(2)}`}
          icon={DollarSign}
          color="blue"
        />
        <StatCard
          title="Total Products"
          value={stats.totalProducts}
          icon={Package}
          color="green"
        />
        <StatCard
          title="Low Stock Items"
          value={stats.lowStock}
          icon={AlertTriangle}
          color="orange"
        />
        <StatCard
          title="Expiring Soon"
          value={stats.expiringSoon}
          icon={Calendar}
          color="red"
        />
      </div>

      {/* Alerts */}
      {stats.lowStock > 0 && (
        <div className="mb-6">
          <Alert
            type="warning"
            title="Low Stock Alert"
            message={`${stats.lowStock} products are below reorder level. Please restock soon.`}
          />
        </div>
      )}

      {stats.expiringSoon > 0 && (
        <div className="mb-6">
          <Alert
            type="info"
            title="Expiring Products"
            message={`${stats.expiringSoon} products will expire in the next 90 days.`}
          />
        </div>
      )}

      {/* Analytics Section */}
      {hasDashboardAnalytics ? (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-6">
            {/* Sales Trend Chart */}
            <Card title="Sales Trend" subtitle="Last 7 days revenue" className="lg:col-span-2">
              {analyticsLoading ? (
                <div className="flex items-center justify-center h-64">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
                </div>
              ) : (
                <SalesTrendChart data={salesTrend} height={280} />
              )}
            </Card>

            {/* Profit Analysis */}
            <Card title="Profit Analysis" subtitle="This month's performance">
              {analyticsLoading ? (
                <div className="flex items-center justify-center h-64">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
                </div>
              ) : profitAnalysis ? (
                <div className="space-y-4">
                  <div className="flex justify-center">
                    <ProfitGauge
                      current={parseFloat(profitAnalysis.profitMargin)}
                      target={100}
                      label="Profit Margin"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg text-center">
                      <p className="text-xs text-blue-600 dark:text-blue-400">Revenue</p>
                      <p className="text-lg font-bold text-blue-900 dark:text-blue-100">
                        {formatCurrency(profitAnalysis.totalRevenue)}
                      </p>
                      <div className={`flex items-center justify-center gap-1 text-xs ${
                        parseFloat(profitAnalysis.revenueGrowth) >= 0 ? 'text-green-600' : 'text-red-600'
                      }`}>
                        {parseFloat(profitAnalysis.revenueGrowth) >= 0 ? (
                          <TrendingUp className="w-3 h-3" />
                        ) : (
                          <TrendingDown className="w-3 h-3" />
                        )}
                        {profitAnalysis.revenueGrowth}%
                      </div>
                    </div>

                    <div className="p-3 bg-green-50 dark:bg-green-900/20 rounded-lg text-center">
                      <p className="text-xs text-green-600 dark:text-green-400">Gross Profit</p>
                      <p className="text-lg font-bold text-green-900 dark:text-green-100">
                        {formatCurrency(profitAnalysis.grossProfit)}
                      </p>
                      <div className={`flex items-center justify-center gap-1 text-xs ${
                        parseFloat(profitAnalysis.profitGrowth) >= 0 ? 'text-green-600' : 'text-red-600'
                      }`}>
                        {parseFloat(profitAnalysis.profitGrowth) >= 0 ? (
                          <TrendingUp className="w-3 h-3" />
                        ) : (
                          <TrendingDown className="w-3 h-3" />
                        )}
                        {profitAnalysis.profitGrowth}%
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="p-3 bg-slate-50 dark:bg-slate-700 rounded-lg text-center">
                      <p className="text-xs text-slate-600 dark:text-slate-400">Transactions</p>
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
          </div>

          {/* Revenue vs Profit and Category Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
            {/* Revenue vs Profit */}
            <Card title="Revenue vs Profit" subtitle="Daily comparison (last 7 days)">
              {analyticsLoading ? (
                <div className="flex items-center justify-center h-64">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
                </div>
              ) : (
                <RevenueProfitChart
                  data={salesTrend.map(d => ({
                    label: d.shortLabel,
                    revenue: d.revenue,
                    profit: d.profit,
                  }))}
                  height={280}
                />
              )}
            </Card>

            {/* Category Breakdown */}
            <Card title="Sales by Category" subtitle="Revenue distribution this month">
              {analyticsLoading ? (
                <div className="flex items-center justify-center h-64">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
                </div>
              ) : categoryBreakdown.length > 0 ? (
                <CategoryPieChart data={categoryBreakdown} height={280} />
              ) : (
                <div className="text-center py-8 text-slate-500">
                  No category data available
                </div>
              )}
            </Card>
          </div>
        </>
      ) : (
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
              <p className="text-sm text-slate-500 dark:text-slate-400 mb-6">
                Unlock powerful analytics and reporting features to gain deeper insights into your pharmacy's performance.
              </p>
              <a
                href="/settings"
                className="inline-flex items-center px-6 py-3 bg-blue-600 text-white font-medium rounded-lg hover:bg-blue-700 transition-colors"
              >
                Upgrade to Standard or Higher
              </a>
            </div>
          </Card>
        </div>
      )}

      {/* Recent Sales and Low Stock */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card title="Recent Sales" subtitle="Latest transactions">
          {recentSales.length === 0 ? (
            <p className="text-slate-500 text-center py-8">No sales yet today</p>
          ) : (
            <Table columns={salesColumns} data={recentSales} />
          )}
        </Card>

        <Card title="Low Stock Alert" subtitle="Items need restocking">
          {lowStockItems.length === 0 ? (
            <p className="text-slate-500 text-center py-8">All products well stocked</p>
          ) : (
            <Table columns={lowStockColumns} data={lowStockItems} />
          )}
        </Card>
      </div>
    </div>
  );
};
