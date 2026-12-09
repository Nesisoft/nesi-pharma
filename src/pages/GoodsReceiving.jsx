import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Card, Button, Input, Select, Modal, Table, Badge, Alert } from '@/components/common';
import {
  Plus,
  Search,
  Package,
  CheckCircle,
  XCircle,
  Eye,
  Truck,
  FileText,
  AlertTriangle,
  Scan,
  Trash2,
  ClipboardList
} from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useFeatures } from '@/hooks/useFeatures';
import { useBarcodeScanner } from '@/hooks/useBarcodeScanner';
import { useServerList } from '@/hooks/useServerList';
import { useListBranch, withBranch } from '@/hooks/useListBranch';
import { ListBranchPicker, OtherBranchNotice } from '@/components/reports/ReportBranchPicker';
import { Pager } from '@/components/common/Pager';
import { SearchSelect } from '@/components/common/SearchSelect';
import { ACTIVE_BY_NAME, findProductByBarcode } from '@/components/common/pickers';
import { PackUnitPicker } from '@/components/features/PackUnitPicker';
import { packFieldsOf } from '@/utils/packSizes';
import {
  createGoodsReceiptDraft,
  postGoodsReceipt,
  quickReceive,
  getGoodsReceipt,
  cancelGoodsReceiptDraft,
  GRN_STATUS,
  GRN_STATUS_LABELS,
  GRN_STATUS_COLORS,
  getGRNStatistics,
} from '@/services/goodsReceiving';
import {
  getPendingPOsForReceiving,
  getPOItemsForReceiving,
  PO_STATUS_LABELS,
} from '@/services/purchaseOrders';
import toast from 'react-hot-toast';
import { formatCurrency, lineTotal, addAmounts } from '@/utils/money';

