import db, { generateId, now } from './database/db';
import { logAuditEvent, ENTITY_TYPES, ACTION_TYPES } from './auditTrail';
import { updatePOItemReceivedQuantity, updatePOStatusFromItems, PO_STATUS } from './purchaseOrders';

/**
 * Goods Receiving Service
 * Handles goods receipt management (Reality stage)
 *
 * CRITICAL: This is the ONLY place where stock/inventory changes should happen.
 * All batch creation and inventory updates MUST go through this service.
 *
 * Safety Rules:
 * - Never update inventory outside GRN
 * - Never create batches outside GRN
 * - Never delete posted GRNs
 * - Never edit GRN quantities after posting
 */

// Ensure database is ready before operations
const ensureDbReady = async () => {
  if (!db.isOpen()) {
    await db.open();
  }
};

// GRN Status constants
export const GRN_STATUS = {
  DRAFT: 'draft',
  POSTED: 'posted',
  CANCELLED: 'cancelled',
};

export const GRN_STATUS_LABELS = {
  [GRN_STATUS.DRAFT]: 'Draft',
  [GRN_STATUS.POSTED]: 'Posted',
  [GRN_STATUS.CANCELLED]: 'Cancelled',
};

export const GRN_STATUS_COLORS = {
  [GRN_STATUS.DRAFT]: 'warning',
  [GRN_STATUS.POSTED]: 'success',
  [GRN_STATUS.CANCELLED]: 'danger',
};

// Generate GRN number
export const generateGRNNumber = async (organizationId) => {
  try {
    await ensureDbReady();
    const year = new Date().getFullYear();

    // Count existing GRNs for this year
    const existingGRNs = await db.goods_receipts
      .where('organization_id')
      .equals(organizationId)
      .filter(grn => grn.grn_number?.startsWith(`GRN-${year}`))
      .count();

    const sequence = String(existingGRNs + 1).padStart(4, '0');
    return `GRN-${year}-${sequence}`;
  } catch (error) {
    console.error('Error generating GRN number:', error);
    // Fallback to timestamp-based number
    return `GRN-${Date.now()}`;
  }
};

// Create a draft Goods Receipt (without affecting inventory)
export const createGoodsReceiptDraft = async (grnData, items, userId, branchId) => {
  try {
    await ensureDbReady();
    const { organizationId, supplierId, poId, receivedDate, invoiceNumber, notes } = grnData;

    // Validation
    if (!supplierId) throw new Error('Supplier is required');
    if (!items || items.length === 0) throw new Error('At least one item is required');

    // Validate items have required fields
    for (const item of items) {
      if (!item.product_id) throw new Error('Product is required for all items');
      if (!item.batch_number) throw new Error('Batch number is required for all items');
      if (!item.quantity || item.quantity <= 0) throw new Error('Quantity must be greater than 0');
      if (!item.unit_cost || item.unit_cost < 0) throw new Error('Unit cost is required');
      if (!item.selling_price || item.selling_price <= 0) throw new Error('Selling price is required');
    }

    // Generate GRN number
    const grnNumber = await generateGRNNumber(organizationId);

    // Calculate totals
    const totalReceivedCost = items.reduce((sum, item) => {
      return sum + (item.quantity * item.unit_cost);
    }, 0);

    // Use Dexie transaction for atomic operation
    return await db.transaction('rw', db.goods_receipts, db.goods_receipt_items, db.audit_logs, async () => {
      // Create GRN header
      const grnId = generateId();
      await db.goods_receipts.add({
        id: grnId,
        organization_id: organizationId,
        branch_id: branchId,
        grn_number: grnNumber,
        po_id: poId || null,
        supplier_id: supplierId,
        status: GRN_STATUS.DRAFT,
        received_date: receivedDate || now().split('T')[0],
        invoice_number: invoiceNumber?.trim() || null,
        notes: notes?.trim() || null,
        total_received_cost: totalReceivedCost,
        received_by: userId,
        posted_at: null,
        created_at: now(),
        updated_at: now(),
      });

      // Create GRN items
      for (const item of items) {
        await db.goods_receipt_items.add({
          id: generateId(),
          grn_id: grnId,
          product_id: item.product_id,
          po_item_id: item.po_item_id || null,
          batch_number: item.batch_number.trim(),
          expiry_date: item.expiry_date || null,
          received_quantity: item.quantity,
          unit_cost: item.unit_cost,
          selling_price: item.selling_price,
          created_at: now(),
        });
      }

      // Log audit event
      await logAuditEvent({
        organizationId,
        branchId,
        userId,
        entityType: ENTITY_TYPES.GOODS_RECEIPT,
        entityId: grnId,
        action: ACTION_TYPES.CREATE,
        description: `Created Goods Receipt (Draft): ${grnNumber}`,
        newValues: {
          grn_number: grnNumber,
          supplier_id: supplierId,
          po_id: poId,
          items_count: items.length,
          total_received_cost: totalReceivedCost,
        },
      });

      return { id: grnId, grn_number: grnNumber };
    });
  } catch (error) {
    console.error('Error creating goods receipt draft:', error);
    throw error;
  }
};

