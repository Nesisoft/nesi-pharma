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

    // Include partially_refunded sales - we'll use net amounts
    const sales = await db.sales
      .where('branch_id')
      .equals(branchId)
      .filter(sale =>
        sale.sale_date >= start &&
        sale.sale_date <= end &&
        (sale.status === 'completed' || sale.status === 'partially_refunded')
      )
      .toArray();

    // Use net_amount if available (after refunds), otherwise fall back to total_amount
    const totalRevenue = sales.reduce((sum, sale) => sum + (sale.net_amount ?? sale.total_amount ?? 0), 0);
    const totalRefunds = sales.reduce((sum, sale) => sum + (sale.refund_total || 0), 0);
    const totalTransactions = sales.length;
    const averageTransaction = totalTransactions > 0 ? totalRevenue / totalTransactions : 0;

    // Group by payment method (use net amounts)
    const paymentBreakdown = sales.reduce((acc, sale) => {
      const method = sale.payment_method || 'Unknown';
      acc[method] = (acc[method] || 0) + (sale.net_amount ?? sale.total_amount ?? 0);
      return acc;
    }, {});

    // Group by day for trend (use net amounts)
    const dailyTrend = sales.reduce((acc, sale) => {
      const date = sale.sale_date.split('T')[0];
      if (!acc[date]) {
        acc[date] = { date, revenue: 0, transactions: 0, refunds: 0 };
      }
      acc[date].revenue += sale.net_amount ?? sale.total_amount ?? 0;
      acc[date].refunds += sale.refund_total || 0;
      acc[date].transactions += 1;
      return acc;
    }, {});

    return {
      totalRevenue,
      totalRefunds,
      netRevenue: totalRevenue,  // Revenue is already net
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

    // Get sales in date range (include partially refunded)
    const sales = await db.sales
      .where('branch_id')
      .equals(branchId)
      .filter(sale =>
        sale.sale_date >= start &&
        sale.sale_date <= end &&
        (sale.status === 'completed' || sale.status === 'partially_refunded')
      )
      .toArray();

    const saleIds = sales.map(s => s.id);

    // Get sale items
    const saleItems = await db.sale_items
      .filter(item => saleIds.includes(item.sale_id))
      .toArray();

    // Aggregate by product (using NET quantities after refunds)
    const productSales = {};
    for (const item of saleItems) {
      if (!productSales[item.product_id]) {
        productSales[item.product_id] = {
          productId: item.product_id,
          quantity: 0,
          revenue: 0,
        };
      }
      // Use net quantity and revenue (original - refunded)
      const netQuantity = (item.quantity || 0) - (item.quantity_refunded || 0);
      const netRevenue = (item.subtotal || 0) - (item.refunded_amount || 0);
      productSales[item.product_id].quantity += netQuantity;
      productSales[item.product_id].revenue += netRevenue;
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

// Sales by Category Report
export const getSalesByCategoryReport = async (branchId, period = 'month') => {
  try {
    const { start, end } = getDateRange(period);

    // Get sales in date range (include partially_refunded sales with net amounts)
    const sales = await db.sales
      .where('branch_id')
      .equals(branchId)
      .filter(sale =>
        sale.sale_date >= start &&
        sale.sale_date <= end &&
        (sale.status === 'completed' || sale.status === 'partially_refunded')
      )
      .toArray();

    const saleIds = sales.map(s => s.id);

    // Get sale items
    const saleItems = await db.sale_items
      .filter(item => saleIds.includes(item.sale_id))
      .toArray();

    // Get all products and categories
    const productIds = [...new Set(saleItems.map(item => item.product_id))];
    const products = await db.products
      .filter(p => productIds.includes(p.id))
      .toArray();

    const categories = await db.product_categories.toArray();
    const categoryMap = categories.reduce((acc, c) => {
      acc[c.id] = c.name;
      return acc;
    }, {});

    const productMap = products.reduce((acc, p) => {
      acc[p.id] = {
        ...p,
        categoryName: categoryMap[p.category_id] || 'Uncategorized',
      };
      return acc;
    }, {});

    // Aggregate by category (using NET amounts after refunds)
    const categorySales = {};
    for (const item of saleItems) {
      const product = productMap[item.product_id];
      const categoryName = product?.categoryName || 'Uncategorized';

      if (!categorySales[categoryName]) {
        categorySales[categoryName] = {
          category: categoryName,
          quantity: 0,
          revenue: 0,
          cost: 0,
          transactions: new Set(),
          products: new Set(),
        };
      }

      // Use net quantities and amounts (original - refunded)
      const netQuantity = (item.quantity || 0) - (item.quantity_refunded || 0);
      const netRevenue = (item.subtotal || 0) - (item.refunded_amount || 0);
      const netCost = (item.cost_price || 0) * netQuantity;

      categorySales[categoryName].quantity += netQuantity;
      categorySales[categoryName].revenue += netRevenue;
      categorySales[categoryName].cost += netCost;
      categorySales[categoryName].transactions.add(item.sale_id);
      categorySales[categoryName].products.add(item.product_id);
    }

    // Convert Sets to counts and calculate profit
    const result = Object.values(categorySales)
      .map(cat => ({
        category: cat.category,
        quantity: cat.quantity,
        revenue: cat.revenue,
        cost: cat.cost,
        profit: cat.revenue - cat.cost,
        profitMargin: cat.revenue > 0 ? ((cat.revenue - cat.cost) / cat.revenue * 100).toFixed(1) : 0,
        transactionCount: cat.transactions.size,
        productCount: cat.products.size,
      }))
      .sort((a, b) => b.revenue - a.revenue);

    const totalRevenue = result.reduce((sum, cat) => sum + cat.revenue, 0);
    const totalQuantity = result.reduce((sum, cat) => sum + cat.quantity, 0);

    return {
      categories: result.map(cat => ({
        ...cat,
        revenuePercentage: totalRevenue > 0 ? ((cat.revenue / totalRevenue) * 100).toFixed(1) : 0,
      })),
      totalRevenue,
      totalQuantity,
      totalCategories: result.length,
    };
  } catch (error) {
    console.error('Error getting sales by category report:', error);
    throw error;
  }
};

// Batch-wise Stock Report
export const getBatchWiseStockReport = async (branchId) => {
  try {
    const inventory = await db.inventory
      .where('branch_id')
      .equals(branchId)
      .filter(inv => inv.is_active === 1)
      .toArray();

    // Get product details
    const productIds = [...new Set(inventory.map(inv => inv.product_id))];
    const products = await db.products
      .filter(p => productIds.includes(p.id))
      .toArray();

    const categories = await db.product_categories.toArray();
    const categoryMap = categories.reduce((acc, c) => {
      acc[c.id] = c.name;
      return acc;
    }, {});

    const productMap = products.reduce((acc, p) => {
      acc[p.id] = {
        ...p,
        categoryName: categoryMap[p.category_id] || 'Uncategorized',
      };
      return acc;
    }, {});

    const now = new Date();

    // Map inventory to batch details
    const batches = inventory.map(inv => {
      const product = productMap[inv.product_id];
      const expiryDate = inv.expiry_date ? new Date(inv.expiry_date) : null;
      const daysUntilExpiry = expiryDate ? Math.ceil((expiryDate - now) / (1000 * 60 * 60 * 24)) : null;

      let expiryStatus = 'good';
      if (daysUntilExpiry !== null) {
        if (daysUntilExpiry < 0) expiryStatus = 'expired';
        else if (daysUntilExpiry <= 30) expiryStatus = 'critical';
        else if (daysUntilExpiry <= 90) expiryStatus = 'warning';
      }

      return {
        id: inv.id,
        productId: inv.product_id,
        productName: product?.name || 'Unknown',
        genericName: product?.generic_name || '',
        category: product?.categoryName || 'Uncategorized',
        batchNumber: inv.batch_number,
        quantity: inv.quantity_in_stock,
        costPrice: inv.cost_price || 0,
        sellingPrice: inv.selling_price || 0,
        costValue: (inv.cost_price || 0) * inv.quantity_in_stock,
        retailValue: (inv.selling_price || 0) * inv.quantity_in_stock,
        expiryDate: inv.expiry_date,
        daysUntilExpiry,
        expiryStatus,
        dateReceived: inv.date_received,
        supplierId: inv.supplier_id,
      };
    });

    // Sort by product name, then by expiry date (FEFO)
    batches.sort((a, b) => {
      const nameCompare = a.productName.localeCompare(b.productName);
      if (nameCompare !== 0) return nameCompare;
      // For same product, sort by expiry date (earliest first - FEFO)
      if (a.expiryDate && b.expiryDate) {
        return new Date(a.expiryDate) - new Date(b.expiryDate);
      }
      return 0;
    });

    // Summary statistics
    const summary = {
      totalBatches: batches.length,
      totalProducts: productIds.length,
      totalUnits: batches.reduce((sum, b) => sum + b.quantity, 0),
      totalCostValue: batches.reduce((sum, b) => sum + b.costValue, 0),
      totalRetailValue: batches.reduce((sum, b) => sum + b.retailValue, 0),
      expiredBatches: batches.filter(b => b.expiryStatus === 'expired').length,
      criticalBatches: batches.filter(b => b.expiryStatus === 'critical').length,
      warningBatches: batches.filter(b => b.expiryStatus === 'warning').length,
    };

    return {
      batches,
      summary,
    };
  } catch (error) {
    console.error('Error getting batch-wise stock report:', error);
    throw error;
  }
};

// Period Comparison Report
export const getPeriodComparisonReport = async (branchId, period1, period2) => {
  try {
    const range1 = getDateRange(period1);
    const range2 = getDateRange(period2);

    // Get sales for both periods
    const [sales1, sales2] = await Promise.all([
      db.sales
        .where('branch_id')
        .equals(branchId)
        .filter(sale => sale.sale_date >= range1.start && sale.sale_date <= range1.end && sale.status === 'completed')
        .toArray(),
      db.sales
        .where('branch_id')
        .equals(branchId)
        .filter(sale => sale.sale_date >= range2.start && sale.sale_date <= range2.end && sale.status === 'completed')
        .toArray(),
    ]);

    // Get sale items for both periods
    const saleIds1 = sales1.map(s => s.id);
    const saleIds2 = sales2.map(s => s.id);

    const [saleItems1, saleItems2] = await Promise.all([
      db.sale_items.filter(item => saleIds1.includes(item.sale_id)).toArray(),
      db.sale_items.filter(item => saleIds2.includes(item.sale_id)).toArray(),
    ]);

    // Calculate metrics for period 1
    const revenue1 = sales1.reduce((sum, sale) => sum + (sale.total_amount || 0), 0);
    const transactions1 = sales1.length;
    const itemsSold1 = saleItems1.reduce((sum, item) => sum + (item.quantity || 0), 0);
    const cost1 = saleItems1.reduce((sum, item) => sum + (item.cost_price || 0) * (item.quantity || 0), 0);
    const profit1 = revenue1 - cost1;
    const avgTransaction1 = transactions1 > 0 ? revenue1 / transactions1 : 0;

    // Calculate metrics for period 2
    const revenue2 = sales2.reduce((sum, sale) => sum + (sale.total_amount || 0), 0);
    const transactions2 = sales2.length;
    const itemsSold2 = saleItems2.reduce((sum, item) => sum + (item.quantity || 0), 0);
    const cost2 = saleItems2.reduce((sum, item) => sum + (item.cost_price || 0) * (item.quantity || 0), 0);
    const profit2 = revenue2 - cost2;
    const avgTransaction2 = transactions2 > 0 ? revenue2 / transactions2 : 0;

    // Calculate changes
    const calcChange = (current, previous) => {
      if (previous === 0) return current > 0 ? 100 : 0;
      return ((current - previous) / previous * 100).toFixed(1);
    };

    return {
      period1: {
        label: getPeriodLabel(period1),
        startDate: range1.start,
        endDate: range1.end,
        revenue: revenue1,
        transactions: transactions1,
        itemsSold: itemsSold1,
        cost: cost1,
        profit: profit1,
        profitMargin: revenue1 > 0 ? ((profit1 / revenue1) * 100).toFixed(1) : 0,
        avgTransaction: avgTransaction1,
      },
      period2: {
        label: getPeriodLabel(period2),
        startDate: range2.start,
        endDate: range2.end,
        revenue: revenue2,
        transactions: transactions2,
        itemsSold: itemsSold2,
        cost: cost2,
        profit: profit2,
        profitMargin: revenue2 > 0 ? ((profit2 / revenue2) * 100).toFixed(1) : 0,
        avgTransaction: avgTransaction2,
      },
      changes: {
        revenue: calcChange(revenue1, revenue2),
        transactions: calcChange(transactions1, transactions2),
        itemsSold: calcChange(itemsSold1, itemsSold2),
        profit: calcChange(profit1, profit2),
        avgTransaction: calcChange(avgTransaction1, avgTransaction2),
      },
    };
  } catch (error) {
    console.error('Error getting period comparison report:', error);
    throw error;
  }
};

// Helper function for period labels
const getPeriodLabel = (period) => {
  const labels = {
    today: 'Today',
    yesterday: 'Yesterday',
    week: 'Last 7 Days',
    month: 'Last 30 Days',
    quarter: 'Last 90 Days',
    year: 'Last Year',
  };
  return labels[period] || period;
};

// Dead Stock Report - products with no sales movement in specified days
export const getDeadStockReport = async (branchId, daysThreshold = 90) => {
  try {
    const thresholdDate = new Date();
    thresholdDate.setDate(thresholdDate.getDate() - daysThreshold);

    // Get all inventory items with stock
    const inventory = await db.inventory
      .where('branch_id')
      .equals(branchId)
      .filter(inv => inv.quantity_in_stock > 0 && inv.is_active === 1)
      .toArray();

    const productIds = [...new Set(inventory.map(inv => inv.product_id))];

    // Get all sales in the threshold period
    const recentSales = await db.sales
      .where('branch_id')
      .equals(branchId)
      .filter(sale => sale.sale_date >= thresholdDate.toISOString() && sale.status === 'completed')
      .toArray();

    const recentSaleIds = recentSales.map(s => s.id);

    // Get sale items to find which products were sold
    const soldItems = await db.sale_items
      .filter(item => recentSaleIds.includes(item.sale_id))
      .toArray();

    const soldProductIds = new Set(soldItems.map(item => item.product_id));

    // Get products
    const products = await db.products
      .filter(p => productIds.includes(p.id) && !p.deleted_at)
      .toArray();

    const categories = await db.product_categories.toArray();
    const categoryMap = categories.reduce((acc, c) => {
      acc[c.id] = c.name;
      return acc;
    }, {});

    const productMap = products.reduce((acc, p) => {
      acc[p.id] = {
        ...p,
        categoryName: categoryMap[p.category_id] || 'Uncategorized',
      };
      return acc;
    }, {});

    // Find dead stock - products in inventory that haven't been sold
    const deadStockProducts = {};

    for (const inv of inventory) {
      if (!soldProductIds.has(inv.product_id)) {
        const product = productMap[inv.product_id];
        if (!product) continue;

        if (!deadStockProducts[inv.product_id]) {
          deadStockProducts[inv.product_id] = {
            productId: inv.product_id,
            productName: product.name,
            genericName: product.generic_name || '',
            category: product.categoryName,
            totalQuantity: 0,
            totalCostValue: 0,
            totalRetailValue: 0,
            batches: [],
          };
        }

        deadStockProducts[inv.product_id].totalQuantity += inv.quantity_in_stock;
        deadStockProducts[inv.product_id].totalCostValue += (inv.cost_price || 0) * inv.quantity_in_stock;
        deadStockProducts[inv.product_id].totalRetailValue += (inv.selling_price || 0) * inv.quantity_in_stock;
        deadStockProducts[inv.product_id].batches.push({
          batchNumber: inv.batch_number,
          quantity: inv.quantity_in_stock,
          expiryDate: inv.expiry_date,
          dateReceived: inv.date_received,
        });
      }
    }

    // Get last sale date for each dead stock product (historical)
    const deadProducts = Object.values(deadStockProducts);
    for (const product of deadProducts) {
      // Find the most recent sale for this product (if any)
      const allSalesItems = await db.sale_items
        .filter(item => item.product_id === product.productId)
        .toArray();

      if (allSalesItems.length > 0) {
        const saleIdsForProduct = allSalesItems.map(item => item.sale_id);
        const salesForProduct = await db.sales
          .filter(s => saleIdsForProduct.includes(s.id) && s.status === 'completed')
          .toArray();

        if (salesForProduct.length > 0) {
          const lastSale = salesForProduct.sort((a, b) =>
            new Date(b.sale_date) - new Date(a.sale_date)
          )[0];
          product.lastSaleDate = lastSale.sale_date;
          product.daysSinceLastSale = Math.ceil(
            (new Date() - new Date(lastSale.sale_date)) / (1000 * 60 * 60 * 24)
          );
        }
      }

      if (!product.lastSaleDate) {
        product.lastSaleDate = null;
        product.daysSinceLastSale = 'Never sold';
      }
    }

    // Sort by retail value (highest value dead stock first)
    deadProducts.sort((a, b) => b.totalRetailValue - a.totalRetailValue);

    // Summary
    const summary = {
      totalProducts: deadProducts.length,
      totalUnits: deadProducts.reduce((sum, p) => sum + p.totalQuantity, 0),
      totalCostValue: deadProducts.reduce((sum, p) => sum + p.totalCostValue, 0),
      totalRetailValue: deadProducts.reduce((sum, p) => sum + p.totalRetailValue, 0),
      potentialLoss: deadProducts.reduce((sum, p) => sum + p.totalCostValue, 0), // Capital tied up
      thresholdDays: daysThreshold,
    };

    return {
      products: deadProducts,
      summary,
    };
  } catch (error) {
    console.error('Error getting dead stock report:', error);
    throw error;
  }
};

// FEFO Recommendations Report - products sorted by expiry for dispensing priority
export const getFEFORecommendations = async (branchId) => {
  try {
    const inventory = await db.inventory
      .where('branch_id')
      .equals(branchId)
      .filter(inv => inv.quantity_in_stock > 0 && inv.is_active === 1 && inv.expiry_date)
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

    const now = new Date();

    // Group by product and sort batches by expiry
    const productBatches = {};
    for (const inv of inventory) {
      const product = productMap[inv.product_id];
      if (!product) continue;

      if (!productBatches[inv.product_id]) {
        productBatches[inv.product_id] = {
          productId: inv.product_id,
          productName: product.name,
          genericName: product.generic_name || '',
          batches: [],
        };
      }

      const expiryDate = new Date(inv.expiry_date);
      const daysUntilExpiry = Math.ceil((expiryDate - now) / (1000 * 60 * 60 * 24));

      productBatches[inv.product_id].batches.push({
        id: inv.id,
        batchNumber: inv.batch_number,
        quantity: inv.quantity_in_stock,
        expiryDate: inv.expiry_date,
        daysUntilExpiry,
        isExpired: daysUntilExpiry < 0,
        isCritical: daysUntilExpiry >= 0 && daysUntilExpiry <= 30,
        isWarning: daysUntilExpiry > 30 && daysUntilExpiry <= 90,
        sellingPrice: inv.selling_price,
      });
    }

    // Sort batches within each product by expiry date (FEFO)
    const result = Object.values(productBatches).map(product => {
      product.batches.sort((a, b) => new Date(a.expiryDate) - new Date(b.expiryDate));
      product.recommendedBatch = product.batches[0]; // First expiring batch
      product.totalBatches = product.batches.length;
      product.totalQuantity = product.batches.reduce((sum, b) => sum + b.quantity, 0);
      product.hasExpiringStock = product.batches.some(b => b.isExpired || b.isCritical || b.isWarning);
      return product;
    });

    // Sort products: those with expiring stock first
    result.sort((a, b) => {
      if (a.hasExpiringStock && !b.hasExpiringStock) return -1;
      if (!a.hasExpiringStock && b.hasExpiringStock) return 1;
      // Then by earliest expiry
      return new Date(a.recommendedBatch.expiryDate) - new Date(b.recommendedBatch.expiryDate);
    });

    return {
      products: result,
      summary: {
        totalProducts: result.length,
        productsWithExpiringStock: result.filter(p => p.hasExpiringStock).length,
        productsWithExpiredStock: result.filter(p => p.batches.some(b => b.isExpired)).length,
      },
    };
  } catch (error) {
    console.error('Error getting FEFO recommendations:', error);
    throw error;
  }
};

// Dashboard Analytics - Sales Trend for Last 7 Days
export const getDailySalesTrend = async (branchId, days = 7) => {
  try {
    const result = [];
    const now = new Date();

    for (let i = days - 1; i >= 0; i--) {
      const date = new Date(now);
      date.setDate(date.getDate() - i);
      const dateStr = date.toISOString().split('T')[0];

      const sales = await db.sales
        .where('branch_id')
        .equals(branchId)
        .filter(sale => sale.sale_date.startsWith(dateStr) && sale.status === 'completed')
        .toArray();

      const saleIds = sales.map(s => s.id);
      const saleItems = await db.sale_items
        .filter(item => saleIds.includes(item.sale_id))
        .toArray();

      const revenue = sales.reduce((sum, s) => sum + (s.total_amount || 0), 0);
      const cost = saleItems.reduce((sum, item) => sum + ((item.cost_price || 0) * (item.quantity || 0)), 0);
      const profit = revenue - cost;

      result.push({
        date: dateStr,
        label: date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }),
        shortLabel: date.toLocaleDateString('en-US', { weekday: 'short' }),
        revenue,
        cost,
        profit,
        transactions: sales.length,
      });
    }

    return result;
  } catch (error) {
    console.error('Error getting daily sales trend:', error);
    throw error;
  }
};

