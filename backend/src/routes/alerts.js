import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { successResponse, errorResponse } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// ==================== EXPIRY ALERTS ====================

// GET /api/v1/alerts/expiry - Get expiring and expired items
router.get('/expiry', async (req, res, next) => {
  try {
    const { range = 'all', include_zero_stock = 'false', branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;
    const includeZeroStock = include_zero_stock === 'true';

    const today = new Date().toISOString().split('T')[0];

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .whereNotNull('i.expiry_date');

    if (!includeZeroStock) {
      query = query.where('i.quantity_in_stock', '>', 0);
    }

    if (branchFilter) {
      query = query.where('i.branch_id', branchFilter);
    }

    // Filter by range
    if (range === 'expired') {
      query = query.where('i.expiry_date', '<', today);
    } else if (range === '30days') {
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 30);
      query = query.where('i.expiry_date', '>=', today)
        .where('i.expiry_date', '<=', futureDate.toISOString().split('T')[0]);
    } else if (range === '60days') {
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 60);
      query = query.where('i.expiry_date', '>=', today)
        .where('i.expiry_date', '<=', futureDate.toISOString().split('T')[0]);
    } else if (range === '90days') {
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 90);
      query = query.where('i.expiry_date', '>=', today)
        .where('i.expiry_date', '<=', futureDate.toISOString().split('T')[0]);
    }
    // 'all' - no additional date filter, shows all items with expiry dates

    const items = await query
      .select(
        'i.id',
        'i.product_id',
        'p.name as product_name',
        'p.generic_name',
        'i.batch_number',
        'i.quantity_in_stock',
        'i.cost_price',
        'i.selling_price',
        'i.expiry_date'
      )
      .orderBy('i.expiry_date', 'asc');

    // Calculate status for each item
    const enrichedItems = items.map(item => {
      const expiryDate = new Date(item.expiry_date);
      const todayDate = new Date(today);
      const daysUntilExpiry = Math.floor((expiryDate - todayDate) / (1000 * 60 * 60 * 24));

      let status = 'ok';
      if (daysUntilExpiry < 0) {
        status = 'expired';
      } else if (daysUntilExpiry <= 30) {
        status = 'critical';
      } else if (daysUntilExpiry <= 60) {
        status = 'warning';
      } else if (daysUntilExpiry <= 90) {
        status = 'attention';
      }

      return {
        ...item,
        days_until_expiry: daysUntilExpiry,
        status,
        value_at_risk: item.quantity_in_stock * item.cost_price
      };
    });

    res.json(successResponse(enrichedItems));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/alerts/expiry/summary - Get expiry summary stats
router.get('/expiry/summary', async (req, res, next) => {
  try {
    const { branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;
    const today = new Date().toISOString().split('T')[0];

    let baseQuery = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .where('i.quantity_in_stock', '>', 0)
      .whereNotNull('i.expiry_date');

    if (branchFilter) {
      baseQuery = baseQuery.where('i.branch_id', branchFilter);
    }

    // Get counts for different categories
    const expired = await baseQuery.clone()
      .where('i.expiry_date', '<', today)
      .count('* as count')
      .sum('i.quantity_in_stock as units')
      .select(db.raw('SUM(i.quantity_in_stock * i.cost_price) as value'))
      .first();

    const thirtyDays = new Date();
    thirtyDays.setDate(thirtyDays.getDate() + 30);
    const expiring30 = await baseQuery.clone()
      .where('i.expiry_date', '>=', today)
      .where('i.expiry_date', '<=', thirtyDays.toISOString().split('T')[0])
      .count('* as count')
      .sum('i.quantity_in_stock as units')
      .select(db.raw('SUM(i.quantity_in_stock * i.cost_price) as value'))
      .first();

    const sixtyDays = new Date();
    sixtyDays.setDate(sixtyDays.getDate() + 60);
    const expiring60 = await baseQuery.clone()
      .where('i.expiry_date', '>', thirtyDays.toISOString().split('T')[0])
      .where('i.expiry_date', '<=', sixtyDays.toISOString().split('T')[0])
      .count('* as count')
      .sum('i.quantity_in_stock as units')
      .select(db.raw('SUM(i.quantity_in_stock * i.cost_price) as value'))
      .first();

    const ninetyDays = new Date();
    ninetyDays.setDate(ninetyDays.getDate() + 90);
    const expiring90 = await baseQuery.clone()
      .where('i.expiry_date', '>', sixtyDays.toISOString().split('T')[0])
      .where('i.expiry_date', '<=', ninetyDays.toISOString().split('T')[0])
      .count('* as count')
      .sum('i.quantity_in_stock as units')
      .select(db.raw('SUM(i.quantity_in_stock * i.cost_price) as value'))
      .first();

    const summary = {
      expired: {
        count: parseInt(expired.count) || 0,
        units: parseFloat(expired.units) || 0,
        value: parseFloat(expired.value) || 0
      },
      expiring_30_days: {
        count: parseInt(expiring30.count) || 0,
        units: parseFloat(expiring30.units) || 0,
        value: parseFloat(expiring30.value) || 0
      },
      expiring_60_days: {
        count: parseInt(expiring60.count) || 0,
        units: parseFloat(expiring60.units) || 0,
        value: parseFloat(expiring60.value) || 0
      },
      expiring_90_days: {
        count: parseInt(expiring90.count) || 0,
        units: parseFloat(expiring90.units) || 0,
        value: parseFloat(expiring90.value) || 0
      },
      total_at_risk: {
        count: (parseInt(expired.count) || 0) + (parseInt(expiring30.count) || 0),
        value: (parseFloat(expired.value) || 0) + (parseFloat(expiring30.value) || 0)
      }
    };

    res.json(successResponse(summary));
  } catch (error) {
    next(error);
  }
});

// ==================== STOCK ALERTS ====================

// GET /api/v1/alerts/stock - Get low stock items
router.get('/stock', async (req, res, next) => {
  try {
    const { status = 'all', branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1);

    if (branchFilter) {
      query = query.where('i.branch_id', branchFilter);
    }

    // Filter by status
    if (status === 'out_of_stock') {
      query = query.where('i.quantity_in_stock', '<=', 0);
    } else if (status === 'critical') {
      query = query.where('i.quantity_in_stock', '>', 0)
        .whereRaw('i.quantity_in_stock <= p.reorder_level * 0.5');
    } else if (status === 'low') {
      query = query.whereRaw('i.quantity_in_stock > p.reorder_level * 0.5')
        .whereRaw('i.quantity_in_stock <= p.reorder_level');
    } else if (status === 'all') {
      // Show all items at or below reorder level
      query = query.whereRaw('i.quantity_in_stock <= p.reorder_level');
    }

    const items = await query
      .select(
        'i.id',
        'i.product_id',
        'p.name as product_name',
        'p.generic_name',
        'i.batch_number',
        'i.quantity_in_stock as current_stock',
        'p.reorder_level',
        'p.reorder_quantity',
        'i.cost_price',
        'i.selling_price'
      )
      .orderBy('i.quantity_in_stock', 'asc');

    // Calculate status for each item
    const enrichedItems = items.map(item => {
      const reorderLevel = item.reorder_level || 10;
      let itemStatus = 'ok';

      if (item.current_stock <= 0) {
        itemStatus = 'out_of_stock';
      } else if (item.current_stock <= reorderLevel * 0.5) {
        itemStatus = 'critical';
      } else if (item.current_stock <= reorderLevel) {
        itemStatus = 'low';
      }

      return {
        ...item,
        status: itemStatus,
        shortage: Math.max(0, reorderLevel - item.current_stock),
        suggested_order: item.reorder_quantity || Math.max(reorderLevel * 2, 10)
      };
    });

    res.json(successResponse(enrichedItems));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/alerts/stock/summary - Get stock alert summary
router.get('/stock/summary', async (req, res, next) => {
  try {
    const { branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;

    let baseQuery = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1);

    if (branchFilter) {
      baseQuery = baseQuery.where('i.branch_id', branchFilter);
    }

    const outOfStock = await baseQuery.clone()
      .where('i.quantity_in_stock', '<=', 0)
      .count('* as count')
      .first();

    const critical = await baseQuery.clone()
      .where('i.quantity_in_stock', '>', 0)
      .whereRaw('i.quantity_in_stock <= p.reorder_level * 0.5')
      .count('* as count')
      .first();

    const low = await baseQuery.clone()
      .whereRaw('i.quantity_in_stock > p.reorder_level * 0.5')
      .whereRaw('i.quantity_in_stock <= p.reorder_level')
      .count('* as count')
      .first();

    const total = await baseQuery.clone()
      .count('* as count')
      .first();

    const summary = {
      out_of_stock: parseInt(outOfStock.count) || 0,
      critical: parseInt(critical.count) || 0,
      low: parseInt(low.count) || 0,
      total_items: parseInt(total.count) || 0,
      total_alerts: (parseInt(outOfStock.count) || 0) + (parseInt(critical.count) || 0) + (parseInt(low.count) || 0)
    };

    res.json(successResponse(summary));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/alerts/stock/reorder-list - Get items that need to be reordered
router.get('/stock/reorder-list', async (req, res, next) => {
  try {
    const { branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .leftJoin('suppliers as s', 'p.preferred_supplier_id', 's.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .whereRaw('i.quantity_in_stock <= p.reorder_level');

    if (branchFilter) {
      query = query.where('i.branch_id', branchFilter);
    }

    const items = await query
      .select(
        'p.id as product_id',
        'p.name as product_name',
        'p.generic_name',
        'p.sku',
        db.raw('SUM(i.quantity_in_stock) as total_stock'),
        'p.reorder_level',
        'p.reorder_quantity',
        'p.preferred_supplier_id',
        's.name as supplier_name',
        's.email as supplier_email',
        's.phone as supplier_phone'
      )
      .groupBy('p.id', 'p.name', 'p.generic_name', 'p.sku', 'p.reorder_level', 'p.reorder_quantity', 'p.preferred_supplier_id', 's.name', 's.email', 's.phone')
      .orderBy('total_stock', 'asc');

    const enrichedItems = items.map(item => ({
      ...item,
      total_stock: parseFloat(item.total_stock) || 0,
      shortage: Math.max(0, (item.reorder_level || 10) - (parseFloat(item.total_stock) || 0)),
      suggested_order_quantity: item.reorder_quantity || Math.max((item.reorder_level || 10) * 2, 10)
    }));

    res.json(successResponse(enrichedItems));
  } catch (error) {
    next(error);
  }
});

export default router;
