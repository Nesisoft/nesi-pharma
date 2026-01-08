import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { successResponse, errorResponse } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/reports/sales
router.get('/sales', async (req, res, next) => {
  try {
    const { branch_id, date_from, date_to, group_by } = req.query;

    let query = db('sales as s')
      .leftJoin('users as u', 's.created_by', 'u.id');

    if (branch_id) {
      query = query.where('s.branch_id', branch_id);
    } else if (req.branchId && req.user.role !== 'admin') {
      query = query.where('s.branch_id', req.branchId);
    }

    if (date_from) query = query.where('s.sale_date', '>=', date_from);
    if (date_to) query = query.where('s.sale_date', '<=', date_to);

    // Summary stats
    const summary = await query.clone()
      .select(
        db.raw('COUNT(*) as total_transactions'),
        db.raw('SUM(total_amount) as gross_sales'),
        db.raw('SUM(discount_amount) as total_discounts'),
        db.raw('SUM(refund_total) as total_refunds'),
        db.raw('SUM(net_amount) as net_sales')
      )
      .first();

    // Sales by payment method
    const byPaymentMethod = await query.clone()
      .select('payment_method')
      .count('* as count')
      .sum('total_amount as total')
      .groupBy('payment_method');

    // Top products
    const topProducts = await db('sale_items as si')
      .join('products as p', 'si.product_id', 'p.id')
      .join('sales as s', 'si.sale_id', 's.id')
      .where('p.organization_id', req.organizationId)
      .modify(qb => {
        if (branch_id) qb.where('s.branch_id', branch_id);
        if (date_from) qb.where('s.sale_date', '>=', date_from);
        if (date_to) qb.where('s.sale_date', '<=', date_to);
      })
      .select('p.id', 'p.name')
      .sum('si.quantity as quantity_sold')
      .sum('si.subtotal as revenue')
      .groupBy('p.id', 'p.name')
      .orderBy('quantity_sold', 'desc')
      .limit(10);

    res.json(successResponse({
      summary,
      by_payment_method: byPaymentMethod,
      top_products: topProducts
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/inventory
router.get('/inventory', async (req, res, next) => {
  try {
    const { branch_id } = req.query;

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1);

    if (branch_id) {
      query = query.where('i.branch_id', branch_id);
    } else if (req.branchId && req.user.role !== 'admin') {
      query = query.where('i.branch_id', req.branchId);
    }

    // Total stock value
    const stockValue = await query.clone()
      .select(
        db.raw('SUM(quantity_in_stock * cost_price) as total_cost_value'),
        db.raw('SUM(quantity_in_stock * selling_price) as total_retail_value'),
        db.raw('COUNT(DISTINCT product_id) as unique_products'),
        db.raw('SUM(quantity_in_stock) as total_units')
      )
      .first();

    // Low stock items
    const lowStock = await query.clone()
      .whereRaw('i.quantity_in_stock <= p.reorder_level')
      .select('p.id', 'p.name', 'i.quantity_in_stock', 'p.reorder_level', 'i.batch_number')
      .orderBy('i.quantity_in_stock', 'asc')
      .limit(20);

    // Out of stock
    const outOfStock = await query.clone()
      .where('i.quantity_in_stock', '<=', 0)
      .select('p.id', 'p.name', 'i.batch_number')
      .limit(20);

    res.json(successResponse({
      stock_value: stockValue,
      low_stock: lowStock,
      out_of_stock: outOfStock
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/expiry
router.get('/expiry', async (req, res, next) => {
  try {
    const { branch_id, days } = req.query;
    const daysAhead = parseInt(days) || 30;

    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + daysAhead);

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .where('i.quantity_in_stock', '>', 0)
      .whereNotNull('i.expiry_date');

    if (branch_id) {
      query = query.where('i.branch_id', branch_id);
    } else if (req.branchId && req.user.role !== 'admin') {
      query = query.where('i.branch_id', req.branchId);
    }

    // Already expired
    const expired = await query.clone()
      .where('i.expiry_date', '<', new Date().toISOString().split('T')[0])
      .select('p.id', 'p.name', 'i.batch_number', 'i.expiry_date', 'i.quantity_in_stock', 'i.selling_price')
      .orderBy('i.expiry_date', 'asc');

    // Expiring soon
    const expiringSoon = await query.clone()
      .where('i.expiry_date', '>=', new Date().toISOString().split('T')[0])
      .where('i.expiry_date', '<=', futureDate.toISOString().split('T')[0])
      .select('p.id', 'p.name', 'i.batch_number', 'i.expiry_date', 'i.quantity_in_stock', 'i.selling_price')
      .orderBy('i.expiry_date', 'asc');

    // Calculate value at risk
    const expiredValue = expired.reduce((sum, item) => sum + (item.quantity_in_stock * item.selling_price), 0);
    const expiringValue = expiringSoon.reduce((sum, item) => sum + (item.quantity_in_stock * item.selling_price), 0);

    res.json(successResponse({
      expired: {
        items: expired,
        count: expired.length,
        value: expiredValue
      },
      expiring_soon: {
        items: expiringSoon,
        count: expiringSoon.length,
        value: expiringValue,
        days_ahead: daysAhead
      }
    }));
  } catch (error) {
    next(error);
  }
});

export default router;