// Dashboard Analytics - Profit Analysis
export const getProfitAnalysis = async (branchId, period = 'month') => {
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

    const totalRevenue = sales.reduce((sum, s) => sum + (s.total_amount || 0), 0);
    const totalCost = saleItems.reduce((sum, item) => sum + ((item.cost_price || 0) * (item.quantity || 0)), 0);
    const grossProfit = totalRevenue - totalCost;
    const profitMargin = totalRevenue > 0 ? (grossProfit / totalRevenue * 100) : 0;

    // Calculate average daily profit
    const daysDiff = Math.max(1, Math.ceil((new Date(end) - new Date(start)) / (1000 * 60 * 60 * 24)));
    const avgDailyProfit = grossProfit / daysDiff;
    const avgDailyRevenue = totalRevenue / daysDiff;

    // Get previous period for comparison
    const prevStart = new Date(start);
    const prevEnd = new Date(end);
    const periodDays = Math.ceil((prevEnd - prevStart) / (1000 * 60 * 60 * 24));
    prevStart.setDate(prevStart.getDate() - periodDays);
    prevEnd.setDate(prevEnd.getDate() - periodDays);

    const prevSales = await db.sales
      .where('branch_id')
      .equals(branchId)
      .filter(sale =>
        sale.sale_date >= prevStart.toISOString() &&
        sale.sale_date <= prevEnd.toISOString() &&
        sale.status === 'completed'
      )
      .toArray();

    const prevSaleIds = prevSales.map(s => s.id);
    const prevSaleItems = await db.sale_items
      .filter(item => prevSaleIds.includes(item.sale_id))
      .toArray();

    const prevRevenue = prevSales.reduce((sum, s) => sum + (s.total_amount || 0), 0);
    const prevCost = prevSaleItems.reduce((sum, item) => sum + ((item.cost_price || 0) * (item.quantity || 0)), 0);
    const prevProfit = prevRevenue - prevCost;

    // Calculate growth percentages
    const revenueGrowth = prevRevenue > 0 ? ((totalRevenue - prevRevenue) / prevRevenue * 100) : 0;
    const profitGrowth = prevProfit > 0 ? ((grossProfit - prevProfit) / prevProfit * 100) : 0;

    return {
      totalRevenue,
      totalCost,
      grossProfit,
      profitMargin: profitMargin.toFixed(1),
      avgDailyProfit,
      avgDailyRevenue,
      transactions: sales.length,
      itemsSold: saleItems.reduce((sum, item) => sum + (item.quantity || 0), 0),
      revenueGrowth: revenueGrowth.toFixed(1),
      profitGrowth: profitGrowth.toFixed(1),
      prevRevenue,
      prevProfit,
    };
  } catch (error) {
    console.error('Error getting profit analysis:', error);
    throw error;
  }
};

