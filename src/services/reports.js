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

// FEFO (First Expiry First Out) Recommendations Report
export const getFEFORecommendations = async (branchId) => {
  try {
    // Get all inventory with stock grouped by product
    const inventory = await db.inventory
      .where('branch_id')
      .equals(branchId)
      .filter(inv => inv.quantity_in_stock > 0 && inv.expiry_date)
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

    // Group inventory by product and sort by expiry date
    const productBatches = {};
    inventory.forEach(inv => {
      if (!productBatches[inv.product_id]) {
        productBatches[inv.product_id] = [];
      }
      productBatches[inv.product_id].push(inv);
    });

    // Sort each product's batches by expiry date (earliest first)
    Object.keys(productBatches).forEach(productId => {
      productBatches[productId].sort((a, b) =>
        new Date(a.expiry_date) - new Date(b.expiry_date)
      );
    });

    const now = new Date();
    const recommendations = [];

    // Products with multiple batches where FEFO matters
    Object.entries(productBatches).forEach(([productId, batches]) => {
      if (batches.length > 1) {
        const product = productMap[productId];
        const priorityBatch = batches[0]; // Earliest expiry
        const daysUntilExpiry = Math.ceil(
          (new Date(priorityBatch.expiry_date) - now) / (1000 * 60 * 60 * 24)
        );

        recommendations.push({
          productId,
          productName: product?.name || 'Unknown',
          genericName: product?.generic_name || '',
          totalBatches: batches.length,
          totalStock: batches.reduce((sum, b) => sum + b.quantity_in_stock, 0),
          priorityBatch: {
            batchNumber: priorityBatch.batch_number,
            quantity: priorityBatch.quantity_in_stock,
            expiryDate: priorityBatch.expiry_date,
            daysUntilExpiry,
            sellingPrice: priorityBatch.selling_price,
          },
          otherBatches: batches.slice(1).map(b => ({
            batchNumber: b.batch_number,
            quantity: b.quantity_in_stock,
            expiryDate: b.expiry_date,
            daysUntilExpiry: Math.ceil(
              (new Date(b.expiry_date) - now) / (1000 * 60 * 60 * 24)
            ),
          })),
          urgency: daysUntilExpiry <= 30 ? 'high' : daysUntilExpiry <= 90 ? 'medium' : 'low',
        });
      }
    });

    // Sort by urgency (high first) then by days until expiry
    return recommendations.sort((a, b) => {
      const urgencyOrder = { high: 0, medium: 1, low: 2 };
      if (urgencyOrder[a.urgency] !== urgencyOrder[b.urgency]) {
        return urgencyOrder[a.urgency] - urgencyOrder[b.urgency];
      }
      return a.priorityBatch.daysUntilExpiry - b.priorityBatch.daysUntilExpiry;
    });
  } catch (error) {
    console.error('Error getting FEFO recommendations:', error);
    throw error;
  }
};

