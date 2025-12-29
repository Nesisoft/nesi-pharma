import db from './database/db';

/**
 * Reports Service
 * Handles report generation and analytics
 */

// Get date range helpers
export const getDateRange = (period) => {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  switch (period) {
    case 'today':
      return {
        start: startOfDay.toISOString(),
        end: now.toISOString(),
      };
    case 'yesterday':
      const yesterday = new Date(startOfDay);
      yesterday.setDate(yesterday.getDate() - 1);
      return {
        start: yesterday.toISOString(),
        end: startOfDay.toISOString(),
      };
    case 'week':
      const weekStart = new Date(startOfDay);
      weekStart.setDate(weekStart.getDate() - 7);
      return {
        start: weekStart.toISOString(),
        end: now.toISOString(),
      };
    case 'month':
      const monthStart = new Date(startOfDay);
      monthStart.setDate(monthStart.getDate() - 30);
      return {
        start: monthStart.toISOString(),
        end: now.toISOString(),
      };
    case 'quarter':
      const quarterStart = new Date(startOfDay);
      quarterStart.setDate(quarterStart.getDate() - 90);
      return {
        start: quarterStart.toISOString(),
        end: now.toISOString(),
      };
    case 'year':
      const yearStart = new Date(startOfDay);
      yearStart.setFullYear(yearStart.getFullYear() - 1);
      return {
        start: yearStart.toISOString(),
        end: now.toISOString(),
      };
    default:
      return {
        start: new Date(0).toISOString(),
        end: now.toISOString(),
      };
  }
};

// Sales Summary Report
export const getSalesSummary = async (branchId, period = 'month') => {
  try {
    const { start, end } = getDateRange(period);

    const sales = await db.sales
      .where('branch_id')
      .equals(branchId)
      .filter(sale => sale.sale_date >= start && sale.sale_date <= end && sale.status === 'completed')
      .toArray();

    const totalRevenue = sales.reduce((sum, sale) => sum + (sale.total_amount || 0), 0);
    const totalTransactions = sales.length;
    const averageTransaction = totalTransactions > 0 ? totalRevenue / totalTransactions : 0;

    // Group by payment method
    const paymentBreakdown = sales.reduce((acc, sale) => {
      const method = sale.payment_method || 'Unknown';
      acc[method] = (acc[method] || 0) + (sale.total_amount || 0);
      return acc;
    }, {});

    // Group by day for trend
    const dailyTrend = sales.reduce((acc, sale) => {
      const date = sale.sale_date.split('T')[0];
      if (!acc[date]) {
        acc[date] = { date, revenue: 0, transactions: 0 };
      }
      acc[date].revenue += sale.total_amount || 0;
      acc[date].transactions += 1;
      return acc;
    }, {});

    return {
      totalRevenue,
      totalTransactions,
      averageTransaction,
      paymentBreakdown,
      dailyTrend: Object.values(dailyTrend).sort((a, b) => a.date.localeCompare(b.date)),
    };
  } catch (error) {
    console.error('Error getting sales summary:', error);
    throw error;
  }
};

// Top Selling Products Report
export const getTopSellingProducts = async (branchId, period = 'month', limit = 10) => {
  try {
    const { start, end } = getDateRange(period);

    // Get sales in date range
    const sales = await db.sales
      .where('branch_id')
      .equals(branchId)
      .filter(sale => sale.sale_date >= start && sale.sale_date <= end && sale.status === 'completed')
      .toArray();

    const saleIds = sales.map(s => s.id);

    // Get sale items
    const saleItems = await db.sale_items
      .filter(item => saleIds.includes(item.sale_id))
      .toArray();

    // Aggregate by product
    const productSales = {};
    for (const item of saleItems) {
      if (!productSales[item.product_id]) {
        productSales[item.product_id] = {
          productId: item.product_id,
          quantity: 0,
          revenue: 0,
        };
      }
      productSales[item.product_id].quantity += item.quantity || 0;
      productSales[item.product_id].revenue += item.subtotal || 0;
    }

    // Get product details
    const productIds = Object.keys(productSales);
    const products = await db.products
      .filter(p => productIds.includes(p.id))
      .toArray();

    const productMap = products.reduce((acc, p) => {
      acc[p.id] = p;
      return acc;
    }, {});

    // Combine and sort
    const result = Object.values(productSales)
      .map(ps => ({
        ...ps,
        name: productMap[ps.productId]?.name || 'Unknown Product',
        genericName: productMap[ps.productId]?.generic_name || '',
      }))
      .sort((a, b) => b.quantity - a.quantity)
      .slice(0, limit);

    return result;
  } catch (error) {
    console.error('Error getting top selling products:', error);
    throw error;
  }
};