// Post Goods Receipt (THIS IS WHERE INVENTORY CHANGES HAPPEN)
export const postGoodsReceipt = async (grnId, userId, branchId) => {
  try {
    await ensureDbReady();
    const grn = await db.goods_receipts.get(grnId);
    if (!grn) {
      throw new Error('Goods receipt not found');
    }

    if (grn.status !== GRN_STATUS.DRAFT) {
      throw new Error('Only draft goods receipts can be posted');
    }

    // Get GRN items
    const items = await db.goods_receipt_items
      .where('grn_id')
      .equals(grnId)
      .toArray();

    if (items.length === 0) {
      throw new Error('Goods receipt has no items');
    }

    // Use Dexie transaction for atomic operation
    // THIS IS THE CRITICAL TRANSACTION - ALL OR NOTHING
    return await db.transaction(
      'rw',
      db.goods_receipts,
      db.goods_receipt_items,
      db.inventory,
      db.stock_movements,
      db.purchase_order_items,
      db.purchase_orders,
      db.audit_logs,
      async () => {
        // Process each received item
        for (const item of items) {
          // 1. Check if batch already exists
          const existingBatch = await db.inventory
            .where({
              branch_id: branchId,
              product_id: item.product_id,
              batch_number: item.batch_number,
            })
            .first();

          const previousQuantity = existingBatch?.quantity_in_stock || 0;
          const newQuantity = previousQuantity + item.received_quantity;

          if (existingBatch) {
            // 2a. Update existing batch quantity
            await db.inventory.update(existingBatch.id, {
              quantity_in_stock: newQuantity,
              // Update price if it changed
              cost_price: item.unit_cost,
              selling_price: item.selling_price,
              // Update expiry if provided and batch was empty
              expiry_date: existingBatch.expiry_date || item.expiry_date,
              updated_at: now(),
            });
          } else {
            // 2b. Create new batch
            await db.inventory.add({
              id: generateId(),
              branch_id: branchId,
              product_id: item.product_id,
              batch_number: item.batch_number,
              expiry_date: item.expiry_date,
              quantity_in_stock: item.received_quantity,
              cost_price: item.unit_cost,
              selling_price: item.selling_price,
              supplier_id: grn.supplier_id,
              date_received: grn.received_date,
              invoice_number: grn.invoice_number,
              grn_id: grnId,
              is_active: 1,
              created_at: now(),
              updated_at: now(),
            });
          }

          // 3. Create stock movement record
          await db.stock_movements.add({
            id: generateId(),
            branch_id: branchId,
            product_id: item.product_id,
            batch_number: item.batch_number,
            movement_type: 'in',
            quantity: item.received_quantity,
            previous_quantity: previousQuantity,
            new_quantity: newQuantity,
            reference_type: 'goods_receipt',
            reference_id: grnId,
            reference_number: grn.grn_number,
            reason: 'Goods received',
            created_at: now(),
            created_by: userId,
          });

          // 4. Update PO item received quantity (if linked to PO)
          if (item.po_item_id) {
            await updatePOItemReceivedQuantity(item.po_item_id, item.received_quantity);
          }
        }

        // 5. Update PO status if linked
        if (grn.po_id) {
          await updatePOStatusFromItems(grn.po_id);
        }

        // 6. Update GRN status to posted
        await db.goods_receipts.update(grnId, {
          status: GRN_STATUS.POSTED,
          posted_at: now(),
          posted_by: userId,
          updated_at: now(),
        });

        // 7. Log audit event
        await logAuditEvent({
          organizationId: grn.organization_id,
          branchId,
          userId,
          entityType: ENTITY_TYPES.GOODS_RECEIPT,
          entityId: grnId,
          action: ACTION_TYPES.RECEIVE,
          description: `Posted Goods Receipt: ${grn.grn_number} - Inventory updated`,
          newValues: {
            grn_number: grn.grn_number,
            items_count: items.length,
            total_quantity: items.reduce((sum, i) => sum + i.received_quantity, 0),
            total_cost: grn.total_received_cost,
          },
        });

        return await getGoodsReceipt(grnId);
      }
    );
  } catch (error) {
    console.error('Error posting goods receipt:', error);
    throw error;
  }
};

