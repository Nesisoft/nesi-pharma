import React, { useState, useEffect } from 'react';
import { Card, Button, Input, Select, Modal, Table, Badge, Alert } from '@/components/common';
import {
  Plus,
  Search,
  FileSpreadsheet,
  CheckCircle,
  XCircle,
  Eye,
  DollarSign,
  Calendar,
  AlertTriangle,
  FileText,
  CreditCard,
  Wallet,
  TrendingDown,
} from 'lucide-react';
import db from '@/services/database/db';
import { useAuth } from '@/hooks/useAuth';
import {
  createSupplierInvoice,
  createInvoiceFromGRN,
  postSupplierInvoice,
  recordPayment,
  getSupplierInvoices,
  getSupplierInvoice,
  cancelSupplierInvoice,
  voidSupplierInvoice,
  getInvoicingStatistics,
  INVOICE_STATUS,
  INVOICE_STATUS_LABELS,
  INVOICE_STATUS_COLORS,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
} from '@/services/supplierInvoicing';
import { GRN_STATUS } from '@/services/goodsReceiving';
import toast from 'react-hot-toast';

export const SupplierInvoices = () => {
  const { userId, branchId, organizationId } = useAuth();
  const [invoices, setInvoices] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [products, setProducts] = useState([]);
  const [postedGRNs, setPostedGRNs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [overdueFilter, setOverdueFilter] = useState(false);
  const [statistics, setStatistics] = useState(null);

  // Create Modal state
  const [showModal, setShowModal] = useState(false);
  const [createMode, setCreateMode] = useState('from_grn'); // 'from_grn' or 'manual'
  const [selectedGRN, setSelectedGRN] = useState(null);
  const [formData, setFormData] = useState({
    supplierId: '',
    grnId: '',
    supplierInvoiceNumber: '',
    invoiceDate: new Date().toISOString().split('T')[0],
    dueDate: '',
    taxAmount: '',
    discountAmount: '',
    notes: '',
  });
  const [invoiceItems, setInvoiceItems] = useState([{
    product_id: '',
    description: '',
    quantity: '',
    unit_cost: '',
  }]);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // View Modal state
  const [showViewModal, setShowViewModal] = useState(false);
  const [viewingInvoice, setViewingInvoice] = useState(null);

  // Payment Modal state
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [paymentData, setPaymentData] = useState({
    amount: '',
    paymentMethod: PAYMENT_METHODS.BANK_TRANSFER,
    paymentDate: new Date().toISOString().split('T')[0],
    referenceNumber: '',
    notes: '',
  });
  const [isProcessingPayment, setIsProcessingPayment] = useState(false);

  // Cancel/Void Modal state
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancellingInvoice, setCancellingInvoice] = useState(null);
  const [cancelReason, setCancelReason] = useState('');

  useEffect(() => {
    if (organizationId && branchId) {
      loadData();
    }
  }, [organizationId, branchId]);

  const loadData = async () => {
    setLoading(true);
    try {
      await Promise.all([
        loadInvoices(),
        loadSuppliers(),
        loadProducts(),
        loadPostedGRNs(),
        loadStatistics(),
      ]);
    } catch (error) {
      console.error('Error loading data:', error);
      toast.error('Failed to load data');
    } finally {
      setLoading(false);
    }
  };

  const loadInvoices = async () => {
    try {
      const invs = await getSupplierInvoices(organizationId, { branchId });
      setInvoices(invs);
    } catch (error) {
      console.error('Error loading invoices:', error);
      throw error;
    }
  };

  const loadSuppliers = async () => {
    try {
      const sups = await db.suppliers
        .where('organization_id')
        .equals(organizationId)
        .filter(s => s.is_active !== 0)
        .toArray();
      setSuppliers(sups);
    } catch (error) {
      console.error('Error loading suppliers:', error);
    }
  };

  const loadProducts = async () => {
    try {
      const prods = await db.products
        .where('organization_id')
        .equals(organizationId)
        .filter(p => !p.deleted_at)
        .toArray();
      setProducts(prods);
    } catch (error) {
      console.error('Error loading products:', error);
    }
  };

  const loadPostedGRNs = async () => {
    try {
      // Get posted GRNs that don't have an invoice yet
      const grns = await db.goods_receipts
        .where('organization_id')
        .equals(organizationId)
        .filter(grn => grn.status === GRN_STATUS.POSTED)
        .toArray();

      // Check which GRNs already have invoices
      const grnsWithInvoiceStatus = await Promise.all(
        grns.map(async (grn) => {
          const existingInvoice = await db.supplier_invoices
            .where('grn_id')
            .equals(grn.id)
            .filter(inv => ![INVOICE_STATUS.CANCELLED, INVOICE_STATUS.VOIDED].includes(inv.status))
            .first();

          const supplier = await db.suppliers.get(grn.supplier_id);

          return {
            ...grn,
            supplier_name: supplier?.name || 'Unknown',
            has_invoice: !!existingInvoice,
          };
        })
      );

      // Only show GRNs without invoices
      setPostedGRNs(grnsWithInvoiceStatus.filter(grn => !grn.has_invoice));
    } catch (error) {
      console.error('Error loading posted GRNs:', error);
    }
  };

  const loadStatistics = async () => {
    try {
      const stats = await getInvoicingStatistics(organizationId, branchId);
      setStatistics(stats);
    } catch (error) {
      console.error('Error loading statistics:', error);
    }
  };

  // Filter invoices
  const getFilteredInvoices = () => {
    let filtered = invoices;

    if (searchTerm) {
      const search = searchTerm.toLowerCase();
      filtered = filtered.filter(inv =>
        inv.invoice_number?.toLowerCase().includes(search) ||
        inv.supplier_invoice_number?.toLowerCase().includes(search) ||
        inv.supplier_name?.toLowerCase().includes(search)
      );
    }

    if (statusFilter !== 'all') {
      filtered = filtered.filter(inv => inv.status === statusFilter);
    }

    if (overdueFilter) {
      filtered = filtered.filter(inv => inv.is_overdue);
    }

    return filtered;
  };

  // Open create modal
  const openCreateModal = (mode = 'from_grn') => {
    setCreateMode(mode);
    setSelectedGRN(null);
    setFormData({
      supplierId: '',
      grnId: '',
      supplierInvoiceNumber: '',
      invoiceDate: new Date().toISOString().split('T')[0],
      dueDate: '',
      taxAmount: '',
      discountAmount: '',
      notes: '',
    });
    setInvoiceItems([{
      product_id: '',
      description: '',
      quantity: '',
      unit_cost: '',
    }]);
    setShowModal(true);
  };

  // Handle GRN selection
  const handleGRNSelection = async (grnId) => {
    if (!grnId) {
      setSelectedGRN(null);
      setFormData({ ...formData, grnId: '', supplierId: '' });
      return;
    }

    try {
      const grn = postedGRNs.find(g => g.id === grnId);
      setSelectedGRN(grn);

      // Get GRN items
      const grnItems = await db.goods_receipt_items
        .where('grn_id')
        .equals(grnId)
        .toArray();

      // Convert to invoice items
      const items = await Promise.all(
        grnItems.map(async (item) => {
          const product = await db.products.get(item.product_id);
          return {
            product_id: item.product_id,
            grn_item_id: item.id,
            description: product?.name || 'Unknown Product',
            quantity: item.received_quantity.toString(),
            unit_cost: item.unit_cost.toString(),
          };
        })
      );

      setInvoiceItems(items);
      setFormData({
        ...formData,
        grnId,
        supplierId: grn.supplier_id,
        supplierInvoiceNumber: grn.invoice_number || '',
      });
    } catch (error) {
      console.error('Error loading GRN details:', error);
      toast.error('Failed to load GRN details');
    }
  };

  // Add invoice item row (manual mode)
  const addInvoiceItemRow = () => {
    setInvoiceItems([...invoiceItems, {
      product_id: '',
      description: '',
      quantity: '',
      unit_cost: '',
    }]);
  };

  // Remove invoice item row
  const removeInvoiceItemRow = (index) => {
    if (invoiceItems.length > 1) {
      setInvoiceItems(invoiceItems.filter((_, i) => i !== index));
    }
  };

  // Update invoice item row
  const updateInvoiceItemRow = (index, field, value) => {
    const newItems = [...invoiceItems];
    newItems[index][field] = value;
    setInvoiceItems(newItems);
  };

  // Calculate totals
  const calculateSubtotal = () => {
    return invoiceItems.reduce((sum, item) => {
      const qty = parseFloat(item.quantity) || 0;
      const cost = parseFloat(item.unit_cost) || 0;
      return sum + (qty * cost);
    }, 0);
  };

  const calculateTotal = () => {
    const subtotal = calculateSubtotal();
    const tax = parseFloat(formData.taxAmount) || 0;
    const discount = parseFloat(formData.discountAmount) || 0;
    return subtotal + tax - discount;
  };

  // Handle form submission
  const handleSubmit = async (e, postImmediately = false) => {
    e.preventDefault();

    // Validation
    if (!formData.supplierId) {
      toast.error('Please select a supplier');
      return;
    }

    const validItems = invoiceItems.filter(item =>
      item.product_id &&
      item.quantity && parseFloat(item.quantity) > 0 &&
      item.unit_cost && parseFloat(item.unit_cost) >= 0
    );

    if (validItems.length === 0) {
      toast.error('Please add at least one valid item');
      return;
    }

    setIsSubmitting(true);
    try {
      const items = validItems.map(item => ({
        product_id: item.product_id,
        grn_item_id: item.grn_item_id || null,
        description: item.description?.trim() || null,
        quantity: parseFloat(item.quantity),
        unit_cost: parseFloat(item.unit_cost),
      }));

      let result;
      if (createMode === 'from_grn' && formData.grnId) {
        result = await createInvoiceFromGRN(
          formData.grnId,
          {
            supplierInvoiceNumber: formData.supplierInvoiceNumber,
            invoiceDate: formData.invoiceDate,
            dueDate: formData.dueDate,
            notes: formData.notes,
            taxAmount: parseFloat(formData.taxAmount) || 0,
            discountAmount: parseFloat(formData.discountAmount) || 0,
          },
          userId,
          branchId
        );
      } else {
        result = await createSupplierInvoice(
          {
            organizationId,
            supplierId: formData.supplierId,
            grnId: formData.grnId || null,
            supplierInvoiceNumber: formData.supplierInvoiceNumber,
            invoiceDate: formData.invoiceDate,
            dueDate: formData.dueDate,
            notes: formData.notes,
            taxAmount: parseFloat(formData.taxAmount) || 0,
            discountAmount: parseFloat(formData.discountAmount) || 0,
          },
          items,
          userId,
          branchId
        );
      }

      if (postImmediately) {
        await postSupplierInvoice(result.id, userId, branchId);
        toast.success('Invoice created and posted to accounts payable');
      } else {
        toast.success('Invoice draft created successfully');
      }

      setShowModal(false);
      loadData();
    } catch (error) {
      console.error('Error creating invoice:', error);
      toast.error(error.message || 'Failed to create invoice');
    } finally {
      setIsSubmitting(false);
    }
  };

  // View invoice details
  const viewInvoice = async (invoiceId) => {
    try {
      const invoice = await getSupplierInvoice(invoiceId);
      setViewingInvoice(invoice);
      setShowViewModal(true);
    } catch (error) {
      console.error('Error loading invoice details:', error);
      toast.error('Failed to load invoice details');
    }
  };

  // Post invoice
  const handlePost = async (invoiceId) => {
    try {
      await postSupplierInvoice(invoiceId, userId, branchId);
      toast.success('Invoice posted to accounts payable');
      loadData();
      if (viewingInvoice?.id === invoiceId) {
        viewInvoice(invoiceId);
      }
    } catch (error) {
      console.error('Error posting invoice:', error);
      toast.error(error.message || 'Failed to post invoice');
    }
  };

  // Open payment modal
  const openPaymentModal = () => {
    setPaymentData({
      amount: viewingInvoice?.balance_due?.toString() || '',
      paymentMethod: PAYMENT_METHODS.BANK_TRANSFER,
      paymentDate: new Date().toISOString().split('T')[0],
      referenceNumber: '',
      notes: '',
    });
    setShowPaymentModal(true);
  };

  // Handle payment submission
  const handlePayment = async (e) => {
    e.preventDefault();

    if (!paymentData.amount || parseFloat(paymentData.amount) <= 0) {
      toast.error('Please enter a valid payment amount');
      return;
    }

    setIsProcessingPayment(true);
    try {
      await recordPayment(
        {
          organizationId,
          invoiceId: viewingInvoice.id,
          amount: parseFloat(paymentData.amount),
          paymentMethod: paymentData.paymentMethod,
          paymentDate: paymentData.paymentDate,
          referenceNumber: paymentData.referenceNumber,
          notes: paymentData.notes,
        },
        userId,
        branchId
      );

      toast.success('Payment recorded successfully');
      setShowPaymentModal(false);
      loadData();
      viewInvoice(viewingInvoice.id);
    } catch (error) {
      console.error('Error recording payment:', error);
      toast.error(error.message || 'Failed to record payment');
    } finally {
      setIsProcessingPayment(false);
    }
  };

  // Open cancel/void modal
  const openCancelModal = (invoice) => {
    setCancellingInvoice(invoice);
    setCancelReason('');
    setShowCancelModal(true);
  };

  // Handle cancel/void
  const handleCancelOrVoid = async () => {
    if (!cancellingInvoice) return;

    try {
      if (cancellingInvoice.status === INVOICE_STATUS.DRAFT) {
        await cancelSupplierInvoice(cancellingInvoice.id, cancelReason, userId, branchId);
        toast.success('Invoice cancelled');
      } else if (cancellingInvoice.status === INVOICE_STATUS.POSTED) {
        await voidSupplierInvoice(cancellingInvoice.id, cancelReason, userId, branchId);
        toast.success('Invoice voided');
      }

      setShowCancelModal(false);
      setCancellingInvoice(null);
      loadData();
      if (viewingInvoice?.id === cancellingInvoice.id) {
        setShowViewModal(false);
      }
    } catch (error) {
      console.error('Error cancelling/voiding invoice:', error);
      toast.error(error.message || 'Failed to process request');
    }
  };

  // Get status badge variant
  const getStatusVariant = (status) => {
    const variants = {
      [INVOICE_STATUS.DRAFT]: 'slate',
      [INVOICE_STATUS.POSTED]: 'blue',
      [INVOICE_STATUS.PARTIAL]: 'amber',
      [INVOICE_STATUS.PAID]: 'green',
      [INVOICE_STATUS.CANCELLED]: 'red',
      [INVOICE_STATUS.VOIDED]: 'red',
    };
    return variants[status] || 'slate';
  };

  // Table columns
  const columns = [
    {
      header: 'Invoice #',
      render: (row) => (
        <button
          onClick={() => viewInvoice(row.id)}
          className="text-blue-600 hover:text-blue-800 font-medium"
        >
          {row.invoice_number}
        </button>
      ),
    },
    {
      header: 'Supplier Invoice',
      render: (row) => row.supplier_invoice_number || '-',
    },
    { header: 'Supplier', accessor: 'supplier_name' },
    {
      header: 'GRN Ref',
      render: (row) => row.grn_number || '-',
    },
    {
      header: 'Invoice Date',
      render: (row) => new Date(row.invoice_date).toLocaleDateString(),
    },
    {
      header: 'Due Date',
      render: (row) => (
        <span className={row.is_overdue ? 'text-red-600 font-medium' : ''}>
          {row.due_date ? new Date(row.due_date).toLocaleDateString() : '-'}
        </span>
      ),
    },
    {
      header: 'Total',
      render: (row) => `GHS ${(row.total_amount || 0).toFixed(2)}`,
    },
    {
      header: 'Balance',
      render: (row) => (
        <span className={row.balance_due > 0 ? 'text-amber-600 font-medium' : 'text-green-600'}>
          GHS {(row.balance_due || 0).toFixed(2)}
        </span>
      ),
    },
    {
      header: 'Status',
      render: (row) => (
        <div className="flex items-center gap-2">
          <Badge variant={getStatusVariant(row.status)} size="sm">
            {INVOICE_STATUS_LABELS[row.status]}
          </Badge>
          {row.is_overdue && (
            <Badge variant="red" size="sm">Overdue</Badge>
          )}
        </div>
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
            onClick={() => viewInvoice(row.id)}
            title="View"
          />
          {row.status === INVOICE_STATUS.DRAFT && (
            <>
              <Button
                size="sm"
                variant="ghost"
                icon={CheckCircle}
                onClick={() => handlePost(row.id)}
                title="Post"
                className="text-blue-600"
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

  const filteredInvoices = getFilteredInvoices();

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Supplier Invoices</h1>
        <p className="text-slate-600 dark:text-slate-300 mt-1">
          Manage supplier invoices and accounts payable
        </p>
      </div>

      {/* Statistics Cards */}
      {statistics && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4 mb-6">
          <Card className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-blue-100 dark:bg-blue-900 rounded-lg">
                <FileSpreadsheet className="w-5 h-5 text-blue-600 dark:text-blue-400" />
              </div>
              <div>
                <p className="text-sm text-slate-500">Total Invoiced</p>
                <p className="text-xl font-bold">GHS {(statistics.totalInvoiced || 0).toFixed(2)}</p>
              </div>
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-green-100 dark:bg-green-900 rounded-lg">
                <CheckCircle className="w-5 h-5 text-green-600 dark:text-green-400" />
              </div>
              <div>
                <p className="text-sm text-slate-500">Total Paid</p>
                <p className="text-xl font-bold">GHS {(statistics.totalPaid || 0).toFixed(2)}</p>
              </div>
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-amber-100 dark:bg-amber-900 rounded-lg">
                <Wallet className="w-5 h-5 text-amber-600 dark:text-amber-400" />
              </div>
              <div>
                <p className="text-sm text-slate-500">Outstanding</p>
                <p className="text-xl font-bold">GHS {(statistics.totalOutstanding || 0).toFixed(2)}</p>
              </div>
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-red-100 dark:bg-red-900 rounded-lg">
                <AlertTriangle className="w-5 h-5 text-red-600 dark:text-red-400" />
              </div>
              <div>
                <p className="text-sm text-slate-500">Overdue</p>
                <p className="text-xl font-bold text-red-600">
                  GHS {(statistics.overdueAmount || 0).toFixed(2)}
                </p>
              </div>
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-purple-100 dark:bg-purple-900 rounded-lg">
                <TrendingDown className="w-5 h-5 text-purple-600 dark:text-purple-400" />
              </div>
              <div>
                <p className="text-sm text-slate-500">Overdue Count</p>
                <p className="text-xl font-bold">{statistics.overdueCount || 0}</p>
              </div>
            </div>
          </Card>
        </div>
      )}

      {/* Pending GRNs Alert */}
      {postedGRNs.length > 0 && (
        <Alert
          type="info"
          title={`${postedGRNs.length} GRN${postedGRNs.length > 1 ? 's' : ''} Pending Invoicing`}
          message="You have posted goods receipts without invoices. Click 'Create from GRN' to create invoices."
        />
      )}

      {/* Main Table Card */}
      <Card className="mt-6">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-6">
          <div className="flex gap-3 flex-1">
            <div className="flex-1 max-w-md">
              <Input
                placeholder="Search invoices..."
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
                { value: INVOICE_STATUS.DRAFT, label: 'Draft' },
                { value: INVOICE_STATUS.POSTED, label: 'Posted' },
                { value: INVOICE_STATUS.PARTIAL, label: 'Partial' },
                { value: INVOICE_STATUS.PAID, label: 'Paid' },
              ]}
            />
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={overdueFilter}
                onChange={(e) => setOverdueFilter(e.target.checked)}
                className="rounded border-slate-300"
              />
              <span className="text-sm text-slate-600">Overdue Only</span>
            </label>
          </div>
          <div className="flex gap-2">
            {postedGRNs.length > 0 && (
              <Button
                variant="secondary"
                icon={FileText}
                onClick={() => openCreateModal('from_grn')}
              >
                Create from GRN
              </Button>
            )}
            <Button variant="primary" icon={Plus} onClick={() => openCreateModal('manual')}>
              New Invoice
            </Button>
          </div>
        </div>

        <Table columns={columns} data={filteredInvoices} loading={loading} />
      </Card>

      {/* Create Invoice Modal */}
      <Modal
        isOpen={showModal}
        onClose={() => setShowModal(false)}
        title={createMode === 'from_grn' ? 'Create Invoice from GRN' : 'Create Supplier Invoice'}
        size="xl"
      >
        <form onSubmit={(e) => handleSubmit(e, false)} className="space-y-5">
          {/* Mode Selection Tabs */}
          <div className="flex gap-2 mb-4">
            <button
              type="button"
              onClick={() => {
                setCreateMode('from_grn');
                setSelectedGRN(null);
                setFormData({ ...formData, grnId: '', supplierId: '' });
              }}
              className={`px-4 py-2 rounded-lg font-medium transition-colors ${
                createMode === 'from_grn'
                  ? 'bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800'
              }`}
              disabled={postedGRNs.length === 0}
            >
              From GRN
            </button>
            <button
              type="button"
              onClick={() => {
                setCreateMode('manual');
                setSelectedGRN(null);
              }}
              className={`px-4 py-2 rounded-lg font-medium transition-colors ${
                createMode === 'manual'
                  ? 'bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800'
              }`}
            >
              Manual Entry
            </button>
          </div>

          {/* GRN Selection (if from_grn mode) */}
          {createMode === 'from_grn' && (
            <Select
              label="Select Goods Receipt"
              value={formData.grnId}
              onChange={(e) => handleGRNSelection(e.target.value)}
              options={[
                { value: '', label: 'Select a GRN' },
                ...postedGRNs.map(grn => ({
                  value: grn.id,
                  label: `${grn.grn_number} - ${grn.supplier_name} (GHS ${(grn.total_received_cost || 0).toFixed(2)})`,
                })),
              ]}
            />
          )}

          {/* Supplier & Dates */}
          <div className="grid grid-cols-2 gap-4">
            <Select
              label="Supplier"
              value={formData.supplierId}
              onChange={(e) => setFormData({ ...formData, supplierId: e.target.value })}
              options={[
                { value: '', label: 'Select supplier' },
                ...suppliers.map(s => ({ value: s.id, label: s.name })),
              ]}
              required
              disabled={createMode === 'from_grn' && selectedGRN}
            />
            <Input
              label="Supplier Invoice Number"
              value={formData.supplierInvoiceNumber}
              onChange={(e) => setFormData({ ...formData, supplierInvoiceNumber: e.target.value })}
              placeholder="e.g., INV-2024-001"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Invoice Date"
              type="date"
              value={formData.invoiceDate}
              onChange={(e) => setFormData({ ...formData, invoiceDate: e.target.value })}
              required
            />
            <Input
              label="Due Date"
              type="date"
              value={formData.dueDate}
              onChange={(e) => setFormData({ ...formData, dueDate: e.target.value })}
            />
          </div>

          {/* Invoice Items */}
          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
              Invoice Items
            </label>
            <div className="space-y-3 max-h-60 overflow-y-auto">
              {invoiceItems.map((item, index) => (
                <div key={index} className="grid grid-cols-12 gap-2 items-start p-3 bg-slate-50 dark:bg-slate-800 rounded-lg">
                  <div className="col-span-4">
                    <label className="text-xs text-slate-500">Product</label>
                    <Select
                      value={item.product_id}
                      onChange={(e) => {
                        updateInvoiceItemRow(index, 'product_id', e.target.value);
                        const product = products.find(p => p.id === e.target.value);
                        if (product) {
                          updateInvoiceItemRow(index, 'description', product.name);
                        }
                      }}
                      options={[
                        { value: '', label: 'Select' },
                        ...products.map(p => ({ value: p.id, label: p.name })),
                      ]}
                      disabled={createMode === 'from_grn'}
                    />
                  </div>
                  <div className="col-span-3">
                    <label className="text-xs text-slate-500">Description</label>
                    <Input
                      placeholder="Description"
                      value={item.description}
                      onChange={(e) => updateInvoiceItemRow(index, 'description', e.target.value)}
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="text-xs text-slate-500">Qty</label>
                    <Input
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={item.quantity}
                      onChange={(e) => updateInvoiceItemRow(index, 'quantity', e.target.value)}
                      disabled={createMode === 'from_grn'}
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="text-xs text-slate-500">Unit Cost</label>
                    <Input
                      type="number"
                      min="0"
                      step="0.01"
                      value={item.unit_cost}
                      onChange={(e) => updateInvoiceItemRow(index, 'unit_cost', e.target.value)}
                      disabled={createMode === 'from_grn'}
                    />
                  </div>
                  {createMode === 'manual' && (
                    <div className="col-span-1 flex items-end justify-end">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        icon={XCircle}
                        onClick={() => removeInvoiceItemRow(index)}
                        disabled={invoiceItems.length === 1}
                        className="text-red-600"
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>
            {createMode === 'manual' && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                icon={Plus}
                onClick={addInvoiceItemRow}
                className="mt-2"
              >
                Add Item
              </Button>
            )}
          </div>

          {/* Tax & Discount */}
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Tax Amount (GHS)"
              type="number"
              min="0"
              step="0.01"
              value={formData.taxAmount}
              onChange={(e) => setFormData({ ...formData, taxAmount: e.target.value })}
              placeholder="0.00"
            />
            <Input
              label="Discount Amount (GHS)"
              type="number"
              min="0"
              step="0.01"
              value={formData.discountAmount}
              onChange={(e) => setFormData({ ...formData, discountAmount: e.target.value })}
              placeholder="0.00"
            />
          </div>

          {/* Total */}
          <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4 space-y-2">
            <div className="flex justify-between">
              <span>Subtotal:</span>
              <span>GHS {calculateSubtotal().toFixed(2)}</span>
            </div>
            {formData.taxAmount && (
              <div className="flex justify-between text-sm">
                <span>Tax:</span>
                <span>+ GHS {parseFloat(formData.taxAmount).toFixed(2)}</span>
              </div>
            )}
            {formData.discountAmount && (
              <div className="flex justify-between text-sm text-green-600">
                <span>Discount:</span>
                <span>- GHS {parseFloat(formData.discountAmount).toFixed(2)}</span>
              </div>
            )}
            <div className="flex justify-between items-center border-t pt-2 mt-2">
              <span className="font-medium">Total:</span>
              <span className="text-xl font-bold">GHS {calculateTotal().toFixed(2)}</span>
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
              placeholder="Add any notes..."
              rows={2}
              className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-slate-800 dark:border-slate-600"
            />
          </div>

          <div className="flex justify-end gap-3 pt-4 border-t">
            <Button type="button" variant="ghost" onClick={() => setShowModal(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="secondary" disabled={isSubmitting}>
              {isSubmitting ? 'Saving...' : 'Save as Draft'}
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={isSubmitting}
              onClick={(e) => handleSubmit(e, true)}
            >
              {isSubmitting ? 'Processing...' : 'Create & Post'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* View Invoice Modal */}
      <Modal
        isOpen={showViewModal}
        onClose={() => setShowViewModal(false)}
        title={viewingInvoice ? `Invoice: ${viewingInvoice.invoice_number}` : 'Invoice Details'}
        size="xl"
      >
        {viewingInvoice && (
          <div className="space-y-6">
            {/* Status and Actions */}
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Badge variant={getStatusVariant(viewingInvoice.status)} size="lg">
                  {INVOICE_STATUS_LABELS[viewingInvoice.status]}
                </Badge>
                {viewingInvoice.is_overdue && (
                  <Badge variant="red" size="lg">Overdue</Badge>
                )}
              </div>
              <div className="flex gap-2">
                {viewingInvoice.status === INVOICE_STATUS.DRAFT && (
                  <>
                    <Button
                      size="sm"
                      variant="primary"
                      icon={CheckCircle}
                      onClick={() => handlePost(viewingInvoice.id)}
                    >
                      Post
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      icon={XCircle}
                      onClick={() => openCancelModal(viewingInvoice)}
                    >
                      Cancel
                    </Button>
                  </>
                )}
                {[INVOICE_STATUS.POSTED, INVOICE_STATUS.PARTIAL].includes(viewingInvoice.status) && (
                  <>
                    <Button
                      size="sm"
                      variant="primary"
                      icon={CreditCard}
                      onClick={openPaymentModal}
                    >
                      Record Payment
                    </Button>
                    {viewingInvoice.amount_paid === 0 && (
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={XCircle}
                        onClick={() => openCancelModal(viewingInvoice)}
                        className="text-red-600"
                      >
                        Void
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>

            {/* Invoice Info */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div>
                <p className="text-sm text-slate-500">Supplier</p>
                <p className="font-medium">{viewingInvoice.supplier_name}</p>
              </div>
              <div>
                <p className="text-sm text-slate-500">Supplier Invoice #</p>
                <p className="font-medium">{viewingInvoice.supplier_invoice_number || '-'}</p>
              </div>
              <div>
                <p className="text-sm text-slate-500">GRN Reference</p>
                <p className="font-medium">{viewingInvoice.grn_number || '-'}</p>
              </div>
              <div>
                <p className="text-sm text-slate-500">Invoice Date</p>
                <p className="font-medium">
                  {new Date(viewingInvoice.invoice_date).toLocaleDateString()}
                </p>
              </div>
              <div>
                <p className="text-sm text-slate-500">Due Date</p>
                <p className={`font-medium ${viewingInvoice.is_overdue ? 'text-red-600' : ''}`}>
                  {viewingInvoice.due_date
                    ? new Date(viewingInvoice.due_date).toLocaleDateString()
                    : '-'}
                </p>
              </div>
            </div>

            {/* Items Table */}
            <div>
              <h4 className="font-medium mb-3">Invoice Items</h4>
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 dark:bg-slate-800">
                    <tr>
                      <th className="text-left px-4 py-2">Product</th>
                      <th className="text-left px-4 py-2">Description</th>
                      <th className="text-right px-4 py-2">Qty</th>
                      <th className="text-right px-4 py-2">Unit Cost</th>
                      <th className="text-right px-4 py-2">Line Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {viewingInvoice.items.map((item) => (
                      <tr key={item.id}>
                        <td className="px-4 py-2 font-medium">{item.product_name}</td>
                        <td className="px-4 py-2">{item.description || '-'}</td>
                        <td className="text-right px-4 py-2">{item.quantity}</td>
                        <td className="text-right px-4 py-2">GHS {item.unit_cost.toFixed(2)}</td>
                        <td className="text-right px-4 py-2 font-medium">
                          GHS {item.line_total.toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-slate-50 dark:bg-slate-800">
                    <tr>
                      <td colSpan="4" className="text-right px-4 py-2">Subtotal:</td>
                      <td className="text-right px-4 py-2">GHS {viewingInvoice.subtotal.toFixed(2)}</td>
                    </tr>
                    {viewingInvoice.tax_amount > 0 && (
                      <tr>
                        <td colSpan="4" className="text-right px-4 py-2">Tax:</td>
                        <td className="text-right px-4 py-2">GHS {viewingInvoice.tax_amount.toFixed(2)}</td>
                      </tr>
                    )}
                    {viewingInvoice.discount_amount > 0 && (
                      <tr>
                        <td colSpan="4" className="text-right px-4 py-2 text-green-600">Discount:</td>
                        <td className="text-right px-4 py-2 text-green-600">
                          -GHS {viewingInvoice.discount_amount.toFixed(2)}
                        </td>
                      </tr>
                    )}
                    <tr className="font-bold">
                      <td colSpan="4" className="text-right px-4 py-2">Total:</td>
                      <td className="text-right px-4 py-2">GHS {viewingInvoice.total_amount.toFixed(2)}</td>
                    </tr>
                    <tr className="text-green-600">
                      <td colSpan="4" className="text-right px-4 py-2">Amount Paid:</td>
                      <td className="text-right px-4 py-2">GHS {viewingInvoice.amount_paid.toFixed(2)}</td>
                    </tr>
                    <tr className="font-bold text-amber-600">
                      <td colSpan="4" className="text-right px-4 py-2">Balance Due:</td>
                      <td className="text-right px-4 py-2">GHS {viewingInvoice.balance_due.toFixed(2)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>

            {/* Payment History */}
            {viewingInvoice.payments && viewingInvoice.payments.length > 0 && (
              <div>
                <h4 className="font-medium mb-3">Payment History</h4>
                <div className="border rounded-lg overflow-hidden">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 dark:bg-slate-800">
                      <tr>
                        <th className="text-left px-4 py-2">Reference</th>
                        <th className="text-left px-4 py-2">Date</th>
                        <th className="text-left px-4 py-2">Method</th>
                        <th className="text-right px-4 py-2">Amount</th>
                        <th className="text-left px-4 py-2">Recorded By</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {viewingInvoice.payments.map((payment) => (
                        <tr key={payment.id}>
                          <td className="px-4 py-2 font-medium">{payment.payment_reference}</td>
                          <td className="px-4 py-2">
                            {new Date(payment.payment_date).toLocaleDateString()}
                          </td>
                          <td className="px-4 py-2">
                            {PAYMENT_METHOD_LABELS[payment.payment_method]}
                          </td>
                          <td className="text-right px-4 py-2 text-green-600 font-medium">
                            GHS {payment.amount.toFixed(2)}
                          </td>
                          <td className="px-4 py-2">{payment.created_by_name}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Notes */}
            {viewingInvoice.notes && (
              <div>
                <h4 className="font-medium mb-2">Notes</h4>
                <p className="text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-800 rounded-lg p-3">
                  {viewingInvoice.notes}
                </p>
              </div>
            )}

            {/* Audit Info */}
            <div className="text-sm text-slate-500 space-y-1">
              <p>Created by {viewingInvoice.created_by_name} on {new Date(viewingInvoice.created_at).toLocaleDateString()}</p>
              {viewingInvoice.posted_by_name && (
                <p>Posted by {viewingInvoice.posted_by_name} on {new Date(viewingInvoice.posted_at).toLocaleDateString()}</p>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Payment Modal */}
      <Modal
        isOpen={showPaymentModal}
        onClose={() => setShowPaymentModal(false)}
        title="Record Payment"
        size="md"
      >
        {viewingInvoice && (
          <form onSubmit={handlePayment} className="space-y-4">
            <Alert
              type="info"
              title={`Invoice: ${viewingInvoice.invoice_number}`}
              message={`Balance Due: GHS ${viewingInvoice.balance_due.toFixed(2)}`}
            />

            <Input
              label="Payment Amount (GHS)"
              type="number"
              min="0.01"
              max={viewingInvoice.balance_due}
              step="0.01"
              value={paymentData.amount}
              onChange={(e) => setPaymentData({ ...paymentData, amount: e.target.value })}
              required
            />

            <Select
              label="Payment Method"
              value={paymentData.paymentMethod}
              onChange={(e) => setPaymentData({ ...paymentData, paymentMethod: e.target.value })}
              options={Object.entries(PAYMENT_METHOD_LABELS).map(([value, label]) => ({
                value,
                label,
              }))}
              required
            />

            <Input
              label="Payment Date"
              type="date"
              value={paymentData.paymentDate}
              onChange={(e) => setPaymentData({ ...paymentData, paymentDate: e.target.value })}
              required
            />

            <Input
              label="Reference Number"
              value={paymentData.referenceNumber}
              onChange={(e) => setPaymentData({ ...paymentData, referenceNumber: e.target.value })}
              placeholder="e.g., Cheque number, transfer reference"
            />

            <div>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                Notes (Optional)
              </label>
              <textarea
                value={paymentData.notes}
                onChange={(e) => setPaymentData({ ...paymentData, notes: e.target.value })}
                placeholder="Payment notes..."
                rows={2}
                className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-slate-800 dark:border-slate-600"
              />
            </div>

            <div className="flex justify-end gap-3 pt-4 border-t">
              <Button type="button" variant="ghost" onClick={() => setShowPaymentModal(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={isProcessingPayment}>
                {isProcessingPayment ? 'Processing...' : 'Record Payment'}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Cancel/Void Modal */}
      <Modal
        isOpen={showCancelModal}
        onClose={() => setShowCancelModal(false)}
        title={cancellingInvoice?.status === INVOICE_STATUS.DRAFT ? 'Cancel Invoice' : 'Void Invoice'}
        size="md"
      >
        {cancellingInvoice && (
          <div className="space-y-4">
            <Alert
              type="warning"
              title="Are you sure?"
              message={
                cancellingInvoice.status === INVOICE_STATUS.DRAFT
                  ? `You are about to cancel invoice ${cancellingInvoice.invoice_number}. This cannot be undone.`
                  : `You are about to void invoice ${cancellingInvoice.invoice_number}. This will reverse the amount from accounts payable.`
              }
            />

            <div>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                Reason
              </label>
              <textarea
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="Enter reason..."
                rows={3}
                className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-slate-800 dark:border-slate-600"
              />
            </div>

            <div className="flex justify-end gap-3 pt-4">
              <Button variant="ghost" onClick={() => setShowCancelModal(false)}>
                Keep Invoice
              </Button>
              <Button variant="danger" onClick={handleCancelOrVoid}>
                {cancellingInvoice.status === INVOICE_STATUS.DRAFT ? 'Cancel Invoice' : 'Void Invoice'}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
