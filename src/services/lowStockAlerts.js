import db from './database/db';

/**
 * Low Stock Alerts Service
 * Handles tracking and management of low stock and out of stock products
 */

// Stock status categories
export const STOCK_STATUS = {
  OUT_OF_STOCK: 'out_of_stock',
  CRITICAL: 'critical', // Below 25% of reorder level
  LOW: 'low', // Below reorder level
  ADEQUATE: 'adequate', // Above reorder level
};

export const STOCK_STATUS_LABELS = {
  [STOCK_STATUS.OUT_OF_STOCK]: 'Out of Stock',
  [STOCK_STATUS.CRITICAL]: 'Critical',
  [STOCK_STATUS.LOW]: 'Low Stock',
  [STOCK_STATUS.ADEQUATE]: 'Adequate',
};

// Get all low stock alerts (products below reorder level)
export const getLowStockAlerts = async (branchId, options = {}) => {
  try {
    const { status = 'all', searchTerm } = options;

    // Get all inventory grouped by product
    const inventory = await db.inventory
      .where('branch_id')
      .equals(branchId)
      .filter(inv => inv.is_active === 1)
      .toArray();

    // Group inventory by product and sum quantities
    const productStock = {};
    for (const inv of inventory) {
      if (!productStock[inv.product_id]) {
        productStock[inv.product_id] = {
          product_id: inv.product_id,
          total_stock: 0,
          batches: [],
        };
      }
      productStock[inv.product_id].total_stock += inv.quantity_in_stock;
      productStock[inv.product_id].batches.push({
        batch_number: inv.batch_number,
        quantity: inv.quantity_in_stock,
        expiry_date: inv.expiry_date,
      });
    }

    // Get all products for the organization
    const products = await db.products
      .filter(p => !p.deleted_at)
      .toArray();

    // Build alerts list
    const alerts = await Promise.all(
      products.map(async (product) => {
        const stockInfo = productStock[product.id] || { total_stock: 0, batches: [] };
        const reorderLevel = product.reorder_level || 10;

        // Determine status
        let stockStatus;
        let percentOfReorder;

        if (stockInfo.total_stock === 0) {
          stockStatus = STOCK_STATUS.OUT_OF_STOCK;
          percentOfReorder = 0;
        } else if (stockInfo.total_stock < reorderLevel * 0.25) {
          stockStatus = STOCK_STATUS.CRITICAL;
          percentOfReorder = Math.round((stockInfo.total_stock / reorderLevel) * 100);
        } else if (stockInfo.total_stock <= reorderLevel) {
          stockStatus = STOCK_STATUS.LOW;
          percentOfReorder = Math.round((stockInfo.total_stock / reorderLevel) * 100);
        } else {
          stockStatus = STOCK_STATUS.ADEQUATE;
          percentOfReorder = Math.round((stockInfo.total_stock / reorderLevel) * 100);
        }

        // Get latest cost price from inventory
        const latestInventory = inventory
          .filter(i => i.product_id === product.id)
          .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))[0];

        return {
          product_id: product.id,
          product_name: product.name,
          product_generic: product.generic_name || '',
          product_barcode: product.barcode || '',
          category_id: product.category_id,
          current_stock: stockInfo.total_stock,
          reorder_level: reorderLevel,
          stock_status: stockStatus,
          percent_of_reorder: percentOfReorder,
          units_needed: Math.max(0, reorderLevel - stockInfo.total_stock),
          batches: stockInfo.batches,
          batch_count: stockInfo.batches.length,
          cost_price: latestInventory?.cost_price || 0,
          restock_cost: Math.max(0, reorderLevel - stockInfo.total_stock) * (latestInventory?.cost_price || 0),
        };
      })
    );

    // Filter to only low stock items (exclude adequate)
    let filteredAlerts = alerts.filter(a => a.stock_status !== STOCK_STATUS.ADEQUATE);

    // Filter by status
    if (status !== 'all') {
      filteredAlerts = filteredAlerts.filter(a => a.stock_status === status);
    }

    // Filter by search term
    if (searchTerm) {
      const search = searchTerm.toLowerCase();
      filteredAlerts = filteredAlerts.filter(a =>
        a.product_name.toLowerCase().includes(search) ||
        a.product_generic?.toLowerCase().includes(search) ||
        a.product_barcode?.toLowerCase().includes(search)
      );
    }

    // Sort by status severity, then by percentage
    const statusOrder = {
      [STOCK_STATUS.OUT_OF_STOCK]: 0,
      [STOCK_STATUS.CRITICAL]: 1,
      [STOCK_STATUS.LOW]: 2,
    };

    filteredAlerts.sort((a, b) => {
      const orderDiff = statusOrder[a.stock_status] - statusOrder[b.stock_status];
      if (orderDiff !== 0) return orderDiff;
      return a.percent_of_reorder - b.percent_of_reorder;
    });

    return filteredAlerts;
  } catch (error) {
    console.error('Error getting low stock alerts:', error);
    throw error;
  }
};

// Get low stock summary stats
export const getLowStockSummary = async (branchId) => {
  try {
    const alerts = await getLowStockAlerts(branchId, { status: 'all' });

    const summary = {
      out_of_stock: { count: 0, restock_cost: 0 },
      critical: { count: 0, restock_cost: 0 },
      low: { count: 0, restock_cost: 0 },
      total: { count: 0, restock_cost: 0 },
    };

    for (const alert of alerts) {
      const status = alert.stock_status;
      if (summary[status]) {
        summary[status].count++;
        summary[status].restock_cost += alert.restock_cost;
      }
      summary.total.count++;
      summary.total.restock_cost += alert.restock_cost;
    }

    return summary;
  } catch (error) {
    console.error('Error getting low stock summary:', error);
    throw error;
  }
};

// Generate reorder list (products to restock)
export const generateReorderList = async (branchId) => {
  try {
    const alerts = await getLowStockAlerts(branchId, { status: 'all' });

    // Filter to items that need reordering
    const reorderList = alerts
      .filter(a => a.units_needed > 0)
      .map(a => ({
        product_name: a.product_name,
        product_generic: a.product_generic,
        current_stock: a.current_stock,
        reorder_level: a.reorder_level,
        suggested_order: Math.max(a.reorder_level * 2 - a.current_stock, a.units_needed),
        estimated_cost: a.cost_price * Math.max(a.reorder_level * 2 - a.current_stock, a.units_needed),
        status: a.stock_status,
      }));

    return reorderList;
  } catch (error) {
    console.error('Error generating reorder list:', error);
    throw error;
  }
};

export default {
  STOCK_STATUS,
  STOCK_STATUS_LABELS,
  getLowStockAlerts,
  getLowStockSummary,
  generateReorderList,
};
