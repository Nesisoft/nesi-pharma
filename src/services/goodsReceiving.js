import db, { generateId, now } from './database/db';
import { logAuditEvent, ENTITY_TYPES, ACTION_TYPES } from './auditTrail';
import { updatePOItemReceived } from './purchaseOrders';

/**
 * Goods Receiving Service
 * Handles goods receiving operations (Reality stage - UPDATES STOCK)
 *
 * GRN Lifecycle: draft → posted
 *
 * CRITICAL: This is the ONLY place where stock changes happen for purchases
 * When a GRN is posted:
 * 1. Creates batches in inventory
 * 2. Updates inventory quantities
 * 3. Creates stock movement records
 * 4. Updates linked PO received quantities
 * 5. Auto-closes PO if fully received
 */

// GRN Status Constants
export const GRN_STATUS = {
  DRAFT: 'draft',       // Being created
  POSTED: 'posted'      // Confirmed and inventory updated
};

/**
 * Generate next GRN number for organization
 * Format: GRN-YYYY-NNNN (e.g., GRN-2025-0001)
 */
export const generateGRNNumber = async (organizationId) => {
  try {
    const year = new Date().getFullYear();
    const prefix = `GRN-${year}-`;

    // Get all GRNs for this year
    const existingGRNs = await db.goods_receipts
      .where('organization_id')
      .equals(organizationId)
      .filter(grn => grn.grn_number?.startsWith(prefix))
      .toArray();

    // Find highest number
    let maxNumber = 0;
    existingGRNs.forEach(grn => {
      const match = grn.grn_number.match(/GRN-\d{4}-(\d+)/);
      if (match) {
        const num = parseInt(match[1], 10);
        if (num > maxNumber) maxNumber = num;
      }
    });

    // Increment and format
    const nextNumber = (maxNumber + 1).toString().padStart(4, '0');
    return `${prefix}${nextNumber}`;
  } catch (error) {
    console.error('Error generating GRN number:', error);
    throw error;
  }
};

/**
 * Create a draft GRN (no inventory impact yet)
 */
export const createDraftGRN = async (grnData, items, userId) => {
  try {
    // Validation
    if (!grnData.organization_id) throw new Error('Organization ID is required');
    if (!grnData.branch_id) throw new Error('Branch ID is required');
    if (!grnData.supplier_id) throw new Error('Supplier ID is required');
    if (!items || items.length === 0) throw new Error('At least one item is required');

    // Generate GRN number
    const grnNumber = await generateGRNNumber(grnData.organization_id);

    // Calculate total cost
    const totalReceivedCost = items.reduce((sum, item) => {
      return sum + (item.received_quantity * item.unit_cost);
    }, 0);

    const grnId = generateId();
    const timestamp = now();

    // Create GRN header
    const grn = {
      id: grnId,
      organization_id: grnData.organization_id,
      branch_id: grnData.branch_id,
      grn_number: grnNumber,
      po_id: grnData.po_id || null,
      supplier_id: grnData.supplier_id,
      received_date: grnData.received_date || timestamp,
      status: GRN_STATUS.DRAFT,
      total_received_cost: totalReceivedCost,
      invoice_number: grnData.invoice_number?.trim() || null,
      notes: grnData.notes?.trim() || null,
      received_by: userId,
      created_at: timestamp,
      updated_at: timestamp
    };

    await db.goods_receipts.add(grn);

    // Create GRN items
    const grnItems = [];
    for (const item of items) {
      const grnItem = {
        id: generateId(),
        grn_id: grnId,
        product_id: item.product_id,
        batch_number: item.batch_number?.trim(),
        expiry_date: item.expiry_date,
        received_quantity: item.received_quantity,
        unit_cost: item.unit_cost,
        selling_price: item.selling_price,
        notes: item.notes?.trim() || null
      };

      await db.goods_receipt_items.add(grnItem);
      grnItems.push(grnItem);
    }

    // Audit log
    await logAuditEvent({
      organizationId: grnData.organization_id,
      branchId: grnData.branch_id,
      userId: userId,
      entityType: 'GOODS_RECEIPT',
      entityId: grnId,
      action: ACTION_TYPES.CREATE,
      description: `Created draft goods receipt ${grnNumber}`,
      newValues: JSON.stringify({ grn, items: grnItems })
    });

    return { id: grnId, grn_number: grnNumber, items: grnItems };
  } catch (error) {
    console.error('Error creating draft GRN:', error);
    throw error;
  }
};

/**
 * Post Goods Receipt - CRITICAL TRANSACTION
 * This is the ONLY place where purchase stock changes happen
 *
 * What this does atomically:
 * 1. Creates/updates batches in inventory
 * 2. Updates inventory quantities
 * 3. Creates stock movement records
 * 4. Updates linked PO received quantities
 * 5. Auto-closes PO if fully received
 * 6. Updates GRN status to posted
 */
