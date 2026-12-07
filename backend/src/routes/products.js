import express from 'express';
import db from '../config/database.js';
import { classFieldsFrom } from '../services/medicineRules.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission, hasPermission } from '../middleware/permissions.js';
import {
  generateId, now, successResponse, errorResponse, paginatedResponse, createAuditLog,
  ApiError, handleRouteError,
} from '../utils/helpers.js';
import { nocase, parseListQuery, applySort, parseActiveFilter, whereSearch, queryText } from '../utils/listQuery.js';
import { MAX_IMPORT_ROWS, planImport, applyImport } from '../services/productImport.js';
import { assertWithinLimit } from '../services/planLimits.js';
import { stockSettings } from '../services/stockSettings.js';
import { assertPlanIncludes } from '../middleware/features.js';
import { readPacks, savePacks, withPacks } from '../services/productPacks.js';
import { assertOwnRecords } from '../services/ownRecords.js';
import { withProductPhotos } from '../services/attachments.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// Sorts of the product list; names are compared without case (index
// products(organization_id, name COLLATE NOCASE, id))
const PRODUCT_SORTS = {
  name: { columns: [nocase('name'), 'id'], order: 'asc' },
  generic_name: { columns: [nocase('generic_name'), 'id'], order: 'asc' },
  created_at: { columns: ['created_at', 'id'], order: 'desc' },
  updated_at: { columns: ['updated_at', 'id'], order: 'desc' },
};