// Quick receive (create and post in one step for simple workflows)
export const quickReceive = async (receiveData, items, userId, branchId) => {
  try {
    // Create draft
    const draft = await createGoodsReceiptDraft(receiveData, items, userId, branchId);

    // Post immediately
    return await postGoodsReceipt(draft.id, userId, branchId);
  } catch (error) {
    console.error('Error in quick receive:', error);
    throw error;
  }
};

// Get all goods receipts for an organization
export const getGoodsReceipts = async (organizationId, options = {}) => {
  try {
    await ensureDbReady();
    if (!organizationId) {
      console.warn('getGoodsReceipts: organizationId is required');
      return [];
    }

    const { branchId, supplierId, poId, status, startDate, endDate, searchTerm } = options;

    let receipts = await db.goods_receipts
      .where('organization_id')
      .equals(organizationId)
      .toArray();

    // Apply filters
    if (branchId) {
      receipts = receipts.filter(grn => grn.branch_id === branchId);
    }
    if (supplierId) {
      receipts = receipts.filter(grn => grn.supplier_id === supplierId);
    }
    if (poId) {
      receipts = receipts.filter(grn => grn.po_id === poId);
    }
    if (status) {
      receipts = receipts.filter(grn => grn.status === status);
    }
    if (startDate) {
      receipts = receipts.filter(grn => new Date(grn.received_date) >= new Date(startDate));
    }
    if (endDate) {
      receipts = receipts.filter(grn => new Date(grn.received_date) <= new Date(endDate));
    }
    if (searchTerm) {
      const search = searchTerm.toLowerCase();
      receipts = receipts.filter(grn =>
        grn.grn_number?.toLowerCase().includes(search) ||
        grn.invoice_number?.toLowerCase().includes(search) ||
        grn.notes?.toLowerCase().includes(search)
      );
    }

    // Sort by received date, newest first
    receipts.sort((a, b) => new Date(b.received_date) - new Date(a.received_date));

    // Enrich with supplier and item details
    const enrichedReceipts = await Promise.all(
      receipts.map(async (receipt) => {
        const supplier = await db.suppliers.get(receipt.supplier_id);
        const items = await db.goods_receipt_items
          .where('grn_id')
          .equals(receipt.id)
          .toArray();

        let poNumber = null;
        if (receipt.po_id) {
          const po = await db.purchase_orders.get(receipt.po_id);
          poNumber = po?.po_number;
        }

        return {
          ...receipt,
          supplier_name: supplier?.name || 'Unknown Supplier',
          po_number: poNumber,
          items_count: items.length,
          total_quantity: items.reduce((sum, i) => sum + i.received_quantity, 0),
        };
      })
    );

    return enrichedReceipts;
  } catch (error) {
    console.error('Error getting goods receipts:', error);
    throw error;
  }
};

// Get a single goods receipt with full details
export const getGoodsReceipt = async (grnId) => {
  try {
    await ensureDbReady();
    const receipt = await db.goods_receipts.get(grnId);
    if (!receipt) {
      throw new Error('Goods receipt not found');
    }

    // Get supplier
    const supplier = await db.suppliers.get(receipt.supplier_id);

    // Get PO if linked
    let po = null;
    if (receipt.po_id) {
      po = await db.purchase_orders.get(receipt.po_id);
    }

    // Get items with product details
    const items = await db.goods_receipt_items
      .where('grn_id')
      .equals(grnId)
      .toArray();

    const enrichedItems = await Promise.all(
      items.map(async (item) => {
        const product = await db.products.get(item.product_id);
        return {
          ...item,
          product_name: product?.name || 'Unknown Product',
          product_generic: product?.generic_name || '',
          product_barcode: product?.barcode || '',
          line_total: item.received_quantity * item.unit_cost,
        };
      })
    );

    // Get received by user
    const receivedBy = await db.users.get(receipt.received_by);
    const postedBy = receipt.posted_by ? await db.users.get(receipt.posted_by) : null;

    return {
      ...receipt,
      supplier_name: supplier?.name || 'Unknown Supplier',
      supplier_contact: supplier?.contact_person || '',
      supplier_phone: supplier?.phone || '',
      po_number: po?.po_number || null,
      items: enrichedItems,
      received_by_name: receivedBy?.full_name || receivedBy?.username || 'Unknown',
      posted_by_name: postedBy?.full_name || postedBy?.username || null,
    };
  } catch (error) {
    console.error('Error getting goods receipt:', error);
    throw error;
  }
};

