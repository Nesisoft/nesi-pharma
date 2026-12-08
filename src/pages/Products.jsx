import React, { useState, useEffect } from 'react';
import { Card, Button, Input, Select, Modal, Table, Badge, ExportButton } from '@/components/common';
import { ProductImport, CategoryManager } from '@/components/features';
import { Plus, Search, Edit2, Trash2, Package, Upload, Tag, Loader2 } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useDataService } from '@/hooks/useDataAccess';
import { useServerList } from '@/hooks/useServerList';
import { Pager } from '@/components/common/Pager';
import { useFormValidation } from '@/hooks/useFormValidation';
import { useStockSettings } from '@/hooks/useStockSettings';
import { ValidationRules } from '@/utils/validation';
import toast from 'react-hot-toast';
import { MedicineClassBadge } from '@/components/features/MedicineClassBadge';
import { MEDICINE_CLASSES, STORAGE_CONDITIONS } from '@/utils/medicineClasses';
import { PackSizesEditor } from '@/components/features/PackSizesEditor';
import { ProductPhotoField } from '@/components/features/ProductPhotoField';
import { AttachmentImage } from '@/components/features/AttachmentImage';
import { uploadAttachment } from '@/services/attachments';
import { packsProblem, packLabel, packRow, packsForApi, showsBranchPackPrices } from '@/utils/packSizes';
import { listActiveBranches } from '@/services/branches';
import { useCloudLock } from '@/hooks/useCloudLock';
import { CloudLockNotice } from '@/components/cloud/CloudLockNotice';

// The smallest unit stock is counted in (pack sizes hold a number of it)
const UNITS_OF_MEASURE = ['Pieces', 'Tablets', 'Capsules', 'Bottles', 'Sachets', 'Tubes', 'Vials', 'Ampoules', 'Strips', 'Boxes'];

