import db from './database/db';

/**
 * Expiry Alerts Service
 * Handles tracking and management of expiring/expired products
 */

// Time range options for expiry alerts
export const EXPIRY_RANGES = {
  EXPIRED: 'expired',
  CRITICAL: 'critical', // 7 days
  WARNING: 'warning', // 30 days
  UPCOMING: 'upcoming', // 90 days
};

export const EXPIRY_RANGE_LABELS = {
  [EXPIRY_RANGES.EXPIRED]: 'Expired',
  [EXPIRY_RANGES.CRITICAL]: 'Expires in 7 days',
  [EXPIRY_RANGES.WARNING]: 'Expires in 30 days',
  [EXPIRY_RANGES.UPCOMING]: 'Expires in 90 days',
};

export const EXPIRY_RANGE_DAYS = {
  [EXPIRY_RANGES.EXPIRED]: 0,
  [EXPIRY_RANGES.CRITICAL]: 7,
  [EXPIRY_RANGES.WARNING]: 30,
  [EXPIRY_RANGES.UPCOMING]: 90,
};

// Get all expiring/expired inventory items
export const getExpiryAlerts = async (branchId, options = {}) => {
  try {
    const { range = 'all', searchTerm, includeZeroStock = false } = options;

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Get all inventory for the branch
    let inventory = await db.inventory
      .where('branch_id')
      .equals(branchId)
      .filter(inv => inv.is_active === 1)
      .toArray();

    // Filter out zero stock if not included
    if (!includeZeroStock) {
      inventory = inventory.filter(inv => inv.quantity_in_stock > 0);
    }

    // Calculate days until expiry and categorize
    const categorizedItems = await Promise.all(
      inventory.map(async (item) => {
        const product = await db.products.get(item.product_id);
        const expiryDate = new Date(item.expiry_date);
        expiryDate.setHours(0, 0, 0, 0);

        const daysUntilExpiry = Math.ceil((expiryDate - today) / (1000 * 60 * 60 * 24));

        let category;
        if (daysUntilExpiry <= 0) {
          category = EXPIRY_RANGES.EXPIRED;
        } else if (daysUntilExpiry <= 7) {
          category = EXPIRY_RANGES.CRITICAL;
        } else if (daysUntilExpiry <= 30) {
          category = EXPIRY_RANGES.WARNING;
        } else if (daysUntilExpiry <= 90) {
          category = EXPIRY_RANGES.UPCOMING;
        } else {
          category = null; // Not expiring soon
        }

        return {
          ...item,
          product_name: product?.name || 'Unknown Product',
          product_generic: product?.generic_name || '',
          product_barcode: product?.barcode || '',
          days_until_expiry: daysUntilExpiry,
          expiry_category: category,
          expiry_date_formatted: expiryDate.toLocaleDateString('en-GB', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
          }),
          total_value: item.quantity_in_stock * item.cost_price,
        };
      })
    );

    // Filter to only items that are expiring (within 90 days or expired)
    let alerts = categorizedItems.filter(item => item.expiry_category !== null);

    // Filter by range
    if (range !== 'all') {
      alerts = alerts.filter(item => item.expiry_category === range);
    }

    // Filter by search term
    if (searchTerm) {
      const search = searchTerm.toLowerCase();
      alerts = alerts.filter(item =>
        item.product_name.toLowerCase().includes(search) ||
        item.product_generic?.toLowerCase().includes(search) ||
        item.batch_number?.toLowerCase().includes(search)
      );
    }

    // Sort by days until expiry (most urgent first)
    alerts.sort((a, b) => a.days_until_expiry - b.days_until_expiry);

    return alerts;
  } catch (error) {
    console.error('Error getting expiry alerts:', error);
    throw error;
  }
};

// Get expiry summary stats
export const getExpirySummary = async (branchId) => {
  try {
    const alerts = await getExpiryAlerts(branchId, { range: 'all', includeZeroStock: false });

    const summary = {
      expired: { count: 0, value: 0, units: 0 },
      critical: { count: 0, value: 0, units: 0 },
      warning: { count: 0, value: 0, units: 0 },
      upcoming: { count: 0, value: 0, units: 0 },
      total: { count: 0, value: 0, units: 0 },
    };

    for (const item of alerts) {
      const category = item.expiry_category;
      if (category && summary[category]) {
        summary[category].count++;
        summary[category].value += item.total_value || 0;
        summary[category].units += item.quantity_in_stock || 0;
      }
      summary.total.count++;
      summary.total.value += item.total_value || 0;
      summary.total.units += item.quantity_in_stock || 0;
    }

    return summary;
  } catch (error) {
    console.error('Error getting expiry summary:', error);
    throw error;
  }
};

// Get products expiring within a specific date range
export const getExpiringBetween = async (branchId, startDate, endDate) => {
  try {
    const inventory = await db.inventory
      .where('branch_id')
      .equals(branchId)
      .filter(inv => {
        const expiry = new Date(inv.expiry_date);
        return inv.is_active === 1 &&
          inv.quantity_in_stock > 0 &&
          expiry >= startDate &&
          expiry <= endDate;
      })
      .toArray();

    // Enrich with product details
    const enriched = await Promise.all(
      inventory.map(async (item) => {
        const product = await db.products.get(item.product_id);
        return {
          ...item,
          product_name: product?.name || 'Unknown',
          product_generic: product?.generic_name || '',
        };
      })
    );

    return enriched;
  } catch (error) {
    console.error('Error getting expiring products:', error);
    throw error;
  }
};

// Mark expired items for disposal (set quantity to 0 and log)
export const markForDisposal = async (inventoryId, branchId, userId, reason = 'expired') => {
  try {
    const inventory = await db.inventory.get(inventoryId);
    if (!inventory) {
      throw new Error('Inventory item not found');
    }

    const previousQuantity = inventory.quantity_in_stock;

    // Update inventory to zero
    await db.inventory.update(inventoryId, {
      quantity_in_stock: 0,
      updated_at: new Date().toISOString(),
    });

    // Log the disposal as stock movement
    await db.stock_movements.add({
      id: crypto.randomUUID(),
      branch_id: branchId,
      product_id: inventory.product_id,
      batch_number: inventory.batch_number,
      movement_type: 'out',
      quantity: previousQuantity,
      previous_quantity: previousQuantity,
      new_quantity: 0,
      reference_type: 'disposal',
      reason: reason === 'expired' ? 'Expired product disposed' : reason,
      reason_code: 'expired',
      created_at: new Date().toISOString(),
      created_by: userId,
    });

    return { success: true, disposedQuantity: previousQuantity };
  } catch (error) {
    console.error('Error marking for disposal:', error);
    throw error;
  }
};

export default {
  EXPIRY_RANGES,
  EXPIRY_RANGE_LABELS,
  EXPIRY_RANGE_DAYS,
  getExpiryAlerts,
  getExpirySummary,
  getExpiringBetween,
  markForDisposal,
};
