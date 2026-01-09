import React, { useState, useEffect } from 'react';
import { Card, Button, Input, Select, Modal, Table, Badge, ExportButton } from '@/components/common';
import { ProductImport, CategoryManager } from '@/components/features';
import { Plus, Search, Edit2, Trash2, Package, Upload, Tag } from 'lucide-react';
import db, { generateId, now } from '@/services/database/db';
import { api, isBackendAvailable } from '@/api/client';
import { useAuth } from '@/hooks/useAuth';
import { createProduct, updateProduct, deleteProduct, bulkImportProducts } from '@/services/products';
import { useFormValidation } from '@/hooks/useFormValidation';
import { ValidationRules } from '@/utils/validation';
import toast from 'react-hot-toast';

export const Products = () => {
  const { userId, organizationId, branchId } = useAuth();
  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showCategoryModal, setShowCategoryModal] = useState(false);
  const [editingProduct, setEditingProduct] = useState(null);

  // Product form validation
  const productValidation = useFormValidation(
    {
      name: '',
      generic_name: '',
      brand: '',
      barcode: '',
      category_id: '',
      dosage_form: '',
      strength: '',
      unit_of_measure: 'Pieces',
      description: '',
      reorder_level: 10,
      requires_prescription: false,
    },
    {
      name: [ValidationRules.required, ValidationRules.minLength(2)],
      category_id: [ValidationRules.required],
      unit_of_measure: [ValidationRules.required],
      barcode: [ValidationRules.barcode],
      reorder_level: [ValidationRules.required, ValidationRules.positive, ValidationRules.integer],
    },
    async (formValues) => {
      try {
        if (editingProduct) {
          await updateProduct(editingProduct.id, formValues, userId, branchId);
          toast.success('Product updated successfully');
        } else {
          await createProduct(organizationId, formValues, userId, branchId);
          toast.success('Product added successfully');
        }

        setShowModal(false);
        setEditingProduct(null);
        productValidation.resetForm();
        loadProducts();
      } catch (error) {
        console.error('Error saving product:', error);
        toast.error('Failed to save product');
      }
    }
  );

  useEffect(() => {
    if (organizationId) {
      loadProducts();
      loadCategories();
    }
  }, [organizationId]);

  const loadProducts = async () => {
    if (!organizationId) return;

    try {
      const allProducts = await db.products
        .where('organization_id')
        .equals(organizationId)
        .filter(p => !p.deleted_at)
        .toArray();
      setProducts(allProducts);
    } catch (error) {
      console.error('Error loading products:', error);
      toast.error('Failed to load products');
    }
  };

  /**
   * Load categories using API-first pattern
   * Fetches from backend API first, caches in IndexedDB, falls back to cache on failure
   */
  const loadCategories = async () => {
    if (!organizationId) return;

    try {
      const backendAvailable = await isBackendAvailable();

      if (backendAvailable) {
        // Fetch from API first
        const response = await api.get('/product-categories', {
          organization_id: organizationId,
        });

        if (response.data && response.data.length > 0) {
          // Update local cache
          await db.product_categories.bulkPut(response.data);
          setCategories(response.data.filter(c => c.is_active === 1));
          return;
        }
      }

      // Fallback to local cache
      const cats = await db.product_categories
        .where('organization_id')
        .equals(organizationId)
        .filter(c => c.is_active === 1)
        .toArray();
      setCategories(cats);
    } catch (error) {
      console.error('Error loading categories from API:', error);

      // Fallback to cache on error
      try {
        const cats = await db.product_categories
          .where('organization_id')
          .equals(organizationId)
          .filter(c => c.is_active === 1)
          .toArray();
        setCategories(cats);
      } catch (cacheError) {
        console.error('Error loading categories from cache:', cacheError);
      }
    }
  };

  const handleEdit = (product) => {
    setEditingProduct(product);
    productValidation.setValues({
      name: product.name,
      generic_name: product.generic_name || '',
      brand: product.brand || '',
      barcode: product.barcode || '',
      category_id: product.category_id || '',
      dosage_form: product.dosage_form || '',
      strength: product.strength || '',
      unit_of_measure: product.unit_of_measure,
      description: product.description || '',
      reorder_level: product.reorder_level,
      requires_prescription: product.requires_prescription === 1,
    });
    setShowModal(true);
  };

  const handleDelete = async (productId) => {
    if (!confirm('Are you sure you want to delete this product?')) return;

    try {
      await deleteProduct(productId, userId, branchId);
      toast.success('Product deleted successfully');
      loadProducts();
    } catch (error) {
      console.error('Error deleting product:', error);
      toast.error('Failed to delete product');
    }
  };

  const handleImportComplete = async (productsData) => {
    try {
      const results = await bulkImportProducts(productsData, organizationId, userId, branchId);

      if (results.success > 0) {
        await loadProducts();
        await loadCategories(); // Reload categories in case new ones were created
      }

      // Show detailed results
      if (results.failed > 0 || results.skipped > 0) {
        toast.error(
          `Imported ${results.success} products. Failed: ${results.failed}, Skipped: ${results.skipped}`,
          { duration: 5000 }
        );
      }

      return results;
    } catch (error) {
      console.error('Import error:', error);
      throw error;
    }
  };

  const filteredProducts = products.filter(p =>
    p.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
    p.generic_name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
    p.barcode?.includes(searchTerm)
  );

  const columns = [
    { header: 'Product Name', accessor: 'name' },
    { header: 'Generic Name', accessor: 'generic_name' },
    { header: 'Brand', accessor: 'brand' },
    { header: 'Barcode', accessor: 'barcode' },
    {
      header: 'Prescription',
      render: (row) => (
        <Badge variant={row.requires_prescription ? 'warning' : 'gray'}>
          {row.requires_prescription ? 'Required' : 'Not Required'}
        </Badge>
      ),
    },
    {
      header: 'Actions',
      render: (row) => (
        <div className="flex space-x-2">
          <button
            onClick={() => handleEdit(row)}
            className="p-2 text-blue-600 hover:bg-blue-50 rounded"
          >
            <Edit2 className="w-4 h-4" />
          </button>
          <button
            onClick={() => handleDelete(row.id)}
            className="p-2 text-red-600 hover:bg-red-50 rounded"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      ),
    },
  ];

  return (
    <div>
        <div className="mb-6">
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Products</h1>
            <p className="text-slate-600 dark:text-slate-300 mt-1">Manage your product catalog</p>
        </div>

        <Card>
            <div className="flex justify-between items-center mb-6">
            <div className="flex-1 max-w-md">
                <Input
                placeholder="Search products..."
                icon={Search}
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                />
            </div>
            <div className="flex gap-3">
              <ExportButton
                data={filteredProducts}
                columns={[
                  { key: 'name', header: 'Product Name' },
                  { key: 'generic_name', header: 'Generic Name' },
                  { key: 'brand', header: 'Brand' },
                  { key: 'barcode', header: 'Barcode' },
                  { key: 'dosage_form', header: 'Dosage Form' },
                  { key: 'strength', header: 'Strength' },
                  { key: 'unit_of_measure', header: 'Unit' },
                  { key: 'reorder_level', header: 'Reorder Level' },
                ]}
                filename="products"
                sheetName="Products"
              />
              <Button
                  variant="secondary"
                  icon={Tag}
                  onClick={() => setShowCategoryModal(true)}
              >
                  Categories
              </Button>
              <Button
                  variant="secondary"
                  icon={Upload}
                  onClick={() => setShowImportModal(true)}
              >
                  Import CSV
              </Button>
              <Button
                  variant="primary"
                  icon={Plus}
                  onClick={() => {
                  setEditingProduct(null);
                  productValidation.resetForm();
                  setShowModal(true);
                  }}
              >
                  Add Product
              </Button>
            </div>
            </div>

            <Table
            columns={columns}
            data={filteredProducts}
            />
        </Card>

        {/* Add/Edit Modal */}
        <Modal
            isOpen={showModal}
            onClose={() => {
            setShowModal(false);
            setEditingProduct(null);
            productValidation.resetForm();
            }}
            title={editingProduct ? 'Edit Product' : 'Add New Product'}
            size="lg"
        >
            <form onSubmit={productValidation.handleSubmit} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
                <Input
                label="Product Name"
                {...productValidation.getFieldProps('name')}
                required
                />
                <Input
                label="Generic Name"
                {...productValidation.getFieldProps('generic_name')}
                />
            </div>

            <div className="grid grid-cols-2 gap-4">
                <Input
                label="Brand/Manufacturer"
                {...productValidation.getFieldProps('brand')}
                />
                <Input
                label="Barcode"
                {...productValidation.getFieldProps('barcode')}
                icon={Package}
                helperText="6-20 alphanumeric characters"
                />
            </div>

            <div className="grid grid-cols-2 gap-4">
                <Select
                label="Category"
                name="category_id"
                value={productValidation.values.category_id}
                onChange={productValidation.handleChange}
                onBlur={productValidation.handleBlur}
                error={productValidation.touched.category_id ? productValidation.errors.category_id : undefined}
                options={[
                    { value: '', label: 'Select category' },
                    ...categories.map(cat => ({
                        value: cat.id,
                        label: cat.name,
                    })),
                ]}
                required
                />
                <Select
                label="Dosage Form"
                name="dosage_form"
                value={productValidation.values.dosage_form}
                onChange={productValidation.handleChange}
                options={[
                    { value: '', label: 'Select dosage form' },
                    { value: 'Tablet', label: 'Tablet' },
                    { value: 'Capsule', label: 'Capsule' },
                    { value: 'Syrup', label: 'Syrup' },
                    { value: 'Injection', label: 'Injection' },
                    { value: 'Cream', label: 'Cream' },
                    { value: 'Drops', label: 'Drops' },
                ]}
                />
            </div>

            <div className="grid grid-cols-2 gap-4">
                <Input
                label="Strength"
                {...productValidation.getFieldProps('strength')}
                placeholder="e.g., 500mg"
                />
                <Select
                label="Unit of Measure"
                name="unit_of_measure"
                value={productValidation.values.unit_of_measure}
                onChange={productValidation.handleChange}
                onBlur={productValidation.handleBlur}
                error={productValidation.touched.unit_of_measure ? productValidation.errors.unit_of_measure : undefined}
                options={[
                    { value: 'Pieces', label: 'Pieces' },
                    { value: 'Bottles', label: 'Bottles' },
                    { value: 'Boxes', label: 'Boxes' },
                    { value: 'Strips', label: 'Strips' },
                    { value: 'Tubes', label: 'Tubes' },
                ]}
                required
                />
            </div>

            <Input
                label="Reorder Level"
                type="number"
                {...productValidation.getFieldProps('reorder_level')}
                required
                helperText="Minimum stock level before reordering"
            />

            <div>
                <label className="flex items-center space-x-2">
                <input
                    type="checkbox"
                    name="requires_prescription"
                    checked={productValidation.values.requires_prescription}
                    onChange={productValidation.handleChange}
                    className="w-4 h-4 text-blue-600 rounded focus:ring-2 focus:ring-blue-500"
                />
                <span className="text-sm font-medium text-slate-700 dark:text-slate-300">
                    Requires Prescription
                </span>
                </label>
            </div>

            <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Description
                </label>
                <textarea
                name="description"
                value={productValidation.values.description}
                onChange={productValidation.handleChange}
                rows="3"
                className="w-full px-4 py-2.5 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                placeholder="Additional product information..."
                />
            </div>

            <div className="flex justify-end space-x-3 pt-4">
                <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                        setShowModal(false);
                        setEditingProduct(null);
                        productValidation.resetForm();
                    }
                }>
                Cancel
                </Button>
                <Button
                    type="submit"
                    variant="primary"
                    disabled={productValidation.isSubmitting}
                >
                    {productValidation.isSubmitting ? 'Saving...' : (editingProduct ? 'Update Product' : 'Add Product')}
                </Button>
            </div>
        </form>
    </Modal>

    {/* Import Products Modal */}
    <ProductImport
        isOpen={showImportModal}
        onClose={() => setShowImportModal(false)}
        onImportComplete={handleImportComplete}
    />

    {/* Category Manager Modal */}
    <CategoryManager
        isOpen={showCategoryModal}
        onClose={() => setShowCategoryModal(false)}
        onCategoriesChanged={loadCategories}
    />
</div>
);
};