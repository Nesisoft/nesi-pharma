import React, { useState, useEffect } from 'react';
import { Card, Button, Input, Select, Modal, Table, Badge, Alert } from '@/components/common';
import {
  Plus,
  Search,
  FileText,
  Truck,
  CheckCircle,
  XCircle,
  Eye,
  Edit3,
  Send,
  Clock,
  Package,
  Trash2
} from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useServerList } from '@/hooks/useServerList';
import { useListBranch, withBranch } from '@/hooks/useListBranch';
import { ListBranchPicker, OtherBranchNotice } from '@/components/reports/ReportBranchPicker';
import { Pager } from '@/components/common/Pager';
import { SearchSelect } from '@/components/common/SearchSelect';
import { ACTIVE_BY_NAME, productLabel } from '@/components/common/pickers';
import { PackUnitPicker } from '@/components/features/PackUnitPicker';
import { packFieldsOf } from '@/utils/packSizes';
import {
  createPurchaseOrder,
  getPurchaseOrder,
  approvePurchaseOrder,
  markPOAsSent,
  cancelPurchaseOrder,
  updatePurchaseOrder,
  PO_STATUS,
  PO_STATUS_LABELS,
  PO_STATUS_COLORS,
  getPOStatistics,
} from '@/services/purchaseOrders';
import toast from 'react-hot-toast';
import { formatCurrency, lineTotal, addAmounts } from '@/utils/money';

