import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { FeatureLockedHint } from '@/components/common/FeatureLockedHint';
import { Card, Button, Input, Select, Modal, Table, Badge, Alert, ExportButton } from '@/components/common';
import { Plus, Search, Package, AlertTriangle, Calendar, Edit3, TrendingUp, TrendingDown, Scan, Clock, ChevronDown, ChevronUp, Lock, History, PauseCircle, PlayCircle } from 'lucide-react';
import api from '@/api/client';
import { useAuth } from '@/hooks/useAuth';
import { useFeatures } from '@/hooks/useFeatures';
import { useBarcodeScanner } from '@/hooks/useBarcodeScanner';
import { ADJUSTMENT_REASON_LABELS, REASON_DIRECTION } from '@/services/stockAdjustment';
import { useFormValidation } from '@/hooks/useFormValidation';
import { ValidationRules } from '@/utils/validation';
import { getFEFORecommendations } from '@/services/reports';
import { STOCK_STATUS, STOCK_STATUS_LABELS, stockStatus } from '@/services/lowStockAlerts';
import { useServerList } from '@/hooks/useServerList';
import { Pager } from '@/components/common/Pager';
import { SearchSelect } from '@/components/common/SearchSelect';
import { ACTIVE_BY_NAME, productLabel, findProductByBarcode } from '@/components/common/pickers';
import { PackUnitPicker } from '@/components/features/PackUnitPicker';
import { packFieldsOf, stockInPacks } from '@/utils/packSizes';

import toast from 'react-hot-toast';
import { formatCurrency } from '@/utils/money';
import { useStockSettings } from '@/hooks/useStockSettings';
import { useListBranch, withBranch } from '@/hooks/useListBranch';
import { ListBranchPicker, OtherBranchNotice } from '@/components/reports/ReportBranchPicker';

// The page's filter -> GET /inventory's status (low includes out of stock).
// "Expiring soon": batches with stock expiring within Settings > System
// "Expiring Soon (days)", sent so the list and its count use the same days
function inventoryFilter(filter, expiringWithinDays) {
  if (filter === 'low-stock') return { status: 'low' };
  if (filter === 'expiring') return { status: 'expiring', expiring_within_days: expiringWithinDays };
  // On hold: quarantined by hand or by a recall (1.5.0)
  if (filter === 'held') return { status: 'held' };
  return {};
}

