/**
 * Held Carts Service - Phase 2: API-First with IndexedDB Cache
 *
 * Manages temporarily saved carts in the POS system.
 * All operations go through the backend API first with IndexedDB fallback.
 */

import db, { generateId, now } from './database/db';
import { api, isBackendAvailable } from '../api/client';

// Maximum number of held carts per branch
const MAX_HELD_CARTS = 20;

// Auto-expire time in hours (24 hours)
const AUTO_EXPIRE_HOURS = 24;

/**
 * Hold/save the current cart
 */
export const holdCart = async (branchId, userId, items, label = '', phone = '') => {
  if (!items || items.length === 0) {
    throw new Error('Cannot hold an empty cart');
  }

  // Calculate totals
  const subtotal = items.reduce((sum, item) => sum + (item.quantity * item.price), 0);
  const itemCount = items.reduce((sum, item) => sum + item.quantity, 0);

  const backendAvailable = await isBackendAvailable();

  if (backendAvailable) {
    try {
      const response = await api.heldCarts.create({
        label: label.trim() || undefined,
        phone: phone.trim() || undefined,
        items,
        item_count: itemCount,
        subtotal,
      });

      const heldCart = response.data;

      // Cache in IndexedDB
      await db.held_carts.put({
        ...heldCart,
        branch_id: branchId,
        created_by: userId,
      });

      return heldCart;
    } catch (apiError) {
      console.warn('API holdCart failed, creating locally:', apiError.message);
    }
  }

  // Offline: create locally
  // Check if max held carts reached
  const existingCount = await db.held_carts
    .where('branch_id')
    .equals(branchId)
    .count();

  if (existingCount >= MAX_HELD_CARTS) {
    throw new Error(`Maximum of ${MAX_HELD_CARTS} held carts reached. Please clear some held carts first.`);
  }

  // Generate a default label if not provided
  const defaultLabel = label.trim() || `Cart #${existingCount + 1}`;

  const heldCart = {
    id: generateId(),
    branch_id: branchId,
    created_by: userId,
    label: defaultLabel,
    phone: phone.trim(),
    items: items, // Store cart items as JSON
    item_count: itemCount,
    subtotal: subtotal,
    created_at: now(),
  };

  await db.held_carts.add(heldCart);

  return heldCart;
};

/**
 * Get all held carts for a branch
 */
export const getHeldCarts = async (branchId) => {
  const backendAvailable = await isBackendAvailable();

  if (backendAvailable) {
    try {
      const response = await api.heldCarts.list();
      const carts = response.data;

      // Cache in IndexedDB
      for (const cart of carts) {
        await db.held_carts.put({
          ...cart,
          branch_id: branchId,
        });
      }

      // Add time held info
      return carts.map(cart => ({
        ...cart,
        timeHeld: getTimeHeld(cart.created_at),
        ageStatus: getAgeStatus(cart.created_at),
      }));
    } catch (apiError) {
      console.warn('API getHeldCarts failed, using cache:', apiError.message);
    }
  }

  // Fallback to IndexedDB
  const carts = await db.held_carts
    .where('branch_id')
    .equals(branchId)
    .toArray();

  // Sort by created_at descending (newest first)
  carts.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  // Add time held info
  return carts.map(cart => ({
    ...cart,
    timeHeld: getTimeHeld(cart.created_at),
    ageStatus: getAgeStatus(cart.created_at),
  }));
};

/**
 * Get a specific held cart
 */
export const getHeldCart = async (cartId) => {
  const backendAvailable = await isBackendAvailable();

  if (backendAvailable) {
    try {
      const response = await api.heldCarts.get(cartId);
      const cart = response.data;

      await db.held_carts.put(cart);

      return {
        ...cart,
        timeHeld: getTimeHeld(cart.created_at),
        ageStatus: getAgeStatus(cart.created_at),
      };
    } catch (apiError) {
      if (apiError.status === 404) {
        throw new Error('Held cart not found');
      }
      console.warn('API getHeldCart failed, using cache:', apiError.message);
    }
  }

  // Fallback to IndexedDB
  const cart = await db.held_carts.get(cartId);
  if (!cart) {
    throw new Error('Held cart not found');
  }
  return {
    ...cart,
    timeHeld: getTimeHeld(cart.created_at),
    ageStatus: getAgeStatus(cart.created_at),
  };
};

/**
 * Restore a held cart (retrieve and delete)
 */
export const restoreHeldCart = async (cartId) => {
  const backendAvailable = await isBackendAvailable();

  if (backendAvailable) {
    try {
      const response = await api.heldCarts.get(cartId);
      const cart = response.data;

      // Delete from backend
      await api.heldCarts.delete(cartId);

      // Delete from local cache
      await db.held_carts.delete(cartId);

      return cart.items;
    } catch (apiError) {
      console.warn('API restoreHeldCart failed, using cache:', apiError.message);
    }
  }

  // Fallback to IndexedDB
  const cart = await db.held_carts.get(cartId);
  if (!cart) {
    throw new Error('Held cart not found');
  }

  // Delete the held cart after restoring
  await db.held_carts.delete(cartId);

  return cart.items;
};

