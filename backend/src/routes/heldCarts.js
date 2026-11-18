import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import { generateId, now, successResponse, errorResponse, parsePagination, paginatedResponse, handleRouteError } from '../utils/helpers.js';
import { tillBranch } from '../services/branchWrites.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/held-carts
router.get('/', requirePermission('pos.hold_cart', 'pos.access'), async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const { branch_id } = req.query;

    let query = db('held_carts as hc')
      .join('users as u', 'hc.created_by', 'u.id')
      .select('hc.*', 'u.full_name as created_by_name');

    if (branch_id) {
      query = query.where('hc.branch_id', branch_id);
    } else if (req.branchId) {
      query = query.where('hc.branch_id', req.branchId);
    }

    const total = await query.clone().count('* as count').first();
    const carts = await query.orderBy('hc.created_at', 'desc').limit(limit).offset(offset);

    // Parse items JSON
    const cartsWithParsedItems = carts.map(cart => ({
      ...cart,
      items: typeof cart.items === 'string' ? JSON.parse(cart.items) : cart.items
    }));

    res.json(paginatedResponse(cartsWithParsedItems, total.count, page, limit));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/held-carts - Create a new held cart
router.post('/', requirePermission('pos.hold_cart'), async (req, res, next) => {
  try {
    const { label, phone, items, branch_id, item_count, subtotal: providedSubtotal } = req.body;

    if (!items || items.length === 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Items are required'));
    }

    // Calculate totals from items if not provided
    const itemCount = item_count || items.reduce((sum, item) => sum + (item.quantity || 0), 0);
    const subtotal = providedSubtotal || items.reduce((sum, item) => sum + ((item.quantity || 0) * (item.price || item.unit_price || 0)), 0);

    // Generate default label if not provided
    const cartLabel = label || `Cart ${new Date().toLocaleTimeString()}`;

    const cart = {
      id: generateId(),
      // A till write: always the user's own branch (services/branchWrites.js)
      branch_id: tillBranch(req, branch_id, 'hold a cart'),
      created_by: req.user.id,
      label: cartLabel,
      phone: phone || null,
      items: JSON.stringify(items),
      item_count: itemCount,
      subtotal,
      created_at: now()
    };

    await db('held_carts').insert(cart);

    cart.items = items;

    res.status(201).json(successResponse(cart));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/held-carts/cleanup - Clean up old held carts (older than 24 hours)
// Must be defined before /:id routes to avoid matching 'cleanup' as an id
router.post('/cleanup', requirePermission('pos.access'), async (req, res, next) => {
  try {
    const cutoffDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    let query = db('held_carts').where('created_at', '<', cutoffDate);

    // Restrict to branch if not admin
    if (req.branchId && req.user.role !== 'admin') {
      query = query.where('branch_id', req.branchId);
    }

    const deleted = await query.delete();

    res.json(successResponse({ deleted, message: `Cleaned up ${deleted} expired carts` }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/held-carts/:id
router.get('/:id', requirePermission('pos.hold_cart', 'pos.access'), async (req, res, next) => {
  try {
    const cart = await db('held_carts as hc')
      .join('users as u', 'hc.created_by', 'u.id')
      .where('hc.id', req.params.id)
      .select('hc.*', 'u.full_name as created_by_name')
      .first();

    if (!cart) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Held cart not found'));
    }

    cart.items = typeof cart.items === 'string' ? JSON.parse(cart.items) : cart.items;

    res.json(successResponse(cart));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/held-carts/:id
router.put('/:id', requirePermission('pos.hold_cart'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { label, phone, items } = req.body;

    const existing = await db('held_carts').where('id', id).first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Held cart not found'));
    }

    const updates = {};
    if (label !== undefined) updates.label = label;
    if (phone !== undefined) updates.phone = phone;
    if (items) {
      updates.items = JSON.stringify(items);
      updates.item_count = items.reduce((sum, item) => sum + (item.quantity || 0), 0);
      updates.subtotal = items.reduce((sum, item) => sum + ((item.quantity || 0) * (item.price || item.unit_price || 0)), 0);
    }

    await db('held_carts').where('id', id).update(updates);

    const cart = await db('held_carts').where('id', id).first();
    cart.items = typeof cart.items === 'string' ? JSON.parse(cart.items) : cart.items;

    res.json(successResponse(cart));
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/held-carts/:id
router.delete('/:id', requirePermission('pos.hold_cart', 'pos.access'), async (req, res, next) => {
  try {
    const { id } = req.params;

    const existing = await db('held_carts').where('id', id).first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Held cart not found'));
    }

    await db('held_carts').where('id', id).delete();

    res.json(successResponse({ message: 'Held cart deleted successfully' }));
  } catch (error) {
    next(error);
  }
});

export default router;