// Update draft goods receipt (only allowed for draft status)
export const updateGoodsReceiptDraft = async (grnId, updates, items, userId, branchId) => {
  try {
    const existingGRN = await db.goods_receipts.get(grnId);
    if (!existingGRN) {
      throw new Error('Goods receipt not found');
    }

    if (existingGRN.status !== GRN_STATUS.DRAFT) {
      throw new Error('Only draft goods receipts can be edited');
    }

    return await db.transaction('rw', db.goods_receipts, db.goods_receipt_items, db.audit_logs, async () => {
      // Calculate new totals if items provided
      let totalReceivedCost = existingGRN.total_received_cost;
      if (items) {
        totalReceivedCost = items.reduce((sum, item) => {
          return sum + (item.quantity * item.unit_cost);
        }, 0);

        // Delete existing items
        await db.goods_receipt_items.where('grn_id').equals(grnId).delete();

        // Add new items
        for (const item of items) {
          await db.goods_receipt_items.add({
            id: generateId(),
            grn_id: grnId,
            product_id: item.product_id,
            po_item_id: item.po_item_id || null,
            batch_number: item.batch_number.trim(),
            expiry_date: item.expiry_date || null,
            received_quantity: item.quantity,
            unit_cost: item.unit_cost,
            selling_price: item.selling_price,
            created_at: now(),
          });
        }
      }

      // Update GRN header
      const grnUpdates = {
        updated_at: now(),
        total_received_cost: totalReceivedCost,
      };

      if (updates.supplierId !== undefined) grnUpdates.supplier_id = updates.supplierId;
      if (updates.poId !== undefined) grnUpdates.po_id = updates.poId;
      if (updates.receivedDate !== undefined) grnUpdates.received_date = updates.receivedDate;
      if (updates.invoiceNumber !== undefined) grnUpdates.invoice_number = updates.invoiceNumber?.trim() || null;
      if (updates.notes !== undefined) grnUpdates.notes = updates.notes?.trim() || null;

      await db.goods_receipts.update(grnId, grnUpdates);

      // Log audit event
      await logAuditEvent({
        organizationId: existingGRN.organization_id,
        branchId,
        userId,
        entityType: ENTITY_TYPES.GOODS_RECEIPT,
        entityId: grnId,
        action: ACTION_TYPES.UPDATE,
        description: `Updated Goods Receipt: ${existingGRN.grn_number}`,
        newValues: { total_received_cost: totalReceivedCost },
      });

      return await getGoodsReceipt(grnId);
    });
  } catch (error) {
    console.error('Error updating goods receipt draft:', error);
    throw error;
  }
};

// Cancel draft goods receipt (only allowed for draft status)
export const cancelGoodsReceiptDraft = async (grnId, reason, userId, branchId) => {
  try {
    const existingGRN = await db.goods_receipts.get(grnId);
    if (!existingGRN) {
      throw new Error('Goods receipt not found');
    }

    if (existingGRN.status !== GRN_STATUS.DRAFT) {
      throw new Error('Only draft goods receipts can be cancelled. Posted GRNs are permanent.');
    }

    await db.goods_receipts.update(grnId, {
      status: GRN_STATUS.CANCELLED,
      cancellation_reason: reason?.trim() || null,
      cancelled_at: now(),
      cancelled_by: userId,
      updated_at: now(),
    });

    // Log audit event
    await logAuditEvent({
      organizationId: existingGRN.organization_id,
      branchId,
      userId,
      entityType: ENTITY_TYPES.GOODS_RECEIPT,
      entityId: grnId,
      action: ACTION_TYPES.DELETE,
      description: `Cancelled Goods Receipt: ${existingGRN.grn_number}`,
      oldValues: { status: GRN_STATUS.DRAFT },
      newValues: { status: GRN_STATUS.CANCELLED, reason },
    });

    return await getGoodsReceipt(grnId);
  } catch (error) {
    console.error('Error cancelling goods receipt draft:', error);
    throw error;
  }
};

// Get goods receipts for a specific PO
export const getGoodsReceiptsForPO = async (poId) => {
  try {
    const receipts = await db.goods_receipts
      .where('po_id')
      .equals(poId)
      .filter(grn => grn.status !== GRN_STATUS.CANCELLED)
      .toArray();

    const enrichedReceipts = await Promise.all(
      receipts.map(async (receipt) => {
        const items = await db.goods_receipt_items
          .where('grn_id')
          .equals(receipt.id)
          .toArray();

        return {
          ...receipt,
          items_count: items.length,
          total_quantity: items.reduce((sum, i) => sum + i.received_quantity, 0),
        };
      })
    );

    return enrichedReceipts.sort((a, b) => new Date(b.received_date) - new Date(a.received_date));
  } catch (error) {
    console.error('Error getting goods receipts for PO:', error);
    throw error;
  }
};