/**
 * Delete a held cart
 */
export const deleteHeldCart = async (cartId) => {
  const backendAvailable = await isBackendAvailable();

  if (backendAvailable) {
    try {
      await api.heldCarts.delete(cartId);
    } catch (apiError) {
      console.warn('API deleteHeldCart failed, deleting locally:', apiError.message);
    }
  }

  // Always delete from local cache
  const cart = await db.held_carts.get(cartId);
  if (!cart) {
    throw new Error('Held cart not found');
  }

  await db.held_carts.delete(cartId);
  return true;
};

/**
 * Delete all held carts for a branch
 */
export const clearAllHeldCarts = async (branchId) => {
  const backendAvailable = await isBackendAvailable();

  if (backendAvailable) {
    try {
      // Get all carts and delete them
      const carts = await getHeldCarts(branchId);
      for (const cart of carts) {
        await api.heldCarts.delete(cart.id);
      }
    } catch (apiError) {
      console.warn('API clearAllHeldCarts failed:', apiError.message);
    }
  }

  // Always clear local cache
  await db.held_carts
    .where('branch_id')
    .equals(branchId)
    .delete();
  return true;
};

/**
 * Update held cart label
 */
export const updateHeldCartLabel = async (cartId, label, phone = null) => {
  const updates = { label: label.trim() };
  if (phone !== null) {
    updates.phone = phone.trim();
  }

  const backendAvailable = await isBackendAvailable();

  if (backendAvailable) {
    try {
      const response = await api.heldCarts.update(cartId, updates);
      const cart = response.data;

      await db.held_carts.put(cart);

      return {
        ...cart,
        timeHeld: getTimeHeld(cart.created_at),
        ageStatus: getAgeStatus(cart.created_at),
      };
    } catch (apiError) {
      console.warn('API updateHeldCartLabel failed, updating locally:', apiError.message);
    }
  }

  // Fallback to IndexedDB
  await db.held_carts.update(cartId, updates);
  return await getHeldCart(cartId);
};

/**
 * Get count of held carts for a branch
 */
export const getHeldCartsCount = async (branchId) => {
  const backendAvailable = await isBackendAvailable();

  if (backendAvailable) {
    try {
      const response = await api.heldCarts.list();
      return response.data?.length || 0;
    } catch (apiError) {
      console.warn('API getHeldCartsCount failed, using cache:', apiError.message);
    }
  }

  return await db.held_carts
    .where('branch_id')
    .equals(branchId)
    .count();
};

/**
 * Clean up expired held carts
 */
export const cleanupExpiredCarts = async (branchId) => {
  const expireTime = new Date();
  expireTime.setHours(expireTime.getHours() - AUTO_EXPIRE_HOURS);

  const carts = await db.held_carts
    .where('branch_id')
    .equals(branchId)
    .toArray();

  const expiredIds = carts
    .filter(cart => new Date(cart.created_at) < expireTime)
    .map(cart => cart.id);

  if (expiredIds.length > 0) {
    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      for (const id of expiredIds) {
        try {
          await api.heldCarts.delete(id);
        } catch (e) {
          // Ignore errors for cleanup
        }
      }
    }

    await db.held_carts.bulkDelete(expiredIds);
  }

  return expiredIds.length;
};

/**
 * Search held carts by label or phone
 */
export const searchHeldCarts = async (branchId, searchTerm) => {
  if (!searchTerm.trim()) {
    return getHeldCarts(branchId);
  }

  const carts = await getHeldCarts(branchId);

  const term = searchTerm.toLowerCase();
  const filtered = carts.filter(cart =>
    cart.label?.toLowerCase().includes(term) ||
    cart.phone?.includes(term)
  );

  return filtered;
};

// Helper: Get human-readable time held
const getTimeHeld = (createdAt) => {
  const nowTime = new Date();
  const created = new Date(createdAt);
  const diffMs = nowTime - created;
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMins / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffDays > 0) {
    return `${diffDays}d ${diffHours % 24}h ago`;
  }
  if (diffHours > 0) {
    return `${diffHours}h ${diffMins % 60}m ago`;
  }
  if (diffMins > 0) {
    return `${diffMins}m ago`;
  }
  return 'Just now';
};

// Helper: Get age status for color coding
const getAgeStatus = (createdAt) => {
  const nowTime = new Date();
  const created = new Date(createdAt);
  const diffMs = nowTime - created;
  const diffMins = Math.floor(diffMs / 60000);

  if (diffMins < 30) return 'fresh'; // Green - less than 30 minutes
  if (diffMins < 120) return 'aging'; // Yellow - 30 mins to 2 hours
  return 'old'; // Red - more than 2 hours
};

export default {
  holdCart,
  getHeldCarts,
  getHeldCart,
  restoreHeldCart,
  deleteHeldCart,
  clearAllHeldCarts,
  updateHeldCartLabel,
  getHeldCartsCount,
  cleanupExpiredCarts,
  searchHeldCarts,
};
