import React, { useState, useEffect, useCallback } from 'react';
import { Card, Button, Input, Select, Modal, Table, Badge, Alert, ExportButton } from '@/components/common';
import { Plus, Search, Package, AlertTriangle, Calendar, Edit3, TrendingUp, TrendingDown, Scan, ArrowRight, Clock, ChevronDown, ChevronUp } from 'lucide-react';
import db, { generateId, now } from '@/services/database/db';
import { useAuth } from '@/hooks/useAuth';
import { useBarcodeScanner } from '@/hooks/useBarcodeScanner';
import { processAdjustment, ADJUSTMENT_REASONS, ADJUSTMENT_REASON_LABELS, REASON_DIRECTION } from '@/services/stockAdjustment';
import { useFormValidation } from '@/hooks/useFormValidation';
import { ValidationRules } from '@/utils/validation';
import { getFEFORecommendations } from '@/services/reports';
import toast from 'react-hot-toast';

export const Inventory = () => {
  const { userId, branchId, organizationId, user } = useAuth();
  const [inventory, setInventory] = useState([]);
  const [products, setProducts] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [filter, setFilter] = useState('all'); // all, low-stock, expiring
  const [barcodeInput, setBarcodeInput] = useState('');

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
      cost_price: [ValidationRules.required, ValidationRules.positive],
      selling_price: [ValidationRules.required, ValidationRules.positive],
      expiry_date: [ValidationRules.date, ValidationRules.futureDate],
      date_received: [ValidationRules.required, ValidationRules.date],
    },
    async (formValues) => {
      try {
        // Check if batch already exists
        const existing = await db.inventory
          .where({
            branch_id: branchId,
            product_id: formValues.product_id,
            batch_number: formValues.batch_number,
          })
          .first();

        if (existing) {
          // Update existing batch
          await db.inventory.update(existing.id, {
            quantity_in_stock: existing.quantity_in_stock + parseInt(formValues.quantity),
            updated_at: now(),
          });
          toast.success('Stock updated for existing batch');
        } else {
          // Add new batch
          await db.inventory.add({
            id: generateId(),
            branch_id: branchId,
            product_id: formValues.product_id,
            batch_number: formValues.batch_number,
            expiry_date: formValues.expiry_date,
            quantity_in_stock: parseInt(formValues.quantity),
            cost_price: parseFloat(formValues.cost_price),
            selling_price: parseFloat(formValues.selling_price),
            supplier_id: formValues.supplier_id || null,
            date_received: formValues.date_received,
            invoice_number: formValues.invoice_number || null,
            is_active: 1,
            created_at: now(),
            updated_at: now(),
          });
          toast.success('Stock added successfully');
        }

        // Log stock movement
        await db.stock_movements.add({
          id: generateId(),
          branch_id: branchId,
          product_id: formValues.product_id,
          batch_number: formValues.batch_number,
          movement_type: 'in',
          quantity: parseInt(formValues.quantity),
          previous_quantity: existing ? existing.quantity_in_stock : 0,
          new_quantity: existing ? existing.quantity_in_stock + parseInt(formValues.quantity) : parseInt(formValues.quantity),
          reference_type: 'purchase',
          reason: 'Stock received',
          created_at: now(),
          created_by: branchId,
        });

        setShowModal(false);
        inventoryValidation.resetForm();
        setBarcodeInput('');
        loadInventory();
      } catch (error) {
        console.error('Error adding stock:', error);
        toast.error('Failed to add stock');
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
  const [fefoRecommendations, setFefoRecommendations] = useState([]);
  const [showFefoSection, setShowFefoSection] = useState(true);
  const [expandedFefoItems, setExpandedFefoItems] = useState({});

  useEffect(() => {
    if (branchId && organizationId) {
      loadInventory();
      loadProducts();
      loadSuppliers();
      loadFefoRecommendations();
    }
  }, [branchId, organizationId]);

  const loadFefoRecommendations = async () => {
    if (!branchId) return;
    try {
      const recommendations = await getFEFORecommendations(branchId);
      setFefoRecommendations(recommendations);
    } catch (error) {
      console.error('Error loading FEFO recommendations:', error);
    }
  };

  const toggleFefoItem = (productId) => {
    setExpandedFefoItems(prev => ({
      ...prev,
      [productId]: !prev[productId],
    }));
  };

  const loadInventory = async () => {
    if (!branchId) return;

    try {
      const inv = await db.inventory
        .where('branch_id')
        .equals(branchId)
        .and(i => i.is_active === 1)
        .toArray();

      // Enrich with product details
      const enriched = await Promise.all(
        inv.map(async (item) => {
          const product = await db.products.get(item.product_id);
          return {
            ...item,
            product_name: product?.name || 'Unknown',
            generic_name: product?.generic_name || '',
            reorder_level: product?.reorder_level || 10,
          };
        })
      );

      setInventory(enriched);
    } catch (error) {
      console.error('Error loading inventory:', error);
      toast.error('Failed to load inventory');
    }
  };

  const loadProducts = async () => {
    if (!organizationId) return;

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

  const loadSuppliers = async () => {
    if (!organizationId) return;

    try {
      const sups = await db.suppliers
        .where('organization_id')
        .equals(organizationId)
        .filter(p => !p.deleted_at)
        .toArray();
      setSuppliers(sups);
    } catch (error) {
      console.error('Error loading suppliers:', error);
    }
  };

  // Barcode scanner handler
  const handleBarcodeScanned = useCallback((barcode) => {
    // Find product by barcode
    const product = products.find(p =>
      p.barcode === barcode ||
      p.barcode?.toLowerCase() === barcode.toLowerCase()
    );

    if (product) {
      inventoryValidation.setFieldValue('product_id', product.id);
      setBarcodeInput(barcode);
      toast.success(`Product found: ${product.name}`, {
        icon: '✓',
        duration: 2000,
      });
    } else {
      // Try to find in product_barcodes table (alternative barcodes)
      db.product_barcodes
        .where('barcode')
        .equals(barcode)
        .first()
        .then(async (barcodeRecord) => {
          if (barcodeRecord) {
            const prod = await db.products.get(barcodeRecord.product_id);
            if (prod) {
              inventoryValidation.setFieldValue('product_id', prod.id);
              setBarcodeInput(barcode);
              toast.success(`Product found: ${prod.name}`);
            }
          } else {
            toast.error(`No product found for barcode: ${barcode}`);
            setBarcodeInput(barcode);
          }
        });
    }
  }, [products, inventoryValidation]);

  // Initialize barcode scanner (only active when modal is open)
  const {
    isScanning,
    scannerEnabled,
    toggleScanner,
  } = useBarcodeScanner({
    onScan: handleBarcodeScanned,
    minLength: 3,
    maxDelay: 50,
    enabled: showModal, // Only enable scanner when add stock modal is open
  });

  const handleManualBarcodeSearch = () => {
    if (barcodeInput.trim()) {
      handleBarcodeScanned(barcodeInput.trim());
    }
  };


  const getFilteredInventory = () => {
    let filtered = inventory;

    // Apply search
    if (searchTerm) {
      filtered = filtered.filter(item =>
        item.product_name.toLowerCase().includes(searchTerm.toLowerCase()) ||
        item.batch_number.toLowerCase().includes(searchTerm.toLowerCase())
      );
    }

    // Apply filter
    if (filter === 'low-stock') {
      filtered = filtered.filter(item => item.quantity_in_stock <= item.reorder_level);
    } else if (filter === 'expiring') {
      const ninetyDaysFromNow = new Date();
      ninetyDaysFromNow.setDate(ninetyDaysFromNow.getDate() + 90);
      filtered = filtered.filter(item => {
        const expiryDate = new Date(item.expiry_date);
        return expiryDate <= ninetyDaysFromNow && expiryDate > new Date();
      });
    }

    return filtered;
  };

  const getDaysUntilExpiry = (expiryDate) => {
    const today = new Date();
    const expiry = new Date(expiryDate);
    return Math.ceil((expiry - today) / (1000 * 60 * 60 * 24));
  };

  const getStockStatus = (quantity, reorderLevel) => {
    if (quantity === 0) return { variant: 'danger', label: 'Out of Stock' };
    if (quantity <= reorderLevel) return { variant: 'warning', label: 'Low Stock' };
    return { variant: 'success', label: 'In Stock' };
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
      const result = await processAdjustment({
        inventoryId: selectedInventory.id,
        branchId,
        userId,
        adjustmentType: adjustmentData.adjustmentType,
        quantity: parseInt(adjustmentData.quantity),
        reason: adjustmentData.reason,
        notes: adjustmentData.notes,
        referenceNumber: adjustmentData.referenceNumber,
      });

      toast.success(
        `Stock ${result.adjustmentType === 'increase' ? 'increased' : 'decreased'} by ${result.adjustedBy}. New quantity: ${result.newQuantity}`
      );

      setShowAdjustModal(false);
      loadInventory();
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
    { header: 'Batch Number', accessor: 'batch_number' },
    {
      header: 'Stock',
      render: (row) => {
        const status = getStockStatus(row.quantity_in_stock, row.reorder_level);
        return (
          <div className="flex items-center space-x-2">
            <span className="font-medium">{row.quantity_in_stock}</span>
            <Badge variant={status.variant} size="sm">{status.label}</Badge>
          </div>
        );
      },
    },
    {
      header: 'Expiry Date',
      render: (row) => {
        const daysLeft = getDaysUntilExpiry(row.expiry_date);
        const isExpiringSoon = daysLeft <= 90 && daysLeft > 0;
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
    {
      header: 'Cost Price',
      render: (row) => `GHS ${row.cost_price.toFixed(2)}`,
    },
    {
      header: 'Selling Price',
      render: (row) => `GHS ${row.selling_price.toFixed(2)}`,
    },
    {
      header: 'Actions',
      render: (row) => (
        <Button
          size="sm"
          variant="ghost"
          icon={Edit3}
          onClick={() => openAdjustModal(row)}
          title="Adjust Stock"
        >
          Adjust
        </Button>
      ),
    },
  ];

  const filteredInventory = getFilteredInventory();
  const lowStockCount = inventory.filter(i => i.quantity_in_stock <= i.reorder_level).length;
  const expiringCount = inventory.filter(i => {
    const daysLeft = getDaysUntilExpiry(i.expiry_date);
    return daysLeft <= 90 && daysLeft > 0;
  }).length;

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Inventory Management</h1>
        <p className="text-slate-600 dark:text-slate-300 mt-1">Track and manage your stock levels</p>
      </div>

      {/* Alerts */}
      {lowStockCount > 0 && (
        <Alert
          type="warning"
          title="Low Stock Alert"
          message={`${lowStockCount} items are below reorder level.`}
        />
      )}

      {expiringCount > 0 && (
        <Alert
          type="info"
          title="Expiring Products"
          message={`${expiringCount} items will expire in the next 90 days.`}
        />
      )}

      {/* FEFO Recommendations Section */}
      {fefoRecommendations.length > 0 && (
        <Card className="mt-6">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-amber-100 dark:bg-amber-900/30 rounded-lg">
                <Clock className="w-5 h-5 text-amber-600 dark:text-amber-400" />
              </div>
              <div>
                <h3 className="font-semibold text-slate-900 dark:text-white">
                  FEFO Recommendations
                </h3>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  First Expiry, First Out - Sell these batches first to minimize losses
                </p>
              </div>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowFefoSection(!showFefoSection)}
              icon={showFefoSection ? ChevronUp : ChevronDown}
            >
              {showFefoSection ? 'Hide' : 'Show'}
            </Button>
          </div>

          {showFefoSection && (
            <div className="space-y-3">
              {fefoRecommendations.slice(0, 5).map((item) => (
                <div
                  key={item.productId}
                  className={`border rounded-lg overflow-hidden ${
                    item.urgency === 'high'
                      ? 'border-red-200 bg-red-50 dark:bg-red-900/20 dark:border-red-800'
                      : item.urgency === 'medium'
                      ? 'border-amber-200 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-800'
                      : 'border-slate-200 bg-slate-50 dark:bg-slate-800 dark:border-slate-700'
                  }`}
                >
                  <div
                    className="p-4 cursor-pointer"
                    onClick={() => toggleFefoItem(item.productId)}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex-1">
                        <div className="flex items-center gap-2">
                          <h4 className="font-medium text-slate-900 dark:text-white">
                            {item.productName}
                          </h4>
                          <Badge
                            variant={
                              item.urgency === 'high' ? 'danger' :
                              item.urgency === 'medium' ? 'warning' : 'default'
                            }
                            size="sm"
                          >
                            {item.urgency === 'high' ? 'Urgent' :
                             item.urgency === 'medium' ? 'Soon' : 'Normal'}
                          </Badge>
                        </div>
                        {item.genericName && (
                          <p className="text-sm text-slate-500 dark:text-slate-400">
                            {item.genericName}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-4">
                        <div className="text-right">
                          <p className="text-sm text-slate-500 dark:text-slate-400">Priority Batch</p>
                          <p className="font-medium text-slate-900 dark:text-white">
                            {item.priorityBatch.batchNumber}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-sm text-slate-500 dark:text-slate-400">Expires in</p>
                          <p className={`font-bold ${
                            item.priorityBatch.daysUntilExpiry <= 30
                              ? 'text-red-600'
                              : item.priorityBatch.daysUntilExpiry <= 90
                              ? 'text-amber-600'
                              : 'text-green-600'
                          }`}>
                            {item.priorityBatch.daysUntilExpiry} days
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-sm text-slate-500 dark:text-slate-400">Qty to sell</p>
                          <p className="font-bold text-blue-600">
                            {item.priorityBatch.quantity}
                          </p>
                        </div>
                        {expandedFefoItems[item.productId] ? (
                          <ChevronUp className="w-5 h-5 text-slate-400" />
                        ) : (
                          <ChevronDown className="w-5 h-5 text-slate-400" />
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Expanded Details */}
                  {expandedFefoItems[item.productId] && (
                    <div className="border-t border-slate-200 dark:border-slate-700 p-4 bg-white dark:bg-slate-900">
                      <div className="flex items-center gap-2 mb-3">
                        <ArrowRight className="w-4 h-4 text-green-600" />
                        <span className="text-sm font-medium text-slate-700 dark:text-slate-300">
                          Recommended selling order ({item.totalBatches} batches, {item.totalStock} total units)
                        </span>
                      </div>
                      <div className="space-y-2">
                        {/* Priority Batch */}
                        <div className="flex items-center gap-3 p-2 bg-green-50 dark:bg-green-900/20 rounded-lg border border-green-200 dark:border-green-800">
                          <div className="flex items-center justify-center w-6 h-6 bg-green-600 text-white text-xs font-bold rounded-full">
                            1
                          </div>
                          <div className="flex-1">
                            <span className="font-medium text-slate-900 dark:text-white">
                              {item.priorityBatch.batchNumber}
                            </span>
                            <span className="text-slate-500 dark:text-slate-400 mx-2">|</span>
                            <span className="text-sm text-slate-600 dark:text-slate-400">
                              {item.priorityBatch.quantity} units
                            </span>
                          </div>
                          <div className="text-right">
                            <Badge variant="success" size="sm">Sell First</Badge>
                            <p className="text-xs text-slate-500 mt-1">
                              Expires: {new Date(item.priorityBatch.expiryDate).toLocaleDateString()}
                            </p>
                          </div>
                        </div>

                        {/* Other Batches */}
                        {item.otherBatches.map((batch, idx) => (
                          <div
                            key={batch.batchNumber}
                            className="flex items-center gap-3 p-2 bg-slate-100 dark:bg-slate-800 rounded-lg"
                          >
                            <div className="flex items-center justify-center w-6 h-6 bg-slate-400 text-white text-xs font-bold rounded-full">
                              {idx + 2}
                            </div>
                            <div className="flex-1">
                              <span className="font-medium text-slate-700 dark:text-slate-300">
                                {batch.batchNumber}
                              </span>
                              <span className="text-slate-400 mx-2">|</span>
                              <span className="text-sm text-slate-500 dark:text-slate-400">
                                {batch.quantity} units
                              </span>
                            </div>
                            <div className="text-right text-sm text-slate-500">
                              Expires: {new Date(batch.expiryDate).toLocaleDateString()}
                              <span className="ml-2">({batch.daysUntilExpiry} days)</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ))}

              {fefoRecommendations.length > 5 && (
                <p className="text-sm text-center text-slate-500 dark:text-slate-400 pt-2">
                  + {fefoRecommendations.length - 5} more products with multiple batches
                </p>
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
                { value: 'low-stock', label: `Low Stock (${lowStockCount})` },
                { value: 'expiring', label: `Expiring Soon (${expiringCount})` },
              ]}
            />
          </div>
          <div className="flex gap-3">
            <ExportButton
              data={filteredInventory}
              columns={[
                { key: 'product_name', header: 'Product Name' },
                { key: 'batch_number', header: 'Batch Number' },
                { key: 'quantity_in_stock', header: 'Quantity' },
                { key: 'expiry_date', header: 'Expiry Date' },
                { key: 'cost_price', header: 'Cost Price' },
                { key: 'selling_price', header: 'Selling Price' },
                { key: 'date_received', header: 'Date Received' },
              ]}
              filename="inventory"
              sheetName="Inventory"
            />
            <Button variant="primary" icon={Plus} onClick={() => setShowModal(true)}>
              Add Stock
            </Button>
          </div>
        </div>

        <Table columns={columns} data={filteredInventory} />
      </Card>

      {/* Add Stock Modal */}
      <Modal
        isOpen={showModal}
        onClose={() => {
          setShowModal(false);
          inventoryValidation.resetForm();
          setBarcodeInput('');
        }}
        title="Add Stock"
        size="lg"
      >
        <form onSubmit={inventoryValidation.handleSubmit} className="space-y-4">
          {/* Barcode Scanner Input */}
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

          <Select
            label="Product"
            name="product_id"
            value={inventoryValidation.values.product_id}
            onChange={inventoryValidation.handleChange}
            onBlur={inventoryValidation.handleBlur}
            error={inventoryValidation.touched.product_id ? inventoryValidation.errors.product_id : undefined}
            options={[
              { value: '', label: 'Select product' },
              ...products.map(p => ({
                value: p.id,
                label: `${p.name} ${p.generic_name ? `(${p.generic_name})` : ''}`,
              })),
            ]}
            required
          />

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
              label="Cost Price (per unit)"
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
            <Select
              label="Supplier"
              name="supplier_id"
              value={inventoryValidation.values.supplier_id}
              onChange={inventoryValidation.handleChange}
              options={[
                { value: '', label: 'Select supplier (optional)' },
                ...suppliers.map(s => ({
                  value: s.id,
                  label: s.name,
                })),
              ]}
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