// Low Stock Report
export const getLowStockReport = async (branchId, threshold = 10) => {
  try {
    const inventory = await db.inventory
      .where('branch_id')
      .equals(branchId)
      .filter(inv => inv.quantity_in_stock <= threshold && inv.quantity_in_stock > 0)
      .toArray();

    // Get product details
    const productIds = inventory.map(inv => inv.product_id);
    const products = await db.products
      .filter(p => productIds.includes(p.id) && !p.deleted_at)
      .toArray();

    const productMap = products.reduce((acc, p) => {
      acc[p.id] = p;
      return acc;
    }, {});

    return inventory
      .map(inv => ({
        id: inv.id,
        productId: inv.product_id,
        name: productMap[inv.product_id]?.name || 'Unknown',
        genericName: productMap[inv.product_id]?.generic_name || '',
        currentStock: inv.quantity_in_stock,
        reorderLevel: productMap[inv.product_id]?.reorder_level || threshold,
        batchNumber: inv.batch_number,
        expiryDate: inv.expiry_date,
      }))
      .sort((a, b) => a.currentStock - b.currentStock);
  } catch (error) {
    console.error('Error getting low stock report:', error);
    throw error;
  }
};

// Expiring Products Report
export const getExpiringProductsReport = async (branchId, daysThreshold = 90) => {
  try {
    const thresholdDate = new Date();
    thresholdDate.setDate(thresholdDate.getDate() + daysThreshold);

    const inventory = await db.inventory
      .where('branch_id')
      .equals(branchId)
      .filter(inv => {
        if (!inv.expiry_date || inv.quantity_in_stock <= 0) return false;
        return new Date(inv.expiry_date) <= thresholdDate;
      })
      .toArray();

    // Get product details
    const productIds = inventory.map(inv => inv.product_id);
    const products = await db.products
      .filter(p => productIds.includes(p.id))
      .toArray();

    const productMap = products.reduce((acc, p) => {
      acc[p.id] = p;
      return acc;
    }, {});

    const now = new Date();
    return inventory
      .map(inv => {
        const expiryDate = new Date(inv.expiry_date);
        const daysUntilExpiry = Math.ceil((expiryDate - now) / (1000 * 60 * 60 * 24));
        return {
          id: inv.id,
          productId: inv.product_id,
          name: productMap[inv.product_id]?.name || 'Unknown',
          genericName: productMap[inv.product_id]?.generic_name || '',
          currentStock: inv.quantity_in_stock,
          batchNumber: inv.batch_number,
          expiryDate: inv.expiry_date,
          daysUntilExpiry,
          isExpired: daysUntilExpiry < 0,
        };
      })
      .sort((a, b) => a.daysUntilExpiry - b.daysUntilExpiry);
  } catch (error) {
    console.error('Error getting expiring products report:', error);
    throw error;
  }
};

// Out of Stock Report
export const getOutOfStockReport = async (branchId) => {
  try {
    // Get all products
    const products = await db.products
      .filter(p => !p.deleted_at)
      .toArray();

    // Get inventory for branch
    const inventory = await db.inventory
      .where('branch_id')
      .equals(branchId)
      .toArray();

    const inventoryMap = inventory.reduce((acc, inv) => {
      if (!acc[inv.product_id]) {
        acc[inv.product_id] = 0;
      }
      acc[inv.product_id] += inv.quantity_in_stock || 0;
      return acc;
    }, {});

    // Find products with zero or no inventory
    const outOfStock = products
      .filter(p => !inventoryMap[p.id] || inventoryMap[p.id] <= 0)
      .map(p => ({
        id: p.id,
        name: p.name,
        genericName: p.generic_name,
        category: p.category_id,
        reorderLevel: p.reorder_level || 10,
      }));

    return outOfStock;
  } catch (error) {
    console.error('Error getting out of stock report:', error);
    throw error;
  }
};

