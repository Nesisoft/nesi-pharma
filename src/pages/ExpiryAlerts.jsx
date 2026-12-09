import React, { useState, useEffect } from 'react';
import { Card, Button, Input, Modal, Table, Badge, ExportButton, FeatureUpgradePage } from '@/components/common';
import { AlertTriangle, Search, Calendar, Trash2, Package, Clock, AlertCircle, Tag, RotateCcw, MoreVertical } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useFeature } from '@/hooks/useFeature';
import { FEATURES } from '@/config/features';
import { useListBranch } from '@/hooks/useListBranch';
import { ListBranchPicker, OtherBranchNotice } from '@/components/reports/ReportBranchPicker';
import {
  getExpiryAlerts,
  getExpirySummary,
  markForDisposal,
  EXPIRY_RANGES,
  EXPIRY_RANGE_LABELS,
} from '@/services/expiryAlerts';
import { api } from '@/api/client';
import toast from 'react-hot-toast';
import { discountedPrice, formatCurrency } from '@/utils/money';

export const ExpiryAlerts = () => {
  const { branchId, user, hasPermission } = useAuth();
  // On the cloud: another branch's expiring stock, to look at (null: the
  // user's own). Disposing, discounting and returning are that branch's own.
  const listBranch = useListBranch();
  const viewBranch = listBranch.branch;
  const otherBranch = listBranch.otherBranch;
  // Stock at cost (the value at risk, cost prices): only with these permissions,
  // as the backend sends it
  const showCost = hasPermission('inventory.view_cost_prices', 'reports.view_financial');
  const atRisk = (value) => (showCost && typeof value === 'number' ? `${formatCurrency(value)} at risk` : null);
  const canEditPrices = hasPermission('inventory.edit_prices');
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

  // Discount modal
  const [showDiscountModal, setShowDiscountModal] = useState(false);
  const [discountPercent, setDiscountPercent] = useState(20);
  const [isApplyingDiscount, setIsApplyingDiscount] = useState(false);

  // Return to supplier modal
  const [showReturnModal, setShowReturnModal] = useState(false);
  const [returnReason, setReturnReason] = useState('');
  const [isReturning, setIsReturning] = useState(false);

  // Action dropdown
  const [openActionMenu, setOpenActionMenu] = useState(null);

  // Close action menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (openActionMenu && !e.target.closest('.action-menu-container')) {
        setOpenActionMenu(null);
      }
    };
    document.addEventListener('click', handleClickOutside);
    return () => document.removeEventListener('click', handleClickOutside);
  }, [openActionMenu]);

  useEffect(() => {
    if (branchId && listBranch.ready) {
      loadData();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- loadData is redefined every render: load when these change
  }, [branchId, selectedRange, includeZeroStock, listBranch.ready, viewBranch]);

  useEffect(() => {
    // Filter by search term locally
    if (branchId && searchTerm) {
      loadData();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- loads again when the search changes
  }, [searchTerm]);

  const loadData = async () => {
    setLoading(true);
    try {
      const [alertsData, summaryData] = await Promise.all([
        getExpiryAlerts(viewBranch, {
          range: selectedRange,
          searchTerm,
          includeZeroStock,
        }),
        getExpirySummary(viewBranch),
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
    setOpenActionMenu(null);
  };

  const openDiscountModal = (item) => {
    setSelectedItem(item);
    setDiscountPercent(item.days_until_expiry <= 7 ? 30 : 20);
    setShowDiscountModal(true);
    setOpenActionMenu(null);
  };

  const openReturnModal = (item) => {
    setSelectedItem(item);
    setReturnReason('');
    setShowReturnModal(true);
    setOpenActionMenu(null);
  };

  const handleApplyDiscount = async () => {
    if (!selectedItem) return;

    setIsApplyingDiscount(true);
    try {
      await api.patch(`/inventory/${selectedItem.id}`, {
        selling_price: discountedPrice(selectedItem.selling_price, discountPercent),
        notes: `Discounted ${discountPercent}% due to approaching expiry (${selectedItem.expiry_date_formatted})`
      });
      toast.success(`${discountPercent}% discount applied to ${selectedItem.product_name}`);
      setShowDiscountModal(false);
      setSelectedItem(null);
      loadData();
    } catch (error) {
      console.error('Error applying discount:', error);
      toast.error(error.message || 'Failed to apply discount');
    } finally {
      setIsApplyingDiscount(false);
    }
  };

  const handleReturnToSupplier = async () => {
    if (!selectedItem) return;

    setIsReturning(true);
    try {
      await api.post(`/inventory/${selectedItem.id}/return`, {
        reason: returnReason || 'Near expiry return',
        quantity: selectedItem.quantity_in_stock
      });
      toast.success(`${selectedItem.quantity_in_stock} units marked for return to supplier`);
      setShowReturnModal(false);
      setSelectedItem(null);
      loadData();
    } catch (error) {
      console.error('Error returning to supplier:', error);
      toast.error('Failed to mark for return');
    } finally {
      setIsReturning(false);
    }
  };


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
    ...(showCost
      ? [{
        header: 'Value at Risk',
        accessor: 'total_value',
        render: (row) => (
          <span className="font-medium text-slate-900 dark:text-white">{formatCurrency(row.total_value)}</span>
        ),
      }]
      : []),
    {
      header: 'Status',
      accessor: 'expiry_category',
      render: (row) => getCategoryBadge(row.expiry_category),
    },
    {
      header: 'Actions',
      accessor: 'actions',
      render: (row) => {
        if (row.quantity_in_stock <= 0 || otherBranch) return null;

        return (
          <div className="relative action-menu-container">
            <Button
              size="sm"
              variant="ghost"
              icon={MoreVertical}
              onClick={() => setOpenActionMenu(openActionMenu === row.id ? null : row.id)}
            />
            {openActionMenu === row.id && (
              <div className="absolute right-0 top-full mt-1 w-48 bg-white dark:bg-slate-800 rounded-lg shadow-lg border border-slate-200 dark:border-slate-700 py-1 z-50">
                {row.days_until_expiry <= 0 ? (
                  // Expired items - only dispose
                  <button
                    onClick={() => openDisposalModal(row)}
                    className="w-full px-4 py-2 text-left text-sm text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 flex items-center gap-2"
                  >
                    <Trash2 className="w-4 h-4" />
                    Dispose
                  </button>
                ) : (
                  // Not expired yet - show all options
                  <>
                    {canEditPrices && (
                      <button
                        onClick={() => openDiscountModal(row)}
                        className="w-full px-4 py-2 text-left text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 flex items-center gap-2"
                      >
                        <Tag className="w-4 h-4" />
                        Apply Discount
                      </button>
                    )}
                    <button
                      onClick={() => openReturnModal(row)}
                      className="w-full px-4 py-2 text-left text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 flex items-center gap-2"
                    >
                      <RotateCcw className="w-4 h-4" />
                      Return to Supplier
                    </button>
                    {row.days_until_expiry <= 7 && (
                      <button
                        onClick={() => openDisposalModal(row)}
                        className="w-full px-4 py-2 text-left text-sm text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 flex items-center gap-2"
                      >
                        <Trash2 className="w-4 h-4" />
                        Dispose
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        );
      },
    },
  ];

  // The Upcoming band ends at Settings > System "Expiring Soon (days)" (the server says where)
  const upcomingDays = summary?.upcoming?.days ?? 90;
  const rangeOptions = [
    { value: 'all', label: 'All Alerts' },
    { value: EXPIRY_RANGES.EXPIRED, label: `Expired (${summary?.expired?.count || 0})` },
    { value: EXPIRY_RANGES.CRITICAL, label: `Critical - 7 days (${summary?.critical?.count || 0})` },
    { value: EXPIRY_RANGES.WARNING, label: `Warning - 30 days (${summary?.warning?.count || 0})` },
    { value: EXPIRY_RANGES.UPCOMING, label: `Upcoming - ${upcomingDays} days (${summary?.upcoming?.count || 0})` },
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
    return <FeatureUpgradePage feature="expiryAlerts" featureName="Expiry Alerts" icon={AlertTriangle} />;
  }

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Expiry Alerts</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">Monitor and manage expiring products</p>
        </div>
        <ListBranchPicker {...listBranch} />
      </div>
      {otherBranch && (
        <div className="mb-6">
          <OtherBranchNotice branch={otherBranch} what="expiring stock" />
        </div>
      )}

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
              {atRisk(summary?.expired?.value) && <div className="text-xs text-red-600">{atRisk(summary?.expired?.value)}</div>}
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
              {atRisk(summary?.critical?.value) && <div className="text-xs text-orange-600">{atRisk(summary?.critical?.value)}</div>}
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
              {atRisk(summary?.warning?.value) && <div className="text-xs text-yellow-600">{atRisk(summary?.warning?.value)}</div>}
            </div>
          </div>
        </Card>

        <Card className="bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-slate-100 rounded-lg">
              <Calendar className="w-6 h-6 text-slate-600" />
            </div>
            <div>
              <div className="text-slate-600 dark:text-slate-300 text-sm font-medium">Upcoming ({upcomingDays} days)</div>
              <div className="text-2xl font-bold text-slate-900 dark:text-white">{summary?.upcoming?.count || 0}</div>
              {atRisk(summary?.upcoming?.value) && <div className="text-xs text-slate-600 dark:text-slate-300">{atRisk(summary?.upcoming?.value)}</div>}
            </div>
          </div>
        </Card>
      </div>

      {/* Total Value at Risk Banner */}
      {showCost && summary?.total?.value > 0 && (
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
              ...(showCost
                ? [
                  { key: 'cost_price', header: 'Cost Price', money: true },
                  { key: 'total_value', header: 'Total Value', money: true },
                ]
                : []),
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
              {showCost && (
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  Value: <span className="font-medium">{formatCurrency(selectedItem.total_value)}</span>
                </p>
              )}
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

      {/* Apply Discount Modal */}
      <Modal
        isOpen={showDiscountModal}
        onClose={() => setShowDiscountModal(false)}
        title="Apply Expiry Discount"
        size="sm"
      >
        {selectedItem && (
          <div className="space-y-4">
            <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4">
              <div className="flex items-start gap-3">
                <Tag className="w-6 h-6 text-yellow-600 flex-shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium text-yellow-900">
                    Apply discount to encourage quick sale
                  </p>
                  <p className="text-sm text-yellow-700 mt-1">
                    This will reduce the selling price to clear stock before expiry.
                  </p>
                </div>
              </div>
            </div>

            <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4 space-y-2">
              <p className="font-medium text-slate-900 dark:text-white">{selectedItem.product_name}</p>
              <p className="text-sm text-slate-600 dark:text-slate-300">Batch: {selectedItem.batch_number}</p>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Expires: <span className="font-medium">{selectedItem.expiry_date_formatted}</span>
                <span className={`ml-2 ${selectedItem.days_until_expiry <= 7 ? 'text-red-600' : 'text-yellow-600'}`}>
                  ({selectedItem.days_until_expiry} days left)
                </span>
              </p>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Current Price: <span className="font-medium">{formatCurrency(selectedItem.selling_price)}</span>
              </p>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Stock: <span className="font-medium">{selectedItem.quantity_in_stock} units</span>
              </p>
            </div>

            <div className="space-y-2">
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                Discount Percentage
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  min="5"
                  max="50"
                  step="5"
                  value={discountPercent}
                  onChange={(e) => setDiscountPercent(parseInt(e.target.value))}
                  className="flex-1"
                />
                <span className="w-12 text-center font-medium text-slate-900 dark:text-white">
                  {discountPercent}%
                </span>
              </div>
              <div className="flex justify-between text-sm text-slate-600 dark:text-slate-400">
                <span>New Price: {formatCurrency(discountedPrice(selectedItem.selling_price, discountPercent))}</span>
                <span>Save: {formatCurrency(selectedItem.selling_price - discountedPrice(selectedItem.selling_price, discountPercent))}</span>
              </div>
            </div>

            <div className="flex justify-end gap-3 pt-4">
              <Button
                variant="ghost"
                onClick={() => setShowDiscountModal(false)}
                disabled={isApplyingDiscount}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                icon={Tag}
                onClick={handleApplyDiscount}
                disabled={isApplyingDiscount}
              >
                {isApplyingDiscount ? 'Applying...' : 'Apply Discount'}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Return to Supplier Modal */}
      <Modal
        isOpen={showReturnModal}
        onClose={() => setShowReturnModal(false)}
        title="Return to Supplier"
        size="sm"
      >
        {selectedItem && (
          <div className="space-y-4">
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
              <div className="flex items-start gap-3">
                <RotateCcw className="w-6 h-6 text-blue-600 flex-shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium text-blue-900">
                    Return products to supplier
                  </p>
                  <p className="text-sm text-blue-700 mt-1">
                    Mark this batch for return. You'll need to coordinate with your supplier for actual return.
                  </p>
                </div>
              </div>
            </div>

            <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4 space-y-2">
              <p className="font-medium text-slate-900 dark:text-white">{selectedItem.product_name}</p>
              <p className="text-sm text-slate-600 dark:text-slate-300">Batch: {selectedItem.batch_number}</p>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Expires: <span className="font-medium">{selectedItem.expiry_date_formatted}</span>
              </p>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Quantity: <span className="font-medium">{selectedItem.quantity_in_stock} units</span>
              </p>
              {showCost && (
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  Value: <span className="font-medium">{formatCurrency(selectedItem.total_value)}</span>
                </p>
              )}
            </div>

            <div className="space-y-2">
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                Reason for Return (Optional)
              </label>
              <textarea
                value={returnReason}
                onChange={(e) => setReturnReason(e.target.value)}
                placeholder="e.g., Near expiry, Supplier agreement for returns..."
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg
                         bg-white dark:bg-slate-800 text-slate-900 dark:text-white
                         focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                rows={3}
              />
            </div>

            <div className="flex justify-end gap-3 pt-4">
              <Button
                variant="ghost"
                onClick={() => setShowReturnModal(false)}
                disabled={isReturning}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                icon={RotateCcw}
                onClick={handleReturnToSupplier}
                disabled={isReturning}
              >
                {isReturning ? 'Processing...' : 'Mark for Return'}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
