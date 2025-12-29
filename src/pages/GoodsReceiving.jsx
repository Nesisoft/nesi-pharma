import React, { useState, useEffect } from 'react';
import { Card, Button, Input, Select, Modal, Table, Badge, Alert } from '@/components/common';
import { Plus, Search, Package, Eye, Check, FileText, Link as LinkIcon } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useFormValidation } from '@/hooks/useFormValidation';
import { ValidationRules } from '@/utils/validation';
import {
  postGoodsReceipt,
  getGoodsReceipts,
  getGoodsReceipt,
  getGRNStats
} from '@/services/goodsReceiving';
import {
  getPurchaseOrders,
  getPurchaseOrder,
  PO_STATUS
} from '@/services/purchaseOrders';
import db from '@/services/database/db';
import toast from 'react-hot-toast';
import { format } from 'date-fns';

export const GoodsReceiving = () => {
  const { userId, branchId, organizationId } = useAuth();
  const [goodsReceipts, setGoodsReceipts] = useState([]);
  const [products, setProducts] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [pendingPOs, setPendingPOs] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [showReceiveModal, setShowReceiveModal] = useState(false);
  const [showViewModal, setShowViewModal] = useState(false);
  const [selectedGRN, setSelectedGRN] = useState(null);
  const [stats, setStats] = useState(null);

  // GRN form state
  const [selectedPOId, setSelectedPOId] = useState('');
  const [selectedPO, setSelectedPO] = useState(null);
  const [receivedItems, setReceivedItems] = useState([
    { product_id: '', batch_number: '', expiry_date: '', received_quantity: '', unit_cost: '', selling_price: '', notes: '' }
  ]);

  // GRN form validation
  const grnValidation = useFormValidation(
    {
      supplier_id: '',
      received_date: new Date().toISOString().split('T')[0],
      invoice_number: '',
      notes: ''
    },
    {
      supplier_id: [ValidationRules.required],
      received_date: [ValidationRules.required, ValidationRules.date]
    },
    async (formValues) => {
      try {
        // Validate items
        if (receivedItems.length === 0 || !receivedItems[0].product_id) {
          toast.error('Please add at least one item');
          return;
        }

        // Validate all items
        for (let i = 0; i < receivedItems.length; i++) {
          const item = receivedItems[i];
          if (!item.product_id) {
            toast.error(`Item ${i + 1}: Product is required`);
            return;
          }
          if (!item.batch_number?.trim()) {
            toast.error(`Item ${i + 1}: Batch number is required`);
            return;
          }
          if (!item.received_quantity || item.received_quantity <= 0) {
            toast.error(`Item ${i + 1}: Received quantity must be greater than 0`);
            return;
          }
          if (!item.unit_cost || item.unit_cost <= 0) {
            toast.error(`Item ${i + 1}: Unit cost must be greater than 0`);
            return;
          }
          if (!item.selling_price || item.selling_price <= 0) {
            toast.error(`Item ${i + 1}: Selling price must be greater than 0`);
            return;
          }
          if (item.expiry_date) {
            const expiryDate = new Date(item.expiry_date);
            if (expiryDate <= new Date()) {
              toast.error(`Item ${i + 1}: Expiry date must be in the future`);
              return;
            }
          }
        }

        // Confirm posting
        if (!confirm('Are you sure you want to post this goods receipt? This will update inventory and cannot be undone.')) {
          return;
        }

        const result = await postGoodsReceipt(
          {
            organization_id: organizationId,
            branch_id: branchId,
            po_id: selectedPOId || null,
            supplier_id: formValues.supplier_id,
            received_date: formValues.received_date,
            invoice_number: formValues.invoice_number,
            notes: formValues.notes
          },
          receivedItems,
          userId
        );

        toast.success(`Goods Receipt ${result.grn_number} posted successfully. Inventory updated!`);
        setShowReceiveModal(false);
        resetForm();
        loadGoodsReceipts();
        loadPendingPOs();
        loadStats();
      } catch (error) {
        console.error('Error posting GRN:', error);
        toast.error(error.message || 'Failed to post goods receipt');
      }
    }
  );

  useEffect(() => {
    if (branchId && organizationId) {
      loadGoodsReceipts();
      loadProducts();
      loadSuppliers();
      loadPendingPOs();
      loadStats();
    }
  }, [branchId, organizationId]);

  const loadGoodsReceipts = async () => {
    try {
      const grns = await getGoodsReceipts(organizationId, branchId);

      // Enrich with supplier details
      const enriched = await Promise.all(
        grns.map(async (grn) => {
          const supplier = await db.suppliers.get(grn.supplier_id);
          const items = await db.goods_receipt_items
            .where('grn_id')
            .equals(grn.id)
            .toArray();

          return {
            ...grn,
            supplier_name: supplier?.name || 'Unknown',
            items_count: items.length,
            total_items: items.reduce((sum, item) => sum + item.received_quantity, 0)
          };
        })
      );

      setGoodsReceipts(enriched);
    } catch (error) {
      console.error('Error loading goods receipts:', error);
      toast.error('Failed to load goods receipts');
    }
  };

  const loadProducts = async () => {
    try {
      const prods = await db.products
        .where('organization_id')
        .equals(organizationId)
        .toArray();
      setProducts(prods);
    } catch (error) {
      console.error('Error loading products:', error);
    }
  };

  const loadSuppliers = async () => {
    try {
      const sups = await db.suppliers
        .where('organization_id')
        .equals(organizationId)
        .and(s => s.is_active !== 0)
        .toArray();
      setSuppliers(sups);
    } catch (error) {
      console.error('Error loading suppliers:', error);
    }
  };

  const loadPendingPOs = async () => {
    try {
      const pos = await getPurchaseOrders(organizationId, branchId);
      const pending = pos.filter(po =>
        po.status === PO_STATUS.SENT ||
        po.status === PO_STATUS.PARTIAL
      );
      setPendingPOs(pending);
    } catch (error) {
      console.error('Error loading pending POs:', error);
    }
  };

  const loadStats = async () => {
    try {
      const statistics = await getGRNStats(organizationId, branchId);
      setStats(statistics);
    } catch (error) {
      console.error('Error loading stats:', error);
    }
  };

  const handlePOSelection = async (poId) => {
    setSelectedPOId(poId);

    if (!poId) {
      setSelectedPO(null);
      setReceivedItems([{ product_id: '', batch_number: '', expiry_date: '', received_quantity: '', unit_cost: '', selling_price: '', notes: '' }]);
      grnValidation.setFieldValue('supplier_id', '');
      return;
    }

    try {
      const po = await getPurchaseOrder(poId);
      setSelectedPO(po);

      // Autofill supplier
      grnValidation.setFieldValue('supplier_id', po.supplier_id);

      // Autofill items from PO
      const items = po.items.map(item => ({
        product_id: item.product_id,
        batch_number: '',
        expiry_date: '',
        received_quantity: item.expected_quantity - item.received_quantity, // Remaining quantity
        unit_cost: item.unit_cost,
        selling_price: '', // User must fill
        notes: ''
      }));

      setReceivedItems(items);
    } catch (error) {
      console.error('Error loading PO:', error);
      toast.error('Failed to load purchase order');
    }
  };

  const handleViewGRN = async (grn) => {
    try {
      const fullGRN = await getGoodsReceipt(grn.id);

      // Enrich items with product details
      const enrichedItems = await Promise.all(
        fullGRN.items.map(async (item) => {
          const product = await db.products.get(item.product_id);
          return {
            ...item,
            product_name: product?.name || 'Unknown',
            generic_name: product?.generic_name || ''
          };
        })
      );

      const supplier = await db.suppliers.get(fullGRN.supplier_id);

      // Get linked PO if exists
      let linkedPO = null;
      if (fullGRN.po_id) {
        linkedPO = await db.purchase_orders.get(fullGRN.po_id);
      }

      setSelectedGRN({
        ...fullGRN,
        items: enrichedItems,
        supplier_name: supplier?.name || 'Unknown',
        linked_po: linkedPO
      });
      setShowViewModal(true);
    } catch (error) {
      console.error('Error loading GRN details:', error);
      toast.error('Failed to load goods receipt details');
    }
  };

  const addReceivedItem = () => {
    setReceivedItems([...receivedItems, { product_id: '', batch_number: '', expiry_date: '', received_quantity: '', unit_cost: '', selling_price: '', notes: '' }]);
  };

  const removeReceivedItem = (index) => {
    const newItems = receivedItems.filter((_, i) => i !== index);
    setReceivedItems(newItems.length > 0 ? newItems : [{ product_id: '', batch_number: '', expiry_date: '', received_quantity: '', unit_cost: '', selling_price: '', notes: '' }]);
  };

  const updateReceivedItem = (index, field, value) => {
    const newItems = [...receivedItems];
    newItems[index][field] = value;
    setReceivedItems(newItems);
  };

  const resetForm = () => {
    setSelectedPOId('');
    setSelectedPO(null);
    setReceivedItems([{ product_id: '', batch_number: '', expiry_date: '', received_quantity: '', unit_cost: '', selling_price: '', notes: '' }]);
    grnValidation.resetForm();
  };

  const calculateTotalCost = () => {
    return receivedItems.reduce((sum, item) => {
      return sum + (parseFloat(item.received_quantity || 0) * parseFloat(item.unit_cost || 0));
    }, 0);
  };

  const filteredGRNs = goodsReceipts.filter(grn =>
    grn.grn_number?.toLowerCase().includes(searchTerm.toLowerCase()) ||
    grn.supplier_name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
    grn.invoice_number?.toLowerCase().includes(searchTerm.toLowerCase()) ||
    grn.notes?.toLowerCase().includes(searchTerm.toLowerCase())
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Goods Receiving</h1>
          <p className="text-gray-600 dark:text-gray-400 mt-1">
            Receive goods and update inventory
          </p>
        </div>
        <Button onClick={() => setShowReceiveModal(true)} leftIcon={<Plus size={20} />}>
          Receive Goods
        </Button>
      </div>

      {/* Statistics Cards */}
      {stats && (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <Card className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400">Total GRNs</p>
                <p className="text-2xl font-bold text-gray-900 dark:text-white">{stats.total}</p>
              </div>
              <Package className="text-blue-500" size={32} />
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400">Posted</p>
                <p className="text-2xl font-bold text-green-600">{stats.posted}</p>
              </div>
              <Check className="text-green-500" size={32} />
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400">With PO</p>
                <p className="text-2xl font-bold text-purple-600">{stats.withPO}</p>
              </div>
              <LinkIcon className="text-purple-500" size={32} />
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400">Total Value</p>
                <p className="text-2xl font-bold text-gray-900 dark:text-white">
                  ₦{stats.totalValue.toLocaleString()}
                </p>
              </div>
              <FileText className="text-orange-500" size={32} />
            </div>
          </Card>
        </div>
      )}

      {/* Pending POs Alert */}
      {pendingPOs.length > 0 && (
        <Alert variant="info">
          <div className="flex items-center justify-between">
            <span>You have {pendingPOs.length} pending purchase order(s) waiting for delivery</span>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setShowReceiveModal(true)}
            >
              Receive Goods
            </Button>
          </div>
        </Alert>
      )}

      {/* Search */}
      <Card className="p-4">
        <Input
          type="text"
          placeholder="Search by GRN number, supplier, invoice number, notes..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          leftIcon={<Search size={20} />}
        />
      </Card>

      {/* Goods Receipts Table */}
      <Card>
        <Table
          columns={[
            { key: 'grn_number', label: 'GRN Number' },
            { key: 'po_id', label: 'Linked PO', render: (row) => row.po_id ? <Badge color="purple"><LinkIcon size={12} /> PO</Badge> : '-' },
            { key: 'supplier_name', label: 'Supplier' },
            { key: 'invoice_number', label: 'Invoice', render: (row) => row.invoice_number || '-' },
            { key: 'items_count', label: 'Items', render: (row) => `${row.items_count} items (${row.total_items} qty)` },
            { key: 'total_received_cost', label: 'Total', render: (row) => `₦${row.total_received_cost?.toLocaleString() || 0}` },
            { key: 'received_date', label: 'Received', render: (row) => format(new Date(row.received_date), 'MMM dd, yyyy') },
            { key: 'status', label: 'Status', render: (row) => <Badge color="green">Posted</Badge> },
            {
              key: 'actions',
              label: 'Actions',
              render: (row) => (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => handleViewGRN(row)}
                >
                  <Eye size={16} />
                </Button>
              )
            }
          ]}
          data={filteredGRNs}
        />
      </Card>

      {/* Receive Goods Modal */}
      <Modal
        isOpen={showReceiveModal}
        onClose={() => {
          setShowReceiveModal(false);
          resetForm();
        }}
        title="Receive Goods"
        size="xl"
      >
        <form onSubmit={grnValidation.handleSubmit} className="space-y-4">
          {/* Link to PO (Optional) */}
          <Alert variant="info">
            <p className="text-sm">
              You can link this receipt to an existing Purchase Order or receive goods directly without a PO.
            </p>
          </Alert>

          <div>
            <label className="block text-sm font-medium mb-1">Link to Purchase Order (Optional)</label>
            <Select
              value={selectedPOId}
              onChange={(e) => handlePOSelection(e.target.value)}
            >
              <option value="">-- No PO (Direct Receipt) --</option>
              {pendingPOs.map(po => (
                <option key={po.id} value={po.id}>
                  {po.po_number} - {po.supplier_name}
                </option>
              ))}
            </Select>
          </div>

          {/* Supplier Selection */}
          <div>
            <label className="block text-sm font-medium mb-1">
              Supplier <span className="text-red-500">*</span>
            </label>
            <Select
              {...grnValidation.getFieldProps('supplier_id')}
              error={grnValidation.errors.supplier_id}
              disabled={!!selectedPOId}
            >
              <option value="">Select supplier</option>
              {suppliers.map(supplier => (
                <option key={supplier.id} value={supplier.id}>{supplier.name}</option>
              ))}
            </Select>
            {selectedPOId && <p className="text-xs text-gray-500 mt-1">Supplier auto-filled from PO</p>}
          </div>

          {/* Received Date & Invoice */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium mb-1">
                Received Date <span className="text-red-500">*</span>
              </label>
              <Input
                type="date"
                {...grnValidation.getFieldProps('received_date')}
                error={grnValidation.errors.received_date}
              />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Invoice Number</label>
              <Input
                type="text"
                placeholder="INV-2025-001"
                {...grnValidation.getFieldProps('invoice_number')}
              />
            </div>
          </div>

          {/* Received Items */}
          <div>
            <div className="flex justify-between items-center mb-2">
              <label className="block text-sm font-medium">Received Items</label>
              <Button type="button" variant="secondary" size="sm" onClick={addReceivedItem}>
                <Plus size={16} /> Add Item
              </Button>
            </div>

            <div className="space-y-3 max-h-96 overflow-y-auto">
              {receivedItems.map((item, index) => (
                <div key={index} className="border dark:border-gray-700 rounded p-3 space-y-2">
                  <div className="grid grid-cols-12 gap-2">
                    {/* Product */}
                    <div className="col-span-12 md:col-span-4">
                      <Select
                        value={item.product_id}
                        onChange={(e) => updateReceivedItem(index, 'product_id', e.target.value)}
                        required
                      >
                        <option value="">Select product</option>
                        {products.map(product => (
                          <option key={product.id} value={product.id}>
                            {product.name} {product.generic_name ? `(${product.generic_name})` : ''}
                          </option>
                        ))}
                      </Select>
                    </div>

                    {/* Batch Number */}
                    <div className="col-span-6 md:col-span-3">
                      <Input
                        type="text"
                        placeholder="Batch Number*"
                        value={item.batch_number}
                        onChange={(e) => updateReceivedItem(index, 'batch_number', e.target.value)}
                        required
                      />
                    </div>

                    {/* Expiry Date */}
                    <div className="col-span-6 md:col-span-3">
                      <Input
                        type="date"
                        placeholder="Expiry Date"
                        value={item.expiry_date}
                        onChange={(e) => updateReceivedItem(index, 'expiry_date', e.target.value)}
                      />
                    </div>

                    {/* Remove Button */}
                    <div className="col-span-12 md:col-span-2">
                      {receivedItems.length > 1 && (
                        <Button
                          type="button"
                          variant="danger"
                          size="sm"
                          onClick={() => removeReceivedItem(index)}
                          className="w-full"
                        >
                          Remove
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* Quantities and Prices */}
                  <div className="grid grid-cols-3 gap-2">
                    <Input
                      type="number"
                      placeholder="Quantity*"
                      value={item.received_quantity}
                      onChange={(e) => updateReceivedItem(index, 'received_quantity', e.target.value)}
                      min="1"
                      required
                    />
                    <Input
                      type="number"
                      step="0.01"
                      placeholder="Unit Cost*"
                      value={item.unit_cost}
                      onChange={(e) => updateReceivedItem(index, 'unit_cost', e.target.value)}
                      min="0.01"
                      required
                    />
                    <Input
                      type="number"
                      step="0.01"
                      placeholder="Selling Price*"
                      value={item.selling_price}
                      onChange={(e) => updateReceivedItem(index, 'selling_price', e.target.value)}
                      min="0.01"
                      required
                    />
                  </div>

                  {/* Notes */}
                  <Input
                    type="text"
                    placeholder="Notes (optional)"
                    value={item.notes}
                    onChange={(e) => updateReceivedItem(index, 'notes', e.target.value)}
                  />
                </div>
              ))}
            </div>

            {/* Total Cost */}
            <div className="mt-3 p-3 bg-gray-50 dark:bg-gray-800 rounded">
              <div className="flex justify-between items-center">
                <span className="font-medium">Total Cost:</span>
                <span className="text-xl font-bold">₦{calculateTotalCost().toLocaleString()}</span>
              </div>
            </div>
          </div>

          {/* Notes */}
          <div>
            <label className="block text-sm font-medium mb-1">Notes</label>
            <Input
              type="text"
              placeholder="Additional notes..."
              {...grnValidation.getFieldProps('notes')}
            />
          </div>

          {/* Warning */}
          <Alert variant="warning">
            <p className="text-sm font-medium">
              ⚠️ Posting this goods receipt will immediately update inventory. This action cannot be undone.
            </p>
          </Alert>

          {/* Actions */}
          <div className="flex justify-end gap-2 pt-4">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setShowReceiveModal(false);
                resetForm();
              }}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={grnValidation.isSubmitting}>
              {grnValidation.isSubmitting ? 'Posting...' : 'Post Goods Receipt'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* View GRN Modal */}
      {selectedGRN && (
        <Modal
          isOpen={showViewModal}
          onClose={() => {
            setShowViewModal(false);
            setSelectedGRN(null);
          }}
          title={`Goods Receipt: ${selectedGRN.grn_number}`}
          size="xl"
        >
          <div className="space-y-4">
            {/* GRN Details */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-sm text-gray-600 dark:text-gray-400">Status</label>
                <div className="mt-1"><Badge color="green">Posted</Badge></div>
              </div>
              <div>
                <label className="text-sm text-gray-600 dark:text-gray-400">Supplier</label>
                <p className="font-medium">{selectedGRN.supplier_name}</p>
              </div>
              {selectedGRN.linked_po && (
                <div>
                  <label className="text-sm text-gray-600 dark:text-gray-400">Linked PO</label>
                  <p className="font-medium">{selectedGRN.linked_po.po_number}</p>
                </div>
              )}
              <div>
                <label className="text-sm text-gray-600 dark:text-gray-400">Invoice Number</label>
                <p className="font-medium">{selectedGRN.invoice_number || 'N/A'}</p>
              </div>
              <div>
                <label className="text-sm text-gray-600 dark:text-gray-400">Received Date</label>
                <p className="font-medium">{format(new Date(selectedGRN.received_date), 'MMM dd, yyyy')}</p>
              </div>
              <div>
                <label className="text-sm text-gray-600 dark:text-gray-400">Created</label>
                <p className="font-medium">{format(new Date(selectedGRN.created_at), 'MMM dd, yyyy')}</p>
              </div>
            </div>

            {selectedGRN.notes && (
              <div>
                <label className="text-sm text-gray-600 dark:text-gray-400">Notes</label>
                <p className="font-medium">{selectedGRN.notes}</p>
              </div>
            )}

            {/* Items Table */}
            <div>
              <h3 className="font-medium mb-2">Received Items</h3>
              <Table
                columns={[
                  { key: 'product_name', label: 'Product', render: (row) => (
                    <div>
                      <div className="font-medium">{row.product_name}</div>
                      {row.generic_name && <div className="text-sm text-gray-500">{row.generic_name}</div>}
                      <div className="text-xs text-gray-500">Batch: {row.batch_number}</div>
                    </div>
                  )},
                  { key: 'expiry_date', label: 'Expiry', render: (row) => row.expiry_date ? format(new Date(row.expiry_date), 'MMM dd, yyyy') : 'N/A' },
                  { key: 'received_quantity', label: 'Quantity' },
                  { key: 'unit_cost', label: 'Unit Cost', render: (row) => `₦${row.unit_cost.toLocaleString()}` },
                  { key: 'selling_price', label: 'Selling Price', render: (row) => `₦${row.selling_price.toLocaleString()}` },
                  { key: 'total', label: 'Total Cost', render: (row) => `₦${(row.received_quantity * row.unit_cost).toLocaleString()}` }
                ]}
                data={selectedGRN.items}
              />
            </div>

            {/* Total */}
            <div className="border-t pt-4">
              <div className="flex justify-between items-center">
                <span className="font-medium">Total Cost:</span>
                <span className="text-xl font-bold">₦{selectedGRN.total_received_cost?.toLocaleString() || 0}</span>
              </div>
            </div>

            {/* Close Button */}
            <div className="flex justify-end pt-4 border-t">
              <Button variant="secondary" onClick={() => setShowViewModal(false)}>
                Close
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};

export default GoodsReceiving;