// Get GRN statistics
export const getGRNStatistics = async (organizationId, branchId, period = 'month') => {
  try {
    let receipts = await db.goods_receipts
      .where('organization_id')
      .equals(organizationId)
      .toArray();

    if (branchId) {
      receipts = receipts.filter(grn => grn.branch_id === branchId);
    }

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
      receipts = receipts.filter(grn => new Date(grn.received_date) >= startDate);
    }

    // Calculate statistics
    const totalReceipts = receipts.length;
    const draftReceipts = receipts.filter(grn => grn.status === GRN_STATUS.DRAFT).length;
    const postedReceipts = receipts.filter(grn => grn.status === GRN_STATUS.POSTED).length;
    const cancelledReceipts = receipts.filter(grn => grn.status === GRN_STATUS.CANCELLED).length;

    const totalValue = receipts
      .filter(grn => grn.status === GRN_STATUS.POSTED)
      .reduce((sum, grn) => sum + (grn.total_received_cost || 0), 0);

    const linkedToPO = receipts.filter(grn => grn.po_id).length;
    const directReceived = receipts.filter(grn => !grn.po_id).length;

    return {
      totalReceipts,
      draftReceipts,
      postedReceipts,
      cancelledReceipts,
      totalValue,
      linkedToPO,
      directReceived,
    };
  } catch (error) {
    console.error('Error getting GRN statistics:', error);
    throw error;
  }
};

// Get variance report (ordered vs received)
export const getVarianceReport = async (organizationId, options = {}) => {
  try {
    const { startDate, endDate, supplierId } = options;

    // Get all POs that have been at least partially received
    let orders = await db.purchase_orders
      .where('organization_id')
      .equals(organizationId)
      .filter(po => [PO_STATUS.PARTIAL, PO_STATUS.RECEIVED, PO_STATUS.CLOSED].includes(po.status))
      .toArray();

    if (supplierId) {
      orders = orders.filter(po => po.supplier_id === supplierId);
    }
    if (startDate) {
      orders = orders.filter(po => new Date(po.created_at) >= new Date(startDate));
    }
    if (endDate) {
      orders = orders.filter(po => new Date(po.created_at) <= new Date(endDate));
    }

    // Build variance report for each PO
    const variances = await Promise.all(
      orders.map(async (po) => {
        const supplier = await db.suppliers.get(po.supplier_id);
        const items = await db.purchase_order_items
          .where('po_id')
          .equals(po.id)
          .toArray();

        const itemVariances = await Promise.all(
          items.map(async (item) => {
            const product = await db.products.get(item.product_id);
            const variance = item.received_quantity - item.expected_quantity;
            const variancePercent = item.expected_quantity > 0
              ? ((variance / item.expected_quantity) * 100).toFixed(1)
              : 0;

            return {
              product_id: item.product_id,
              product_name: product?.name || 'Unknown Product',
              expected_quantity: item.expected_quantity,
              received_quantity: item.received_quantity,
              variance,
              variance_percent: variancePercent,
              status: variance === 0 ? 'exact' : variance > 0 ? 'over' : 'under',
            };
          })
        );

        const totalExpected = items.reduce((sum, i) => sum + i.expected_quantity, 0);
        const totalReceived = items.reduce((sum, i) => sum + i.received_quantity, 0);
        const totalVariance = totalReceived - totalExpected;

        return {
          po_id: po.id,
          po_number: po.po_number,
          supplier_name: supplier?.name || 'Unknown',
          order_date: po.created_at,
          status: po.status,
          items: itemVariances,
          total_expected: totalExpected,
          total_received: totalReceived,
          total_variance: totalVariance,
        };
      })
    );

    return variances.sort((a, b) => new Date(b.order_date) - new Date(a.order_date));
  } catch (error) {
    console.error('Error getting variance report:', error);
    throw error;
  }
};

export default {
  GRN_STATUS,
  GRN_STATUS_LABELS,
  GRN_STATUS_COLORS,
  generateGRNNumber,
  createGoodsReceiptDraft,
  postGoodsReceipt,
  quickReceive,
  getGoodsReceipts,
  getGoodsReceipt,
  updateGoodsReceiptDraft,
  cancelGoodsReceiptDraft,
  getGoodsReceiptsForPO,
  getGRNStatistics,
  getVarianceReport,
};
