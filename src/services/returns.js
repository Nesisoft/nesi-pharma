import db, { generateId, now } from './database/db';
import { api, isBackendAvailable } from '../api/client';
import { logAuditEvent, ENTITY_TYPES, ACTION_TYPES } from './auditTrail';

/**
 * Returns & Refunds Service - Phase 2: API-First with IndexedDB Cache
 *
 * All return operations go through the backend API first.
 * IndexedDB is used as cache for offline support.
 */

// Refund reason options
export const REFUND_REASONS = {
  DAMAGED_PRODUCT: 'damaged_product',
  WRONG_PRODUCT: 'wrong_product',
  EXPIRED_PRODUCT: 'expired_product',
  CUSTOMER_REQUEST: 'customer_request',
  OVERCHARGE: 'overcharge',
  OTHER: 'other',
};

export const REFUND_REASON_LABELS = {
  [REFUND_REASONS.DAMAGED_PRODUCT]: 'Damaged Product',
  [REFUND_REASONS.WRONG_PRODUCT]: 'Wrong Product Dispensed',
  [REFUND_REASONS.EXPIRED_PRODUCT]: 'Expired Product',
  [REFUND_REASONS.CUSTOMER_REQUEST]: 'Customer Request',
  [REFUND_REASONS.OVERCHARGE]: 'Overcharge/Pricing Error',
  [REFUND_REASONS.OTHER]: 'Other',
};

// Get sale details for refund processing
export const getSaleForRefund = async (saleId) => {
  try {
    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.sales.get(saleId);
        const sale = response.data;

        if (sale.status === 'refunded') {
          throw new Error('This sale has already been fully refunded');
        }

        // Cache sale in IndexedDB
        await db.sales.put(sale);

        // Return with items enriched
        return {
          ...sale,
          items: (sale.items || []).filter(item => (item.max_returnable || item.quantity - (item.quantity_refunded || 0)) > 0),
          refund_total: sale.refund_total || 0,
          net_amount: sale.net_amount ?? sale.total_amount,
        };
      } catch (apiError) {
        if (apiError.message?.includes('refunded')) {
          throw apiError;
        }
        console.warn('API getSaleForRefund failed, using cache:', apiError.message);
      }
    }

    // Fallback to IndexedDB
    const sale = await db.sales.get(saleId);
    if (!sale) {
      throw new Error('Sale not found');
    }

    if (sale.status === 'refunded') {
      throw new Error('This sale has already been fully refunded');
    }

    // Get sale items with product details
    const saleItems = await db.sale_items
      .where('sale_id')
      .equals(saleId)
      .toArray();

    const itemsWithDetails = await Promise.all(
      saleItems.map(async (item) => {
        const product = await db.products.get(item.product_id);

        // Use the quantity_refunded field stored on sale_item (more efficient)
        const previouslyReturnedQty = item.quantity_refunded || 0;

        return {
          ...item,
          product_name: product?.name || 'Unknown Product',
          product_generic: product?.generic_name || '',
          max_returnable: item.quantity - previouslyReturnedQty,
          previously_returned: previouslyReturnedQty,
        };
      })
    );

    return {
      ...sale,
      items: itemsWithDetails.filter(item => item.max_returnable > 0),
      // Include refund summary info
      refund_total: sale.refund_total || 0,
      net_amount: sale.net_amount ?? sale.total_amount,
    };
  } catch (error) {
    console.error('Error getting sale for refund:', error);
    throw error;
  }
};

