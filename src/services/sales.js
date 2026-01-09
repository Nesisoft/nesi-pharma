import db, { generateId, now } from './database/db';
import { api, isBackendAvailable } from '../api/client';
import { logAuditEvent, ENTITY_TYPES, ACTION_TYPES } from './auditTrail';

/**
 * Sales Service - Phase 2: API-First with IndexedDB Cache
 *
 * All sales operations go through the backend API first.
 * IndexedDB is used as cache for offline support.
 */

/**
 * Get all sales for a branch
 */
export const getSales = async (branchId, options = {}) => {
  try {
    if (!branchId) {
      console.warn('getSales: branchId is required');
      return [];
    }

    const { startDate, endDate, status, limit = 100, offset = 0 } = options;

    // Try API first
    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.sales.list({
          start_date: startDate,
          end_date: endDate,
          status,
          limit,
          offset,
        });

        const sales = response.data;

        // Cache in IndexedDB
        for (const sale of sales) {
          await db.sales.put(sale);
        }

        return sales;
      } catch (apiError) {
        console.warn('API getSales failed, using cache:', apiError.message);
      }
    }

    // Fallback to IndexedDB cache
    let sales = await db.sales
      .where('branch_id')
      .equals(branchId)
      .toArray();

    if (status) {
      sales = sales.filter(s => s.status === status);
    }

    if (startDate) {
      const start = new Date(startDate);
      sales = sales.filter(s => new Date(s.sale_date) >= start);
    }

    if (endDate) {
      const end = new Date(endDate);
      sales = sales.filter(s => new Date(s.sale_date) <= end);
    }

    sales.sort((a, b) => new Date(b.sale_date) - new Date(a.sale_date));

    return sales.slice(offset, offset + limit);
  } catch (error) {
    console.error('Error getting sales:', error);
    throw error;
  }
};

/**
 * Get a single sale by ID
 */
export const getSale = async (saleId) => {
  try {
    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.sales.get(saleId);
        const sale = response.data;

        await db.sales.put(sale);

        // Cache sale items if included
        if (sale.items) {
          for (const item of sale.items) {
            await db.sale_items.put(item);
          }
        }

        return sale;
      } catch (apiError) {
        if (apiError.status === 404) {
          return null;
        }
        console.warn('API getSale failed, using cache:', apiError.message);
      }
    }

    // Fallback to IndexedDB
    const sale = await db.sales.get(saleId);
    if (sale) {
      const items = await db.sale_items
        .where('sale_id')
        .equals(saleId)
        .toArray();
      sale.items = items;
    }

    return sale;
  } catch (error) {
    console.error('Error getting sale:', error);
    throw error;
  }
};

/**
 * Create a new sale
 * @param {Object} saleData - Sale information
 * @param {string} saleData.branchId - Branch ID
 * @param {string} saleData.organizationId - Organization ID
 * @param {string} saleData.userId - User ID of cashier
 * @param {string} saleData.saleNumber - Sale number
 * @param {number} saleData.subtotal - Subtotal amount
 * @param {number} saleData.discountAmount - Discount amount
 * @param {number} saleData.totalAmount - Total amount
 * @param {string} saleData.paymentMethod - Payment method
 * @param {boolean} saleData.isMixedPayment - Is mixed payment
 * @param {number} saleData.amountTendered - Amount tendered
 * @param {number} saleData.changeAmount - Change amount
 * @param {Array} saleData.items - Sale items
 * @param {Array} saleData.paymentSplits - Payment splits for mixed payments
 * @returns {Object} Created sale with ID
 */