// Sales by Category Report
export const getSalesByCategoryReport = async (branchId, period = 'month') => {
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

    // Get products and categories
    const productIds = [...new Set(saleItems.map(item => item.product_id))];
    const products = await db.products
      .filter(p => productIds.includes(p.id))
      .toArray();

    const productMap = products.reduce((acc, p) => {
      acc[p.id] = p;
      return acc;
    }, {});

    const categories = await db.product_categories.toArray();
    const categoryMap = categories.reduce((acc, c) => {
      acc[c.id] = c.name;
      return acc;
    }, {});

    // Aggregate sales by category
    const categorySales = {};
    saleItems.forEach(item => {
      const product = productMap[item.product_id];
      const categoryId = product?.category_id;
      const categoryName = categoryMap[categoryId] || 'Uncategorized';

      if (!categorySales[categoryName]) {
        categorySales[categoryName] = {
          category: categoryName,
          totalQuantity: 0,
          totalRevenue: 0,
          totalCost: 0,
          grossProfit: 0,
          transactionCount: 0,
          products: {},
        };
      }

      categorySales[categoryName].totalQuantity += item.quantity || 0;
      categorySales[categoryName].totalRevenue += item.subtotal || 0;
      categorySales[categoryName].totalCost += (item.cost_price || 0) * (item.quantity || 0);
      categorySales[categoryName].transactionCount += 1;

      // Track products in category
      if (!categorySales[categoryName].products[item.product_id]) {
        categorySales[categoryName].products[item.product_id] = {
          name: product?.name || 'Unknown',
          quantity: 0,
          revenue: 0,
        };
      }
      categorySales[categoryName].products[item.product_id].quantity += item.quantity || 0;
      categorySales[categoryName].products[item.product_id].revenue += item.subtotal || 0;
    });

    // Calculate gross profit and convert products to array
    const result = Object.values(categorySales).map(cat => ({
      ...cat,
      grossProfit: cat.totalRevenue - cat.totalCost,
      profitMargin: cat.totalRevenue > 0
        ? ((cat.totalRevenue - cat.totalCost) / cat.totalRevenue * 100).toFixed(2)
        : 0,
      products: Object.values(cat.products).sort((a, b) => b.revenue - a.revenue),
    }));

    // Sort by revenue
    return result.sort((a, b) => b.totalRevenue - a.totalRevenue);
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

    // Get suppliers
    const suppliers = await db.suppliers.toArray();
    const supplierMap = suppliers.reduce((acc, s) => {
      acc[s.id] = s.name;
      return acc;
    }, {});

    const now = new Date();

    const batches = inventory.map(inv => {
      const product = productMap[inv.product_id];
      const daysUntilExpiry = inv.expiry_date
        ? Math.ceil((new Date(inv.expiry_date) - now) / (1000 * 60 * 60 * 24))
        : null;

      return {
        id: inv.id,
        productId: inv.product_id,
        productName: product?.name || 'Unknown',
        genericName: product?.generic_name || '',
        category: categoryMap[product?.category_id] || 'Uncategorized',
        batchNumber: inv.batch_number,
        expiryDate: inv.expiry_date,
        daysUntilExpiry,
        quantity: inv.quantity_in_stock,
        costPrice: inv.cost_price || 0,
        sellingPrice: inv.selling_price || 0,
        costValue: (inv.cost_price || 0) * inv.quantity_in_stock,
        retailValue: (inv.selling_price || 0) * inv.quantity_in_stock,
        supplier: supplierMap[inv.supplier_id] || 'Unknown',
        dateReceived: inv.date_received,
        expiryStatus: !inv.expiry_date ? 'no-expiry' :
          daysUntilExpiry <= 0 ? 'expired' :
          daysUntilExpiry <= 30 ? 'critical' :
          daysUntilExpiry <= 90 ? 'warning' : 'good',
      };
    });

    // Group by product for summary
    const productSummary = {};
    batches.forEach(batch => {
      if (!productSummary[batch.productId]) {
        productSummary[batch.productId] = {
          productName: batch.productName,
          genericName: batch.genericName,
          category: batch.category,
          totalBatches: 0,
          totalQuantity: 0,
          totalCostValue: 0,
          totalRetailValue: 0,
          batches: [],
        };
      }
      productSummary[batch.productId].totalBatches += 1;
      productSummary[batch.productId].totalQuantity += batch.quantity;
      productSummary[batch.productId].totalCostValue += batch.costValue;
      productSummary[batch.productId].totalRetailValue += batch.retailValue;
      productSummary[batch.productId].batches.push(batch);
    });

    // Sort batches within each product by expiry date
    Object.values(productSummary).forEach(product => {
      product.batches.sort((a, b) => {
        if (!a.expiryDate && !b.expiryDate) return 0;
        if (!a.expiryDate) return 1;
        if (!b.expiryDate) return -1;
        return new Date(a.expiryDate) - new Date(b.expiryDate);
      });
    });

    return {
      batches: batches.sort((a, b) => {
        if (!a.expiryDate && !b.expiryDate) return 0;
        if (!a.expiryDate) return 1;
        if (!b.expiryDate) return -1;
        return new Date(a.expiryDate) - new Date(b.expiryDate);
      }),
      productSummary: Object.values(productSummary).sort((a, b) =>
        a.productName.localeCompare(b.productName)
      ),
      summary: {
        totalBatches: batches.length,
        totalProducts: Object.keys(productSummary).length,
        totalCostValue: batches.reduce((sum, b) => sum + b.costValue, 0),
        totalRetailValue: batches.reduce((sum, b) => sum + b.retailValue, 0),
        expiredBatches: batches.filter(b => b.expiryStatus === 'expired').length,
        criticalBatches: batches.filter(b => b.expiryStatus === 'critical').length,
        warningBatches: batches.filter(b => b.expiryStatus === 'warning').length,
      },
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

    // Helper to get period stats
    const getPeriodStats = async (start, end) => {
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
      const totalTransactions = sales.length;
      const totalItemsSold = saleItems.reduce((sum, item) => sum + (item.quantity || 0), 0);
      const totalCost = saleItems.reduce((sum, item) =>
        sum + ((item.cost_price || 0) * (item.quantity || 0)), 0
      );
      const grossProfit = totalRevenue - totalCost;

      // Payment method breakdown
      const paymentBreakdown = sales.reduce((acc, sale) => {
        const method = sale.payment_method || 'Unknown';
        acc[method] = (acc[method] || 0) + (sale.total_amount || 0);
        return acc;
      }, {});

      return {
        totalRevenue,
        totalTransactions,
        totalItemsSold,
        totalCost,
        grossProfit,
        profitMargin: totalRevenue > 0 ? ((grossProfit / totalRevenue) * 100).toFixed(2) : 0,
        averageTransaction: totalTransactions > 0 ? totalRevenue / totalTransactions : 0,
        averageItemsPerTransaction: totalTransactions > 0 ? totalItemsSold / totalTransactions : 0,
        paymentBreakdown,
      };
    };

    const [stats1, stats2] = await Promise.all([
      getPeriodStats(range1.start, range1.end),
      getPeriodStats(range2.start, range2.end),
    ]);

    // Calculate changes
    const calculateChange = (current, previous) => {
      if (previous === 0) return current > 0 ? 100 : 0;
      return ((current - previous) / previous * 100).toFixed(2);
    };

    return {
      period1: {
        label: period1,
        start: range1.start,
        end: range1.end,
        stats: stats1,
      },
      period2: {
        label: period2,
        start: range2.start,
        end: range2.end,
        stats: stats2,
      },
      comparison: {
        revenueChange: calculateChange(stats1.totalRevenue, stats2.totalRevenue),
        transactionsChange: calculateChange(stats1.totalTransactions, stats2.totalTransactions),
        itemsSoldChange: calculateChange(stats1.totalItemsSold, stats2.totalItemsSold),
        profitChange: calculateChange(stats1.grossProfit, stats2.grossProfit),
        avgTransactionChange: calculateChange(stats1.averageTransaction, stats2.averageTransaction),
      },
    };
  } catch (error) {
    console.error('Error getting period comparison report:', error);
    throw error;
  }
};