export const PurchaseOrders = () => {
  const { userId, branchId, organizationId } = useAuth();
  // The branch shown: the user's own, or on the cloud another to look at (only)
  const listBranch = useListBranch();
  const viewBranch = listBranch.branch;
  const otherBranch = listBranch.otherBranch;
  const [statusFilter, setStatusFilter] = useState('all');
  const [statistics, setStatistics] = useState(null);
  // One page of the branch's purchase orders from the server, newest first;
  // the search (PO number, supplier) and status filter run there
  const poList = useServerList('/purchase-orders', {
    params: withBranch(viewBranch, { status: statusFilter === 'all' ? undefined : statusFilter }),
    enabled: Boolean(organizationId && branchId) && listBranch.ready,
  });
  const { rows: filteredOrders, loading, searchTerm, setSearchTerm } = poList;

  // Create/Edit Modal state
  const [showModal, setShowModal] = useState(false);
  const [editingPO, setEditingPO] = useState(null);
  const [formData, setFormData] = useState({
    supplierId: '',
    expectedDate: '',
    notes: '',
  });
  const [poItems, setPOItems] = useState([{ product_id: '', quantity: '', unit_cost: '' }]);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // View Modal state
  const [showViewModal, setShowViewModal] = useState(false);
  const [viewingPO, setViewingPO] = useState(null);

  // Cancel Modal state
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancellingPO, setCancellingPO] = useState(null);
  const [cancelReason, setCancelReason] = useState('');

  useEffect(() => {
    if (organizationId && branchId && listBranch.ready) {
      loadData();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- loadData is redefined every render: load when the branch (and the one shown) is known
  }, [organizationId, branchId, listBranch.ready, viewBranch]);

  const loadData = async () => {
    try {
      await loadStatistics();
    } catch (error) {
      console.error('Error loading data:', error);
      toast.error('Failed to load data');
    }
  };

  useEffect(() => {
    if (poList.error) toast.error(poList.error.message || 'Failed to load purchase orders');
  }, [poList.error]);

  // After creating, editing, approving, sending or cancelling a PO
  const reloadAfterChange = () => Promise.all([poList.reload(), loadStatistics()]);

  const loadStatistics = async () => {
    try {
      const stats = await getPOStatistics(viewBranch);
      setStatistics(stats);
    } catch (error) {
      console.error('Error loading statistics:', error);
    }
  };

  // Open create modal
  const openCreateModal = () => {
    setEditingPO(null);
    setFormData({
      supplierId: '',
      expectedDate: '',
      notes: '',
    });
    setPOItems([{ product_id: '', quantity: '', unit_cost: '' }]);
    setShowModal(true);
  };

  // Open edit modal
  const openEditModal = async (poId) => {
    try {
      const po = await getPurchaseOrder(poId);
      if (po.status !== PO_STATUS.DRAFT) {
        toast.error('Only draft purchase orders can be edited');
        return;
      }

      setEditingPO(po);
      setFormData({
        supplierId: po.supplier_id,
        expectedDate: po.expected_date || '',
        notes: po.notes || '',
      });
      setPOItems(po.items.map(item => ({
        product_id: item.product_id,
        quantity: item.expected_quantity.toString(),
        unit_cost: item.unit_cost.toString(),
        // The pack it was ordered in (choosing the product again offers all its packs)
        unit_of_measure: item.unit_of_measure || '',
        packs: item.pack_id ? [{ id: item.pack_id, name: item.pack_name, size: Number(item.pack_size) }] : [],
        pack_id: item.pack_id || '',
      })));
      setShowModal(true);
    } catch (error) {
      console.error('Error loading PO for edit:', error);
      toast.error('Failed to load purchase order');
    }
  };

  // Add item row
  const addItemRow = () => {
    setPOItems([...poItems, { product_id: '', quantity: '', unit_cost: '' }]);
  };

  // Remove item row
  const removeItemRow = (index) => {
    if (poItems.length > 1) {
      const newItems = poItems.filter((_, i) => i !== index);
      setPOItems(newItems);
    }
  };

  // Update item row
  const updateItemRow = (index, field, value) => {
    const newItems = [...poItems];
    newItems[index][field] = value;
    setPOItems(newItems);
  };

  // Several fields of a row at once (a new object, so React sees the change)
  const updateItemFields = (index, fields) => {
    setPOItems((rows) => rows.map((row, i) => (i === index ? { ...row, ...fields } : row)));
  };

  // Handle form submission
  const handleSubmit = async (e) => {
    e.preventDefault();

    // Validation
    if (!formData.supplierId) {
      toast.error('Please select a supplier');
      return;
    }

    const validItems = poItems.filter(item =>
      item.product_id && item.quantity && parseInt(item.quantity) > 0
    );

    if (validItems.length === 0) {
      toast.error('Please add at least one item with valid quantity');
      return;
    }

    setIsSubmitting(true);
    try {
      const items = validItems.map(item => ({
        product_id: item.product_id,
        // In the row's pack (quantity and cost per pack), or by the unit
        quantity: parseInt(item.quantity),
        pack_id: item.pack_id || null,
        unit_cost: parseFloat(item.unit_cost) || 0,
      }));

      if (editingPO) {
        await updatePurchaseOrder(
          editingPO.id,
          {
            supplierId: formData.supplierId,
            expectedDate: formData.expectedDate,
            notes: formData.notes,
          },
          items,
          userId,
          branchId
        );
        toast.success('Purchase order updated successfully');
      } else {
        await createPurchaseOrder(
          {
            organizationId,
            supplierId: formData.supplierId,
            expectedDate: formData.expectedDate,
            notes: formData.notes,
          },
          items,
          userId,
          branchId
        );
        toast.success('Purchase order created successfully');
      }

      setShowModal(false);
      reloadAfterChange();
    } catch (error) {
      console.error('Error saving purchase order:', error);
      toast.error(error.message || 'Failed to save purchase order');
    } finally {
      setIsSubmitting(false);
    }
  };

  // View PO details
  const viewPO = async (poId) => {
    try {
      const po = await getPurchaseOrder(poId);
      setViewingPO(po);
      setShowViewModal(true);
    } catch (error) {
      console.error('Error loading PO details:', error);
      toast.error('Failed to load purchase order details');
    }
  };

  // Approve PO
  const handleApprove = async (poId) => {
    try {
      await approvePurchaseOrder(poId, userId, branchId);
      toast.success('Purchase order approved');
      reloadAfterChange();
      if (viewingPO?.id === poId) {
        viewPO(poId);
      }
    } catch (error) {
      console.error('Error approving PO:', error);
      toast.error(error.message || 'Failed to approve purchase order');
    }
  };

  // Mark PO as sent
  const handleMarkAsSent = async (poId) => {
    try {
      await markPOAsSent(poId, userId, branchId);
      toast.success('Purchase order marked as sent to supplier');
      reloadAfterChange();
      if (viewingPO?.id === poId) {
        viewPO(poId);
      }
    } catch (error) {
      console.error('Error marking PO as sent:', error);
      toast.error(error.message || 'Failed to update purchase order');
    }
  };

  // Open cancel modal
  const openCancelModal = (po) => {
    setCancellingPO(po);
    setCancelReason('');
    setShowCancelModal(true);
  };

  // Handle cancel PO
  const handleCancel = async () => {
    if (!cancellingPO) return;

    try {
      await cancelPurchaseOrder(cancellingPO.id, cancelReason, userId, branchId);
      toast.success('Purchase order cancelled');
      setShowCancelModal(false);
      setCancellingPO(null);
      reloadAfterChange();
      if (viewingPO?.id === cancellingPO.id) {
        setShowViewModal(false);
      }
    } catch (error) {
      console.error('Error cancelling PO:', error);
      toast.error(error.message || 'Failed to cancel purchase order');
    }
  };

  // The order's estimated cost, as the server works it out (unit costs to the
  // pesewa, line by line)
  const calculateTotal = () => addAmounts(poItems.map((item) => lineTotal(item.unit_cost || 0, parseInt(item.quantity) || 0)));

  // Table columns
  const columns = [
    {
      header: 'PO Number',
      render: (row) => (
        <button
          onClick={() => viewPO(row.id)}
          className="text-blue-600 hover:text-blue-800 font-medium"
        >
          {row.po_number}
        </button>
      ),
    },
    { header: 'Supplier', accessor: 'supplier_name' },
    {
      header: 'Items',
      render: (row) => `${row.items_count} items (${row.total_items_quantity} units)`,
    },
    {
      header: 'Est. Value',
      render: (row) => formatCurrency(row.total_estimated_cost || 0),
    },
    {
      header: 'Expected Date',
      render: (row) => row.expected_date
        ? new Date(row.expected_date).toLocaleDateString()
        : '-',
    },
    {
      header: 'Status',
      render: (row) => (
        <Badge variant={PO_STATUS_COLORS[row.status]} size="sm">
          {PO_STATUS_LABELS[row.status]}
        </Badge>
      ),
    },
    {
      header: 'Created',
      render: (row) => new Date(row.created_at).toLocaleDateString(),
    },
    {
      header: 'Actions',
      render: (row) => (
        <div className="flex gap-1">
          <Button
            size="sm"
            variant="ghost"
            icon={Eye}
            onClick={() => viewPO(row.id)}
            title="View"
          />
          {!otherBranch && row.status === PO_STATUS.DRAFT && (
            <>
              <Button
                size="sm"
                variant="ghost"
                icon={Edit3}
                onClick={() => openEditModal(row.id)}
                title="Edit"
              />
              <Button
                size="sm"
                variant="ghost"
                icon={CheckCircle}
                onClick={() => handleApprove(row.id)}
                title="Approve"
                className="text-green-600"
              />
            </>
          )}
          {!otherBranch && row.status === PO_STATUS.APPROVED && (
            <Button
              size="sm"
              variant="ghost"
              icon={Send}
              onClick={() => handleMarkAsSent(row.id)}
              title="Mark as Sent"
              className="text-blue-600"
            />
          )}
          {!otherBranch && ![PO_STATUS.RECEIVED, PO_STATUS.CLOSED, PO_STATUS.CANCELLED].includes(row.status) && (
            <Button
              size="sm"
              variant="ghost"
              icon={XCircle}
              onClick={() => openCancelModal(row)}
              title="Cancel"
              className="text-red-600"
            />
          )}
        </div>
      ),
    },
  ];

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Purchase Orders</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">
            Manage your purchase orders and track supplier deliveries
          </p>
        </div>
        <ListBranchPicker {...listBranch} />
      </div>
      {otherBranch && (
        <div className="mb-6">
          <OtherBranchNotice branch={otherBranch} what="purchase orders" />
        </div>
      )}

      {/* Statistics Cards */}
      {statistics && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
          <Card className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-blue-100 dark:bg-blue-900 rounded-lg">
                <FileText className="w-5 h-5 text-blue-600 dark:text-blue-400" />
              </div>
              <div>
                <p className="text-sm text-slate-500">Total Orders</p>
                <p className="text-xl font-bold">{statistics.totalOrders}</p>
              </div>
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-yellow-100 dark:bg-yellow-900 rounded-lg">
                <Clock className="w-5 h-5 text-yellow-600 dark:text-yellow-400" />
              </div>
              <div>
                <p className="text-sm text-slate-500">Pending</p>
                <p className="text-xl font-bold">{statistics.pendingOrders}</p>
              </div>
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-green-100 dark:bg-green-900 rounded-lg">
                <Package className="w-5 h-5 text-green-600 dark:text-green-400" />
              </div>
              <div>
                <p className="text-sm text-slate-500">Received</p>
                <p className="text-xl font-bold">{statistics.receivedOrders}</p>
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

      {/* Main Table Card */}
      <Card className="mt-6">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-6">
          <div className="flex gap-3 flex-1">
            <div className="flex-1 max-w-md">
              <Input
                placeholder="Search by PO number or supplier..."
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
                { value: PO_STATUS.DRAFT, label: 'Draft' },
                { value: PO_STATUS.APPROVED, label: 'Approved' },
                { value: PO_STATUS.SENT, label: 'Sent' },
                { value: PO_STATUS.PARTIAL, label: 'Partial' },
                { value: PO_STATUS.RECEIVED, label: 'Received' },
                { value: PO_STATUS.CLOSED, label: 'Closed' },
                { value: PO_STATUS.CANCELLED, label: 'Cancelled' },
              ]}
            />
          </div>
          {!otherBranch && (
            <Button variant="primary" icon={Plus} onClick={openCreateModal}>
              Create PO
            </Button>
          )}
        </div>

        <Table columns={columns} data={filteredOrders} loading={loading} />
        <Pager {...poList.pagerProps} />
      </Card>

      {/* Create/Edit PO Modal */}
      <Modal
        isOpen={showModal}
        onClose={() => setShowModal(false)}
        title={editingPO ? `Edit Purchase Order: ${editingPO.po_number}` : 'Create Purchase Order'}
        size="xl"
      >
        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="grid grid-cols-2 gap-4">
            <SearchSelect
              label="Supplier"
              path="/suppliers"
              params={ACTIVE_BY_NAME}
              placeholder="Search suppliers..."
              value={formData.supplierId}
              onChange={(e) => setFormData({ ...formData, supplierId: e.target.value })}
              required
            />
            <Input
              label="Expected Delivery Date"
              type="date"
              value={formData.expectedDate}
              onChange={(e) => setFormData({ ...formData, expectedDate: e.target.value })}
            />
          </div>

          {/* PO Items */}
          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
              Order Items
            </label>
            <div className="space-y-3">
              {poItems.map((item, index) => (
                <div key={index}>
                <div className="flex gap-3 items-start">
                  <div className="flex-1">
                    <SearchSelect
                      path="/products"
                      params={ACTIVE_BY_NAME}
                      getOptionLabel={productLabel}
                      placeholder="Search products..."
                      value={item.product_id}
                      onChange={(e) => updateItemFields(index, { ...packFieldsOf(e.target.item), product_id: e.target.value, pack_id: '' })}
                      required
                    />
                  </div>
                  <div className="w-28">
                    <Input
                      type="number"
                      min="1"
                      placeholder="Qty"
                      value={item.quantity}
                      onChange={(e) => updateItemRow(index, 'quantity', e.target.value)}
                      required
                    />
                  </div>
                  <div className="w-32">
                    <Input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="Unit Cost"
                      value={item.unit_cost}
                      onChange={(e) => updateItemRow(index, 'unit_cost', e.target.value)}
                    />
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    icon={Trash2}
                    onClick={() => removeItemRow(index)}
                    disabled={poItems.length === 1}
                    className="text-red-600"
                  />
                </div>
                {/* Ordered in packs or by the unit (pack sizes, 1.5.0) */}
                {item.packs?.length > 0 && (
                  <PackUnitPicker
                    label="Ordered in"
                    className="mt-1"
                    product={item}
                    packId={item.pack_id}
                    quantity={item.quantity}
                    withSellingPrice={false}
                    onChange={(packId) => updateItemFields(index, { pack_id: packId })}
                  />
                )}
                </div>
              ))}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              icon={Plus}
              onClick={addItemRow}
              className="mt-2"
            >
              Add Item
            </Button>
          </div>

          {/* Estimated Total */}
          <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4">
            <div className="flex justify-between items-center">
              <span className="font-medium">Estimated Total:</span>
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
              placeholder="Add any notes or special instructions..."
              rows={2}
              className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-slate-800 dark:border-slate-600"
            />
          </div>

          <div className="flex justify-end gap-3 pt-4 border-t">
            <Button type="button" variant="ghost" onClick={() => setShowModal(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={isSubmitting}>
              {isSubmitting ? 'Saving...' : editingPO ? 'Update PO' : 'Create PO'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* View PO Modal */}
      <Modal
        isOpen={showViewModal}
        onClose={() => setShowViewModal(false)}
        title={viewingPO ? `Purchase Order: ${viewingPO.po_number}` : 'Purchase Order Details'}
        size="xl"
      >
        {viewingPO && (
          <div className="space-y-6">
            {/* Status Badge */}
            <div className="flex items-center justify-between">
              <Badge variant={PO_STATUS_COLORS[viewingPO.status]} size="lg">
                {PO_STATUS_LABELS[viewingPO.status]}
              </Badge>
              <div className="flex gap-2">
                {!otherBranch && viewingPO.status === PO_STATUS.DRAFT && (
                  <Button
                    size="sm"
                    variant="primary"
                    icon={CheckCircle}
                    onClick={() => handleApprove(viewingPO.id)}
                  >
                    Approve
                  </Button>
                )}
                {!otherBranch && viewingPO.status === PO_STATUS.APPROVED && (
                  <Button
                    size="sm"
                    variant="primary"
                    icon={Send}
                    onClick={() => handleMarkAsSent(viewingPO.id)}
                  >
                    Mark as Sent
                  </Button>
                )}
              </div>
            </div>

            {/* PO Info */}
            <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
              <div>
                <p className="text-sm text-slate-500">Supplier</p>
                <p className="font-medium">{viewingPO.supplier_name}</p>
                {viewingPO.supplier_phone && (
                  <p className="text-sm text-slate-500">{viewingPO.supplier_phone}</p>
                )}
              </div>
              <div>
                <p className="text-sm text-slate-500">Expected Date</p>
                <p className="font-medium">
                  {viewingPO.expected_date
                    ? new Date(viewingPO.expected_date).toLocaleDateString()
                    : '-'}
                </p>
              </div>
              <div>
                <p className="text-sm text-slate-500">Created</p>
                <p className="font-medium">
                  {new Date(viewingPO.created_at).toLocaleDateString()}
                </p>
                <p className="text-sm text-slate-500">by {viewingPO.created_by_name}</p>
              </div>
            </div>

            {/* Items Table */}
            <div>
              <h4 className="font-medium mb-3">Order Items</h4>
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 dark:bg-slate-800">
                    <tr>
                      <th className="text-left px-4 py-2">Product</th>
                      <th className="text-right px-4 py-2">Expected</th>
                      <th className="text-right px-4 py-2">Received</th>
                      <th className="text-right px-4 py-2">Unit Cost</th>
                      <th className="text-right px-4 py-2">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {viewingPO.items.map((item) => (
                      <tr key={item.id}>
                        <td className="px-4 py-2">
                          <p className="font-medium">{item.product_name}</p>
                          {item.product_generic && (
                            <p className="text-xs text-slate-500">{item.product_generic}</p>
                          )}
                        </td>
                        <td className="text-right px-4 py-2">
                          {item.expected_quantity}
                          {item.pack_name && <span className="block text-xs text-slate-500">{item.pack_name} of {item.pack_size}</span>}
                        </td>
                        <td className="text-right px-4 py-2">
                          <span className={item.received_quantity > 0 ? 'text-green-600' : ''}>
                            {item.received_quantity}
                          </span>
                        </td>
                        <td className="text-right px-4 py-2">
                          {formatCurrency(item.unit_cost)}
                        </td>
                        <td className="text-right px-4 py-2 font-medium">
                          {formatCurrency(lineTotal(item.unit_cost, item.expected_quantity))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-slate-50 dark:bg-slate-800 font-medium">
                    <tr>
                      <td colSpan="4" className="text-right px-4 py-2">
                        Estimated Total:
                      </td>
                      <td className="text-right px-4 py-2">
                        {formatCurrency(viewingPO.total_estimated_cost)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>

            {/* Notes */}
            {viewingPO.notes && (
              <div>
                <h4 className="font-medium mb-2">Notes</h4>
                <p className="text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-800 rounded-lg p-3">
                  {viewingPO.notes}
                </p>
              </div>
            )}

            {/* Approval Info */}
            {viewingPO.approved_by_name && (
              <div className="text-sm text-slate-500">
                Approved by {viewingPO.approved_by_name} on{' '}
                {new Date(viewingPO.approved_at).toLocaleDateString()}
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Cancel PO Modal */}
      <Modal
        isOpen={showCancelModal}
        onClose={() => setShowCancelModal(false)}
        title="Cancel Purchase Order"
        size="md"
      >
        {cancellingPO && (
          <div className="space-y-4">
            <Alert
              type="warning"
              title="Are you sure?"
              message={`You are about to cancel purchase order ${cancellingPO.po_number}. This action cannot be undone.`}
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
                Keep Order
              </Button>
              <Button variant="danger" onClick={handleCancel}>
                Cancel Order
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