export const createSale = async (saleData) => {
  try {
    const {
      branchId,
      organizationId,
      userId,
      saleNumber,
      customerId,
      subtotal,
      discountAmount,
      totalAmount,
      paymentMethod,
      isMixedPayment,
      amountTendered,
      changeAmount,
      items,
      paymentSplits = [],
    } = saleData;

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.sales.create({
          sale_number: saleNumber,
          customer_id: customerId || null,
          subtotal,
          discount_amount: discountAmount,
          total_amount: totalAmount,
          payment_method: paymentMethod,
          is_mixed_payment: isMixedPayment,
          amount_tendered: amountTendered || totalAmount,
          change_amount: changeAmount || 0,
          items: items.map(item => ({
            product_id: item.id || item.product_id,
            batch_number: item.batch_number,
            expiry_date: item.expiry_date,
            quantity: item.quantity,
            unit_price: item.price || item.unit_price,
            discount_amount: item.discount_amount || 0,
          })),
          payment_splits: isMixedPayment ? paymentSplits : [],
        });

        const sale = response.data;

        // Cache sale in IndexedDB
        await db.sales.put({
          id: sale.id,
          branch_id: branchId,
          sale_number: sale.sale_number || saleNumber,
          sale_date: sale.sale_date || now(),
          customer_id: customerId,
          subtotal,
          discount_amount: discountAmount,
          tax_amount: 0,
          total_amount: totalAmount,
          payment_method: paymentMethod,
          is_mixed_payment: isMixedPayment,
          amount_tendered: amountTendered || totalAmount,
          change_amount: changeAmount || 0,
          status: 'completed',
          created_at: sale.created_at || now(),
          updated_at: sale.updated_at || now(),
          created_by: userId,
        });

        // Update local inventory
        for (const item of items) {
          const inventory = await db.inventory
            .where({ branch_id: branchId, product_id: item.id || item.product_id })
            .first();

          if (inventory) {
            await db.inventory.update(inventory.id, {
              quantity_in_stock: inventory.quantity_in_stock - item.quantity,
              updated_at: now(),
            });
          }
        }

        return { id: sale.id, saleNumber: sale.sale_number || saleNumber };
      } catch (apiError) {
        console.warn('API createSale failed, creating locally:', apiError.message);
      }
    }

    // Offline: Create locally
    const saleId = generateId();

    // Create sale record
    await db.sales.add({
      id: saleId,
      branch_id: branchId,
      sale_number: saleNumber,
      sale_date: now(),
      customer_id: customerId || null,
      subtotal: subtotal,
      discount_amount: discountAmount,
      tax_amount: 0,
      total_amount: totalAmount,
      payment_method: paymentMethod,
      is_mixed_payment: isMixedPayment,
      amount_tendered: amountTendered || totalAmount,
      change_amount: changeAmount || 0,
      status: 'completed',
      created_at: now(),
      updated_at: now(),
      created_by: userId,
    });

    // If mixed payment, save individual payment splits
    if (isMixedPayment && paymentSplits.length > 0) {
      for (const split of paymentSplits) {
        await db.sale_payments.add({
          id: generateId(),
          sale_id: saleId,
          payment_method: split.method,
          amount: parseFloat(split.amount),
          created_at: now(),
        });
      }
    }

    // Create sale items and update inventory
    for (const item of items) {
      await db.sale_items.add({
        id: generateId(),
        sale_id: saleId,
        product_id: item.id || item.product_id,
        batch_number: item.batch_number,
        expiry_date: item.expiry_date,
        quantity: item.quantity,
        cost_price: item.cost_price || 0,
        unit_price: item.price || item.unit_price,
        discount_amount: item.discount_amount || 0,
        subtotal: item.quantity * (item.price || item.unit_price),
        created_at: now(),
      });

      // Update inventory
      const inventory = await db.inventory
        .where({ branch_id: branchId, product_id: item.id || item.product_id })
        .first();

      if (inventory) {
        await db.inventory.update(inventory.id, {
          quantity_in_stock: inventory.quantity_in_stock - item.quantity,
          updated_at: now(),
        });
      }
    }

    // Log sale creation
    if (userId) {
      await logAuditEvent({
        organizationId,
        branchId,
        userId,
        entityType: ENTITY_TYPES.SALE,
        entityId: saleId,
        action: ACTION_TYPES.CREATE,
        description: `Completed sale ${saleNumber} - Total: ${totalAmount.toFixed(2)} (${paymentMethod})`,
        newValues: {
          saleNumber,
          totalAmount,
          paymentMethod,
          itemCount: items.length,
          subtotal,
          discountAmount,
        },
        metadata: {
          items: items.map(item => ({
            productId: item.id || item.product_id,
            quantity: item.quantity,
            unitPrice: item.price || item.unit_price,
            subtotal: item.quantity * (item.price || item.unit_price),
          })),
          paymentSplits: isMixedPayment ? paymentSplits : null,
        },
      });
    }

    return { id: saleId, saleNumber };
  } catch (error) {
    console.error('Error creating sale:', error);
    throw error;
  }
};

/**
 * Get sales summary for a branch/period
 */