// Process a refund (full or partial)
export const processRefund = async (refundData) => {
  try {
    const {
      saleId,
      branchId,
      userId,
      items, // Array of { saleItemId, quantityToReturn, restoreInventory }
      reason,
      notes,
      refundMethod, // cash, store_credit, original_method
    } = refundData;

    // Validate
    if (!saleId) throw new Error('Sale ID is required');
    if (!items || items.length === 0) throw new Error('No items selected for refund');
    if (!reason) throw new Error('Refund reason is required');

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.returns.create({
          sale_id: saleId,
          return_reason: reason,
          refund_method: refundMethod || 'cash',
          notes: notes?.trim() || null,
          items: items.map(item => ({
            sale_item_id: item.saleItemId,
            quantity_returned: item.quantityToReturn,
            restore_inventory: item.restoreInventory !== false,
          })),
        });

        const returnRecord = response.data;

        // Cache return in IndexedDB
        await db.returns.put({
          id: returnRecord.id,
          return_number: returnRecord.return_number,
          sale_id: saleId,
          branch_id: branchId,
          return_date: returnRecord.return_date || now(),
          total_refund_amount: returnRecord.total_refund_amount,
          refund_reason: reason,
          refund_method: refundMethod || 'cash',
          notes: notes?.trim() || null,
          processed_by: userId,
          created_at: returnRecord.created_at || now(),
        });

        // Update local inventory for returned items
        for (const item of items) {
          if (item.restoreInventory !== false) {
            const saleItem = await db.sale_items.get(item.saleItemId);
            if (saleItem) {
              const inventory = await db.inventory
                .where('branch_id')
                .equals(branchId)
                .filter(inv =>
                  inv.product_id === saleItem.product_id &&
                  inv.batch_number === saleItem.batch_number
                )
                .first();

              if (inventory) {
                await db.inventory.update(inventory.id, {
                  quantity_in_stock: inventory.quantity_in_stock + item.quantityToReturn,
                  updated_at: now(),
                });
              }

              // Update sale item refunded quantity
              await db.sale_items.update(saleItem.id, {
                quantity_refunded: (saleItem.quantity_refunded || 0) + item.quantityToReturn,
                updated_at: now(),
              });
            }
          }
        }

        return {
          returnRecord,
          returnItems: returnRecord.items || [],
          totalRefundAmount: returnRecord.total_refund_amount,
          isFullRefund: returnRecord.is_full_refund || false,
        };
      } catch (apiError) {
        console.warn('API processRefund failed, processing locally:', apiError.message);
      }
    }

    // Offline: Process locally
    const sale = await db.sales.get(saleId);
    if (!sale) throw new Error('Sale not found');
    if (sale.status === 'refunded') throw new Error('Sale already fully refunded');

    // Calculate refund amount and process items
    let totalRefundAmount = 0;
    const returnItems = [];

    for (const refundItem of items) {
      const saleItem = await db.sale_items.get(refundItem.saleItemId);
      if (!saleItem) {
        throw new Error(`Sale item not found: ${refundItem.saleItemId}`);
      }

      // Validate quantity - check against remaining (not already refunded) quantity
      if (refundItem.quantityToReturn <= 0) continue;

      const alreadyRefunded = saleItem.quantity_refunded || 0;
      const remainingQty = saleItem.quantity - alreadyRefunded;

      if (refundItem.quantityToReturn > remainingQty) {
        throw new Error(`Cannot return more than remaining quantity (${remainingQty})`);
      }

      // Calculate refund for this item
      const unitPrice = saleItem.unit_price || 0;
      const itemRefundAmount = unitPrice * refundItem.quantityToReturn;
      totalRefundAmount += itemRefundAmount;

      // Create return item record
      const returnItem = {
        id: generateId(),
        sale_id: saleId,
        sale_item_id: saleItem.id,
        product_id: saleItem.product_id,
        batch_number: saleItem.batch_number,
        quantity_returned: refundItem.quantityToReturn,
        unit_price: unitPrice,
        refund_amount: itemRefundAmount,
        restore_inventory: refundItem.restoreInventory !== false,
        created_at: now(),
      };

      returnItems.push(returnItem);

      // Update sale_item with refunded quantity and amount
      const newQuantityRefunded = alreadyRefunded + refundItem.quantityToReturn;
      const newRefundedAmount = (saleItem.refunded_amount || 0) + itemRefundAmount;
      await db.sale_items.update(saleItem.id, {
        quantity_refunded: newQuantityRefunded,
        refunded_amount: newRefundedAmount,
        updated_at: now(),
      });

      // Restore inventory if requested
      if (refundItem.restoreInventory !== false) {
        const inventory = await db.inventory
          .where('branch_id')
          .equals(branchId)
          .filter(inv =>
            inv.product_id === saleItem.product_id &&
            inv.batch_number === saleItem.batch_number
          )
          .first();

        if (inventory) {
          await db.inventory.update(inventory.id, {
            quantity_in_stock: inventory.quantity_in_stock + refundItem.quantityToReturn,
            updated_at: now(),
          });

          // Create stock movement for inventory restoration
          await db.stock_movements.add({
            id: generateId(),
            branch_id: branchId,
            product_id: saleItem.product_id,
            batch_number: saleItem.batch_number,
            movement_type: 'return',
            quantity: refundItem.quantityToReturn,
            reference_type: 'return',
            reference_id: saleId,
            notes: `Refund: ${REFUND_REASON_LABELS[reason] || reason}`,
            created_by: userId,
            created_at: now(),
          });
        }
      }
    }

    // Create the return/refund record
    const returnRecord = {
      id: generateId(),
      return_number: `RET-${Date.now()}`,
      sale_id: saleId,
      sale_number: sale.sale_number,
      branch_id: branchId,
      return_date: now(),
      total_refund_amount: totalRefundAmount,
      refund_reason: reason,
      refund_method: refundMethod || 'cash',
      notes: notes?.trim() || null,
      processed_by: userId,
      created_at: now(),
    };

    // Add return record to database
    await db.returns.add(returnRecord);

    // Add return items
    for (const item of returnItems) {
      await db.return_items.add({
        ...item,
        return_id: returnRecord.id,
      });
    }

    // Calculate total refunded for this sale (including this refund)
    const previousRefundTotal = sale.refund_total || 0;
    const newRefundTotal = previousRefundTotal + totalRefundAmount;
    const netAmount = sale.total_amount - newRefundTotal;

    // Check if all items have been returned (full refund)
    const allSaleItems = await db.sale_items
      .where('sale_id')
      .equals(saleId)
      .toArray();

    const totalSoldQty = allSaleItems.reduce((sum, i) => sum + i.quantity, 0);
    const totalReturnedQty = allSaleItems.reduce((sum, i) => sum + (i.quantity_refunded || 0), 0);
    const totalItemCount = allSaleItems.reduce((sum, i) => sum + i.quantity - (i.quantity_refunded || 0), 0);

    const isFullRefund = totalReturnedQty >= totalSoldQty;

    // Update sale with refund totals and status
    await db.sales.update(saleId, {
      status: isFullRefund ? 'refunded' : 'partially_refunded',
      refund_total: newRefundTotal,
      net_amount: netAmount,
      net_item_count: totalItemCount,
      updated_at: now(),
    });

    // Log refund/return processing
    const user = await db.users.get(userId);
    await logAuditEvent({
      organizationId: user?.organization_id,
      branchId,
      userId,
      entityType: ENTITY_TYPES.RETURN,
      entityId: returnRecord.id,
      action: ACTION_TYPES.REFUND,
      description: `Processed ${totalReturnedQty >= totalSoldQty ? 'full' : 'partial'} refund for sale ${sale.sale_number} - GHS ${totalRefundAmount.toFixed(2)} (${REFUND_REASON_LABELS[reason] || reason})`,
      metadata: {
        returnNumber: returnRecord.return_number,
        saleNumber: sale.sale_number,
        totalRefundAmount,
        refundReason: REFUND_REASON_LABELS[reason] || reason,
        refundMethod,
        itemCount: items.length,
        totalQuantityReturned: items.reduce((sum, i) => sum + i.quantityToReturn, 0),
        isFullRefund: totalReturnedQty >= totalSoldQty,
        notes,
      },
    });

    return {
      returnRecord,
      returnItems,
      totalRefundAmount,
      isFullRefund: totalReturnedQty >= totalSoldQty,
    };
  } catch (error) {
    console.error('Error processing refund:', error);
    throw error;
  }
};

