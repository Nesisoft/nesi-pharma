/**
 * Category Manager Component
 *
 * Manages product categories with API-first pattern.
 * - Creates categories via API first, then updates local cache
 * - Fetches categories from API and caches in IndexedDB
 */

import React, { useState, useEffect } from 'react';
import { Button, Input, Modal } from '@/components/common';
import { Plus, Edit2, Trash2, Tag, X, Check, Loader2 } from 'lucide-react';
import { api, isBackendAvailable } from '@/api/client';
import db, { generateId, now } from '@/services/database/db';
import { useAuth } from '@/hooks/useAuth';
import toast from 'react-hot-toast';

export const CategoryManager = ({ isOpen, onClose, onCategoriesChanged }) => {
  const { organizationId } = useAuth();
  const [categories, setCategories] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [editingId, setEditingId] = useState(null);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [isAdding, setIsAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (isOpen && organizationId) {
      loadCategories();
    }
  }, [isOpen, organizationId]);

  /**
   * Load categories using API-first pattern
   */
  const loadCategories = async () => {
    setIsLoading(true);
    try {
      const backendAvailable = await isBackendAvailable();

      if (backendAvailable) {
        // Fetch from API
        const response = await api.get('/product-categories', {
          organization_id: organizationId,
        });

        if (response.data) {
          // Update local cache
          await db.product_categories.bulkPut(response.data);
          setCategories(response.data.filter(c => c.is_active === 1));
          return;
        }
      }

      // Fallback to local cache
      const cached = await db.product_categories
        .where('organization_id')
        .equals(organizationId)
        .filter(c => c.is_active === 1)
        .toArray();
      setCategories(cached);
    } catch (error) {
      console.error('Error loading categories:', error);

      // Fallback to cache on error
      try {
        const cached = await db.product_categories
          .where('organization_id')
          .equals(organizationId)
          .filter(c => c.is_active === 1)
          .toArray();
        setCategories(cached);
      } catch (cacheError) {
        console.error('Cache fallback failed:', cacheError);
        toast.error('Failed to load categories');
      }
    } finally {
      setIsLoading(false);
    }
  };

  /**
   * Create a new category - API first, then cache
   */
  const handleCreate = async () => {
    if (!newName.trim()) {
      toast.error('Category name is required');
      return;
    }

    setIsSaving(true);
    try {
      const backendAvailable = await isBackendAvailable();
      const timestamp = now();

      const categoryData = {
        id: generateId(),
        organization_id: organizationId,
        name: newName.trim(),
        description: newDescription.trim() || null,
        is_active: 1,
        created_at: timestamp,
        updated_at: timestamp,
      };

      if (backendAvailable) {
        // Create via API
        const response = await api.post('/product-categories', categoryData);

        if (response.data) {
          // Cache the response
          await db.product_categories.put(response.data);
          setCategories([...categories, response.data]);
          toast.success('Category created successfully');
        }
      } else {
        // Offline - save to cache with pending sync flag
        const offlineData = {
          ...categoryData,
          _pending_sync: true,
        };
        await db.product_categories.put(offlineData);
        setCategories([...categories, offlineData]);
        toast.success('Category saved locally (will sync when online)');
      }

      // Reset form
      setNewName('');
      setNewDescription('');
      setIsAdding(false);
      onCategoriesChanged?.();
    } catch (error) {
      console.error('Error creating category:', error);
      toast.error(error.message || 'Failed to create category');
    } finally {
      setIsSaving(false);
    }
  };

  /**
   * Update a category - API first, then cache
   */
  const handleUpdate = async (categoryId) => {
    if (!editName.trim()) {
      toast.error('Category name is required');
      return;
    }

    setIsSaving(true);
    try {
      const backendAvailable = await isBackendAvailable();
      const timestamp = now();

      const updateData = {
        name: editName.trim(),
        description: editDescription.trim() || null,
        updated_at: timestamp,
      };

      if (backendAvailable) {
        // Update via API
        const response = await api.put(`/product-categories/${categoryId}`, updateData);

        if (response.data) {
          // Update cache
          await db.product_categories.put(response.data);
          setCategories(categories.map(c => c.id === categoryId ? response.data : c));
          toast.success('Category updated successfully');
        }
      } else {
        // Offline - update cache with pending sync flag
        const existing = await db.product_categories.get(categoryId);
        const offlineData = {
          ...existing,
          ...updateData,
          _pending_sync: true,
        };
        await db.product_categories.put(offlineData);
        setCategories(categories.map(c => c.id === categoryId ? offlineData : c));
        toast.success('Category updated locally (will sync when online)');
      }

      setEditingId(null);
      setEditName('');
      setEditDescription('');
      onCategoriesChanged?.();
    } catch (error) {
      console.error('Error updating category:', error);
      toast.error(error.message || 'Failed to update category');
    } finally {
      setIsSaving(false);
    }
  };

  /**
   * Delete (deactivate) a category - API first, then cache
   */
  const handleDelete = async (categoryId) => {
    // Check if category has products
    const productCount = await db.products
      .where('category_id')
      .equals(categoryId)
      .count();

    if (productCount > 0) {
      toast.error(`Cannot delete category with ${productCount} product(s). Reassign products first.`);
      return;
    }

    if (!confirm('Are you sure you want to delete this category?')) {
      return;
    }

    setIsSaving(true);
    try {
      const backendAvailable = await isBackendAvailable();

      if (backendAvailable) {
        // Soft delete via API
        await api.delete(`/product-categories/${categoryId}`);

        // Update cache
        const existing = await db.product_categories.get(categoryId);
        if (existing) {
          await db.product_categories.put({ ...existing, is_active: 0, deleted_at: now() });
        }

        toast.success('Category deleted successfully');
      } else {
        // Offline - mark for deletion in cache
        const existing = await db.product_categories.get(categoryId);
        if (existing) {
          await db.product_categories.put({
            ...existing,
            is_active: 0,
            deleted_at: now(),
            _pending_sync: true,
          });
        }
        toast.success('Category marked for deletion (will sync when online)');
      }

      setCategories(categories.filter(c => c.id !== categoryId));
      onCategoriesChanged?.();
    } catch (error) {
      console.error('Error deleting category:', error);
      toast.error(error.message || 'Failed to delete category');
    } finally {
      setIsSaving(false);
    }
  };

  const startEdit = (category) => {
    setEditingId(category.id);
    setEditName(category.name);
    setEditDescription(category.description || '');
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditName('');
    setEditDescription('');
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Manage Product Categories"
      size="lg"
    >
      <div className="space-y-4">
        {/* Add New Category */}
        {!isAdding ? (
          <Button
            variant="secondary"
            icon={Plus}
            onClick={() => setIsAdding(true)}
            className="w-full"
          >
            Add New Category
          </Button>
        ) : (
          <div className="p-4 bg-blue-50 dark:bg-blue-900/20 rounded-lg border border-blue-200 dark:border-blue-800">
            <h4 className="font-medium text-blue-900 dark:text-blue-100 mb-3">New Category</h4>
            <div className="space-y-3">
              <Input
                placeholder="Category name *"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                autoFocus
              />
              <Input
                placeholder="Description (optional)"
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
              />
              <div className="flex justify-end gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setIsAdding(false);
                    setNewName('');
                    setNewDescription('');
                  }}
                  disabled={isSaving}
                >
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={handleCreate}
                  disabled={isSaving || !newName.trim()}
                >
                  {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Save'}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Categories List */}
        <div className="border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden">
          {isLoading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="w-6 h-6 animate-spin text-blue-500" />
              <span className="ml-2 text-slate-600 dark:text-slate-400">Loading categories...</span>
            </div>
          ) : categories.length === 0 ? (
            <div className="text-center py-12 text-slate-500 dark:text-slate-400">
              <Tag className="w-12 h-12 mx-auto mb-3 opacity-30" />
              <p>No categories found</p>
              <p className="text-sm">Add your first category above</p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-700 max-h-96 overflow-y-auto">
              {categories.map((category) => (
                <div
                  key={category.id}
                  className="p-4 hover:bg-slate-50 dark:hover:bg-slate-800/50"
                >
                  {editingId === category.id ? (
                    // Edit Mode
                    <div className="space-y-3">
                      <Input
                        placeholder="Category name *"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        autoFocus
                      />
                      <Input
                        placeholder="Description (optional)"
                        value={editDescription}
                        onChange={(e) => setEditDescription(e.target.value)}
                      />
                      <div className="flex justify-end gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={cancelEdit}
                          disabled={isSaving}
                        >
                          <X className="w-4 h-4" />
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => handleUpdate(category.id)}
                          disabled={isSaving || !editName.trim()}
                        >
                          {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    // View Mode
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="flex items-center gap-2">
                          <Tag className="w-4 h-4 text-slate-400" />
                          <span className="font-medium text-slate-900 dark:text-white">
                            {category.name}
                          </span>
                          {category._pending_sync && (
                            <span className="text-xs px-1.5 py-0.5 bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400 rounded">
                              Pending sync
                            </span>
                          )}
                        </div>
                        {category.description && (
                          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 ml-6">
                            {category.description}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => startEdit(category)}
                          className="p-2 text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/30 rounded"
                          title="Edit"
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleDelete(category.id)}
                          className="p-2 text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30 rounded"
                          title="Delete"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex justify-end pt-4 border-t border-slate-200 dark:border-slate-700">
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Modal>
  );
};

export default CategoryManager;
