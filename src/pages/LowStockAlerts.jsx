import React, { useState, useEffect } from 'react';
import { Card, Button, Input, Table, Badge, ExportButton, FeatureUpgradePage } from '@/components/common';
import { Search, Package, AlertCircle, AlertTriangle, TrendingDown, ShoppingCart } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useFeature } from '@/hooks/useFeature';
import { FEATURES } from '@/config/features';
import {
  getLowStockAlerts,
  getLowStockSummary,
  generateReorderList,
  STOCK_STATUS,
  STOCK_STATUS_LABELS,
} from '@/services/lowStockAlerts';
import toast from 'react-hot-toast';

export const LowStockAlerts = () => {
  const { branchId } = useAuth();
  const { isEnabled: lowStockAlertsEnabled, loading: featureLoading } = useFeature(FEATURES.MODULES.LOW_STOCK_ALERTS);

  const [alerts, setAlerts] = useState([]);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedStatus, setSelectedStatus] = useState('all');
  const [reorderList, setReorderList] = useState([]);

  useEffect(() => {
    if (branchId) {
      loadData();
    }
  }, [branchId, selectedStatus]);

  useEffect(() => {
    if (branchId && searchTerm !== undefined) {
      loadData();
    }
  }, [searchTerm]);

  const loadData = async () => {
    setLoading(true);
    try {
      const [alertsData, summaryData, reorderData] = await Promise.all([
        getLowStockAlerts(branchId, { status: selectedStatus, searchTerm }),
        getLowStockSummary(branchId),
        generateReorderList(branchId),
      ]);
      setAlerts(alertsData);
      setSummary(summaryData);
      setReorderList(reorderData);
    } catch (error) {
      console.error('Error loading data:', error);
      toast.error('Failed to load low stock alerts');
    } finally {
      setLoading(false);
    }
  };

  const formatCurrency = (amount) => `GHS ${(amount || 0).toFixed(2)}`;

  const getStatusBadge = (status) => {
    switch (status) {
      case STOCK_STATUS.OUT_OF_STOCK:
        return <Badge variant="danger">Out of Stock</Badge>;
      case STOCK_STATUS.CRITICAL:
        return <Badge variant="danger">Critical</Badge>;
      case STOCK_STATUS.LOW:
        return <Badge variant="warning">Low Stock</Badge>;
      default:
        return <Badge variant="success">Adequate</Badge>;
    }
  };

  const getStockBar = (current, reorderLevel) => {
    const percent = reorderLevel > 0 ? Math.min(100, (current / reorderLevel) * 100) : 0;
    let barColor = 'bg-green-500';
    if (current === 0) barColor = 'bg-red-500';
    else if (percent < 25) barColor = 'bg-red-400';
    else if (percent <= 100) barColor = 'bg-yellow-400';

    return (
      <div className="w-full">
        <div className="flex justify-between text-xs mb-1">
          <span className="font-medium">{current}</span>
          <span className="text-slate-500">/ {reorderLevel}</span>
        </div>
        <div className="w-full bg-slate-200 rounded-full h-2">
          <div
            className={`${barColor} h-2 rounded-full transition-all`}
            style={{ width: `${percent}%` }}
          />
        </div>
      </div>
    );
  };

  const columns = [
    {
      header: 'Product',
      accessor: 'product_name',
      render: (row) => (
        <div>
          <p className="font-medium text-slate-900 dark:text-white">{row.product_name}</p>
          {row.product_generic && (
            <p className="text-sm text-slate-500">{row.product_generic}</p>
          )}
        </div>
      ),
    },
    {
      header: 'Stock Level',
      accessor: 'current_stock',
      render: (row) => (
        <div className="w-32">
          {getStockBar(row.current_stock, row.reorder_level)}
        </div>
      ),
    },
    {
      header: 'Units Needed',
      accessor: 'units_needed',
      render: (row) => (
        <span className={`font-medium ${row.units_needed > 0 ? 'text-red-600' : 'text-green-600'}`}>
          {row.units_needed > 0 ? `+${row.units_needed}` : '0'}
        </span>
      ),
    },
    {
      header: 'Restock Cost',
      accessor: 'restock_cost',
      render: (row) => (
        <span className="font-medium text-slate-900 dark:text-white">
          {formatCurrency(row.restock_cost)}
        </span>
      ),
    },
    {
      header: 'Status',
      accessor: 'stock_status',
      render: (row) => getStatusBadge(row.stock_status),
    },
    {
      header: 'Batches',
      accessor: 'batch_count',
      render: (row) => (
        <span className="text-slate-600 dark:text-slate-300">{row.batch_count} batch{row.batch_count !== 1 ? 'es' : ''}</span>
      ),
    },
  ];

  const statusOptions = [
    { value: 'all', label: 'All Alerts' },
    { value: STOCK_STATUS.OUT_OF_STOCK, label: `Out of Stock (${summary?.out_of_stock?.count || 0})` },
    { value: STOCK_STATUS.CRITICAL, label: `Critical (${summary?.critical?.count || 0})` },
    { value: STOCK_STATUS.LOW, label: `Low Stock (${summary?.low?.count || 0})` },
  ];

  // Show loading spinner while checking feature
  if (featureLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  // Show upgrade page if feature is not enabled
  if (!lowStockAlertsEnabled) {
    return <FeatureUpgradePage featureName="Low Stock Alerts" icon={TrendingDown} />;
  }

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Low Stock Alerts</h1>
        <p className="text-slate-600 dark:text-slate-300 mt-1">Monitor products below reorder levels</p>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
        <Card className="bg-red-50 border-red-200">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-red-100 rounded-lg">
              <AlertCircle className="w-6 h-6 text-red-600" />
            </div>
            <div>
              <div className="text-red-600 text-sm font-medium">Out of Stock</div>
              <div className="text-2xl font-bold text-red-900">{summary?.out_of_stock?.count || 0}</div>
              <div className="text-xs text-red-600">products</div>
            </div>
          </div>
        </Card>

        <Card className="bg-orange-50 border-orange-200">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-orange-100 rounded-lg">
              <AlertTriangle className="w-6 h-6 text-orange-600" />
            </div>
            <div>
              <div className="text-orange-600 text-sm font-medium">Critical (&lt;25%)</div>
              <div className="text-2xl font-bold text-orange-900">{summary?.critical?.count || 0}</div>
              <div className="text-xs text-orange-600">products</div>
            </div>
          </div>
        </Card>

        <Card className="bg-yellow-50 border-yellow-200">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-yellow-100 rounded-lg">
              <TrendingDown className="w-6 h-6 text-yellow-600" />
            </div>
            <div>
              <div className="text-yellow-600 text-sm font-medium">Low Stock</div>
              <div className="text-2xl font-bold text-yellow-900">{summary?.low?.count || 0}</div>
              <div className="text-xs text-yellow-600">products</div>
            </div>
          </div>
        </Card>

        <Card className="bg-blue-50 border-blue-200">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-100 rounded-lg">
              <ShoppingCart className="w-6 h-6 text-blue-600" />
            </div>
            <div>
              <div className="text-blue-600 text-sm font-medium">Est. Restock Cost</div>
              <div className="text-2xl font-bold text-blue-900">
                {formatCurrency(summary?.total?.restock_cost)}
              </div>
              <div className="text-xs text-blue-600">to replenish all</div>
            </div>
          </div>
        </Card>
      </div>

      {/* Restock Suggestion Banner */}
      {summary?.total?.count > 0 && (
        <Card className="mb-6 bg-gradient-to-r from-blue-500 to-indigo-500 text-white">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-white/80 text-sm">Total Products Needing Attention</p>
              <p className="text-3xl font-bold">{summary.total.count}</p>
              <p className="text-white/80 text-sm mt-1">
                Estimated cost to reach reorder levels: {formatCurrency(summary.total.restock_cost)}
              </p>
            </div>
            <Package className="w-16 h-16 text-white/30" />
          </div>
        </Card>
      )}

      {/* Filters */}
      <Card className="mb-6">
        <div className="flex flex-wrap gap-4 items-end">
          <div className="flex-1 min-w-[200px]">
            <Input
              placeholder="Search by product name or barcode..."
              icon={Search}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
          <div className="flex gap-2 flex-wrap">
            {statusOptions.map((option) => (
              <Button
                key={option.value}
                variant={selectedStatus === option.value ? 'primary' : 'outline'}
                size="sm"
                onClick={() => setSelectedStatus(option.value)}
              >
                {option.label}
              </Button>
            ))}
          </div>
          <ExportButton
            data={alerts}
            columns={[
              { key: 'product_name', header: 'Product' },
              { key: 'product_generic', header: 'Generic Name' },
              { key: 'current_stock', header: 'Current Stock' },
              { key: 'reorder_level', header: 'Reorder Level' },
              { key: 'units_needed', header: 'Units Needed' },
              { key: 'cost_price', header: 'Unit Cost' },
              { key: 'restock_cost', header: 'Restock Cost' },
              { key: 'stock_status', header: 'Status' },
            ]}
            filename="low-stock-alerts"
            sheetName="Low Stock Alerts"
            buttonText="Export Alerts"
          />
          <ExportButton
            data={reorderList}
            columns={[
              { key: 'product_name', header: 'Product' },
              { key: 'product_generic', header: 'Generic Name' },
              { key: 'current_stock', header: 'Current Stock' },
              { key: 'reorder_level', header: 'Reorder Level' },
              { key: 'suggested_order', header: 'Suggested Order Qty' },
              { key: 'estimated_cost', header: 'Estimated Cost' },
              { key: 'status', header: 'Priority' },
            ]}
            filename="reorder-list"
            sheetName="Reorder List"
            buttonText="Export Reorder List"
          />
        </div>
      </Card>

      {/* Alerts Table */}
      <Card>
        {loading ? (
          <div className="text-center py-12">
            <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mx-auto"></div>
            <p className="mt-4 text-slate-600 dark:text-slate-300">Loading alerts...</p>
          </div>
        ) : alerts.length === 0 ? (
          <div className="text-center py-12">
            <Package className="w-12 h-12 text-green-400 mx-auto mb-4" />
            <p className="text-slate-600 dark:text-slate-300 font-medium">No low stock alerts</p>
            <p className="text-sm text-slate-500 mt-1">
              {selectedStatus !== 'all'
                ? 'No products match the selected filter'
                : 'All products are adequately stocked'}
            </p>
          </div>
        ) : (
          <Table columns={columns} data={alerts} />
        )}
      </Card>
    </div>
  );
};