// GET /api/v1/products - the organization's products, deleted ones never.
// ?search= (name, generic name, brand, barcode), ?status=active|inactive|all
// (default all; the older ?is_active=1|0 still works), ?category_id=,
// ?barcode= (exact, also the product's extra barcodes and its packs'
// barcodes, with scanned_pack_id set when a pack's matched; needs the plan's
// Barcode Scanning), ?requires_prescription=1|0, ?sort=name|generic_name|
// created_at|updated_at. Each row has its pack sizes (packs).
router.get('/', async (req, res, next) => {
  try {
    const list = parseListQuery(req.query, { sorts: PRODUCT_SORTS, defaultSort: 'name' });

    const query = db('products').where('organization_id', req.organizationId).whereNull('deleted_at');

    const active = parseActiveFilter(req.query);
    if (active !== null) query.where('is_active', active);
    const categoryId = queryText(req.query.category_id);
    if (categoryId) query.where('category_id', categoryId);
    const barcode = queryText(req.query.barcode);
    if (barcode) {
      // The exact barcode lookup (a scan) needs the plan's Barcode Scanning
      await assertPlanIncludes(db, req.organizationId, 'barcodeScanning', req);
      // The product's own barcode, one of its extra barcodes (product_barcodes)
      // or one of its packs' (product_packs)
      query.where(function byBarcode() {
        this.where('barcode', barcode)
          .orWhereIn('id', db('product_barcodes').select('product_id').where('barcode', barcode))
          .orWhereIn('id', db('product_packs').select('product_id').where('barcode', barcode));
      });
    }
    const prescription = queryText(req.query.requires_prescription);
    if (prescription) query.where('requires_prescription', ['1', 'true'].includes(prescription) ? 1 : 0);
    // Medicine classes (1.5.0): ?medicine_class=POM,P and ?controlled=1
    const classes = queryText(req.query.medicine_class);
    if (classes) query.whereIn('medicine_class', classes.toUpperCase().split(',').map((value) => value.trim()).filter(Boolean));
    if (['1', 'true'].includes(queryText(req.query.controlled))) query.where('controlled_drug', 1);
    whereSearch(query, ['name', 'generic_name', 'brand', 'barcode'], list.search);

    const { count } = await query.clone().count('* as count').first();
    // With their pack sizes and photo (1.5.0)
    const products = await withProductPhotos(db, await withPacks(db, await applySort(query, PRODUCT_SORTS, list).limit(list.limit).offset(list.offset), 'id', { branchId: req.branchId }));
    // A scanned pack barcode sells or receives that pack
    if (barcode) {
      for (const product of products) {
        const pack = product.packs.find((row) => row.barcode === barcode);
        if (pack && product.barcode !== barcode) product.scanned_pack_id = pack.id;
      }
    }

    res.json(paginatedResponse(products, Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/products/:id
router.get('/:id', async (req, res, next) => {
  try {
    const product = await db('products')
      .where('id', req.params.id)
      .where('organization_id', req.organizationId)
      .first();

    if (!product) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Product not found'));
    }

    // Get barcodes
    const barcodes = await db('product_barcodes')
      .where('product_id', product.id);
    const [withPackSizes] = await withProductPhotos(db, await withPacks(db, [product], 'id', { branchId: req.branchId }));

    res.json(successResponse({ ...withPackSizes, barcodes }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/products
router.post('/', requirePermission('products.create'), async (req, res, next) => {
  try {
    const {
      name, generic_name, brand, barcode, description, dosage_form,
      strength, unit_of_measure, reorder_level, category_id
    } = req.body;

    if (!name) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Product name is required'));
    }
    // The pharmacy's own category only (services/ownRecords.js)
    await assertOwnRecords(db, 'category', category_id, req.organizationId);
    // Settings > System "Default Reorder Level" when none is sent
    const reorderLevel =
      reorder_level === undefined || reorder_level === null || reorder_level === ''
        ? (await stockSettings(db, req.organizationId)).defaultReorderLevel
        : Number(reorder_level);
    if (!Number.isInteger(reorderLevel) || reorderLevel < 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Reorder level must be a whole number, 0 or more'));
    }

    // Medicine class and catalogue details (services/medicineRules.js)
    const classFields = classFieldsFrom(req.body);
    // Pack sizes (services/productPacks.js)
    const packs = readPacks(req.body.packs, { unit_of_measure });
    const product = {
      id: generateId(),
      organization_id: req.organizationId,
      category_id: category_id || null,
      name,
      generic_name: generic_name || null,
      brand: brand || null,
      barcode: barcode || null,
      description: description || null,
      dosage_form: dosage_form || null,
      strength: strength || null,
      unit_of_measure: unit_of_measure || null,
      reorder_level: reorderLevel,
      ...classFields,
      is_active: 1,
      created_at: now(),
      updated_at: now()
    };

    // Within the plan's product limit, checked in the same transaction
    const savedPacks = await db.transaction(async (trx) => {
      await assertWithinLimit(trx, req.organizationId, 'products');
      await trx('products').insert(product);
      return packs?.length ? (await savePacks(trx, req, product, packs)).after : [];
    });

    // Add primary barcode if provided
    if (barcode) {
      await db('product_barcodes').insert({
        id: generateId(),
        product_id: product.id,
        barcode,
        is_primary: 1,
        created_at: now()
      });
    }

    // Audit log for product creation
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: req.branchId,
      entityType: 'product',
      entityId: product.id,
      action: 'create',
      description: `Created product ${product.name}`,
      newValues: { name: product.name, generic_name: product.generic_name, barcode: product.barcode, ...(savedPacks.length ? { packs: savedPacks } : {}) },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.status(201).json(successResponse({ ...product, packs: savedPacks }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

/**
 * POST /api/v1/products/bulk
 * { products: [row, ...], dryRun?: boolean, fileName?: string }
 *
 * Import products and their opening stock from the rows of a CSV file (rules
 * in services/productImport.js). dryRun: true only checks the rows and says
 * what would happen ("Check file"); the answer is the same plan either way.
 * All or nothing: if any row has an error, nothing is imported.
 */
router.post('/bulk', requirePermission('products.create'), async (req, res, next) => {
  try {
    const { products: rows, dryRun = false, fileName, pcMonthFirst = false } = req.body || {};
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'The file has no product rows.');
    }
    if (rows.length > MAX_IMPORT_ROWS) {
      throw new ApiError(
        400,
        'TOO_MANY_ROWS',
        `The file has ${rows.length} rows; import at most ${MAX_IMPORT_ROWS} at a time by splitting it into smaller files.`
      );
    }

    const context = {
      organizationId: req.organizationId,
      branchId: req.branchId,
      canCreateCategories: await hasPermission(req, 'products.manage_categories'),
      // The screen's PC shows dates month first (US region): see planImport
      pcMonthFirst: pcMonthFirst === true,
    };

    const check = async (database) => {
      const plan = await planImport(database, rows, context);
      // The new products must fit in the plan's product limit (also on "Check file")
      await assertWithinLimit(database, req.organizationId, 'products', plan.summary.productsToCreate);
      // A pack's own price, like on the product form (services/productPacks.js savePacks)
      if (plan.summary.packPricesToSet && !(await hasPermission(req, 'inventory.edit_prices'))) {
        throw new ApiError(
          403,
          'FORBIDDEN',
          'Setting the price of a pack needs the "Change Selling Prices" permission. Leave the pack price columns empty, or ask an administrator to import the file.'
        );
      }
      if (plan.batches.length && !(await hasPermission(req, 'inventory.add_stock'))) {
        throw new ApiError(
          403,
          'FORBIDDEN',
          'Your account can import products but not stock. Remove the quantities from the file, or ask an administrator to import it.'
        );
      }
      if (plan.batches.length && !req.branchId) {
        throw new ApiError(400, 'NO_BRANCH', 'Your account has no branch, so stock can\'t be added. Ask an administrator to set your branch.');
      }
      return plan;
    };

    const report = (plan, imported) => ({
      imported,
      summary: plan.summary,
      errors: plan.errors,
      warnings: plan.warnings,
    });

    if (dryRun) {
      return res.json(successResponse(report(await check(db), false)));
    }

    const plan = await db.transaction(async (trx) => {
      const checked = await check(trx);
      if (checked.errors.length) {
        return checked;
      }
      await applyImport(trx, checked, {
        organizationId: req.organizationId,
        branchId: req.branchId,
        userId: req.user.id,
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent'],
        fileName: typeof fileName === 'string' ? fileName.slice(0, 200) : null,
      });
      return checked;
    });

    if (plan.errors.length) {
      return res.status(422).json({
        success: false,
        error: {
          code: 'IMPORT_INVALID',
          message: `${plan.summary.errorRows} row(s) have problems, so nothing was imported. Fix them and try again.`,
          details: report(plan, false),
        },
      });
    }
    res.status(201).json(successResponse(report(plan, true)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// PUT /api/v1/products/:id
router.put('/:id', requirePermission('products.edit'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const {
      name, generic_name, brand, barcode, description, dosage_form,
      strength, unit_of_measure, reorder_level, category_id, is_active
    } = req.body;

    const existing = await db('products')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Product not found'));
    }

    const updates = { updated_at: now() };
    if (name !== undefined) updates.name = name;
    if (generic_name !== undefined) updates.generic_name = generic_name;
    if (brand !== undefined) updates.brand = brand;
    if (barcode !== undefined) updates.barcode = barcode;
    if (description !== undefined) updates.description = description;
    if (dosage_form !== undefined) updates.dosage_form = dosage_form;
    if (strength !== undefined) updates.strength = strength;
    if (unit_of_measure !== undefined) updates.unit_of_measure = unit_of_measure;
    if (reorder_level !== undefined) updates.reorder_level = reorder_level;
    // Medicine class and catalogue details (services/medicineRules.js); requires_prescription follows the class
    Object.assign(updates, classFieldsFrom(req.body, existing));
    if (category_id !== undefined) {
      await assertOwnRecords(db, 'category', category_id, req.organizationId);
      updates.category_id = category_id;
    }
    if (is_active !== undefined) updates.is_active = is_active ? 1 : 0;

    // Pack sizes (services/productPacks.js), named against the unit as saved
    const packs = readPacks(req.body.packs, { unit_of_measure: updates.unit_of_measure ?? existing.unit_of_measure });

    // Switching a product back on counts against the plan's product limit
    const reactivates = is_active !== undefined && Boolean(is_active) && Number(existing.is_active) !== 1;
    const packChange = await db.transaction(async (trx) => {
      if (reactivates) await assertWithinLimit(trx, req.organizationId, 'products');
      await trx('products').where('id', id).update(updates);
      return packs === undefined ? null : savePacks(trx, req, existing, packs);
    });

    const [product] = await withProductPhotos(db, await withPacks(db, [await db('products').where('id', id).first()], 'id', { branchId: req.branchId }));

    // Audit log for product update
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: req.branchId,
      entityType: 'product',
      entityId: id,
      action: 'update',
      description: `Updated product ${existing.name}`,
      oldValues: { name: existing.name, reorder_level: existing.reorder_level, is_active: existing.is_active, ...(packChange ? { packs: packChange.before } : {}) },
      newValues: { ...updates, ...(packChange ? { packs: packChange.after } : {}) },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.json(successResponse(product));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// DELETE /api/v1/products/:id (soft delete)
router.delete('/:id', requirePermission('products.delete'), async (req, res, next) => {
  try {
    const { id } = req.params;

    const existing = await db('products')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Product not found'));
    }

    await db('products').where('id', id).update({
      is_active: 0,
      deleted_at: now(),
      updated_at: now()
    });

    // Audit log for product deletion
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: req.branchId,
      entityType: 'product',
      entityId: id,
      action: 'delete',
      description: `Deleted product ${existing.name}`,
      oldValues: { name: existing.name, is_active: 1 },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.json(successResponse({ message: 'Product deleted successfully' }));
  } catch (error) {
    next(error);
  }
});

export default router;
