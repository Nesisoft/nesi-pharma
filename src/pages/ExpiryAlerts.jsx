import React, { useState, useEffect } from 'react';
import { Card, Button, Input, Modal, Table, Badge, ExportButton, FeatureUpgradePage } from '@/components/common';
import { AlertTriangle, Search, Calendar, Trash2, Package, Clock, AlertCircle } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useFeature } from '@/hooks/useFeature';
import { FEATURES } from '@/config/features';
import {
  getExpiryAlerts,
  getExpirySummary,
  markForDisposal,
  EXPIRY_RANGES,
  EXPIRY_RANGE_LABELS,
} from '@/services/expiryAlerts';
import toast from 'react-hot-toast';

export const ExpiryAlerts = () => {
  const { branchId, user } = useAuth();
  const { isEnabled: expiryAlertsEnabled, loading: featureLoading } = useFeature(FEATURES.MODULES.EXPIRY_ALERTS);

  const [alerts, setAlerts] = useState([]);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedRange, setSelectedRange] = useState('all');
  const [includeZeroStock, setIncludeZeroStock] = useState(false);

  // Disposal modal
  const [showDisposalModal, setShowDisposalModal] = useState(false);
  const [selectedItem, setSelectedItem] = useState(null);
  const [isDisposing, setIsDisposing] = useState(false);

  useEffect(() => {
    if (branchId) {
      loadData();
    }
  }, [branchId, selectedRange, includeZeroStock]);

  useEffect(() => {
    // Filter by search term locally
    if (branchId && searchTerm) {
      loadData();
    }
  }, [searchTerm]);

  const loadData = async () => {
    setLoading(true);
    try {
      const [alertsData, summaryData] = await Promise.all([
        getExpiryAlerts(branchId, {
          range: selectedRange,
          searchTerm,
          includeZeroStock,
        }),
        getExpirySummary(branchId),
      ]);
      setAlerts(alertsData);
      setSummary(summaryData);
    } catch (error) {
      console.error('Error loading data:', error);
      toast.error('Failed to load expiry alerts');
    } finally {
      setLoading(false);
    }
  };

  const handleDispose = async () => {
    if (!selectedItem) return;

    setIsDisposing(true);
    try {
      await markForDisposal(selectedItem.id, branchId, user?.id, 'expired');
      toast.success(`${selectedItem.quantity_in_stock} units marked for disposal`);
      setShowDisposalModal(false);
      setSelectedItem(null);
      loadData();
    } catch (error) {
      console.error('Error disposing item:', error);
      toast.error('Failed to mark for disposal');
    } finally {
      setIsDisposing(false);
    }
  };

  const openDisposalModal = (item) => {
    setSelectedItem(item);
    setShowDisposalModal(true);
  };

  const formatCurrency = (amount) => `GHS ${(amount || 0).toFixed(2)}`;

  const getCategoryBadge = (category) => {
    switch (category) {
      case EXPIRY_RANGES.EXPIRED:
        return <Badge variant="danger">Expired</Badge>;
      case EXPIRY_RANGES.CRITICAL:
        return <Badge variant="danger">Critical</Badge>;
      case EXPIRY_RANGES.WARNING:
        return <Badge variant="warning">Warning</Badge>;
      case EXPIRY_RANGES.UPCOMING:
        return <Badge variant="default">Upcoming</Badge>;
      default:
        return null;
    }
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
      header: 'Batch',
      accessor: 'batch_number',
      render: (row) => <span className="font-mono text-sm">{row.batch_number}</span>,
    },
    {
      header: 'Expiry Date',
      accessor: 'expiry_date',
      render: (row) => (
        <div>
          <p className="font-medium">{row.expiry_date_formatted}</p>
          <p className={`text-sm ${
            row.days_until_expiry <= 0 ? 'text-red-600' :
            row.days_until_expiry <= 7 ? 'text-red-500' :
            row.days_until_expiry <= 30 ? 'text-yellow-600' :
            'text-slate-500'
          }`}>
            {row.days_until_expiry <= 0
              ? `Expired ${Math.abs(row.days_until_expiry)} days ago`
              : `${row.days_until_expiry} days left`}
          </p>
        </div>
      ),
    },
    {
      header: 'Stock',
      accessor: 'quantity_in_stock',
      render: (row) => (
        <span className="font-medium">{row.quantity_in_stock} units</span>
      ),
    },
    {
      header: 'Value at Risk',
      accessor: 'total_value',
      render: (row) => (
        <span className="font-medium text-slate-900 dark:text-white">{formatCurrency(row.total_value)}</span>
      ),
    },
    {
      header: 'Status',
      accessor: 'expiry_category',
      render: (row) => getCategoryBadge(row.expiry_category),
    },
    {
      header: 'Actions',
      accessor: 'actions',
      render: (row) => (
        row.quantity_in_stock > 0 && row.days_until_expiry <= 0 && (
          <Button
            size="sm"
            variant="danger"
            icon={Trash2}
            onClick={() => openDisposalModal(row)}
          >
            Dispose
          </Button>
        )
      ),
    },
  ];

  const rangeOptions = [
    { value: 'all', label: 'All Alerts' },
    { value: EXPIRY_RANGES.EXPIRED, label: `Expired (${summary?.expired?.count || 0})` },
    { value: EXPIRY_RANGES.CRITICAL, label: `Critical - 7 days (${summary?.critical?.count || 0})` },
    { value: EXPIRY_RANGES.WARNING, label: `Warning - 30 days (${summary?.warning?.count || 0})` },
    { value: EXPIRY_RANGES.UPCOMING, label: `Upcoming - 90 days (${summary?.upcoming?.count || 0})` },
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
  if (!expiryAlertsEnabled) {
    return <FeatureUpgradePage featureName="Expiry Alerts" icon={AlertTriangle} />;
  }

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Expiry Alerts</h1>
        <p className="text-slate-600 dark:text-slate-300 mt-1">Monitor and manage expiring products</p>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
        <Card className="bg-red-50 border-red-200">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-red-100 rounded-lg">
              <AlertCircle className="w-6 h-6 text-red-600" />
            </div>
            <div>
              <div className="text-red-600 text-sm font-medium">Expired</div>
              <div className="text-2xl font-bold text-red-900">{summary?.expired?.count || 0}</div>
              <div className="text-xs text-red-600">{formatCurrency(summary?.expired?.value)} at risk</div>
            </div>
          </div>
        </Card>

        <Card className="bg-orange-50 border-orange-200">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-orange-100 rounded-lg">
              <AlertTriangle className="w-6 h-6 text-orange-600" />
            </div>
            <div>
              <div className="text-orange-600 text-sm font-medium">Critical (7 days)</div>
              <div className="text-2xl font-bold text-orange-900">{summary?.critical?.count || 0}</div>
              <div className="text-xs text-orange-600">{formatCurrency(summary?.critical?.value)} at risk</div>
            </div>
          </div>
        </Card>

        <Card className="bg-yellow-50 border-yellow-200">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-yellow-100 rounded-lg">
              <Clock className="w-6 h-6 text-yellow-600" />
            </div>
            <div>
              <div className="text-yellow-600 text-sm font-medium">Warning (30 days)</div>
              <div className="text-2xl font-bold text-yellow-900">{summary?.warning?.count || 0}</div>
              <div className="text-xs text-yellow-600">{formatCurrency(summary?.warning?.value)} at risk</div>
            </div>
          </div>
        </Card>

        <Card className="bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-slate-100 rounded-lg">
              <Calendar className="w-6 h-6 text-slate-600" />
            </div>
            <div>
              <div className="text-slate-600 dark:text-slate-300 text-sm font-medium">Upcoming (90 days)</div>
              <div className="text-2xl font-bold text-slate-900 dark:text-white">{summary?.upcoming?.count || 0}</div>
              <div className="text-xs text-slate-600 dark:text-slate-300">{formatCurrency(summary?.upcoming?.value)} at risk</div>
            </div>
          </div>
        </Card>
      </div>

      {/* Total Value at Risk Banner */}
      {summary?.total?.value > 0 && (
        <Card className="mb-6 bg-gradient-to-r from-red-500 to-orange-500 text-white">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-white/80 text-sm">Total Value at Risk</p>
              <p className="text-3xl font-bold">{formatCurrency(summary.total.value)}</p>
              <p className="text-white/80 text-sm mt-1">
                {summary.total.count} batches | {summary.total.units} units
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
              placeholder="Search by product or batch..."
              icon={Search}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
          <div className="flex gap-2 flex-wrap">
            {rangeOptions.map((option) => (
              <Button
                key={option.value}
                variant={selectedRange === option.value ? 'primary' : 'outline'}
                size="sm"
                onClick={() => setSelectedRange(option.value)}
              >
                {option.label}
              </Button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              checked={includeZeroStock}
              onChange={(e) => setIncludeZeroStock(e.target.checked)}
              className="rounded border-slate-300"
            />
            Include zero stock
          </label>
          <ExportButton
            data={alerts}
            columns={[
              { key: 'product_name', header: 'Product' },
              { key: 'product_generic', header: 'Generic Name' },
              { key: 'batch_number', header: 'Batch Number' },
              { key: 'expiry_date_formatted', header: 'Expiry Date' },
              { key: 'days_until_expiry', header: 'Days Until Expiry' },
              { key: 'quantity_in_stock', header: 'Stock' },
              { key: 'cost_price', header: 'Cost Price' },
              { key: 'total_value', header: 'Total Value' },
              { key: 'expiry_category', header: 'Status' },
            ]}
            filename="expiry-alerts"
            sheetName="Expiry Alerts"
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
            <Calendar className="w-12 h-12 text-green-400 mx-auto mb-4" />
            <p className="text-slate-600 dark:text-slate-300 font-medium">No expiry alerts</p>
            <p className="text-sm text-slate-500 mt-1">
              {selectedRange !== 'all'
                ? 'No products match the selected filter'
                : 'All products are within safe expiry dates'}
            </p>
          </div>
        ) : (
          <Table columns={columns} data={alerts} />
        )}
      </Card>

      {/* Disposal Confirmation Modal */}
      <Modal
        isOpen={showDisposalModal}
        onClose={() => setShowDisposalModal(false)}
        title="Confirm Disposal"
        size="sm"
      >
        {selectedItem && (
          <div className="space-y-4">
            <div className="bg-red-50 border border-red-200 rounded-lg p-4">
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-6 h-6 text-red-600 flex-shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium text-red-900">
                    You are about to dispose of expired products
                  </p>
                  <p className="text-sm text-red-700 mt-1">
                    This action will set the stock to zero and log it as a disposal.
                  </p>
                </div>
              </div>
            </div>

            <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4 space-y-2">
              <p className="font-medium text-slate-900 dark:text-white">{selectedItem.product_name}</p>
              <p className="text-sm text-slate-600 dark:text-slate-300">Batch: {selectedItem.batch_number}</p>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Quantity: <span className="font-medium">{selectedItem.quantity_in_stock} units</span>
              </p>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Value: <span className="font-medium">{formatCurrency(selectedItem.total_value)}</span>
              </p>
            </div>

            <div className="flex justify-end gap-3 pt-4">
              <Button
                variant="ghost"
                onClick={() => setShowDisposalModal(false)}
                disabled={isDisposing}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                icon={Trash2}
                onClick={handleDispose}
                disabled={isDisposing}
              >
                {isDisposing ? 'Disposing...' : 'Confirm Disposal'}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