export const Products = () => {
  const { organizationId, branchId, hasPermission } = useAuth();
  const canImport = hasPermission('products.create');
  // On a PC that joined the cloud, products are saved there first: locked
  // while it can't be reached (an import of stock only still works)
  const cloudLock = useCloudLock();
  const locked = cloudLock.locked;
  // Pack sizes of the product in the form (1.5.0)
  const [packRows, setPackRows] = useState([]);
  // The pharmacy's active branches: with more than one, the form also sets
  // the pack prices of the user's own branch (2026-12-04)
  const [activeBranches, setActiveBranches] = useState([]);
  useEffect(() => {
    let current = true;
    listActiveBranches()
      .then((rows) => current && setActiveBranches(rows))
      .catch(() => current && setActiveBranches([]));
    return () => {
      current = false;
    };
  }, []);
  // Its photo (1.5.0): an existing product's, or one chosen for a new product
  const [productPhoto, setProductPhoto] = useState(null);
  const [pendingPhoto, setPendingPhoto] = useState(null);
  const setPhotoPending = (next) => {
    setPendingPhoto((current) => {
      if (current?.url && current.url !== next?.url) URL.revokeObjectURL(current.url);
      return next;
    });
  };
  const canEditPhotos = hasPermission('products.edit') || hasPermission('products.create');
  const productsService = useDataService('products');
  const categoriesService = useDataService('productCategories');

  // One page of products from the server (search, paging and name order
  // there; deleted products are never listed)
  const productList = useServerList('/products', { params: { sort: 'name' }, enabled: Boolean(organizationId) });
  const { rows: products, searchTerm, setSearchTerm, loading: isLoading, reload: loadProducts } = productList;
  const [categories, setCategories] = useState([]);
  const [showModal, setShowModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showCategoryModal, setShowCategoryModal] = useState(false);
  const [editingProduct, setEditingProduct] = useState(null);
  // The column for this branch's pack prices, named after the branch, or none
  const packBranchName =
    branchId && showsBranchPackPrices(activeBranches.length, editingProduct?.packs)
      ? activeBranches.find((branch) => branch.id === branchId)?.name || 'this branch'
      : null;
  // A new product starts with Settings > System "Default Reorder Level"
  // (resetForm, used before Add Product opens, reads it each time)
  const { defaultReorderLevel } = useStockSettings();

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
      reorder_level: defaultReorderLevel,
      // Medicine class (1.5.0, backend constants/medicineClasses.js)
      medicine_class: 'OTC',
      controlled_drug: false,
      manufacturer: '',
      fda_registration_number: '',
      storage_condition: '',
    },
    {
      name: [ValidationRules.required, ValidationRules.minLength(2)],
      category_id: [ValidationRules.required],
      unit_of_measure: [ValidationRules.required],
      barcode: [ValidationRules.barcode],
      // 0: warn only when it runs out (constants/stockLevels.js)
      reorder_level: [ValidationRules.required, ValidationRules.nonNegative, ValidationRules.integer],
    },
    async (formValues) => {
      try {
        // Note: organization_id is derived from JWT on backend
        const packs = packsForApi(packRows, { withBranchPrices: Boolean(packBranchName) });
        const problem = packsProblem(packs, formValues.unit_of_measure);
        if (problem) {
          toast.error(problem);
          return;
        }
        const productData = {
          ...formValues,
          controlled_drug: Boolean(formValues.controlled_drug),
          packs,
        };

        if (editingProduct) {
          await productsService.update(editingProduct.id, productData);
          toast.success('Product updated successfully');
        } else {
          const created = await productsService.create(productData);
          // Then its photo, chosen before it existed
          if (pendingPhoto && created?.id) {
            try {
              await uploadAttachment({ entityType: 'product', entityId: created.id, kind: 'photo', picture: pendingPhoto.picture, fileName: pendingPhoto.fileName });
            } catch (photoError) {
              toast.error(`The product was added, but its photo wasn't saved: ${photoError.message}. Add it with Edit.`, { duration: 8000 });
            }
          }
          toast.success('Product added successfully');
        }

        setShowModal(false);
        setEditingProduct(null);
        setPhotoPending(null);
        productValidation.resetForm();
        loadProducts();
      } catch (error) {
        console.error('Error saving product:', error);
        toast.error(error.message || 'Failed to save product');
      }
    }
  );

  useEffect(() => {
    if (productList.error) toast.error(productList.error.message || 'Failed to load products');
  }, [productList.error]);

  /**
   * Load categories from API (tier-aware via dataService)
   * Note: organization_id is derived from JWT on backend
   */
  const loadCategories = async () => {
    if (!categoriesService) return;

    try {
      // No need to send organization_id - backend derives from JWT
      const cats = await categoriesService.list();
      setCategories(cats.filter(c => c.is_active === 1));
    } catch (error) {
      console.error('Error loading categories:', error);
      setCategories([]);
    }
  };

  useEffect(() => {
    if (organizationId && categoriesService) {
      loadCategories();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadCategories is redefined every render
  }, [organizationId, categoriesService]);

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
      medicine_class: product.medicine_class || (product.requires_prescription ? 'POM' : 'OTC'),
      controlled_drug: Number(product.controlled_drug) === 1,
      manufacturer: product.manufacturer || '',
      fda_registration_number: product.fda_registration_number || '',
      storage_condition: product.storage_condition || '',
    });
    setPackRows((product.packs || []).map(packRow));
    setProductPhoto(product.photo || null);
    setPhotoPending(null);
    setShowModal(true);
  };

  const handleDelete = async (productId) => {
    if (!confirm('Are you sure you want to delete this product?')) return;

    try {
      await productsService.remove(productId);
      toast.success('Product deleted successfully');
      loadProducts();
    } catch (error) {
      console.error('Error deleting product:', error);
      toast.error(error.message || 'Failed to delete product');
    }
  };

  // After a CSV import: show the new products and categories
  const handleImported = () => {
    loadProducts();
    loadCategories();
  };

  // The server searched name, generic name, brand and barcode
  const filteredProducts = products;

  const columns = [
    {
      header: 'Product Name',
      accessor: 'name',
      render: (row) => (
        <span className="flex items-center gap-2">
          {row.photo && (
            <AttachmentImage attachment={row.photo} thumbnail alt="" className="h-9 w-9 flex-shrink-0 rounded object-cover border border-slate-200 dark:border-slate-700" />
          )}
          {row.name}
        </span>
      ),
    },
    { header: 'Generic Name', accessor: 'generic_name' },
    { header: 'Brand', accessor: 'brand' },
    { header: 'Barcode', accessor: 'barcode' },
    {
      header: 'Class',
      render: (row) => <MedicineClassBadge product={row} showOtc />,
    },
    {
      header: 'Unit / Packs',
      render: (row) => (
        <span className="text-sm">
          {row.unit_of_measure || 'Unit'}
          {row.packs?.length > 0 && (
            <span className="block text-xs text-slate-500">{row.packs.map(packLabel).join(', ')}</span>
          )}
        </span>
      ),
    },
    {
      header: 'Actions',
      render: (row) => (
        <div className="flex space-x-2">
          <button
            onClick={() => handleEdit(row)}
            className="p-2 text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/30 rounded"
          >
            <Edit2 className="w-4 h-4" />
          </button>
          <button
            onClick={() => handleDelete(row.id)}
            disabled={locked}
            title={locked ? cloudLock.message : undefined}
            aria-label="Delete product"
            className="p-2 text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30 rounded disabled:opacity-40 disabled:cursor-not-allowed"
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

      {locked && (
        <div className="mb-4">
          <CloudLockNotice lock={cloudLock} />
        </div>
      )}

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
              fetchRows={productList.fetchAll}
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
              disabled={locked}
            >
              Categories
            </Button>
            {canImport && (
              <Button
                variant="secondary"
                icon={Upload}
                onClick={() => setShowImportModal(true)}
              >
                Import CSV
              </Button>
            )}
            <Button
              variant="primary"
              icon={Plus}
              disabled={locked}
              onClick={() => {
                setEditingProduct(null);
                productValidation.resetForm();
                setPackRows([]);
                setProductPhoto(null);
                setPhotoPending(null);
                setShowModal(true);
              }}
            >
              Add Product
            </Button>
          </div>
        </div>

        {isLoading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
            <span className="ml-2 text-slate-600 dark:text-slate-400">Loading products...</span>
          </div>
        ) : (
          <>
            <Table
              columns={columns}
              data={filteredProducts}
            />
            <Pager {...productList.pagerProps} />
          </>
        )}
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
              label="Brand"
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
                ...UNITS_OF_MEASURE,
                // A unit typed in elsewhere (a CSV import) stays choosable
                ...(productValidation.values.unit_of_measure && !UNITS_OF_MEASURE.includes(productValidation.values.unit_of_measure)
                  ? [productValidation.values.unit_of_measure]
                  : []),
              ].map((unit) => ({ value: unit, label: unit }))}
              required
            />
          </div>

          <ProductPhotoField
            productId={editingProduct?.id || null}
            photo={productPhoto}
            pending={pendingPhoto}
            onPendingChange={setPhotoPending}
            onChanged={(photo) => {
              setProductPhoto(photo);
              loadProducts();
            }}
            canEdit={canEditPhotos}
          />

          <PackSizesEditor
            rows={packRows}
            onChange={setPackRows}
            unitName={productValidation.values.unit_of_measure}
            canEditPrices={hasPermission('inventory.edit_prices')}
            branchName={packBranchName}
          />

          <Input
            label="Reorder Level"
            type="number"
            {...productValidation.getFieldProps('reorder_level')}
            required
            helperText="Stock at or below this level shows as low. 0: warn only when it runs out."
          />

          {/* Who may supply it (Ghana's Pharmacy Act classes) */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4" data-testid="medicine-class-fields">
            <Select
              label="Class"
              name="medicine_class"
              value={productValidation.values.medicine_class}
              onChange={productValidation.handleChange}
              options={Object.entries(MEDICINE_CLASSES).map(([value, info]) => ({ value, label: `${info.label} - ${info.act}` }))}
            />
            <Select
              label="Storage"
              name="storage_condition"
              value={productValidation.values.storage_condition}
              onChange={productValidation.handleChange}
              options={[{ value: '', label: 'Not set' }, ...Object.entries(STORAGE_CONDITIONS).map(([value, label]) => ({ value, label }))]}
            />
            <Input label="Manufacturer" name="manufacturer" value={productValidation.values.manufacturer} onChange={productValidation.handleChange} />
            <Input label="FDA registration number" name="fda_registration_number" value={productValidation.values.fda_registration_number} onChange={productValidation.handleChange} />
          </div>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              name="controlled_drug"
              checked={productValidation.values.controlled_drug}
              onChange={productValidation.handleChange}
              className="mt-1 w-4 h-4 text-blue-600 rounded focus:ring-2 focus:ring-blue-500"
            />
            <span>
              <span className="block text-sm font-medium text-slate-700 dark:text-slate-300">Controlled drug</span>
              <span className="block text-xs text-slate-500">Narcotics and psychotropics: sold like prescription-only medicines.</span>
            </span>
          </label>
          <p className="text-xs text-slate-500">
            At the till, prescription-only and controlled items need a prescription that lists them or a pharmacist; pharmacy medicines need a pharmacist.
          </p>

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
              }}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={productValidation.isSubmitting || locked}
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
        onImported={handleImported}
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