export const GoodsReceiving = () => {
  const { userId, branchId, organizationId } = useAuth();
  // The branch shown: the user's own, or on the cloud another to look at (only)
  const listBranch = useListBranch();
  const viewBranch = listBranch.branch;
  const otherBranch = listBranch.otherBranch;
  // Scanning barcodes needs the plan's Barcode Scanning (the server refuses barcode lookups without it)
  const { isFeatureEnabled } = useFeatures();
  const canScanBarcodes = isFeatureEnabled('barcodeScanning');
  const [pendingPOs, setPendingPOs] = useState([]);
  const [statusFilter, setStatusFilter] = useState('all');
  // One page of the branch's goods receipts from the server, newest first;
  // the search (GRN, invoice and PO numbers, supplier) and status filter run there
  const grnList = useServerList('/goods-receipts', {
    params: withBranch(viewBranch, { status: statusFilter === 'all' ? undefined : statusFilter }),
    enabled: Boolean(organizationId && branchId) && listBranch.ready,
  });
  const { rows: filteredReceipts, loading, searchTerm, setSearchTerm } = grnList;
  const [statistics, setStatistics] = useState(null);

  // Create Modal state
  const [showModal, setShowModal] = useState(false);
  const [receiveMode, setReceiveMode] = useState('direct'); // 'direct' or 'from_po'
  const [selectedPO, setSelectedPO] = useState(null);
  const [, setPOItems] = useState([]);
  const [formData, setFormData] = useState({
    supplierId: '',
    poId: '',
    receivedDate: new Date().toISOString().split('T')[0],
    invoiceNumber: '',
    notes: '',
  });
  const [grnItems, setGRNItems] = useState([{
    product_id: '',
    batch_number: '',
    expiry_date: '',
    quantity: '',
    unit_cost: '',
    selling_price: '',
  }]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [barcodeInput, setBarcodeInput] = useState('');

  // Ref to prevent double submission (works across React StrictMode double-mounts)
  const submissionLockRef = useRef(false);
  const lastSubmitTimeRef = useRef(0);

  // View Modal state
  const [showViewModal, setShowViewModal] = useState(false);
  const [viewingGRN, setViewingGRN] = useState(null);

  // Cancel Modal state
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancellingGRN, setCancellingGRN] = useState(null);
  const [cancelReason, setCancelReason] = useState('');

  useEffect(() => {
    if (organizationId && branchId && listBranch.ready) {
      loadData();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- loadData is redefined every render: load when the branch (and the one shown) is known
  }, [organizationId, branchId, listBranch.ready, viewBranch]);

  const loadData = async () => {
    try {
      await Promise.all([
        loadPendingPOs(),
        loadStatistics(),
      ]);
    } catch (error) {
      console.error('Error loading data:', error);
      toast.error('Failed to load data');
    }
  };

  useEffect(() => {
    if (grnList.error) toast.error(grnList.error.message || 'Failed to load goods receipts');
  }, [grnList.error]);

  // After receiving, posting or cancelling a GRN: the list, the POs still
  // to receive and the statistics change
  const reloadAfterChange = () => Promise.all([grnList.reload(), loadPendingPOs(), loadStatistics()]);

  const loadPendingPOs = async () => {
    try {
      const pos = await getPendingPOsForReceiving(organizationId, branchId);
      setPendingPOs(pos);
    } catch (error) {
      console.error('Error loading pending POs:', error);
    }
  };

  const loadStatistics = async () => {
    try {
      const stats = await getGRNStatistics(viewBranch);
      setStatistics(stats);
    } catch (error) {
      console.error('Error loading statistics:', error);
    }
  };

  // Barcode scanner handler
  const handleBarcodeScanned = useCallback(async (barcode) => {
    // The server knows every product and its extra barcodes
    let product = null;
    try {
      product = await findProductByBarcode(barcode);
    } catch (error) {
      toast.error(error.message || 'Could not look the barcode up');
      return;
    }
    if (!product) {
      toast.error(`No product found for barcode: ${barcode}`);
      return;
    }

    // Find first empty row or add new row. A pack's own barcode receives that pack.
    const productFields = { product_id: product.id, ...packFieldsOf(product), pack_id: product.scanned_pack_id || '' };
    const emptyIndex = grnItems.findIndex(item => !item.product_id);
    if (emptyIndex >= 0) {
      updateGRNItemFields(emptyIndex, productFields);
    } else {
      setGRNItems([...grnItems, {
        batch_number: '',
        expiry_date: '',
        quantity: '',
        unit_cost: '',
        selling_price: '',
        ...productFields,
      }]);
    }
    setBarcodeInput('');
    toast.success(`Product found: ${product.name}`, { duration: 2000 });
  }, [grnItems]);

  // Initialize barcode scanner
  const { scannerEnabled } = useBarcodeScanner({
    onScan: handleBarcodeScanned,
    minLength: 3,
    maxDelay: 50,
    enabled: showModal && canScanBarcodes,
  });

  // Open create modal
  const openCreateModal = (mode = 'direct') => {
    setReceiveMode(mode);
    setSelectedPO(null);
    setPOItems([]);
    setFormData({
      supplierId: '',
      poId: '',
      receivedDate: new Date().toISOString().split('T')[0],
      invoiceNumber: '',
      notes: '',
    });
    setGRNItems([{
      product_id: '',
      batch_number: '',
      expiry_date: '',
      quantity: '',
      unit_cost: '',
      selling_price: '',
    }]);
    setBarcodeInput('');
    setShowModal(true);
  };

  // Handle PO selection
  const handlePOSelection = async (poId) => {
    if (!poId) {
      setSelectedPO(null);
      setPOItems([]);
      setFormData({ ...formData, poId: '', supplierId: '' });
      setGRNItems([{
        product_id: '',
        batch_number: '',
        expiry_date: '',
        quantity: '',
        unit_cost: '',
        selling_price: '',
      }]);
      return;
    }

    try {
      const po = pendingPOs.find(p => p.id === poId);
      setSelectedPO(po);

      // Load PO items for receiving
      const items = await getPOItemsForReceiving(poId);
      setPOItems(items);

      // Pre-fill form with PO data
      setFormData({
        ...formData,
        poId,
        supplierId: po.supplier_id,
      });

      // Pre-fill GRN items from PO items, in the pack they were ordered in
      setGRNItems(items.map(item => ({
        product_id: item.product_id,
        po_item_id: item.id,
        batch_number: '',
        expiry_date: '',
        quantity: item.remaining_quantity.toString(),
        unit_cost: item.unit_cost.toString(),
        selling_price: '',
        unit_of_measure: item.unit_of_measure || '',
        packs: item.pack_id ? [{ id: item.pack_id, name: item.pack_name, size: Number(item.pack_size) }] : [],
        pack_id: item.pack_id || '',
      })));
    } catch (error) {
      console.error('Error loading PO items:', error);
      toast.error('Failed to load PO items');
    }
  };

  // Add GRN item row
  const addGRNItemRow = () => {
    setGRNItems([...grnItems, {
      product_id: '',
      batch_number: '',
      expiry_date: '',
      quantity: '',
      unit_cost: '',
      selling_price: '',
    }]);
  };

  // Remove GRN item row
  const removeGRNItemRow = (index) => {
    if (grnItems.length > 1) {
      const newItems = grnItems.filter((_, i) => i !== index);
      setGRNItems(newItems);
    }
  };

  // Update GRN item row
  const updateGRNItemRow = (index, field, value) => {
    const newItems = [...grnItems];
    newItems[index][field] = value;
    setGRNItems(newItems);
  };

  // Several fields of a row at once (a new object, so React sees the change)
  const updateGRNItemFields = (index, fields) => {
    setGRNItems((rows) => rows.map((row, i) => (i === index ? { ...row, ...fields } : row)));
  };

  // Handle form submission
  const handleSubmit = async (e, postImmediately = false) => {
    // Prevent default form submission and stop propagation
    e.preventDefault();
    e.stopPropagation();

    // Prevent double submission using ref lock
    if (submissionLockRef.current || isSubmitting) {
      console.warn('Submission already in progress, ignoring duplicate submit');
      return;
    }

    // Debounce - prevent rapid successive calls (within 2 seconds)
    const now = Date.now();
    if (now - lastSubmitTimeRef.current < 2000) {
      console.warn('Submission too soon after previous submission, ignoring');
      return;
    }
    lastSubmitTimeRef.current = now;

    // Validation
    if (!formData.supplierId) {
      toast.error('Please select a supplier');
      return;
    }

    const validItems = grnItems.filter(item =>
      item.product_id &&
      item.batch_number?.trim() &&
      item.quantity && parseInt(item.quantity) > 0 &&
      item.unit_cost && parseFloat(item.unit_cost) >= 0 &&
      item.selling_price && parseFloat(item.selling_price) > 0
    );

    if (validItems.length === 0) {
      toast.error('Please add at least one valid item with batch number, quantity, and prices');
      return;
    }

    // Set both state and ref lock BEFORE any async operations
    submissionLockRef.current = true;
    setIsSubmitting(true);
    try {
      const items = validItems.map(item => ({
        product_id: item.product_id,
        po_item_id: item.po_item_id || null,
        batch_number: item.batch_number.trim(),
        expiry_date: item.expiry_date || null,
        // In the row's pack (quantity and cost per pack), or by the unit
        quantity: parseInt(item.quantity),
        pack_id: item.pack_id || null,
        unit_cost: parseFloat(item.unit_cost),
        selling_price: parseFloat(item.selling_price),
      }));

      if (postImmediately) {
        // Quick receive - create and post in one step
        await quickReceive(
          {
            organizationId,
            supplierId: formData.supplierId,
            poId: formData.poId || null,
            receivedDate: formData.receivedDate,
            invoiceNumber: formData.invoiceNumber,
            notes: formData.notes,
          },
          items,
          userId,
          branchId
        );
        toast.success('Goods received and inventory updated successfully');
      } else {
        // Create as draft
        await createGoodsReceiptDraft(
          {
            organizationId,
            supplierId: formData.supplierId,
            poId: formData.poId || null,
            receivedDate: formData.receivedDate,
            invoiceNumber: formData.invoiceNumber,
            notes: formData.notes,
          },
          items,
          userId,
          branchId
        );
        toast.success('Goods receipt draft created. Review and post to update inventory.');
      }

      setShowModal(false);
      reloadAfterChange();
    } catch (error) {
      console.error('Error creating goods receipt:', error);
      toast.error(error.message || 'Failed to create goods receipt');
    } finally {
      // Clear both state and ref lock
      submissionLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  // View GRN details
  const viewGRN = async (grnId) => {
    try {
      const grn = await getGoodsReceipt(grnId);
      setViewingGRN(grn);
      setShowViewModal(true);
    } catch (error) {
      console.error('Error loading GRN details:', error);
      toast.error('Failed to load goods receipt details');
    }
  };

  // Post GRN
  const handlePost = async (grnId) => {
    try {
      await postGoodsReceipt(grnId, userId, branchId);
      toast.success('Goods receipt posted - Inventory updated successfully');
      reloadAfterChange();
      if (viewingGRN?.id === grnId) {
        viewGRN(grnId);
      }
    } catch (error) {
      console.error('Error posting GRN:', error);
      toast.error(error.message || 'Failed to post goods receipt');
    }
  };

  // Open cancel modal
  const openCancelModal = (grn) => {
    setCancellingGRN(grn);
    setCancelReason('');
    setShowCancelModal(true);
  };

  // Handle cancel GRN
  const handleCancel = async () => {
    if (!cancellingGRN) return;

    try {
      await cancelGoodsReceiptDraft(cancellingGRN.id, cancelReason, userId, branchId);
      toast.success('Goods receipt cancelled');
      setShowCancelModal(false);
      setCancellingGRN(null);
      reloadAfterChange();
      if (viewingGRN?.id === cancellingGRN.id) {
        setShowViewModal(false);
      }
    } catch (error) {
      console.error('Error cancelling GRN:', error);
      toast.error(error.message || 'Failed to cancel goods receipt');
    }
  };

  // The receipt's cost, as the server works it out (unit costs to the pesewa)
  const calculateTotal = () => addAmounts(grnItems.map((item) => lineTotal(item.unit_cost || 0, parseInt(item.quantity) || 0)));

  // Table columns
  const columns = [
    {
      header: 'GRN Number',
      render: (row) => (
        <button
          onClick={() => viewGRN(row.id)}
          className="text-blue-600 hover:text-blue-800 font-medium"
        >
          {row.grn_number}
        </button>
      ),
    },
    { header: 'Supplier', accessor: 'supplier_name' },
    {
      header: 'PO Reference',
      render: (row) => row.po_number ? (
        <span className="text-sm">{row.po_number}</span>
      ) : (
        <span className="text-slate-400">Direct</span>
      ),
    },
    {
      header: 'Items',
      render: (row) => `${row.items_count} items (${row.total_quantity} units)`,
    },
    {
      header: 'Total Value',
      render: (row) => formatCurrency(row.total_received_cost || 0),
    },
    {
      header: 'Received Date',
      render: (row) => new Date(row.received_date).toLocaleDateString(),
    },
    {
      header: 'Status',
      render: (row) => (
        <Badge variant={GRN_STATUS_COLORS[row.status]} size="sm">
          {GRN_STATUS_LABELS[row.status]}
        </Badge>
      ),
    },
    {
      header: 'Actions',
      render: (row) => (
        <div className="flex gap-1">
          <Button
            size="sm"
            variant="ghost"
            icon={Eye}
            onClick={() => viewGRN(row.id)}
            title="View"
          />
          {!otherBranch && row.status === GRN_STATUS.DRAFT && (
            <>
              <Button
                size="sm"
                variant="ghost"
                icon={CheckCircle}
                onClick={() => handlePost(row.id)}
                title="Post to Inventory"
                className="text-green-600"
              />
              <Button
                size="sm"
                variant="ghost"
                icon={XCircle}
                onClick={() => openCancelModal(row)}
                title="Cancel"
                className="text-red-600"
              />
            </>
          )}
        </div>
      ),
    },
  ];

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Goods Receiving</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">
            Receive goods and update inventory from supplier deliveries
          </p>
        </div>
        <ListBranchPicker {...listBranch} />
      </div>
      {otherBranch && (
        <div className="mb-6">
          <OtherBranchNotice branch={otherBranch} what="goods receipts" />
        </div>
      )}

      {/* Statistics Cards */}
      {statistics && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
          <Card className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-blue-100 dark:bg-blue-900 rounded-lg">
                <Package className="w-5 h-5 text-blue-600 dark:text-blue-400" />
              </div>
              <div>
                <p className="text-sm text-slate-500">Total Receipts</p>
                <p className="text-xl font-bold">{statistics.totalReceipts}</p>
              </div>
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-yellow-100 dark:bg-yellow-900 rounded-lg">
                <AlertTriangle className="w-5 h-5 text-yellow-600 dark:text-yellow-400" />
              </div>
              <div>
                <p className="text-sm text-slate-500">Draft</p>
                <p className="text-xl font-bold">{statistics.draftReceipts}</p>
              </div>
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-green-100 dark:bg-green-900 rounded-lg">
                <CheckCircle className="w-5 h-5 text-green-600 dark:text-green-400" />
              </div>
              <div>
                <p className="text-sm text-slate-500">Posted</p>
                <p className="text-xl font-bold">{statistics.postedReceipts}</p>
              </div>
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-purple-100 dark:bg-purple-900 rounded-lg">
                <Truck className="w-5 h-5 text-purple-600 dark:text-purple-400" />
              </div>
              <div>
                <p className="text-sm text-slate-500">Total Value</p>
                <p className="text-xl font-bold">{formatCurrency(statistics.totalValue || 0)}</p>
              </div>
            </div>
          </Card>
        </div>
      )}

      {/* Pending POs Alert */}
      {!otherBranch && pendingPOs.length > 0 && (
        <Alert
          type="info"
          title={`${pendingPOs.length} Purchase Order${pendingPOs.length > 1 ? 's' : ''} Pending Delivery`}
          message="You have purchase orders awaiting goods receipt. Click 'Receive from PO' to process them."
        />
      )}

      {/* Main Table Card */}
      <Card className="mt-6">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-6">
          <div className="flex gap-3 flex-1">
            <div className="flex-1 max-w-md">
              <Input
                placeholder="Search by GRN number, supplier, or invoice..."
                icon={Search}
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
            <Select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              options={[
                { value: 'all', label: 'All Status' },
                { value: GRN_STATUS.DRAFT, label: 'Draft' },
                { value: GRN_STATUS.POSTED, label: 'Posted' },
                { value: GRN_STATUS.CANCELLED, label: 'Cancelled' },
              ]}
            />
          </div>
          {!otherBranch && (
            <div className="flex gap-2">
              {pendingPOs.length > 0 && (
                <Button
                  variant="secondary"
                  icon={ClipboardList}
                  onClick={() => openCreateModal('from_po')}
                >
                  Receive from PO
                </Button>
              )}
              <Button variant="primary" icon={Plus} onClick={() => openCreateModal('direct')}>
                Direct Receive
              </Button>
            </div>
          )}
        </div>

        <Table columns={columns} data={filteredReceipts} loading={loading} />
        <Pager {...grnList.pagerProps} />
      </Card>

      {/* Create GRN Modal */}
      <Modal
        isOpen={showModal}
        onClose={() => {
          submissionLockRef.current = false;
          setShowModal(false);
        }}
        title={receiveMode === 'from_po' ? 'Receive from Purchase Order' : 'Direct Goods Receiving'}
        size="xl"
      >
        <form onSubmit={(e) => handleSubmit(e, false)} className="space-y-5">
          {/* Mode Selection Tabs */}
          <div className="flex gap-2 mb-4">
            <button
              type="button"
              onClick={() => {
                setReceiveMode('direct');
                setSelectedPO(null);
                setFormData({ ...formData, poId: '', supplierId: '' });
              }}
              className={`px-4 py-2 rounded-lg font-medium transition-colors ${
                receiveMode === 'direct'
                  ? 'bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800'
              }`}
            >
              Direct Receiving
            </button>
            <button
              type="button"
              onClick={() => {
                setReceiveMode('from_po');
                setSelectedPO(null);
                setPOItems([]);
                setFormData({
                  ...formData,
                  poId: '',
                  supplierId: '',
                });
                setGRNItems([{
                  product_id: '',
                  batch_number: '',
                  expiry_date: '',
                  quantity: '',
                  unit_cost: '',
                  selling_price: '',
                }]);
              }}
              className={`px-4 py-2 rounded-lg font-medium transition-colors ${
                receiveMode === 'from_po'
                  ? 'bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800'
              } ${pendingPOs.length === 0 ? 'opacity-50 cursor-not-allowed' : ''}`}
              disabled={pendingPOs.length === 0}
            >
              From Purchase Order {pendingPOs.length === 0 && '(No POs)'}
            </button>
          </div>

          {/* PO Selection (if from_po mode) */}
          {receiveMode === 'from_po' && (
            <Select
              label="Select Purchase Order"
              value={formData.poId}
              onChange={(e) => handlePOSelection(e.target.value)}
              options={[
                { value: '', label: 'Select a purchase order' },
                ...pendingPOs.map(po => ({
                  value: po.id,
                  label: `${po.po_number} - ${po.supplier_name} (${po.pending_items} items pending)`,
                })),
              ]}
            />
          )}

          {/* Barcode Scanner (for direct mode, with the plan's Barcode Scanning) */}
          {receiveMode === 'direct' && canScanBarcodes && (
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
                      if (barcodeInput.trim()) {
                        handleBarcodeScanned(barcodeInput.trim());
                      }
                    }
                  }}
                  icon={Scan}
                />
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    if (barcodeInput.trim()) {
                      handleBarcodeScanned(barcodeInput.trim());
                    }
                  }}
                >
                  Search
                </Button>
              </div>
              <p className="text-xs text-slate-500 mt-1">
                {scannerEnabled ? '✓ Scanner active' : 'Scanner ready'}
              </p>
            </div>
          )}

          {/* Supplier & Date (for direct mode or after PO selection) */}
          <div className="grid grid-cols-2 gap-4">
            <SearchSelect
              label="Supplier"
              path="/suppliers"
              params={ACTIVE_BY_NAME}
              placeholder="Search suppliers..."
              value={formData.supplierId}
              onChange={(e) => setFormData({ ...formData, supplierId: e.target.value })}
              required
              disabled={Boolean(receiveMode === 'from_po' && selectedPO)}
            />
            <Input
              label="Received Date"
              type="date"
              value={formData.receivedDate}
              onChange={(e) => setFormData({ ...formData, receivedDate: e.target.value })}
              required
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Invoice Number"
              value={formData.invoiceNumber}
              onChange={(e) => setFormData({ ...formData, invoiceNumber: e.target.value })}
              placeholder="Supplier invoice number"
            />
          </div>

          {/* GRN Items */}
          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
              Received Items
            </label>
            <div className="space-y-3 max-h-80 overflow-y-auto">
              {grnItems.map((item, index) => {
                return (
                  <div key={index} className="grid grid-cols-12 gap-2 items-start p-3 bg-slate-50 dark:bg-slate-800 rounded-lg">
                    <div className="col-span-3">
                      <label className="text-xs text-slate-500">Product</label>
                      <SearchSelect
                        path="/products"
                        params={ACTIVE_BY_NAME}
                        placeholder="Search..."
                        value={item.product_id}
                        onChange={(e) => updateGRNItemFields(index, { ...packFieldsOf(e.target.item), product_id: e.target.value, pack_id: '' })}
                        disabled={Boolean(receiveMode === 'from_po' && item.po_item_id)}
                        clearable={false}
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="text-xs text-slate-500">Batch No. *</label>
                      <Input
                        placeholder="Batch"
                        value={item.batch_number}
                        onChange={(e) => updateGRNItemRow(index, 'batch_number', e.target.value)}
                        required
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="text-xs text-slate-500">Expiry</label>
                      <Input
                        type="date"
                        value={item.expiry_date}
                        onChange={(e) => updateGRNItemRow(index, 'expiry_date', e.target.value)}
                      />
                    </div>
                    <div className="col-span-1">
                      <label className="text-xs text-slate-500">Qty *</label>
                      <Input
                        type="number"
                        min="1"
                        value={item.quantity}
                        onChange={(e) => updateGRNItemRow(index, 'quantity', e.target.value)}
                        required
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="text-xs text-slate-500">Cost *</label>
                      <Input
                        type="number"
                        min="0"
                        step="0.01"
                        value={item.unit_cost}
                        onChange={(e) => updateGRNItemRow(index, 'unit_cost', e.target.value)}
                        required
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="text-xs text-slate-500">Sell Price *</label>
                      <Input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={item.selling_price}
                        onChange={(e) => updateGRNItemRow(index, 'selling_price', e.target.value)}
                        required
                      />
                    </div>
                    {/* Received in packs or by the unit (pack sizes, 1.5.0) */}
                    {item.packs?.length > 0 && (
                      <PackUnitPicker
                        product={item}
                        packId={item.pack_id}
                        quantity={item.quantity}
                        onChange={(packId) => updateGRNItemFields(index, { pack_id: packId })}
                      />
                    )}
                    {(receiveMode === 'direct' || !item.po_item_id) && (
                      <div className="col-span-12 md:col-span-1 flex items-end justify-end">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          icon={Trash2}
                          onClick={() => removeGRNItemRow(index)}
                          disabled={grnItems.length === 1}
                          className="text-red-600"
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {receiveMode === 'direct' && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                icon={Plus}
                onClick={addGRNItemRow}
                className="mt-2"
              >
                Add Item
              </Button>
            )}
          </div>

          {/* Total */}
          <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4">
            <div className="flex justify-between items-center">
              <span className="font-medium">Total Cost:</span>
              <span className="text-xl font-bold">{formatCurrency(calculateTotal())}</span>
            </div>
          </div>

          {/* Notes */}
          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
              Notes (Optional)
            </label>
            <textarea
              value={formData.notes}
              onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
              placeholder="Add any notes about this delivery..."
              rows={2}
              className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-slate-800 dark:border-slate-600"
            />
          </div>

          <div className="flex justify-end gap-3 pt-4 border-t">
            <Button type="button" variant="ghost" onClick={() => {
              submissionLockRef.current = false;
              setShowModal(false);
            }}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="secondary"
              disabled={isSubmitting || submissionLockRef.current}
              onClick={(e) => {
                // Additional protection - disable button on first click
                if (isSubmitting || submissionLockRef.current) {
                  e.preventDefault();
                  e.stopPropagation();
                }
              }}
            >
              {isSubmitting ? 'Saving...' : 'Save as Draft'}
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={isSubmitting}
              onClick={(e) => handleSubmit(e, true)}
            >
              {isSubmitting ? 'Processing...' : 'Receive & Post'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* View GRN Modal */}
      <Modal
        isOpen={showViewModal}
        onClose={() => setShowViewModal(false)}
        title={viewingGRN ? `Goods Receipt: ${viewingGRN.grn_number}` : 'Goods Receipt Details'}
        size="xl"
      >
        {viewingGRN && (
          <div className="space-y-6">
            {/* Status Badge */}
            <div className="flex items-center justify-between">
              <Badge variant={GRN_STATUS_COLORS[viewingGRN.status]} size="lg">
                {GRN_STATUS_LABELS[viewingGRN.status]}
              </Badge>
              {!otherBranch && viewingGRN.status === GRN_STATUS.DRAFT && (
                <Button
                  size="sm"
                  variant="primary"
                  icon={CheckCircle}
                  onClick={() => handlePost(viewingGRN.id)}
                >
                  Post to Inventory
                </Button>
              )}
            </div>

            {/* Posted Warning */}
            {viewingGRN.status === GRN_STATUS.POSTED && (
              <Alert
                type="success"
                title="Posted to Inventory"
                message="This goods receipt has been posted. Inventory has been updated."
              />
            )}

            {/* GRN Info */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div>
                <p className="text-sm text-slate-500">Supplier</p>
                <p className="font-medium">{viewingGRN.supplier_name}</p>
              </div>
              <div>
                <p className="text-sm text-slate-500">PO Reference</p>
                <p className="font-medium">{viewingGRN.po_number || 'Direct'}</p>
              </div>
              <div>
                <p className="text-sm text-slate-500">Invoice Number</p>
                <p className="font-medium">{viewingGRN.invoice_number || '-'}</p>
              </div>
              <div>
                <p className="text-sm text-slate-500">Received Date</p>
                <p className="font-medium">
                  {new Date(viewingGRN.received_date).toLocaleDateString()}
                </p>
              </div>
            </div>

            {/* Items Table */}
            <div>
              <h4 className="font-medium mb-3">Received Items</h4>
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 dark:bg-slate-800">
                    <tr>
                      <th className="text-left px-4 py-2">Product</th>
                      <th className="text-left px-4 py-2">Batch</th>
                      <th className="text-left px-4 py-2">Expiry</th>
                      <th className="text-right px-4 py-2">Qty</th>
                      <th className="text-right px-4 py-2">Cost</th>
                      <th className="text-right px-4 py-2">Sell Price</th>
                      <th className="text-right px-4 py-2">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {viewingGRN.items.map((item) => (
                      <tr key={item.id}>
                        <td className="px-4 py-2">
                          <p className="font-medium">{item.product_name}</p>
                          {item.product_generic && (
                            <p className="text-xs text-slate-500">{item.product_generic}</p>
                          )}
                        </td>
                        <td className="px-4 py-2">{item.batch_number}</td>
                        <td className="px-4 py-2">
                          {item.expiry_date
                            ? new Date(item.expiry_date).toLocaleDateString()
                            : '-'}
                        </td>
                        <td className="text-right px-4 py-2">
                          {item.received_quantity}
                          {item.pack_name && (
                            <span className="block text-xs text-slate-500">
                              {item.pack_name} of {item.pack_size} = {Number(item.received_quantity) * Number(item.pack_size)} {item.unit_of_measure || 'units'}
                            </span>
                          )}
                        </td>
                        <td className="text-right px-4 py-2">
                          {formatCurrency(item.unit_cost)}
                        </td>
                        <td className="text-right px-4 py-2">
                          {formatCurrency(item.selling_price)}
                        </td>
                        <td className="text-right px-4 py-2 font-medium">
                          {formatCurrency(item.line_total)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-slate-50 dark:bg-slate-800 font-medium">
                    <tr>
                      <td colSpan="6" className="text-right px-4 py-2">
                        Total Cost:
                      </td>
                      <td className="text-right px-4 py-2">
                        {formatCurrency(viewingGRN.total_received_cost)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>

            {/* Notes */}
            {viewingGRN.notes && (
              <div>
                <h4 className="font-medium mb-2">Notes</h4>
                <p className="text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-800 rounded-lg p-3">
                  {viewingGRN.notes}
                </p>
              </div>
            )}

            {/* Audit Info */}
            <div className="text-sm text-slate-500 space-y-1">
              <p>Received by {viewingGRN.received_by_name} on {new Date(viewingGRN.created_at).toLocaleDateString()}</p>
              {viewingGRN.posted_by_name && (
                <p>Posted by {viewingGRN.posted_by_name} on {new Date(viewingGRN.posted_at).toLocaleDateString()}</p>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Cancel GRN Modal */}
      <Modal
        isOpen={showCancelModal}
        onClose={() => setShowCancelModal(false)}
        title="Cancel Goods Receipt"
        size="md"
      >
        {cancellingGRN && (
          <div className="space-y-4">
            <Alert
              type="warning"
              title="Are you sure?"
              message={`You are about to cancel goods receipt ${cancellingGRN.grn_number}. This will not affect inventory as it was not posted yet.`}
            />

            <div>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                Cancellation Reason (Optional)
              </label>
              <textarea
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="Enter reason for cancellation..."
                rows={3}
                className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-slate-800 dark:border-slate-600"
              />
            </div>

            <div className="flex justify-end gap-3 pt-4">
              <Button variant="ghost" onClick={() => setShowCancelModal(false)}>
                Keep Receipt
              </Button>
              <Button variant="danger" onClick={handleCancel}>
                Cancel Receipt
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