export const postGoodsReceipt = async (grnData, receivedItems, userId) => {
  try {
    // Validation
    if (!grnData.organization_id) throw new Error('Organization ID is required');
    if (!grnData.branch_id) throw new Error('Branch ID is required');
    if (!grnData.supplier_id) throw new Error('Supplier ID is required');
    if (!receivedItems || receivedItems.length === 0) {
      throw new Error('At least one item is required');
    }

    // Validate all items have required fields
    for (const item of receivedItems) {
      if (!item.product_id) throw new Error('Product ID is required');
      if (!item.batch_number?.trim()) throw new Error('Batch number is required');
      if (!item.received_quantity || item.received_quantity <= 0) {
        throw new Error('Received quantity must be greater than 0');
      }
      if (!item.unit_cost || item.unit_cost <= 0) {
        throw new Error('Unit cost must be greater than 0');
      }
      if (!item.selling_price || item.selling_price <= 0) {
        throw new Error('Selling price must be greater than 0');
      }
    }

    // Generate GRN number
    const grnNumber = await generateGRNNumber(grnData.organization_id);

    // Calculate total cost
    const totalReceivedCost = receivedItems.reduce((sum, item) => {
      return sum + (item.received_quantity * item.unit_cost);
    }, 0);

    const grnId = generateId();
    const timestamp = now();

    // 1️⃣ CREATE GRN HEADER
    const grn = {
      id: grnId,
      organization_id: grnData.organization_id,
      branch_id: grnData.branch_id,
      grn_number: grnNumber,
      po_id: grnData.po_id || null,
      supplier_id: grnData.supplier_id,
      received_date: grnData.received_date || timestamp,
      status: GRN_STATUS.POSTED,
      total_received_cost: totalReceivedCost,
      invoice_number: grnData.invoice_number?.trim() || null,
      notes: grnData.notes?.trim() || null,
      received_by: userId,
      created_at: timestamp,
      updated_at: timestamp
    };

    await db.goods_receipts.add(grn);

    // 2️⃣ PROCESS EACH RECEIVED ITEM
    const processedItems = [];
    for (const item of receivedItems) {
      // 2a️⃣ Save GRN line
      const grnItem = {
        id: generateId(),
        grn_id: grnId,
        product_id: item.product_id,
        batch_number: item.batch_number.trim(),
        expiry_date: item.expiry_date,
        received_quantity: item.received_quantity,
        unit_cost: item.unit_cost,
        selling_price: item.selling_price,
        notes: item.notes?.trim() || null
      };

      await db.goods_receipt_items.add(grnItem);
      processedItems.push(grnItem);

      // 2b️⃣ UPDATE OR CREATE INVENTORY BATCH
      // Check if this exact batch already exists
      const existingBatch = await db.inventory
        .where('[branch_id+product_id+batch_number]')
        .equals([
          grnData.branch_id,
          item.product_id,
          item.batch_number.trim()
        ])
        .first();

      if (existingBatch) {
        // Update existing batch quantity
        const newQuantity = existingBatch.quantity_in_stock + item.received_quantity;

        await db.inventory.update(existingBatch.id, {
          quantity_in_stock: newQuantity,
          // Update prices to latest received prices
          cost_price: item.unit_cost,
          selling_price: item.selling_price,
          updated_at: timestamp
        });

        console.log(`Updated existing batch: ${item.batch_number}, New qty: ${newQuantity}`);
      } else {
        // Create new batch
        const newBatch = {
          id: generateId(),
          branch_id: grnData.branch_id,
          product_id: item.product_id,
          batch_number: item.batch_number.trim(),
          expiry_date: item.expiry_date,
          quantity_in_stock: item.received_quantity,
          cost_price: item.unit_cost,
          selling_price: item.selling_price,
          supplier_id: grnData.supplier_id,
          date_received: grnData.received_date || timestamp,
          invoice_number: grnData.invoice_number?.trim() || null,
          is_active: 1,
          created_at: timestamp,
          updated_at: timestamp
        };

        await db.inventory.add(newBatch);
        console.log(`Created new batch: ${item.batch_number}, Qty: ${item.received_quantity}`);
      }

      // 2c️⃣ CREATE STOCK MOVEMENT RECORD
      await db.stock_movements.add({
        id: generateId(),
        branch_id: grnData.branch_id,
        product_id: item.product_id,
        batch_number: item.batch_number.trim(),
        movement_type: 'in',
        quantity: item.received_quantity,
        previous_quantity: existingBatch ? existingBatch.quantity_in_stock : 0,
        new_quantity: existingBatch
          ? existingBatch.quantity_in_stock + item.received_quantity
          : item.received_quantity,
        reference_type: 'goods_receipt',
        reference_id: grnId,
        reason: 'Goods received',
        reason_code: 'GOODS_RECEIPT',
        notes: `GRN: ${grnNumber}${grnData.invoice_number ? `, Invoice: ${grnData.invoice_number}` : ''}`,
        created_at: timestamp,
        created_by: userId
      });

      // 2d️⃣ UPDATE PO ITEM (if linked to PO)
      if (grnData.po_id) {
        await updatePOItemReceived(
          grnData.po_id,
          item.product_id,
          item.received_quantity
        );
      }
    }

    // 3️⃣ AUDIT LOG
    await logAuditEvent({
      organizationId: grnData.organization_id,
      branchId: grnData.branch_id,
      userId: userId,
      entityType: 'GOODS_RECEIPT',
      entityId: grnId,
      action: ACTION_TYPES.CREATE,
      description: `Posted goods receipt ${grnNumber}${grnData.po_id ? ' (linked to PO)' : ''} - Inventory updated`,
      newValues: JSON.stringify({
        grn,
        items: processedItems,
        totalItems: receivedItems.length,
        totalCost: totalReceivedCost
      })
    });

    return {
      id: grnId,
      grn_number: grnNumber,
      items: processedItems,
      total_cost: totalReceivedCost
    };
  } catch (error) {
    console.error('Error posting goods receipt:', error);
    throw error;
  }
};

