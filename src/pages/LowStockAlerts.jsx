import React, { useState, useEffect } from 'react';
import { Card, Button, Input, Table, Badge, ExportButton, FeatureUpgradePage } from '@/components/common';
import { Search, Package, AlertCircle, AlertTriangle, TrendingDown, ShoppingCart } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useFeature } from '@/hooks/useFeature';
import { FEATURES } from '@/config/features';
import { useListBranch } from '@/hooks/useListBranch';
import { ListBranchPicker, OtherBranchNotice } from '@/components/reports/ReportBranchPicker';
import {
  getLowStockAlerts,
  getLowStockSummary,
  generateReorderList,
  STOCK_STATUS,
  CRITICAL_SHARE,
} from '@/services/lowStockAlerts';
import toast from 'react-hot-toast';
import { formatCurrency } from '@/utils/money';

const CRITICAL_PERCENT = Math.round(CRITICAL_SHARE * 100);


// Out of stock with a reorder level of 0: there is no level to count up to, so
// the API's 0 units needed (and 0 cost) would read as "nothing to order"
const NO_REORDER_LEVEL = 'No reorder level';
const NO_REORDER_LEVEL_HINT = 'Set a reorder level on the product to see how many to order';
const hasNoReorderLevel = (row) => row.stock_status === STOCK_STATUS.OUT_OF_STOCK && !(Number(row.reorder_level) > 0);

// Rows for the export files: say so there too, with the costs left blank
const exportRows = (rows) =>
  rows.map((row) =>
    hasNoReorderLevel(row)
      ? { ...row, units_needed: NO_REORDER_LEVEL, suggested_order: NO_REORDER_LEVEL, restock_cost: null, estimated_cost: null }
      : row
  );

const getStatusBadge = (status) => {
  switch (status) {
    case STOCK_STATUS.OUT_OF_STOCK:
      return <Badge variant="danger">Out of Stock</Badge>;
    case STOCK_STATUS.CRITICAL:
      return <Badge variant="danger">Critical</Badge>;
    case STOCK_STATUS.LOW:
      return <Badge variant="warning">Low Stock</Badge>;
    default:
      return <Badge variant="success">In Stock</Badge>;
  }
};