// Get all returns for a branch
export const getReturns = async (branchId, options = {}) => {
  try {
    const { startDate, endDate, searchTerm, limit = 100, offset = 0 } = options;

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.returns.list({
          start_date: startDate,
          end_date: endDate,
          search: searchTerm,
          limit,
          offset,
        });

        const returns = response.data;

        // Cache in IndexedDB
        for (const ret of returns) {
          await db.returns.put(ret);
        }

        return returns;
      } catch (apiError) {
        console.warn('API getReturns failed, using cache:', apiError.message);
      }
    }

    // Fallback to IndexedDB
    let returns = await db.returns
      .where('branch_id')
      .equals(branchId)
      .toArray();

    // Filter by date range
    if (startDate) {
      returns = returns.filter(r => new Date(r.return_date) >= new Date(startDate));
    }
    if (endDate) {
      returns = returns.filter(r => new Date(r.return_date) <= new Date(endDate));
    }

    // Filter by search term (return number or sale number)
    if (searchTerm) {
      const search = searchTerm.toLowerCase();
      returns = returns.filter(r =>
        r.return_number?.toLowerCase().includes(search) ||
        r.sale_number?.toLowerCase().includes(search)
      );
    }

    // Sort by date, most recent first
    returns.sort((a, b) => new Date(b.return_date) - new Date(a.return_date));

    // Enrich with user info
    const enrichedReturns = await Promise.all(
      returns.slice(offset, offset + limit).map(async (ret) => {
        const user = await db.users.get(ret.processed_by);
        return {
          ...ret,
          processed_by_name: user?.full_name || 'Unknown',
        };
      })
    );

    return enrichedReturns;
  } catch (error) {
    console.error('Error getting returns:', error);
    throw error;
  }
};