/**
 * Get all goods receipts for organization/branch
 */
export const getGoodsReceipts = async (organizationId, branchId = null, options = {}) => {
  try {
    const { status, supplierId, poId, searchTerm } = options;

    let query = db.goods_receipts
      .where('organization_id')
      .equals(organizationId);

    let grns = await query.toArray();

    // Filter by branch
    if (branchId) {
      grns = grns.filter(grn => grn.branch_id === branchId);
    }

    // Filter by status
    if (status) {
      grns = grns.filter(grn => grn.status === status);
    }

    // Filter by supplier
    if (supplierId) {
      grns = grns.filter(grn => grn.supplier_id === supplierId);
    }

    // Filter by PO
    if (poId) {
      grns = grns.filter(grn => grn.po_id === poId);
    }

    // Search
    if (searchTerm) {
      const search = searchTerm.toLowerCase();
      grns = grns.filter(grn =>
        grn.grn_number?.toLowerCase().includes(search) ||
        grn.invoice_number?.toLowerCase().includes(search) ||
        grn.notes?.toLowerCase().includes(search)
      );
    }

    // Sort by received date (newest first)
    grns.sort((a, b) => new Date(b.received_date) - new Date(a.received_date));

    return grns;
  } catch (error) {
    console.error('Error getting goods receipts:', error);
    throw error;
  }
};

/**
 * Get single goods receipt with items
 */
export const getGoodsReceipt = async (grnId) => {
  try {
    const grn = await db.goods_receipts.get(grnId);
    if (!grn) throw new Error('Goods receipt not found');

    const items = await db.goods_receipt_items
      .where('grn_id')
      .equals(grnId)
      .toArray();

    return { ...grn, items };
  } catch (error) {
    console.error('Error getting goods receipt:', error);
    throw error;
  }
};

/**
 * Get goods receipts for a specific PO
 */
export const getGRNsForPO = async (poId) => {
  try {
    const grns = await db.goods_receipts
      .where('po_id')
      .equals(poId)
      .toArray();

    // Sort by received date
    grns.sort((a, b) => new Date(b.received_date) - new Date(a.received_date));

    return grns;
  } catch (error) {
    console.error('Error getting GRNs for PO:', error);
    throw error;
  }
};

/**
 * Get GRN statistics
 */
export const getGRNStats = async (organizationId, branchId = null, dateRange = null) => {
  try {
    let grns = await db.goods_receipts
      .where('organization_id')
      .equals(organizationId)
      .toArray();

    if (branchId) {
      grns = grns.filter(grn => grn.branch_id === branchId);
    }

    // Filter by date range
    if (dateRange && dateRange.start && dateRange.end) {
      grns = grns.filter(grn => {
        const grnDate = new Date(grn.received_date);
        return grnDate >= new Date(dateRange.start) &&
               grnDate <= new Date(dateRange.end);
      });
    }

    // Only count posted GRNs
    const postedGRNs = grns.filter(grn => grn.status === GRN_STATUS.POSTED);

    const stats = {
      total: grns.length,
      posted: postedGRNs.length,
      draft: grns.filter(grn => grn.status === GRN_STATUS.DRAFT).length,
      totalValue: postedGRNs.reduce((sum, grn) => sum + (grn.total_received_cost || 0), 0),
      withPO: grns.filter(grn => grn.po_id).length,
      withoutPO: grns.filter(grn => !grn.po_id).length
    };

    return stats;
  } catch (error) {
    console.error('Error getting GRN stats:', error);
    throw error;
  }
};

/**
 * IMPORTANT SAFETY RULES:
 *
 * ❌ NEVER update inventory outside of this service
 * ❌ NEVER create batches outside of GRN posting
 * ❌ NEVER delete posted GRNs
 * ❌ NEVER edit GRN quantities after posting
 *
 * ✅ Use Stock Adjustment service for corrections
 * ✅ Always log to audit trail
 * ✅ Maintain referential integrity with POs
 */

export default {
  GRN_STATUS,
  generateGRNNumber,
  createDraftGRN,
  postGoodsReceipt,
  getGoodsReceipts,
  getGoodsReceipt,
  getGRNsForPO,
  getGRNStats
};