export const Inventory = () => {
  const { branchId, organizationId, hasPermission } = useAuth();
  // On the cloud: another branch's stock, to look at (null: the user's own).
  // Adding, adjusting and holding stock are its own people's (the server's
  // rules, services/branchWrites.js), so they are hidden meanwhile.
  const listBranch = useListBranch();
  const viewBranch = listBranch.branch;
  const otherBranch = listBranch.otherBranch;
  // The server sends batch cost prices only to users who may see stock at cost
  const canSeeCost = hasPermission('inventory.view_cost_prices', 'reports.view_financial');
  const { hasFefoRecommendations, isFeatureEnabled } = useFeatures();
  // Adjusting stock needs the plan's Stock Adjustments (the server refuses it otherwise)
  const canAdjustStock = isFeatureEnabled('stockAdjustments') && !otherBranch;
  const canScanBarcodes = isFeatureEnabled('barcodeScanning');
  const navigate = useNavigate();
  // Holds (1.5.0): put a batch on hold so the till can't sell it, or release it
  const canManageBatches = hasPermission('inventory.manage_batches') && !otherBranch;
  const [holdTarget, setHoldTarget] = useState(null);
  const [holdText, setHoldText] = useState('');
  const [holding, setHolding] = useState(false);
  const submitHold = async () => {
    const releasing = Boolean(holdTarget.hold_status);
    if (!releasing && !holdText.trim()) {
      toast.error('Say why the batch is put on hold');
      return;
    }
    setHolding(true);
    try {
      await api.post(`/inventory/${holdTarget.id}/${releasing ? 'release' : 'hold'}`, releasing ? { notes: holdText || undefined } : { reason: holdText });
      toast.success(releasing ? `Batch ${holdTarget.batch_number} released: it can be sold again` : `Batch ${holdTarget.batch_number} is on hold: the till can't sell it`);
      setHoldTarget(null);
      setHoldText('');
      inventoryList.reload();
    } catch (error) {
      toast.error(error.message || 'Could not change the hold');
    } finally {
      setHolding(false);
    }
  };
  // A batch's stock history (Stock History page, filtered to the batch)
  const openHistory = (row) =>
    navigate(`/stock-history?product_id=${encodeURIComponent(row.product_id)}&batch_number=${encodeURIComponent(row.batch_number)}&product=${encodeURIComponent(row.product_name || '')}`);
  const [showModal, setShowModal] = useState(false);
  const [filter, setFilter] = useState('all'); // all, low-stock, expiring
  const { expiryAlertDays } = useStockSettings();
  // One page of the branch's stock batches from the server; the search
  // (product, generic name, barcode, batch) and the filters run there
  const inventoryList = useServerList('/inventory', {
    params: withBranch(viewBranch, inventoryFilter(filter, expiryAlertDays)),
    enabled: Boolean(branchId && organizationId && listBranch.ready),
  });
  const { rows: filteredInventory, searchTerm, setSearchTerm } = inventoryList;
  // The alerts and the filter's counts, over the whole branch
  // expiringDays: the "Expiring Soon (days)" the expiring count was asked for
  const [counts, setCounts] = useState({ lowStock: 0, expiring: 0, expiringDays: null });
  const [barcodeInput, setBarcodeInput] = useState('');

  // Add Stock in packs or by the unit (pack sizes, 1.5.0): the chosen
  // product's packs and the one chosen ('' = its smallest unit)
  const [addStockUnit, setAddStockUnit] = useState({ product: packFieldsOf(null), packId: '' });

  // Inventory form validation
  const inventoryValidation = useFormValidation(
    {
      product_id: '',
      batch_number: '',
      expiry_date: '',
      quantity: '',
      cost_price: '',
      selling_price: '',
      supplier_id: '',
      date_received: new Date().toISOString().split('T')[0],
      invoice_number: '',
    },
    {
      product_id: [ValidationRules.required],
      batch_number: [ValidationRules.required],
      quantity: [ValidationRules.required, ValidationRules.positive, ValidationRules.integer],
      // Whole pesewas, as the server requires
      cost_price: [ValidationRules.required, ValidationRules.positive, ValidationRules.decimalPlaces(2)],
      selling_price: [ValidationRules.required, ValidationRules.positive, ValidationRules.decimalPlaces(2)],
      expiry_date: [ValidationRules.date, ValidationRules.futureDate],
      date_received: [ValidationRules.required, ValidationRules.date],
    },
    async (formValues) => {
      try {
        const response = await api.post('/inventory', {
          product_id: formValues.product_id,
          batch_number: formValues.batch_number,
          expiry_date: formValues.expiry_date,
          // Quantity and cost per pack when received in a pack; the selling price is per unit
          quantity: parseInt(formValues.quantity),
          ...(addStockUnit.packId ? { pack_id: addStockUnit.packId } : {}),
          cost_price: parseFloat(formValues.cost_price),
          selling_price: parseFloat(formValues.selling_price),
          supplier_id: formValues.supplier_id || null,
          date_received: formValues.date_received,
          invoice_number: formValues.invoice_number || null,
        });

        if (response.success) {
          toast.success(response.message || 'Stock added successfully');
        } else {
          throw new Error(response.message || 'Failed to add stock');
        }

        setShowModal(false);
        inventoryValidation.resetForm();
        setAddStockUnit({ product: packFieldsOf(null), packId: '' });
        setBarcodeInput('');
        loadInventory();
        loadFEFORecommendations();
      } catch (error) {
        console.error('Error adding stock:', error);
        toast.error(error.message || 'Failed to add stock');
      }
    }
  );

  // Stock Adjustment state
  const [showAdjustModal, setShowAdjustModal] = useState(false);
  const [selectedInventory, setSelectedInventory] = useState(null);
  const [adjustmentData, setAdjustmentData] = useState({
    adjustmentType: 'decrease',
    quantity: '',
    reason: '',
    notes: '',
    referenceNumber: '',
  });
  const [isProcessingAdjustment, setIsProcessingAdjustment] = useState(false);

  // FEFO Recommendations state
  const [fefoRecommendations, setFefoRecommendations] = useState(null);
  const [showFefoSection, setShowFefoSection] = useState(true);

  useEffect(() => {
    if (branchId && organizationId && listBranch.ready) {
      loadCounts();
      if (hasFefoRecommendations) {
        loadFEFORecommendations();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadCounts is redefined every render
  }, [branchId, organizationId, hasFefoRecommendations, expiryAlertDays, listBranch.ready, viewBranch]);

  const loadFEFORecommendations = async () => {
    if (!branchId) return;
    try {
      // The branch shown (null: the user's own, the server's choice)
      const fefo = await getFEFORecommendations(viewBranch);
      setFefoRecommendations(fefo);
    } catch (error) {
      console.error('Error loading FEFO recommendations:', error);
    }
  };

  // Products at or below their reorder level (or out of stock), and
  // batches expiring soon, counted on the server
  const loadCounts = async () => {
    if (!branchId) return;
    const days = expiryAlertDays;
    try {
      const [stock, expiring] = await Promise.all([
        api.get('/alerts/stock/summary', withBranch(viewBranch)),
        api.get('/inventory', withBranch(viewBranch, { ...inventoryFilter('expiring', days), limit: 1 })),
      ]);
      setCounts({
        lowStock: Number(stock.data?.total?.count) || 0,
        expiring: Number(expiring.total) || 0,
        expiringDays: days,
      });
    } catch (error) {
      console.error('Error loading the stock alerts:', error);
    }
  };

  useEffect(() => {
    if (inventoryList.error) toast.error(inventoryList.error.message || 'Failed to load inventory');
  }, [inventoryList.error]);

  // After adding or adjusting stock
  const loadInventory = () => Promise.all([inventoryList.reload(), loadCounts()]);

  // Barcode scanner handler
  const handleBarcodeScanned = useCallback(async (barcode) => {
    // The server knows every product and its extra barcodes
    setBarcodeInput(barcode);
    try {
      const product = await findProductByBarcode(barcode);
      if (product) {
        inventoryValidation.setFieldValue('product_id', product.id);
        // A pack's own barcode adds stock in that pack
        setAddStockUnit({ product: packFieldsOf(product), packId: product.scanned_pack_id || '' });
        toast.success(`Product found: ${product.name}`, { icon: '✓', duration: 2000 });
      } else {
        toast.error(`No product found for barcode: ${barcode}`);
      }
    } catch {
      toast.error(`No product found for barcode: ${barcode}`);
    }
  }, [inventoryValidation]);

  // Initialize barcode scanner (only active when modal is open)
  const {
    scannerEnabled,
  } = useBarcodeScanner({
    onScan: handleBarcodeScanned,
    minLength: 3,
    maxDelay: 50,
    // Only while the Add Stock dialog is open, and with the plan's Barcode
    // Scanning (the server refuses barcode lookups without it)
    enabled: showModal && canScanBarcodes,
  });

  const handleManualBarcodeSearch = () => {
    if (barcodeInput.trim()) {
      handleBarcodeScanned(barcodeInput.trim());
    }
  };


  const getDaysUntilExpiry = (expiryDate) => {
    const today = new Date();
    const expiry = new Date(expiryDate);
    return Math.ceil((expiry - today) / (1000 * 60 * 60 * 24));
  };

  // Judged per product on its sellable stock in all batches (product_stock),
  // not on this one batch; the server leaves it out for deactivated products
  const getStockStatus = (row) => {
    if (row.product_stock_status === null) return { variant: 'gray', label: 'Product inactive' };
    const status = row.product_stock_status ?? stockStatus(row.product_stock ?? row.quantity_in_stock, row.reorder_level);
    const variant = status === STOCK_STATUS.OK ? 'success' : status === STOCK_STATUS.LOW ? 'warning' : 'danger';
    return { variant, label: STOCK_STATUS_LABELS[status] || STOCK_STATUS_LABELS[STOCK_STATUS.OK] };
  };

  // Open adjustment modal
  const openAdjustModal = (inventoryItem) => {
    setSelectedInventory(inventoryItem);
    setAdjustmentData({
      adjustmentType: 'decrease',
      quantity: '',
      reason: '',
      notes: '',
      referenceNumber: '',
    });
    setShowAdjustModal(true);
  };

  // Handle adjustment form submission
  const handleAdjustmentSubmit = async (e) => {
    e.preventDefault();

    if (!adjustmentData.reason) {
      toast.error('Please select a reason');
      return;
    }

    if (!adjustmentData.quantity || parseInt(adjustmentData.quantity) <= 0) {
      toast.error('Please enter a valid quantity');
      return;
    }

    setIsProcessingAdjustment(true);
    try {
      const adjustmentQty = adjustmentData.adjustmentType === 'increase'
        ? parseInt(adjustmentData.quantity)
        : -parseInt(adjustmentData.quantity);

      const response = await api.post('/inventory/adjust', {
        product_id: selectedInventory.product_id,
        batch_number: selectedInventory.batch_number,
        adjustment_quantity: adjustmentQty,
        reason: `${ADJUSTMENT_REASON_LABELS[adjustmentData.reason]}${adjustmentData.notes ? ': ' + adjustmentData.notes : ''}`,
      });

      if (response.success) {
        const newQuantity = getNewQuantity();
        toast.success(
          `Stock ${adjustmentData.adjustmentType === 'increase' ? 'increased' : 'decreased'} by ${adjustmentData.quantity}. New quantity: ${newQuantity}`
        );
        setShowAdjustModal(false);
        loadInventory();
        loadFEFORecommendations();
      } else {
        throw new Error(response.message || 'Failed to process adjustment');
      }
    } catch (error) {
      console.error('Error processing adjustment:', error);
      toast.error(error.message || 'Failed to process adjustment');
    } finally {
      setIsProcessingAdjustment(false);
    }
  };

  // Get the expected new quantity based on adjustment
  const getNewQuantity = () => {
    if (!selectedInventory || !adjustmentData.quantity) return null;
    const qty = parseInt(adjustmentData.quantity) || 0;
    if (adjustmentData.adjustmentType === 'increase') {
      return selectedInventory.quantity_in_stock + qty;
    } else {
      return Math.max(0, selectedInventory.quantity_in_stock - qty);
    }
  };

  const columns = [
    { header: 'Product', accessor: 'product_name' },
    {
      header: 'Batch Number',
      render: (row) => (
        <div>
          <span>{row.batch_number}</span>
          {row.hold_status && (
            <span className="ml-2" title={row.hold_reason || ''}>
              <Badge variant="danger" size="sm">On hold</Badge>
            </span>
          )}
        </div>
      ),
    },
    {
      header: 'Stock',
      render: (row) => {
        const status = getStockStatus(row);
        return (
          <div>
            <div className="flex items-center space-x-2">
              <span className="font-medium">{row.quantity_in_stock}</span>
              <Badge variant={status.variant} size="sm">{status.label}</Badge>
            </div>
            {row.packs?.length > 0 && Number(row.quantity_in_stock) > 0 && (
              <p className="text-xs text-slate-500 mt-0.5">{stockInPacks(row.quantity_in_stock, row)}</p>
            )}
            {row.product_stock !== undefined && row.product_stock !== row.quantity_in_stock && (
              <p className="text-xs text-slate-500 mt-0.5">{row.product_stock} sellable in all batches</p>
            )}
          </div>
        );
      },
    },
    {
      header: 'Expiry Date',
      render: (row) => {
        const daysLeft = getDaysUntilExpiry(row.expiry_date);
        const isExpiringSoon = daysLeft <= expiryAlertDays && daysLeft > 0;
        const isExpired = daysLeft <= 0;

        return (
          <div className="flex items-center space-x-2">
            <span>{new Date(row.expiry_date).toLocaleDateString()}</span>
            {isExpired && <Badge variant="danger" size="sm">Expired</Badge>}
            {isExpiringSoon && !isExpired && (
              <Badge variant="warning" size="sm">{daysLeft} days</Badge>
            )}
          </div>
        );
      },
    },
    ...(canSeeCost
      ? [
          {
            header: 'Cost Price',
            render: (row) => (row.cost_price == null ? '-' : formatCurrency(row.cost_price)),
          },
        ]
      : []),
    {
      header: 'Selling Price',
      render: (row) => formatCurrency(row.selling_price),
    },
    {
      header: 'Actions',
      render: (row) => (
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" icon={History} onClick={() => openHistory(row)} title="Stock history of this batch">
            History
          </Button>
          {canAdjustStock && (
            <Button
              size="sm"
              variant="ghost"
              icon={Edit3}
              onClick={() => openAdjustModal(row)}
              title="Adjust Stock"
            >
              Adjust
            </Button>
          )}
          {canManageBatches && (
            <Button
              size="sm"
              variant="ghost"
              icon={row.hold_status ? PlayCircle : PauseCircle}
              onClick={() => {
                setHoldTarget(row);
                setHoldText('');
              }}
              title={row.hold_status ? 'Release from hold' : 'Put on hold (quarantine)'}
            >
              {row.hold_status ? 'Release' : 'Hold'}
            </Button>
          )}
        </div>
      ),
    },
  ];

  // Products (not batches) at or below their reorder level, or out of stock
  const lowStockCount = counts.lowStock;
  const expiringCount = counts.expiring;

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Inventory Management</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">Track and manage your stock levels</p>
        </div>
        <ListBranchPicker {...listBranch} />
      </div>
      {otherBranch && (
        <div className="mb-6">
          <OtherBranchNotice branch={otherBranch} what="stock" />
        </div>
      )}

      {/* Alerts */}
      {lowStockCount > 0 && (
        <Alert
          type="warning"
          title="Low Stock Alert"
          message={`${lowStockCount} product${lowStockCount === 1 ? ' is' : 's are'} at or below the reorder level or out of stock.`}
        />
      )}

      {expiringCount > 0 && (
        <Alert
          type="info"
          title="Expiring Products"
          // The days this count is for: the setting can arrive (or change)
          // before the count for it does
          message={`${expiringCount} batch${expiringCount === 1 ? '' : 'es'} will expire in the next ${counts.expiringDays ?? expiryAlertDays} days.`}
        />
      )}

      {/* FEFO Recommendations Section */}
      {!hasFefoRecommendations && (
        <Card className="mt-6">
          <div className="bg-gradient-to-r from-amber-50 to-orange-50 dark:from-slate-800 dark:to-slate-700 rounded-lg p-6 text-center">
            <div className="w-12 h-12 bg-amber-100 dark:bg-amber-900 rounded-full flex items-center justify-center mx-auto mb-4">
              <Lock className="w-6 h-6 text-amber-600 dark:text-amber-400" />
            </div>
            <h3 className="text-lg font-semibold text-slate-900 dark:text-white mb-2">
              FEFO Recommendations
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-300 mb-2">
              First Expiry First Out recommendations help minimize waste by prioritizing products nearing expiry.
            </p>
            <FeatureLockedHint
              feature="fefoRecommendations"
              messageClassName="text-sm text-slate-500 dark:text-slate-400 mb-4"
              linkClassName="inline-flex items-center px-4 py-2 bg-amber-600 text-white text-sm font-medium rounded-lg hover:bg-amber-700 transition-colors"
            />
          </div>
        </Card>
      )}
      {hasFefoRecommendations && fefoRecommendations && fefoRecommendations.products?.length > 0 && (
        <Card className="mt-6">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-amber-100 rounded-lg">
                <Clock className="w-5 h-5 text-amber-600" />
              </div>
              <div>
                <h3 className="text-lg font-semibold text-slate-900 dark:text-white">
                  FEFO Recommendations
                </h3>
                <p className="text-sm text-slate-500">
                  First Expiry First Out - Dispense these batches first to minimize waste
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3">
              {fefoRecommendations.summary.productsWithExpiredStock > 0 && (
                <Badge variant="danger">
                  {fefoRecommendations.summary.productsWithExpiredStock} expired
                </Badge>
              )}
              {fefoRecommendations.summary.productsWithExpiringStock > 0 && (
                <Badge variant="warning">
                  {fefoRecommendations.summary.productsWithExpiringStock} expiring soon
                </Badge>
              )}
              <Button
                variant="ghost"
                size="sm"
                icon={showFefoSection ? ChevronUp : ChevronDown}
                onClick={() => setShowFefoSection(!showFefoSection)}
              >
                {showFefoSection ? 'Hide' : 'Show'}
              </Button>
            </div>
          </div>

          {showFefoSection && (
            <div className="space-y-3 max-h-80 overflow-y-auto">
              {fefoRecommendations.products
                .filter(p => p.hasExpiringStock)
                .slice(0, 10)
                .map((product) => (
                <div
                  key={product.productId}
                  className={`p-4 rounded-lg border transition-colors ${
                    product.recommendedBatch?.isExpired
                      ? 'bg-red-50 border-red-200'
                      : product.recommendedBatch?.isCritical
                      ? 'bg-orange-50 border-orange-200'
                      : product.recommendedBatch?.isWarning
                      ? 'bg-yellow-50 border-yellow-200'
                      : 'bg-slate-50 border-slate-200'
                  }`}
                >
                  <div className="flex items-start justify-between">
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <p className="font-medium text-slate-900">{product.productName}</p>
                        <Badge
                          variant={
                            product.recommendedBatch?.isExpired ? 'danger' :
                            product.recommendedBatch?.isCritical ? 'warning' : 'default'
                          }
                          size="sm"
                        >
                          {product.totalBatches} batch{product.totalBatches > 1 ? 'es' : ''}
                        </Badge>
                      </div>
                      {product.genericName && (
                        <p className="text-sm text-slate-500">{product.genericName}</p>
                      )}
                    </div>
                    <div className="text-right">
                      <p className="text-sm text-slate-500">Total Stock</p>
                      <p className="font-bold text-slate-900">{product.totalQuantity} units</p>
                    </div>
                  </div>

                  {/* Recommended Batch */}
                  <div className={`mt-3 p-3 rounded-md ${
                    product.recommendedBatch?.isExpired
                      ? 'bg-red-100'
                      : product.recommendedBatch?.isCritical
                      ? 'bg-orange-100'
                      : product.recommendedBatch?.isWarning
                      ? 'bg-yellow-100'
                      : 'bg-blue-50'
                  }`}>
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <AlertTriangle className={`w-4 h-4 ${
                          product.recommendedBatch?.isExpired
                            ? 'text-red-600'
                            : product.recommendedBatch?.isCritical
                            ? 'text-orange-600'
                            : product.recommendedBatch?.isWarning
                            ? 'text-yellow-600'
                            : 'text-blue-600'
                        }`} />
                        <span className="text-sm font-medium">
                          Dispense First: Batch {product.recommendedBatch?.batchNumber}
                        </span>
                      </div>
                      <div className="flex items-center gap-4 text-sm">
                        <span className="text-slate-600">
                          Qty: <span className="font-medium">{product.recommendedBatch?.quantity}</span>
                        </span>
                        <span className={`font-medium ${
                          product.recommendedBatch?.isExpired
                            ? 'text-red-600'
                            : product.recommendedBatch?.isCritical
                            ? 'text-orange-600'
                            : product.recommendedBatch?.isWarning
                            ? 'text-yellow-600'
                            : 'text-slate-600'
                        }`}>
                          {product.recommendedBatch?.isExpired
                            ? 'EXPIRED'
                            : product.recommendedBatch?.daysUntilExpiry === 0
                            ? 'Expires today'
                            : `${product.recommendedBatch?.daysUntilExpiry} days left`}
                        </span>
                        <span className="text-slate-500">
                          Exp: {new Date(product.recommendedBatch?.expiryDate).toLocaleDateString()}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Other Batches Preview */}
                  {product.batches.length > 1 && (
                    <div className="mt-2 text-xs text-slate-500">
                      Other batches: {product.batches.slice(1, 4).map((b, idx) => (
                        <span key={b.id}>
                          {idx > 0 && ', '}
                          {b.batchNumber} ({b.quantity} units, {b.daysUntilExpiry}d)
                        </span>
                      ))}
                      {product.batches.length > 4 && ` +${product.batches.length - 4} more`}
                    </div>
                  )}
                </div>
              ))}

              {fefoRecommendations.products.filter(p => p.hasExpiringStock).length === 0 && (
                <div className="text-center py-8">
                  <TrendingUp className="w-12 h-12 text-green-500 mx-auto mb-2" />
                  <p className="text-green-600 font-medium">No urgent FEFO actions needed</p>
                  <p className="text-sm text-slate-500 mt-1">All batches have comfortable expiry dates</p>
                </div>
              )}
            </div>
          )}
        </Card>
      )}

      <Card className="mt-6">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-6">
          <div className="flex gap-3 flex-1">
            <div className="flex-1 max-w-md">
              <Input
                placeholder="Search by product or batch..."
                icon={Search}
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
            <Select
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              options={[
                { value: 'all', label: 'All Items' },
                { value: 'low-stock', label: `Low or Out of Stock (${lowStockCount})` },
                { value: 'expiring', label: `Expiring Soon (${expiringCount})` },
                { value: 'held', label: 'On Hold' },
              ]}
            />
          </div>
          <div className="flex gap-3">
            <ExportButton
              fetchRows={inventoryList.fetchAll}
              columns={[
                { key: 'product_name', header: 'Product Name' },
                { key: 'batch_number', header: 'Batch Number' },
                { key: 'quantity_in_stock', header: 'Quantity' },
                { key: 'expiry_date', header: 'Expiry Date' },
                ...(canSeeCost ? [{ key: 'cost_price', header: 'Cost Price', money: true }] : []),
                { key: 'selling_price', header: 'Selling Price', money: true },
                { key: 'date_received', header: 'Date Received' },
              ]}
              filename="inventory"
              sheetName="Inventory"
            />
            {!otherBranch && (
              <Button variant="primary" icon={Plus} onClick={() => setShowModal(true)}>
                Add Stock
              </Button>
            )}
          </div>
        </div>

        <Table columns={columns} data={filteredInventory} />
        <Pager {...inventoryList.pagerProps} />
      </Card>

      {/* Add Stock Modal */}
      <Modal
        isOpen={showModal}
        onClose={() => {
          setShowModal(false);
          inventoryValidation.resetForm();
          setBarcodeInput('');
          setAddStockUnit({ product: packFieldsOf(null), packId: '' });
        }}
        title="Add Stock"
        size="lg"
      >
        <form onSubmit={inventoryValidation.handleSubmit} className="space-y-4">
          {/* Barcode Scanner Input (with the plan's Barcode Scanning) */}
          {canScanBarcodes && (
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
              Scan or Enter Barcode
            </label>
            <div className="flex gap-2">
              <Input
                placeholder="Scan barcode or enter manually"
                value={barcodeInput}
                onChange={(e) => setBarcodeInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleManualBarcodeSearch();
                  }
                }}
                icon={Scan}
              />
              <Button
                type="button"
                variant="secondary"
                onClick={handleManualBarcodeSearch}
              >
                Search
              </Button>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              {scannerEnabled ? '✓ Scanner active' : 'Scanner ready'} - Auto-selects product when barcode is found
            </p>
          </div>
          )}

          <SearchSelect
            label="Product"
            name="product_id"
            path="/products"
            params={ACTIVE_BY_NAME}
            getOptionLabel={productLabel}
            placeholder="Search products or scan a barcode..."
            value={inventoryValidation.values.product_id}
            onChange={(e) => {
              inventoryValidation.handleChange(e);
              setAddStockUnit({ product: packFieldsOf(e.target.item), packId: '' });
            }}
            error={inventoryValidation.touched.product_id ? inventoryValidation.errors.product_id : undefined}
            required
          />
          {addStockUnit.product.packs.length > 0 && (
            <PackUnitPicker
              className=""
              product={addStockUnit.product}
              packId={addStockUnit.packId}
              quantity={inventoryValidation.values.quantity}
              onChange={(packId) => setAddStockUnit((current) => ({ ...current, packId }))}
            />
          )}

          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Batch Number"
              {...inventoryValidation.getFieldProps('batch_number')}
              required
              placeholder="e.g., BATCH001"
            />
            <Input
              label="Expiry Date"
              type="date"
              {...inventoryValidation.getFieldProps('expiry_date')}
              helperText="Must be a future date"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Quantity"
              type="number"
              {...inventoryValidation.getFieldProps('quantity')}
              icon={Package}
              required
              helperText="Positive integer only"
            />
            <Input
              label="Date Received"
              type="date"
              {...inventoryValidation.getFieldProps('date_received')}
              required
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <Input
              label={addStockUnit.packId ? 'Cost Price (per pack)' : 'Cost Price (per unit)'}
              type="number"
              step="0.01"
              {...inventoryValidation.getFieldProps('cost_price')}
              required
              helperText="Must be positive"
            />
            <Input
              label="Selling Price (per unit)"
              type="number"
              step="0.01"
              {...inventoryValidation.getFieldProps('selling_price')}
              required
              helperText="Must be positive"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <SearchSelect
              label="Supplier"
              name="supplier_id"
              path="/suppliers"
              params={ACTIVE_BY_NAME}
              placeholder="Search suppliers (optional)..."
              value={inventoryValidation.values.supplier_id}
              onChange={inventoryValidation.handleChange}
            />
            <Input
              label="Invoice Number"
              {...inventoryValidation.getFieldProps('invoice_number')}
              placeholder="Optional"
            />
          </div>

          <div className="flex justify-end space-x-3 pt-4">
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setShowModal(false);
                inventoryValidation.resetForm();
                setBarcodeInput('');
                setAddStockUnit({ product: packFieldsOf(null), packId: '' });
              }}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={inventoryValidation.isSubmitting}
            >
              {inventoryValidation.isSubmitting ? 'Adding Stock...' : 'Add Stock'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Hold / release a batch */}
      <Modal
        isOpen={Boolean(holdTarget)}
        onClose={() => setHoldTarget(null)}
        title={holdTarget?.hold_status ? 'Release from Hold' : 'Put on Hold'}
        size="sm"
      >
        {holdTarget && (
          <div className="space-y-4" data-testid="hold-dialog">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {holdTarget.product_name}, batch {holdTarget.batch_number} ({Number(holdTarget.quantity_in_stock)} in stock).{' '}
              {holdTarget.hold_status
                ? `On hold: ${holdTarget.hold_reason || 'quarantine'}. Released, it can be sold again.`
                : "On hold, the till can't sell it until it is released. It stays in stock: it can still be disposed of or returned."}
            </p>
            <Input
              label={holdTarget.hold_status ? 'Notes (optional)' : 'Why is it put on hold?'}
              name="hold-text"
              value={holdText}
              onChange={(e) => setHoldText(e.target.value)}
              placeholder={holdTarget.hold_status ? 'e.g. Checked with the supplier' : 'e.g. Damaged seal, suspected counterfeit'}
            />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setHoldTarget(null)}>Cancel</Button>
              <Button variant={holdTarget.hold_status ? 'primary' : 'danger'} onClick={submitHold} disabled={holding}>
                {holding ? 'Saving...' : holdTarget.hold_status ? 'Release' : 'Put on Hold'}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Stock Adjustment Modal */}
      <Modal
        isOpen={showAdjustModal}
        onClose={() => setShowAdjustModal(false)}
        title="Stock Adjustment"
        size="md"
      >
        {selectedInventory && (
          <form onSubmit={handleAdjustmentSubmit} className="space-y-5">
            {/* Product Info */}
            <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4">
              <div className="flex justify-between items-start">
                <div>
                  <p className="font-medium text-slate-900 dark:text-white">{selectedInventory.product_name}</p>
                  <p className="text-sm text-slate-500">Batch: {selectedInventory.batch_number}</p>
                </div>
                <div className="text-right">
                  <p className="text-sm text-slate-500">Current Stock</p>
                  <p className="text-2xl font-bold text-slate-900 dark:text-white">{selectedInventory.quantity_in_stock}</p>
                </div>
              </div>
            </div>

            {/* Adjustment Type */}
            <div>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                Adjustment Type
              </label>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setAdjustmentData({ ...adjustmentData, adjustmentType: 'decrease' })}
                  className={`flex items-center justify-center gap-2 p-3 rounded-lg border-2 transition-colors ${
                    adjustmentData.adjustmentType === 'decrease'
                      ? 'border-red-500 bg-red-50 text-red-700'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <TrendingDown className="w-5 h-5" />
                  <span className="font-medium">Decrease Stock</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAdjustmentData({ ...adjustmentData, adjustmentType: 'increase' })}
                  className={`flex items-center justify-center gap-2 p-3 rounded-lg border-2 transition-colors ${
                    adjustmentData.adjustmentType === 'increase'
                      ? 'border-green-500 bg-green-50 text-green-700'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <TrendingUp className="w-5 h-5" />
                  <span className="font-medium">Increase Stock</span>
                </button>
              </div>
            </div>

            {/* Quantity */}
            <div>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                Quantity to {adjustmentData.adjustmentType === 'increase' ? 'Add' : 'Remove'} <span className="text-red-500">*</span>
              </label>
              <Input
                type="number"
                min="1"
                max={adjustmentData.adjustmentType === 'decrease' ? selectedInventory.quantity_in_stock : undefined}
                value={adjustmentData.quantity}
                onChange={(e) => setAdjustmentData({ ...adjustmentData, quantity: e.target.value })}
                placeholder="Enter quantity"
                required
              />
              {getNewQuantity() !== null && (
                <p className="mt-2 text-sm">
                  New stock will be:{' '}
                  <span className={`font-bold ${
                    adjustmentData.adjustmentType === 'increase' ? 'text-green-600' : 'text-red-600'
                  }`}>
                    {getNewQuantity()}
                  </span>
                </p>
              )}
            </div>

            {/* Reason */}
            <div>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                Reason <span className="text-red-500">*</span>
              </label>
              <select
                value={adjustmentData.reason}
                onChange={(e) => setAdjustmentData({ ...adjustmentData, reason: e.target.value })}
                className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                required
              >
                <option value="">Select a reason...</option>
                {Object.entries(ADJUSTMENT_REASON_LABELS)
                  .filter(([key]) => {
                    const direction = REASON_DIRECTION[key];
                    if (direction === 'both') return true;
                    return direction === adjustmentData.adjustmentType;
                  })
                  .map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
              </select>
            </div>

            {/* Reference Number */}
            <div>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                Reference Number (Optional)
              </label>
              <Input
                value={adjustmentData.referenceNumber}
                onChange={(e) => setAdjustmentData({ ...adjustmentData, referenceNumber: e.target.value })}
                placeholder="e.g., Count sheet #, damage report #"
              />
            </div>

            {/* Notes */}
            <div>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                Notes (Optional)
              </label>
              <textarea
                value={adjustmentData.notes}
                onChange={(e) => setAdjustmentData({ ...adjustmentData, notes: e.target.value })}
                placeholder="Add any additional details..."
                rows={2}
                className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              />
            </div>

            {/* Actions */}
            <div className="flex justify-end gap-3 pt-4 border-t border-slate-200 dark:border-slate-700">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setShowAdjustModal(false)}
                disabled={isProcessingAdjustment}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant={adjustmentData.adjustmentType === 'increase' ? 'primary' : 'danger'}
                disabled={isProcessingAdjustment}
              >
                {isProcessingAdjustment ? 'Processing...' : 'Apply Adjustment'}
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
};