import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/permissions.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { generateId, now, successResponse, errorResponse, paginatedResponse, handleRouteError } from '../utils/helpers.js';
import { nocase, parseListQuery, applySort, parseActiveFilter, whereSearch } from '../utils/listQuery.js';
import { throughCloud } from '../services/cloudFirst.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

const CATEGORY_SORTS = {
  name: { columns: [nocase('name'), 'id'], order: 'asc' },
};

// GET /api/v1/product-categories - 100 per page by default (the product form
// lists them all), ?search= (name), ?status=active|inactive|all or ?is_active=
router.get('/', async (req, res, next) => {
  try {
    const list = parseListQuery(req.query, { sorts: CATEGORY_SORTS, defaultSort: 'name', defaultLimit: 100 });

    const query = db('product_categories').where('organization_id', req.organizationId);
    const active = parseActiveFilter(req.query);
    if (active !== null) query.where('is_active', active);
    whereSearch(query, ['name'], list.search);

    const { count } = await query.clone().count('* as count').first();
    const categories = await applySort(query, CATEGORY_SORTS, list).limit(list.limit).offset(list.offset);

    res.json(paginatedResponse(categories, Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/product-categories/:id
router.get('/:id', async (req, res, next) => {
  try {
    const category = await db('product_categories')
      .where('id', req.params.id)
      .where('organization_id', req.organizationId)
      .first();

    if (!category) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Category not found'));
    }

    res.json(successResponse(category));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/product-categories
// On a joined PC, saved on the cloud first (services/cloudFirst.js)
router.post('/', requirePermission('products.manage_categories'), throughCloud(), async (req, res, next) => {
  try {
    const { name, description } = req.body;

    if (!name) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Category name is required'));
    }

    const category = {
      id: generateId(),
      organization_id: req.organizationId,
      name,
      description: description || null,
      is_active: 1,
      created_at: now(),
      updated_at: now()
    };

    await db('product_categories').insert(category);

    res.status(201).json(successResponse(category));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/product-categories/:id
router.put('/:id', requirePermission('products.manage_categories'), throughCloud(), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { name, description, is_active } = req.body;

    const existing = await db('product_categories')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Category not found'));
    }

    const updates = { updated_at: now() };
    if (name !== undefined) updates.name = name;
    if (description !== undefined) updates.description = description;
    if (is_active !== undefined) updates.is_active = is_active ? 1 : 0;

    await db('product_categories').where('id', id).update(updates);

    const category = await db('product_categories').where('id', id).first();

    res.json(successResponse(category));
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/product-categories/:id (soft delete)
router.delete('/:id', requirePermission('products.manage_categories'), throughCloud(), async (req, res, next) => {
  try {
    const { id } = req.params;

    const existing = await db('product_categories')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Category not found'));
    }

    // Check if category has products
    const productCount = await db('products')
      .where('category_id', id)
      .where('is_active', 1)
      .count('* as count')
      .first();

    if (productCount.count > 0) {
      return res.status(400).json(errorResponse('HAS_DEPENDENCIES', 'Cannot delete category with active products'));
    }

    await db('product_categories').where('id', id).update({ is_active: 0, updated_at: now() });

    res.json(successResponse({ message: 'Category deleted successfully' }));
  } catch (error) {
    next(error);
  }
});

export default router;