const getStockBar = (current, reorderLevel) => {
  const percent = reorderLevel > 0 ? Math.min(100, (current / reorderLevel) * 100) : current > 0 ? 100 : 0;
  let barColor = 'bg-green-500';
  if (current <= 0) barColor = 'bg-red-500';
  else if (current <= reorderLevel * CRITICAL_SHARE) barColor = 'bg-red-400';
  else if (current <= reorderLevel) barColor = 'bg-yellow-400';

  return (
    <div className="w-full">
      <div className="flex justify-between text-xs mb-1">
        <span className="font-medium">{current}</span>
        <span className="text-slate-500">/ {reorderLevel}</span>
      </div>
      <div className="w-full bg-slate-200 rounded-full h-2">
        <div className={`${barColor} h-2 rounded-full transition-all`} style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
};

export const LowStockAlerts = () => {
  const { branchId, hasPermission } = useAuth();
  // On the cloud: another branch's shortages, to look at (null: the user's own)
  const listBranch = useListBranch();
  const viewBranch = listBranch.branch;
  const { isEnabled: lowStockAlertsEnabled, loading: featureLoading } = useFeature(FEATURES.MODULES.LOW_STOCK_ALERTS);
  // Restock costs come from cost prices
  const canSeeCost = hasPermission('reports.view_financial', 'inventory.view_cost_prices');

  const [alerts, setAlerts] = useState([]);
  const [summary, setSummary] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedStatus, setSelectedStatus] = useState('all');
  const [reorderList, setReorderList] = useState([]);
  const loadKey = `${branchId}|${viewBranch}|${selectedStatus}|${searchTerm}`;
  const [loadedKey, setLoadedKey] = useState(null);
  const loading = loadedKey !== loadKey;

  // The server picks the branch (a user without one gets every branch of the
  // pharmacy), so the alerts load without a branch too
  useEffect(() => {
    if (!listBranch.ready) return undefined;
    let cancelled = false;
    const key = `${branchId}|${viewBranch}|${selectedStatus}|${searchTerm}`;
    Promise.allSettled([
      getLowStockAlerts(viewBranch, { status: selectedStatus, searchTerm }),
      getLowStockSummary(viewBranch),
      generateReorderList(viewBranch),
    ]).then(([alertsResult, summaryResult, reorderResult]) => {
      if (cancelled) return;
      setAlerts(alertsResult.status === 'fulfilled' ? alertsResult.value : []);
      setSummary(summaryResult.status === 'fulfilled' ? summaryResult.value : null);
      setReorderList(reorderResult.status === 'fulfilled' ? reorderResult.value : []);
      const failed = [alertsResult, summaryResult, reorderResult].filter((result) => result.status === 'rejected');
      if (failed.length > 0) {
        console.error('Error loading low stock alerts:', failed[0].reason);
        toast.error('Failed to load low stock alerts');
      }
      setLoadedKey(key);
    });
    return () => {
      cancelled = true;
    };
  }, [branchId, viewBranch, listBranch.ready, selectedStatus, searchTerm]);

  const columns = [
    {
      header: 'Product',
      accessor: 'product_name',
      render: (row) => (
        <div>
          <p className="font-medium text-slate-900 dark:text-white">{row.product_name}</p>
          {row.product_generic && <p className="text-sm text-slate-500">{row.product_generic}</p>}
          {row.expired_stock > 0 && (
            <p className="text-xs text-red-600">{row.expired_stock} expired units not counted</p>
          )}
        </div>
      ),
    },
    {
      header: 'Stock Level',
      accessor: 'current_stock',
      render: (row) => <div className="w-32">{getStockBar(row.current_stock, row.reorder_level)}</div>,
    },
    {
      header: 'Units Needed',
      accessor: 'units_needed',
      render: (row) => {
        if (row.units_needed > 0) return <span className="font-medium text-red-600">+{row.units_needed}</span>;
        if (hasNoReorderLevel(row)) {
          return (
            <span className="text-sm text-slate-500" title={NO_REORDER_LEVEL_HINT}>
              {NO_REORDER_LEVEL}
            </span>
          );
        }
        return <span className="font-medium text-green-600">0</span>;
      },
    },
    ...(canSeeCost
      ? [
          {
            header: 'Restock Cost',
            accessor: 'restock_cost',
            render: (row) =>
              hasNoReorderLevel(row) ? (
                <span className="text-slate-500" title={NO_REORDER_LEVEL_HINT}>-</span>
              ) : (
                <span className="font-medium text-slate-900 dark:text-white">{formatCurrency(row.restock_cost)}</span>
              ),
          },
        ]
      : []),
    {
      header: 'Status',
      accessor: 'stock_status',
      render: (row) => getStatusBadge(row.stock_status),
    },
    {
      header: 'Batches',
      accessor: 'batch_count',
      render: (row) => (
        <span className="text-slate-600 dark:text-slate-300">
          {row.batch_count} batch{row.batch_count !== 1 ? 'es' : ''}
        </span>
      ),
    },
  ];

  const statusOptions = [
    { value: 'all', label: 'All Alerts' },
    { value: STOCK_STATUS.OUT_OF_STOCK, label: `Out of Stock (${summary?.out_of_stock?.count || 0})` },
    { value: STOCK_STATUS.CRITICAL, label: `Critical (${summary?.critical?.count || 0})` },
    { value: STOCK_STATUS.LOW, label: `Low Stock (${summary?.low?.count || 0})` },
  ];

  const costColumns = (keys) => (canSeeCost ? keys : []);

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
    return <FeatureUpgradePage feature="lowStockAlerts" featureName="Low Stock Alerts" icon={TrendingDown} />;
  }

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Low Stock Alerts</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">
            Products at or below their reorder level, counting only stock that can be sold (not expired)
          </p>
        </div>
        <ListBranchPicker {...listBranch} />
      </div>
      {listBranch.otherBranch && (
        <div className="mb-6">
          <OtherBranchNotice branch={listBranch.otherBranch} what="stock" />
        </div>
      )}

      {/* Summary Cards */}
      <div className={`grid grid-cols-1 ${canSeeCost ? 'md:grid-cols-4' : 'md:grid-cols-3'} gap-4 mb-6`}>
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
              <div className="text-orange-600 text-sm font-medium">Critical</div>
              <div className="text-2xl font-bold text-orange-900">{summary?.critical?.count || 0}</div>
              <div className="text-xs text-orange-600">{CRITICAL_PERCENT}% of reorder level or less</div>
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
              <div className="text-xs text-yellow-600">at or below reorder level</div>
            </div>
          </div>
        </Card>

        {canSeeCost && (
          <Card className="bg-blue-50 border-blue-200">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-blue-100 rounded-lg">
                <ShoppingCart className="w-6 h-6 text-blue-600" />
              </div>
              <div>
                <div className="text-blue-600 text-sm font-medium">Est. Restock Cost</div>
                <div className="text-2xl font-bold text-blue-900">{formatCurrency(summary?.total?.restock_cost)}</div>
                <div className="text-xs text-blue-600">to bring all back to reorder level</div>
              </div>
            </div>
          </Card>
        )}
      </div>

      {/* Restock Suggestion Banner */}
      {summary?.total?.count > 0 && (
        <Card className="mb-6 bg-gradient-to-r from-blue-500 to-indigo-500 text-white">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-white/80 text-sm">Total Products Needing Attention</p>
              <p className="text-3xl font-bold">{summary.total.count}</p>
              {canSeeCost && (
                <p className="text-white/80 text-sm mt-1">
                  Estimated cost to reach reorder levels: {formatCurrency(summary.total.restock_cost)}
                </p>
              )}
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
            data={exportRows(alerts)}
            columns={[
              { key: 'product_name', header: 'Product' },
              { key: 'product_generic', header: 'Generic Name' },
              { key: 'current_stock', header: 'Sellable Stock' },
              { key: 'expired_stock', header: 'Expired Stock' },
              { key: 'reorder_level', header: 'Reorder Level' },
              { key: 'units_needed', header: 'Units Needed' },
              ...costColumns([
                { key: 'unit_cost', header: 'Unit Cost', money: true },
                { key: 'restock_cost', header: 'Restock Cost', money: true },
              ]),
              { key: 'priority', header: 'Status' },
            ]}
            filename="low-stock-alerts"
            sheetName="Low Stock Alerts"
            label="Export Alerts"
          />
          <ExportButton
            data={exportRows(reorderList)}
            columns={[
              { key: 'product_name', header: 'Product' },
              { key: 'product_generic', header: 'Generic Name' },
              { key: 'current_stock', header: 'Sellable Stock' },
              { key: 'reorder_level', header: 'Reorder Level' },
              { key: 'suggested_order', header: 'Suggested Order Qty' },
              ...costColumns([{ key: 'estimated_cost', header: 'Estimated Cost', money: true }]),
              { key: 'priority', header: 'Priority' },
            ]}
            filename="reorder-list"
            sheetName="Reorder List"
            label="Export Reorder List"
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
              {selectedStatus !== 'all' || searchTerm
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