export const getSalesSummary = async (branchId, startDate, endDate) => {
  try {
    const sales = await getSales(branchId, { startDate, endDate, status: 'completed', limit: 10000 });

    const totalSales = sales.length;
    const totalRevenue = sales.reduce((sum, s) => sum + (s.total_amount || 0), 0);
    const totalDiscount = sales.reduce((sum, s) => sum + (s.discount_amount || 0), 0);

    // Payment method breakdown
    const paymentBreakdown = {};
    for (const sale of sales) {
      const method = sale.payment_method || 'unknown';
      if (!paymentBreakdown[method]) {
        paymentBreakdown[method] = { count: 0, total: 0 };
      }
      paymentBreakdown[method].count++;
      paymentBreakdown[method].total += sale.total_amount || 0;
    }

    return {
      totalSales,
      totalRevenue,
      totalDiscount,
      averageSale: totalSales > 0 ? totalRevenue / totalSales : 0,
      paymentBreakdown,
    };
  } catch (error) {
    console.error('Error getting sales summary:', error);
    throw error;
  }
};

/**
 * Get today's sales for a branch
 */
export const getTodaysSales = async (branchId) => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);

  return getSales(branchId, {
    startDate: today.toISOString(),
    endDate: tomorrow.toISOString(),
    limit: 1000,
  });
};

/**
 * Void a sale
 */
export const voidSale = async (saleId, userId, branchId, organizationId, reason) => {
  try {
    const sale = await getSale(saleId);
    if (!sale) {
      throw new Error('Sale not found');
    }

    if (sale.status === 'voided') {
      throw new Error('Sale is already voided');
    }

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        await api.put(`/sales/${saleId}/void`, { reason });
      } catch (apiError) {
        console.warn('API voidSale failed, voiding locally:', apiError.message);
      }
    }

    // Update local sale status
    await db.sales.update(saleId, {
      status: 'voided',
      voided_at: now(),
      voided_by: userId,
      void_reason: reason,
      updated_at: now(),
    });

    // Restore inventory
    const saleItems = await db.sale_items
      .where('sale_id')
      .equals(saleId)
      .toArray();

    for (const item of saleItems) {
      const inventory = await db.inventory
        .where({ branch_id: branchId, product_id: item.product_id })
        .first();

      if (inventory) {
        await db.inventory.update(inventory.id, {
          quantity_in_stock: inventory.quantity_in_stock + item.quantity,
          updated_at: now(),
        });
      }
    }

    if (userId) {
      await logAuditEvent({
        organizationId,
        branchId,
        userId,
        entityType: ENTITY_TYPES.SALE,
        entityId: saleId,
        action: ACTION_TYPES.DELETE,
        description: `Voided sale ${sale.sale_number} - Reason: ${reason}`,
        oldValues: { status: sale.status },
        newValues: { status: 'voided', void_reason: reason },
      });
    }

    return true;
  } catch (error) {
    console.error('Error voiding sale:', error);
    throw error;
  }
};

/**
 * Get sale items for a sale
 */
export const getSaleItems = async (saleId) => {
  try {
    const items = await db.sale_items
      .where('sale_id')
      .equals(saleId)
      .toArray();

    // Enrich with product details
    const enrichedItems = await Promise.all(
      items.map(async (item) => {
        const product = await db.products.get(item.product_id);
        return {
          ...item,
          product_name: product?.name || 'Unknown Product',
          product_generic: product?.generic_name || '',
        };
      })
    );

    return enrichedItems;
  } catch (error) {
    console.error('Error getting sale items:', error);
    throw error;
  }
};

/**
 * Generate next sale number
 */
export const generateSaleNumber = async (branchId) => {
  try {
    const today = new Date();
    const datePrefix = today.toISOString().slice(0, 10).replace(/-/g, '');

    const sales = await db.sales
      .where('branch_id')
      .equals(branchId)
      .filter(s => s.sale_number && s.sale_number.startsWith(`SL-${datePrefix}`))
      .toArray();

    const maxNum = sales.reduce((max, sale) => {
      const match = sale.sale_number.match(/SL-\d+-(\d+)/);
      if (match) {
        const num = parseInt(match[1], 10);
        return num > max ? num : max;
      }
      return max;
    }, 0);

    return `SL-${datePrefix}-${String(maxNum + 1).padStart(4, '0')}`;
  } catch (error) {
    console.error('Error generating sale number:', error);
    return `SL-${Date.now()}`;
  }
};

export default {
  getSales,
  getSale,
  createSale,
  getSalesSummary,
  getTodaysSales,
  voidSale,
  getSaleItems,
  generateSaleNumber,
};
