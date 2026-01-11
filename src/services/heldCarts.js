/**
 * Held Carts Service - API-Only Mode
 *
 * Manages temporarily saved carts in the POS system.
 * All operations go through the backend API.
 */

import { api } from '../api/client';

// Maximum number of held carts per branch
const MAX_HELD_CARTS = 20;

/**
 * Hold/save the current cart
 */
export const holdCart = async (branchId, userId, items, label = '', phone = '') => {
  if (!items || items.length === 0) {
    throw new Error('Cannot hold an empty cart');
  }

  const subtotal = items.reduce((sum, item) => sum + (item.quantity * item.price), 0);
  const itemCount = items.reduce((sum, item) => sum + item.quantity, 0);

  const response = await api.heldCarts.create({
    label: label.trim() || undefined,
    phone: phone.trim() || undefined,
    items,
    item_count: itemCount,
    subtotal,
  });

  return response.data;
};

/**
 * Get all held carts for a branch
 */
export const getHeldCarts = async (branchId) => {
  const response = await api.heldCarts.list();
  const carts = response.data || [];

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
  const response = await api.heldCarts.get(cartId);
  const cart = response.data;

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
  const response = await api.heldCarts.get(cartId);
  const cart = response.data;

  await api.heldCarts.delete(cartId);

  return cart.items;
};

/**
 * Delete a held cart
 */
export const deleteHeldCart = async (cartId) => {
  await api.heldCarts.delete(cartId);
  return true;
};

/**
 * Delete all held carts for a branch
 */
export const clearAllHeldCarts = async (branchId) => {
  const carts = await getHeldCarts(branchId);
  for (const cart of carts) {
    await api.heldCarts.delete(cart.id);
  }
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

  const response = await api.heldCarts.update(cartId, updates);
  const cart = response.data;

  return {
    ...cart,
    timeHeld: getTimeHeld(cart.created_at),
    ageStatus: getAgeStatus(cart.created_at),
  };
};

/**
 * Get count of held carts for a branch
 */
export const getHeldCartsCount = async (branchId) => {
  const response = await api.heldCarts.list();
  return response.data?.length || 0;
};

/**
 * Clean up expired held carts
 */
export const cleanupExpiredCarts = async (branchId) => {
  // Let backend handle cleanup
  try {
    const response = await api.post('/held-carts/cleanup');
    return response.data?.deleted || 0;
  } catch (error) {
    console.error('Error cleaning up expired carts:', error);
    return 0;
  }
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

  return carts.filter(cart =>
    cart.label?.toLowerCase().includes(term) ||
    cart.phone?.includes(term)
  );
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

  if (diffMins < 30) return 'fresh';
  if (diffMins < 120) return 'aging';
  return 'old';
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