// Dead Stock Report - Products with no sales movement
export const getDeadStockReport = async (branchId, daysThreshold = 90) => {
  try {
    const thresholdDate = new Date();
    thresholdDate.setDate(thresholdDate.getDate() - daysThreshold);

    // Get all inventory with stock
    const inventory = await db.inventory
      .where('branch_id')
      .equals(branchId)
      .filter(inv => inv.quantity_in_stock > 0)
      .toArray();

    // Get stock movements (sales) for the period
    const movements = await db.stock_movements
      .where('branch_id')
      .equals(branchId)
      .filter(m => m.movement_type === 'out' && m.created_at >= thresholdDate.toISOString())
      .toArray();

    // Get products that have been sold
    const soldProductIds = new Set(movements.map(m => m.product_id));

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

    // Group inventory by product
    const productInventory = {};
    inventory.forEach(inv => {
      if (!productInventory[inv.product_id]) {
        productInventory[inv.product_id] = {
          productId: inv.product_id,
          totalStock: 0,
          totalCostValue: 0,
          totalRetailValue: 0,
          batches: [],
        };
      }
      productInventory[inv.product_id].totalStock += inv.quantity_in_stock;
      productInventory[inv.product_id].totalCostValue += (inv.cost_price || 0) * inv.quantity_in_stock;
      productInventory[inv.product_id].totalRetailValue += (inv.selling_price || 0) * inv.quantity_in_stock;
      productInventory[inv.product_id].batches.push({
        batchNumber: inv.batch_number,
        quantity: inv.quantity_in_stock,
        expiryDate: inv.expiry_date,
        dateReceived: inv.date_received,
      });
    });

    // Filter for dead stock (no sales in threshold period)
    const deadStock = Object.values(productInventory)
      .filter(p => !soldProductIds.has(p.productId))
      .map(p => {
        const product = productMap[p.productId];

        return {
          ...p,
          productName: product?.name || 'Unknown',
          genericName: product?.generic_name || '',
          category: categoryMap[product?.category_id] || 'Uncategorized',
          daysSinceLastSale: null, // Will be calculated below
          potentialLoss: p.totalCostValue,
          recommendation: p.totalStock > 0 ?
            (p.batches.some(b => b.expiryDate && new Date(b.expiryDate) < new Date(Date.now() + 90 * 24 * 60 * 60 * 1000))
              ? 'Consider discount/promotion before expiry'
              : 'Consider promotional pricing')
            : 'Review product demand',
        };
      });

    // Get last sale dates (async operation)
    for (const item of deadStock) {
      const lastMovement = await db.stock_movements
        .where('product_id')
        .equals(item.productId)
        .filter(m => m.movement_type === 'out')
        .last();

      if (lastMovement) {
        const lastSaleDate = new Date(lastMovement.created_at);
        item.lastSaleDate = lastMovement.created_at;
        item.daysSinceLastSale = Math.ceil((new Date() - lastSaleDate) / (1000 * 60 * 60 * 24));
      } else {
        item.lastSaleDate = null;
        item.daysSinceLastSale = null;
      }
    }

    // Sort by value at risk (highest first)
    const sortedDeadStock = deadStock.sort((a, b) => b.totalRetailValue - a.totalRetailValue);

    return {
      threshold: daysThreshold,
      items: sortedDeadStock,
      summary: {
        totalItems: sortedDeadStock.length,
        totalUnits: sortedDeadStock.reduce((sum, item) => sum + item.totalStock, 0),
        totalCostValue: sortedDeadStock.reduce((sum, item) => sum + item.totalCostValue, 0),
        totalRetailValue: sortedDeadStock.reduce((sum, item) => sum + item.totalRetailValue, 0),
        potentialLoss: sortedDeadStock.reduce((sum, item) => sum + item.potentialLoss, 0),
        byCategory: sortedDeadStock.reduce((acc, item) => {
          if (!acc[item.category]) {
            acc[item.category] = { count: 0, value: 0 };
          }
          acc[item.category].count += 1;
          acc[item.category].value += item.totalRetailValue;
          return acc;
        }, {}),
      },
    };
  } catch (error) {
    console.error('Error getting dead stock report:', error);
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
  getFEFORecommendations,
  getSalesByCategoryReport,
  getBatchWiseStockReport,
  getPeriodComparisonReport,
  getDeadStockReport,
};
