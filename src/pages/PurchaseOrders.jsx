import React, { useState, useEffect } from 'react';
import { Card, Button, Input, Select, Modal, Table, Badge, Alert } from '@/components/common';
import { Plus, Search, FileText, Eye, Check, X, Calendar, Package, TrendingUp } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useFormValidation } from '@/hooks/useFormValidation';
import { ValidationRules } from '@/utils/validation';
import {
  createPurchaseOrder,
  getPurchaseOrders,
  getPurchaseOrder,
  approvePurchaseOrder,
  cancelPurchaseOrder,
  PO_STATUS,
  getPOStats
} from '@/services/purchaseOrders';
import db from '@/services/database/db';
import toast from 'react-hot-toast';
import { format } from 'date-fns';

export const PurchaseOrders = () => {
  const { userId, branchId, organizationId } = useAuth();
  const [purchaseOrders, setPurchaseOrders] = useState([]);
  const [products, setProducts] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showViewModal, setShowViewModal] = useState(false);
  const [selectedPO, setSelectedPO] = useState(null);
  const [stats, setStats] = useState(null);

  // PO Items state
  const [poItems, setPoItems] = useState([
    { product_id: '', expected_quantity: '', unit_cost: '', notes: '' }
  ]);

  // PO form validation
  const poValidation = useFormValidation(
    {
      supplier_id: '',
      expected_date: '',
      notes: ''
    },
    {
      supplier_id: [ValidationRules.required]
    },
    async (formValues) => {
      try {
        // Validate items
        if (poItems.length === 0 || !poItems[0].product_id) {
          toast.error('Please add at least one item');
          return;
        }

        // Validate all items
        for (let i = 0; i < poItems.length; i++) {
          const item = poItems[i];
          if (!item.product_id) {
            toast.error(`Item ${i + 1}: Product is required`);
            return;
          }
          if (!item.expected_quantity || item.expected_quantity <= 0) {
            toast.error(`Item ${i + 1}: Quantity must be greater than 0`);
            return;
          }
          if (!item.unit_cost || item.unit_cost <= 0) {
            toast.error(`Item ${i + 1}: Unit cost must be greater than 0`);
            return;
          }
        }

        const result = await createPurchaseOrder(
          {
            organization_id: organizationId,
            branch_id: branchId,
            supplier_id: formValues.supplier_id,
            expected_date: formValues.expected_date || null,
            notes: formValues.notes
          },
          poItems,
          userId
        );

        toast.success(`Purchase Order ${result.po_number} created successfully`);
        setShowCreateModal(false);
        poValidation.resetForm();
        setPoItems([{ product_id: '', expected_quantity: '', unit_cost: '', notes: '' }]);
        loadPurchaseOrders();
        loadStats();
      } catch (error) {
        console.error('Error creating PO:', error);
        toast.error(error.message || 'Failed to create purchase order');
      }
    }
  );

  useEffect(() => {
    if (branchId && organizationId) {
      loadPurchaseOrders();
      loadProducts();
      loadSuppliers();
      loadStats();
    }
  }, [branchId, organizationId, statusFilter]);

  const loadPurchaseOrders = async () => {
    try {
      const pos = await getPurchaseOrders(
        organizationId,
        branchId,
        { status: statusFilter !== 'all' ? statusFilter : null }
      );

      // Enrich with supplier details
      const enriched = await Promise.all(
        pos.map(async (po) => {
          const supplier = await db.suppliers.get(po.supplier_id);
          const items = await db.purchase_order_items
            .where('po_id')
            .equals(po.id)
            .toArray();

          return {
            ...po,
            supplier_name: supplier?.name || 'Unknown',
            items_count: items.length,
            total_items: items.reduce((sum, item) => sum + item.expected_quantity, 0)
          };
        })
      );

      setPurchaseOrders(enriched);
    } catch (error) {
      console.error('Error loading purchase orders:', error);
      toast.error('Failed to load purchase orders');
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

  const loadStats = async () => {
    try {
      const statistics = await getPOStats(organizationId, branchId);
      setStats(statistics);
    } catch (error) {
      console.error('Error loading stats:', error);
    }
  };

  const handleViewPO = async (po) => {
    try {
      const fullPO = await getPurchaseOrder(po.id);

      // Enrich items with product details
      const enrichedItems = await Promise.all(
        fullPO.items.map(async (item) => {
          const product = await db.products.get(item.product_id);
          return {
            ...item,
            product_name: product?.name || 'Unknown',
            generic_name: product?.generic_name || ''
          };
        })
      );

      const supplier = await db.suppliers.get(fullPO.supplier_id);

      setSelectedPO({
        ...fullPO,
        items: enrichedItems,
        supplier_name: supplier?.name || 'Unknown'
      });
      setShowViewModal(true);
    } catch (error) {
      console.error('Error loading PO details:', error);
      toast.error('Failed to load purchase order details');
    }
  };

  const handleApprovePO = async (poId) => {
    if (!confirm('Are you sure you want to approve this purchase order?')) return;

    try {
      await approvePurchaseOrder(poId, userId);
      toast.success('Purchase order approved successfully');
      loadPurchaseOrders();
      loadStats();
      if (showViewModal) {
        handleViewPO({ id: poId });
      }
    } catch (error) {
      console.error('Error approving PO:', error);
      toast.error(error.message || 'Failed to approve purchase order');
    }
  };

  const handleCancelPO = async (poId) => {
    const reason = prompt('Please enter reason for cancellation:');
    if (!reason) return;

    try {
      await cancelPurchaseOrder(poId, userId, reason);
      toast.success('Purchase order cancelled successfully');
      loadPurchaseOrders();
      loadStats();
      if (showViewModal) {
        setShowViewModal(false);
      }
    } catch (error) {
      console.error('Error cancelling PO:', error);
      toast.error(error.message || 'Failed to cancel purchase order');
    }
  };

  const addPOItem = () => {
    setPoItems([...poItems, { product_id: '', expected_quantity: '', unit_cost: '', notes: '' }]);
  };

  const removePOItem = (index) => {
    const newItems = poItems.filter((_, i) => i !== index);
    setPoItems(newItems.length > 0 ? newItems : [{ product_id: '', expected_quantity: '', unit_cost: '', notes: '' }]);
  };

  const updatePOItem = (index, field, value) => {
    const newItems = [...poItems];
    newItems[index][field] = value;
    setPoItems(newItems);
  };

  const getStatusBadge = (status) => {
    const statusConfig = {
      [PO_STATUS.DRAFT]: { color: 'gray', label: 'Draft' },
      [PO_STATUS.SENT]: { color: 'blue', label: 'Sent' },
      [PO_STATUS.PARTIAL]: { color: 'yellow', label: 'Partial' },
      [PO_STATUS.RECEIVED]: { color: 'green', label: 'Received' },
      [PO_STATUS.CANCELLED]: { color: 'red', label: 'Cancelled' }
    };

    const config = statusConfig[status] || { color: 'gray', label: status };
    return <Badge color={config.color}>{config.label}</Badge>;
  };

  const filteredPOs = purchaseOrders.filter(po =>
    po.po_number?.toLowerCase().includes(searchTerm.toLowerCase()) ||
    po.supplier_name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
    po.notes?.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const calculateEstimatedTotal = () => {
    return poItems.reduce((sum, item) => {
      return sum + (parseFloat(item.expected_quantity || 0) * parseFloat(item.unit_cost || 0));
    }, 0);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Purchase Orders</h1>
          <p className="text-gray-600 dark:text-gray-400 mt-1">
            Manage purchase orders and track deliveries
          </p>
        </div>
        <Button onClick={() => setShowCreateModal(true)} leftIcon={<Plus size={20} />}>
          Create Purchase Order
        </Button>
      </div>

      {/* Statistics Cards */}
      {stats && (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <Card className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400">Total POs</p>
                <p className="text-2xl font-bold text-gray-900 dark:text-white">{stats.total}</p>
              </div>
              <FileText className="text-blue-500" size={32} />
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400">Pending</p>
                <p className="text-2xl font-bold text-yellow-600">{stats.sent + stats.partial}</p>
              </div>
              <Package className="text-yellow-500" size={32} />
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400">Received</p>
                <p className="text-2xl font-bold text-green-600">{stats.received}</p>
              </div>
              <Check className="text-green-500" size={32} />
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
              <TrendingUp className="text-purple-500" size={32} />
            </div>
          </Card>
        </div>
      )}

      {/* Filters and Search */}
      <Card className="p-4">
        <div className="flex flex-col md:flex-row gap-4">
          <div className="flex-1">
            <Input
              type="text"
              placeholder="Search by PO number, supplier, notes..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              leftIcon={<Search size={20} />}
            />
          </div>
          <Select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="all">All Status</option>
            <option value={PO_STATUS.DRAFT}>Draft</option>
            <option value={PO_STATUS.SENT}>Sent</option>
            <option value={PO_STATUS.PARTIAL}>Partial</option>
            <option value={PO_STATUS.RECEIVED}>Received</option>
            <option value={PO_STATUS.CANCELLED}>Cancelled</option>
          </Select>
        </div>
      </Card>

      {/* Purchase Orders Table */}
      <Card>
        <Table
          columns={[
            { key: 'po_number', label: 'PO Number' },
            { key: 'supplier_name', label: 'Supplier' },
            { key: 'expected_date', label: 'Expected Date', render: (row) => row.expected_date ? format(new Date(row.expected_date), 'MMM dd, yyyy') : 'N/A' },
            { key: 'items_count', label: 'Items', render: (row) => `${row.items_count} items (${row.total_items} qty)` },
            { key: 'total_estimated_cost', label: 'Total', render: (row) => `₦${row.total_estimated_cost?.toLocaleString() || 0}` },
            { key: 'status', label: 'Status', render: (row) => getStatusBadge(row.status) },
            { key: 'created_at', label: 'Created', render: (row) => format(new Date(row.created_at), 'MMM dd, yyyy') },
            {
              key: 'actions',
              label: 'Actions',
              render: (row) => (
                <div className="flex gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => handleViewPO(row)}
                  >
                    <Eye size={16} />
                  </Button>
                  {row.status === PO_STATUS.DRAFT && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleApprovePO(row.id)}
                    >
                      <Check size={16} />
                    </Button>
                  )}
                  {(row.status === PO_STATUS.DRAFT || row.status === PO_STATUS.SENT) && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleCancelPO(row.id)}
                    >
                      <X size={16} />
                    </Button>
                  )}
                </div>
              )
            }
          ]}
          data={filteredPOs}
        />
      </Card>

      {/* Create PO Modal */}
      <Modal
        isOpen={showCreateModal}
        onClose={() => {
          setShowCreateModal(false);
          poValidation.resetForm();
          setPoItems([{ product_id: '', expected_quantity: '', unit_cost: '', notes: '' }]);
        }}
        title="Create Purchase Order"
        size="xl"
      >
        <form onSubmit={poValidation.handleSubmit} className="space-y-4">
          {/* Supplier Selection */}
          <div>
            <label className="block text-sm font-medium mb-1">
              Supplier <span className="text-red-500">*</span>
            </label>
            <Select
              {...poValidation.getFieldProps('supplier_id')}
              error={poValidation.errors.supplier_id}
            >
              <option value="">Select supplier</option>
              {suppliers.map(supplier => (
                <option key={supplier.id} value={supplier.id}>{supplier.name}</option>
              ))}
            </Select>
          </div>

          {/* Expected Date */}
          <div>
            <label className="block text-sm font-medium mb-1">Expected Delivery Date</label>
            <Input
              type="date"
              {...poValidation.getFieldProps('expected_date')}
            />
          </div>

          {/* PO Items */}
          <div>
            <div className="flex justify-between items-center mb-2">
              <label className="block text-sm font-medium">Items</label>
              <Button type="button" variant="secondary" size="sm" onClick={addPOItem}>
                <Plus size={16} /> Add Item
              </Button>
            </div>

            <div className="space-y-3 max-h-96 overflow-y-auto">
              {poItems.map((item, index) => (
                <div key={index} className="border dark:border-gray-700 rounded p-3 space-y-2">
                  <div className="grid grid-cols-12 gap-2">
                    <div className="col-span-4">
                      <Select
                        value={item.product_id}
                        onChange={(e) => updatePOItem(index, 'product_id', e.target.value)}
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
                    <div className="col-span-3">
                      <Input
                        type="number"
                        placeholder="Quantity"
                        value={item.expected_quantity}
                        onChange={(e) => updatePOItem(index, 'expected_quantity', e.target.value)}
                        min="1"
                        required
                      />
                    </div>
                    <div className="col-span-3">
                      <Input
                        type="number"
                        step="0.01"
                        placeholder="Unit Cost"
                        value={item.unit_cost}
                        onChange={(e) => updatePOItem(index, 'unit_cost', e.target.value)}
                        min="0.01"
                        required
                      />
                    </div>
                    <div className="col-span-2">
                      {poItems.length > 1 && (
                        <Button
                          type="button"
                          variant="danger"
                          size="sm"
                          onClick={() => removePOItem(index)}
                        >
                          <X size={16} />
                        </Button>
                      )}
                    </div>
                  </div>
                  <Input
                    type="text"
                    placeholder="Notes (optional)"
                    value={item.notes}
                    onChange={(e) => updatePOItem(index, 'notes', e.target.value)}
                  />
                </div>
              ))}
            </div>

            {/* Estimated Total */}
            <div className="mt-3 p-3 bg-gray-50 dark:bg-gray-800 rounded">
              <div className="flex justify-between items-center">
                <span className="font-medium">Estimated Total:</span>
                <span className="text-xl font-bold">₦{calculateEstimatedTotal().toLocaleString()}</span>
              </div>
            </div>
          </div>

          {/* Notes */}
          <div>
            <label className="block text-sm font-medium mb-1">Notes</label>
            <Input
              type="text"
              placeholder="Additional notes..."
              {...poValidation.getFieldProps('notes')}
            />
          </div>

          {/* Actions */}
          <div className="flex justify-end gap-2 pt-4">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setShowCreateModal(false);
                poValidation.resetForm();
                setPoItems([{ product_id: '', expected_quantity: '', unit_cost: '', notes: '' }]);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={poValidation.isSubmitting}>
              {poValidation.isSubmitting ? 'Creating...' : 'Create PO'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* View PO Modal */}
      {selectedPO && (
        <Modal
          isOpen={showViewModal}
          onClose={() => {
            setShowViewModal(false);
            setSelectedPO(null);
          }}
          title={`Purchase Order: ${selectedPO.po_number}`}
          size="xl"
        >
          <div className="space-y-4">
            {/* PO Details */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-sm text-gray-600 dark:text-gray-400">Status</label>
                <div className="mt-1">{getStatusBadge(selectedPO.status)}</div>
              </div>
              <div>
                <label className="text-sm text-gray-600 dark:text-gray-400">Supplier</label>
                <p className="font-medium">{selectedPO.supplier_name}</p>
              </div>
              <div>
                <label className="text-sm text-gray-600 dark:text-gray-400">Expected Date</label>
                <p className="font-medium">
                  {selectedPO.expected_date ? format(new Date(selectedPO.expected_date), 'MMM dd, yyyy') : 'N/A'}
                </p>
              </div>
              <div>
                <label className="text-sm text-gray-600 dark:text-gray-400">Created</label>
                <p className="font-medium">{format(new Date(selectedPO.created_at), 'MMM dd, yyyy')}</p>
              </div>
            </div>

            {selectedPO.notes && (
              <div>
                <label className="text-sm text-gray-600 dark:text-gray-400">Notes</label>
                <p className="font-medium">{selectedPO.notes}</p>
              </div>
            )}

            {/* Items Table */}
            <div>
              <h3 className="font-medium mb-2">Items</h3>
              <Table
                columns={[
                  { key: 'product_name', label: 'Product', render: (row) => (
                    <div>
                      <div className="font-medium">{row.product_name}</div>
                      {row.generic_name && <div className="text-sm text-gray-500">{row.generic_name}</div>}
                    </div>
                  )},
                  { key: 'expected_quantity', label: 'Expected' },
                  { key: 'received_quantity', label: 'Received' },
                  { key: 'unit_cost', label: 'Unit Cost', render: (row) => `₦${row.unit_cost.toLocaleString()}` },
                  { key: 'total', label: 'Total', render: (row) => `₦${(row.expected_quantity * row.unit_cost).toLocaleString()}` },
                  { key: 'status', label: 'Status', render: (row) => (
                    <Badge color={row.status === 'received' ? 'green' : row.status === 'partial' ? 'yellow' : 'gray'}>
                      {row.status}
                    </Badge>
                  )}
                ]}
                data={selectedPO.items}
              />
            </div>

            {/* Total */}
            <div className="border-t pt-4">
              <div className="flex justify-between items-center">
                <span className="font-medium">Total:</span>
                <span className="text-xl font-bold">₦{selectedPO.total_estimated_cost?.toLocaleString() || 0}</span>
              </div>
            </div>

            {/* Actions */}
            <div className="flex justify-end gap-2 pt-4 border-t">
              {selectedPO.status === PO_STATUS.DRAFT && (
                <Button onClick={() => handleApprovePO(selectedPO.id)}>
                  Approve PO
                </Button>
              )}
              {(selectedPO.status === PO_STATUS.DRAFT || selectedPO.status === PO_STATUS.SENT) && (
                <Button variant="danger" onClick={() => handleCancelPO(selectedPO.id)}>
                  Cancel PO
                </Button>
              )}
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

export default PurchaseOrders;