// Dashboard Analytics - Category Breakdown for Pie Chart
export const getCategoryBreakdown = async (branchId, period = 'month') => {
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

    // Get products and categories
    const productIds = [...new Set(saleItems.map(item => item.product_id))];
    const products = await db.products
      .filter(p => productIds.includes(p.id))
      .toArray();

    const categories = await db.product_categories.toArray();
    const categoryMap = categories.reduce((acc, c) => {
      acc[c.id] = c.name;
      return acc;
    }, {});

    const productMap = products.reduce((acc, p) => {
      acc[p.id] = categoryMap[p.category_id] || 'Uncategorized';
      return acc;
    }, {});

    // Aggregate by category
    const categoryTotals = {};
    for (const item of saleItems) {
      const category = productMap[item.product_id] || 'Uncategorized';
      if (!categoryTotals[category]) {
        categoryTotals[category] = 0;
      }
      categoryTotals[category] += item.subtotal || 0;
    }

    // Convert to array and sort
    const result = Object.entries(categoryTotals)
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 8); // Top 8 categories

    return result;
  } catch (error) {
    console.error('Error getting category breakdown:', error);
    throw error;
  }
};

// Dashboard Analytics - Product Performance Metrics
export const getProductPerformanceMetrics = async (branchId, period = 'month') => {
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

    // Get products
    const productIds = [...new Set(saleItems.map(item => item.product_id))];
    const products = await db.products
      .filter(p => productIds.includes(p.id))
      .toArray();

    const productMap = products.reduce((acc, p) => {
      acc[p.id] = p;
      return acc;
    }, {});

    // Aggregate by product
    const productStats = {};
    for (const item of saleItems) {
      const product = productMap[item.product_id];
      if (!product) continue;

      if (!productStats[item.product_id]) {
        productStats[item.product_id] = {
          id: item.product_id,
          name: product.name,
          genericName: product.generic_name,
          quantity: 0,
          revenue: 0,
          cost: 0,
          profit: 0,
          transactions: new Set(),
        };
      }

      const revenue = item.subtotal || 0;
      const cost = (item.cost_price || 0) * (item.quantity || 0);

      productStats[item.product_id].quantity += item.quantity || 0;
      productStats[item.product_id].revenue += revenue;
      productStats[item.product_id].cost += cost;
      productStats[item.product_id].profit += revenue - cost;
      productStats[item.product_id].transactions.add(item.sale_id);
    }

    // Convert to array with calculated metrics
    const result = Object.values(productStats)
      .map(p => ({
        ...p,
        transactionCount: p.transactions.size,
        avgSaleValue: p.transactions.size > 0 ? p.revenue / p.transactions.size : 0,
        profitMargin: p.revenue > 0 ? ((p.profit / p.revenue) * 100).toFixed(1) : 0,
        avgPrice: p.quantity > 0 ? p.revenue / p.quantity : 0,
      }))
      .sort((a, b) => b.revenue - a.revenue);

    // Add rankings
    result.forEach((p, idx) => {
      p.rank = idx + 1;
    });

    return {
      products: result,
      totalProducts: result.length,
      topPerformer: result[0] || null,
      worstPerformer: result[result.length - 1] || null,
      avgProfitMargin: result.length > 0
        ? (result.reduce((sum, p) => sum + parseFloat(p.profitMargin), 0) / result.length).toFixed(1)
        : 0,
    };
  } catch (error) {
    console.error('Error getting product performance metrics:', error);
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
  getSalesByCategoryReport,
  getBatchWiseStockReport,
  getPeriodComparisonReport,
  getDeadStockReport,
  getFEFORecommendations,
  // Dashboard analytics
  getDailySalesTrend,
  getProfitAnalysis,
  getCategoryBreakdown,
  getProductPerformanceMetrics,
};
