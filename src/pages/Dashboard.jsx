import React, { useEffect, useState } from 'react';
import { StatCard, Card, Alert, Badge, Table } from '@/components/common';
import { DollarSign, Package, AlertTriangle, Calendar, TrendingUp } from 'lucide-react';
import db from '@/services/database/db';
import { useAuth } from '@/hooks/useAuth';

export const Dashboard = () => {
  const { branchId } = useAuth();
  const [stats, setStats] = useState({
    todaySales: 0,
    totalProducts: 0,
    lowStock: 0,
    expiringSoon: 0,
  });
  const [recentSales, setRecentSales] = useState([]);
  const [lowStockItems, setLowStockItems] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (branchId) {
      loadDashboardData();
    }
  }, [branchId]);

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
        totalProducts: products,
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

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Dashboard</h1>
        <p className="text-slate-600 dark:text-slate-300 mt-1">Welcome back! Here's what's happening today.</p>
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