// Inventory Value Report
export const getInventoryValueReport = async (branchId) => {
  try {
    const inventory = await db.inventory
      .where('branch_id')
      .equals(branchId)
      .filter(inv => inv.quantity_in_stock > 0)
      .toArray();

    // Get product details
    const productIds = [...new Set(inventory.map(inv => inv.product_id))];
    const products = await db.products
      .filter(p => productIds.includes(p.id))
      .toArray();

    const productMap = products.reduce((acc, p) => {
      acc[p.id] = p;
      return acc;
    }, {});

    // Get categories
    const categories = await db.product_categories.toArray();
    const categoryMap = categories.reduce((acc, c) => {
      acc[c.id] = c.name;
      return acc;
    }, {});

    let totalCostValue = 0;
    let totalRetailValue = 0;
    const categoryBreakdown = {};

    const items = inventory.map(inv => {
      const product = productMap[inv.product_id];
      const costValue = (inv.cost_price || 0) * inv.quantity_in_stock;
      const retailValue = (inv.selling_price || 0) * inv.quantity_in_stock;
      const categoryId = product?.category_id;
      const categoryName = categoryMap[categoryId] || 'Uncategorized';

      totalCostValue += costValue;
      totalRetailValue += retailValue;

      if (!categoryBreakdown[categoryName]) {
        categoryBreakdown[categoryName] = { costValue: 0, retailValue: 0, items: 0 };
      }
      categoryBreakdown[categoryName].costValue += costValue;
      categoryBreakdown[categoryName].retailValue += retailValue;
      categoryBreakdown[categoryName].items += 1;

      return {
        id: inv.id,
        productId: inv.product_id,
        name: product?.name || 'Unknown',
        category: categoryName,
        quantity: inv.quantity_in_stock,
        costPrice: inv.cost_price || 0,
        sellingPrice: inv.selling_price || 0,
        costValue,
        retailValue,
        potentialProfit: retailValue - costValue,
      };
    });

    return {
      totalCostValue,
      totalRetailValue,
      potentialProfit: totalRetailValue - totalCostValue,
      totalItems: items.length,
      totalUnits: items.reduce((sum, item) => sum + item.quantity, 0),
      categoryBreakdown,
      items: items.sort((a, b) => b.retailValue - a.retailValue),
    };
  } catch (error) {
    console.error('Error getting inventory value report:', error);
    throw error;
  }
};

// Sales by Hour Report (for peak hours analysis)
export const getSalesByHourReport = async (branchId, period = 'week') => {
  try {
    const { start, end } = getDateRange(period);

    const sales = await db.sales
      .where('branch_id')
      .equals(branchId)
      .filter(sale => sale.sale_date >= start && sale.sale_date <= end && sale.status === 'completed')
      .toArray();

    const hourlyData = Array(24).fill(null).map((_, hour) => ({
      hour,
      label: `${hour.toString().padStart(2, '0')}:00`,
      transactions: 0,
      revenue: 0,
    }));

    sales.forEach(sale => {
      const hour = new Date(sale.sale_date).getHours();
      hourlyData[hour].transactions += 1;
      hourlyData[hour].revenue += sale.total_amount || 0;
    });

    return hourlyData;
  } catch (error) {
    console.error('Error getting sales by hour report:', error);
    throw error;
  }
};

// Profit Margin Report
export const getProfitMarginReport = async (branchId, period = 'month') => {
  try {
    const { start, end } = getDateRange(period);

    const sales = await db.sales
      .where('branch_id')
      .equals(branchId)
      .filter(sale => sale.sale_date >= start && sale.sale_date <= end && sale.status === 'completed')
      .toArray();

    const saleIds = sales.map(s => s.id);

    const saleItems = await db.sale_items
      .filter(item => saleIds.includes(item.sale_id))
      .toArray();

    let totalRevenue = 0;
    let totalCost = 0;

    saleItems.forEach(item => {
      totalRevenue += item.subtotal || 0;
      totalCost += (item.cost_price || 0) * (item.quantity || 0);
    });

    const grossProfit = totalRevenue - totalCost;
    const profitMargin = totalRevenue > 0 ? (grossProfit / totalRevenue) * 100 : 0;

    return {
      totalRevenue,
      totalCost,
      grossProfit,
      profitMargin: profitMargin.toFixed(2),
    };
  } catch (error) {
    console.error('Error getting profit margin report:', error);
    throw error;
  }
};

export default {
  getDateRange,
  getSalesSummary,
  getTopSellingProducts,
  getLowStockReport,
  getExpiringProductsReport,
  getOutOfStockReport,
  getInventoryValueReport,
  getSalesByHourReport,
  getProfitMarginReport,
};
