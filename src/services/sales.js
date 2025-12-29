import db, { generateId, now } from './database/db';
import { logAuditEvent, ENTITY_TYPES, ACTION_TYPES } from './auditTrail';

/**
 * Sales Service
 * Handles sales/POS operations with audit logging
 */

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

    const saleId = generateId();

    // Create sale record
    await db.sales.add({
      id: saleId,
      branch_id: branchId,
      sale_number: saleNumber,
      sale_date: now(),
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

export default {
  createSale,
};
