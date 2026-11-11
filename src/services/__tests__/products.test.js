import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockProduct } from '../../test/utils';
import {
  getProducts,
  getProduct,
  createProduct,
  updateProduct,
  deleteProduct,
  bulkImportProducts,
} from '../products';

// Mock the api client
vi.mock('../../api/client', () => ({
  api: {
    products: {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    post: vi.fn(),
    get: vi.fn(),
  },
}));

import { api } from '../../api/client';

describe('Products Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('getProducts', () => {
    it('should fetch products successfully', async () => {
      const mockProducts = [
        createMockProduct({ id: 1, name: 'Product 1' }),
        createMockProduct({ id: 2, name: 'Product 2' }),
      ];
      api.products.list.mockResolvedValue({ data: mockProducts });

      const result = await getProducts('org-1');

      expect(api.products.list).toHaveBeenCalledWith({
        search: undefined,
        category_id: undefined,
        is_active: 1,
        limit: 1000,
      });
      expect(result).toEqual(mockProducts);
    });

    it('should apply search and category filters', async () => {
      api.products.list.mockResolvedValue({ data: [] });

      await getProducts('org-1', {
        searchTerm: 'aspirin',
        categoryId: 5,
        isActive: 0,
      });

      expect(api.products.list).toHaveBeenCalledWith({
        search: 'aspirin',
        category_id: 5,
        is_active: 0,
        limit: 1000,
      });
    });

    it('should return empty array on no data', async () => {
      api.products.list.mockResolvedValue({ data: null });

      const result = await getProducts('org-1');

      expect(result).toEqual([]);
    });

    it('should propagate errors', async () => {
      api.products.list.mockRejectedValue(new Error('Network error'));

      await expect(getProducts('org-1')).rejects.toThrow('Network error');
    });
  });

  describe('getProduct', () => {
    it('should fetch a single product', async () => {
      const mockProduct = createMockProduct();
      api.products.get.mockResolvedValue({ data: mockProduct });

      const result = await getProduct(1);

      expect(api.products.get).toHaveBeenCalledWith(1);
      expect(result).toEqual(mockProduct);
    });

    it('should return null for 404 errors', async () => {
      const error = new Error('Not found');
      error.status = 404;
      api.products.get.mockRejectedValue(error);

      const result = await getProduct(999);

      expect(result).toBeNull();
    });

    it('should propagate non-404 errors', async () => {
      const error = new Error('Server error');
      error.status = 500;
      api.products.get.mockRejectedValue(error);

      await expect(getProduct(1)).rejects.toThrow('Server error');
    });
  });

  describe('createProduct', () => {
    it('should create a product successfully', async () => {
      const productData = {
        name: 'New Product',
        sku: 'NEW-001',
        unit_price: 15.0,
      };
      const createdProduct = createMockProduct({ ...productData, id: 10 });
      api.products.create.mockResolvedValue({ data: createdProduct });

      const result = await createProduct('org-1', productData);

      expect(api.products.create).toHaveBeenCalledWith(productData);
      expect(result.id).toBe(10);
    });

    it('should propagate creation errors', async () => {
      api.products.create.mockRejectedValue(new Error('Duplicate SKU'));

      await expect(createProduct('org-1', { sku: 'DUP-001' })).rejects.toThrow(
        'Duplicate SKU'
      );
    });
  });

  describe('updateProduct', () => {
    it('should update a product successfully', async () => {
      const updateData = { name: 'Updated Name', unit_price: 20.0 };
      const updatedProduct = createMockProduct({ ...updateData, id: 1 });
      api.products.update.mockResolvedValue({ data: updatedProduct });

      const result = await updateProduct(1, updateData);

      expect(api.products.update).toHaveBeenCalledWith(1, updateData);
      expect(result.name).toBe('Updated Name');
    });
  });

  describe('deleteProduct', () => {
    it('should delete a product successfully', async () => {
      api.products.delete.mockResolvedValue({});

      const result = await deleteProduct(1);

      expect(api.products.delete).toHaveBeenCalledWith(1);
      expect(result).toBe(true);
    });

    it('should propagate deletion errors', async () => {
      api.products.delete.mockRejectedValue(new Error('Cannot delete'));

      await expect(deleteProduct(1)).rejects.toThrow('Cannot delete');
    });
  });

  describe('bulkImportProducts', () => {
    const rows = [
      { row: 2, name: 'Product 1', quantity: '10' },
      { row: 3, name: 'Product 2' },
    ];
    const plan = { imported: false, summary: { productsToCreate: 2 }, errors: [], warnings: [] };

    it('checks the rows without importing them (dry run)', async () => {
      api.post.mockResolvedValue({ data: plan });

      const result = await bulkImportProducts(rows, { dryRun: true, fileName: 'stock.csv' });

      expect(api.post).toHaveBeenCalledWith('/products/bulk', { products: rows, dryRun: true, fileName: 'stock.csv', pcMonthFirst: false });
      expect(result).toEqual(plan);
    });

    it('imports the rows', async () => {
      api.post.mockResolvedValue({ data: { ...plan, imported: true } });

      const result = await bulkImportProducts(rows, { fileName: 'stock.csv' });

      expect(api.post).toHaveBeenCalledWith('/products/bulk', { products: rows, dryRun: false, fileName: 'stock.csv', pcMonthFirst: false });
      expect(result.imported).toBe(true);
    });

    it('refuses an empty file before calling the API', async () => {
      await expect(bulkImportProducts([])).rejects.toThrow('The file has no product rows');
      await expect(bulkImportProducts(null)).rejects.toThrow('The file has no product rows');
      expect(api.post).not.toHaveBeenCalled();
    });

    it('passes on a refused import with its row-by-row problems', async () => {
      const refusal = Object.assign(new Error('1 row(s) have problems'), {
        code: 'IMPORT_INVALID',
        status: 422,
        details: { ...plan, errors: [{ row: 3, message: 'Product name is required' }] },
      });
      api.post.mockRejectedValue(refusal);

      await expect(bulkImportProducts(rows)).rejects.toMatchObject({ code: 'IMPORT_INVALID', details: refusal.details });
    });
  });
});