// Get a single return by ID
export const getReturn = async (returnId) => {
  try {
    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.returns.get(returnId);
        const returnRecord = response.data;

        await db.returns.put(returnRecord);

        return returnRecord;
      } catch (apiError) {
        if (apiError.status === 404) {
          return null;
        }
        console.warn('API getReturn failed, using cache:', apiError.message);
      }
    }

    return await db.returns.get(returnId);
  } catch (error) {
    console.error('Error getting return:', error);
    throw error;
  }
};

// Get return details with items
export const getReturnDetails = async (returnId) => {
  try {
    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.returns.get(returnId);
        const returnRecord = response.data;

        // Cache return and items
        await db.returns.put(returnRecord);
        if (returnRecord.items) {
          for (const item of returnRecord.items) {
            await db.return_items.put(item);
          }
        }

        return returnRecord;
      } catch (apiError) {
        console.warn('API getReturnDetails failed, using cache:', apiError.message);
      }
    }

    // Fallback to IndexedDB
    const returnRecord = await db.returns.get(returnId);
    if (!returnRecord) {
      throw new Error('Return not found');
    }

    const returnItems = await db.return_items
      .where('return_id')
      .equals(returnId)
      .toArray();

    // Enrich items with product details
    const enrichedItems = await Promise.all(
      returnItems.map(async (item) => {
        const product = await db.products.get(item.product_id);
        return {
          ...item,
          product_name: product?.name || 'Unknown Product',
          product_generic: product?.generic_name || '',
        };
      })
    );

    const user = await db.users.get(returnRecord.processed_by);

    return {
      ...returnRecord,
      items: enrichedItems,
      processed_by_name: user?.full_name || 'Unknown',
    };
  } catch (error) {
    console.error('Error getting return details:', error);
    throw error;
  }
};

// Get returns summary stats
export const getReturnsSummary = async (branchId, period = 'today') => {
  try {
    let returns = await db.returns
      .where('branch_id')
      .equals(branchId)
      .toArray();

    // Filter by period
    const now_date = new Date();
    let startDate;

    switch (period) {
      case 'today':
        startDate = new Date(now_date.setHours(0, 0, 0, 0));
        break;
      case 'week':
        startDate = new Date(now_date.setDate(now_date.getDate() - 7));
        break;
      case 'month':
        startDate = new Date(now_date.setMonth(now_date.getMonth() - 1));
        break;
      default:
        startDate = null;
    }

    if (startDate) {
      returns = returns.filter(r => new Date(r.return_date) >= startDate);
    }

    const totalReturns = returns.length;
    const totalRefundAmount = returns.reduce((sum, r) => sum + (r.total_refund_amount || 0), 0);

    // Group by reason
    const reasonBreakdown = {};
    for (const ret of returns) {
      const reason = ret.refund_reason || 'other';
      if (!reasonBreakdown[reason]) {
        reasonBreakdown[reason] = { count: 0, amount: 0 };
      }
      reasonBreakdown[reason].count++;
      reasonBreakdown[reason].amount += ret.total_refund_amount || 0;
    }

    return {
      totalReturns,
      totalRefundAmount,
      reasonBreakdown,
    };
  } catch (error) {
    console.error('Error getting returns summary:', error);
    throw error;
  }
};

// Check if a sale has any returns
export const getSaleReturns = async (saleId) => {
  try {
    const returns = await db.returns
      .where('sale_id')
      .equals(saleId)
      .toArray();

    return returns;
  } catch (error) {
    console.error('Error getting sale returns:', error);
    throw error;
  }
};

export default {
  REFUND_REASONS,
  REFUND_REASON_LABELS,
  getSaleForRefund,
  processRefund,
  getReturns,
  getReturn,
  getReturnDetails,
  getReturnsSummary,
  getSaleReturns,
};
