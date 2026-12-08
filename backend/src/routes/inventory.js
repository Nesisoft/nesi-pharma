import express from 'express';
import db from '../config/database.js';
import { greatestSql, nocaseSql, orderedJoinSql } from '../db/dialect.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requireFeature } from '../middleware/features.js';
import { requirePermission, hasPermission } from '../middleware/permissions.js';
import { generateId, now, today, successResponse, errorResponse, paginatedResponse, createAuditLog, parseNumber, ApiError, handleRouteError } from '../utils/helpers.js';
import { nocase, parseListQuery, applySort, parseStatusList, queryText, whereSearch, parseDateWindow, whereInWindow } from '../utils/listQuery.js';
import { MOVEMENT_KINDS, movementToApi, roundQuantity } from '../services/stockMovements.js';
import { holdBatch, releaseBatch, requestActor } from '../services/batchHolds.js';
import { DEFAULT_REORDER_LEVEL, stockStatus, needsReorder } from '../constants/stockLevels.js';
import { reportScope, whereInScope, canSeeStockCost } from '../services/reportAccess.js';
import { addDays, intParam, localDateKey } from '../services/reportPeriods.js';
import { stockSettings, MAX_EXPIRY_ALERT_DAYS } from '../services/stockSettings.js';
import { productStockLevels, byUrgency } from '../services/stockLevels.js';
import { writeBranch, assertBranchWritable } from '../services/branchWrites.js';
import { parseMoney, formatPlain } from '../constants/money.js';
import { fromDb, fromDbOr0, toDb, toApi, rowToApi, MONEY_COLUMNS } from '../utils/moneyDb.js';
import { linePack, unitCostOfPack, assertWholePacks, withPacks } from '../services/productPacks.js';

const BATCH_OF_ANOTHER_BRANCH = 'This stock batch belongs to another branch: change it there.';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

/**
 * A price from the request (cedis) in pesewas; null when it was not sent.
 * Throws a 400 for anything else (text, a negative, 3 decimals).
 */
function readPrice(input, label, { allowZero = true } = {}) {
  if (input === undefined || input === null || input === '') return null;
  const { value, error } = parseMoney(input, { label, allowZero });
  if (error) throw new ApiError(400, 'VALIDATION_ERROR', error);
  return value;
}

/** A price in pesewas is the stored price */
function samePrice(pesewas, stored) {
  return pesewas === fromDb(stored);
}

// A batch as the API sends it (cedis)
const batchToApi = (row) => rowToApi(row, MONEY_COLUMNS.inventory);

// Batches of a product in a branch that can be sold (alias x): active and
// not expired (the till's rule)
// (a batch on hold isn't sellable: services/batchHolds.js)
const SELLABLE_X = "x.is_active = 1 AND x.hold_status IS NULL AND (x.expiry_date IS NULL OR x.expiry_date = '' OR substr(x.expiry_date, 1, 10) >= ?)";

// Sorts of the stock list. Product name is case-insensitive and pages
// products first (index products(organization_id, name COLLATE NOCASE, id)),
// then their batches soonest expiry first.
const INVENTORY_SORTS = {
  product_name: { columns: [nocase('p.name'), 'p.id', 'i.expiry_date', 'i.id'], order: 'asc' },
  expiry_date: { columns: ["COALESCE(NULLIF(i.expiry_date, ''), '9999-12-31')", 'i.id'], order: 'asc' },
  quantity_in_stock: { columns: ['i.quantity_in_stock', 'i.id'], order: 'asc' },
  created_at: { columns: ['i.created_at', 'i.id'], order: 'desc' },
};

// low: products at or below their reorder level, out of stock included
// (the low stock rule, constants/stockLevels.js); out: no sellable stock;
// expiring: batches with stock expiring within expiring_within_days
// (default: Settings > System "Expiring Soon (days)", services/stockSettings.js)
// from today; expired: batches with stock past their expiry
const INVENTORY_STATUSES = ['low', 'out', 'expiring', 'expired', 'held'];

// Cost prices only for users who may see stock at cost (rows already in
// cedis: batchToApi first)
function withoutCost(row) {
  const { cost_price: _costPrice, ...rest } = row;
  return rest;
}

/**
 * The batches (alias i) a stock list asks for, with their product (alias p)
 * joined when `withProduct` or a filter needs it (counting reads the
 * inventory table alone otherwise). `productsFirst` starts from products,
 * for the product name order.
 */
function filteredBatches(req, scope, { status, search, productsFirst = false, withProduct = false, onDate, expiringWithinDays }) {
  const needsProduct = withProduct || productsFirst || Boolean(search) || status === 'low' || status === 'out';
  const query = productsFirst
    ? db('products as p').joinRaw(`${orderedJoinSql(db)} inventory AS i ON i.product_id = p.id`)
    : db('inventory as i');
  if (needsProduct && !productsFirst) query.join('products as p', 'i.product_id', 'p.id');
  if (needsProduct) query.where('p.organization_id', scope.organizationId);
  // The branch scope also keeps the query inside the organization
  whereInScope(query, scope, 'i.branch_id');
  query.where('i.is_active', 1);

  const productId = queryText(req.query.product_id);
  if (productId) query.where('i.product_id', productId);
  whereSearch(query, ['p.name', 'p.generic_name', 'p.barcode', 'i.batch_number'], search);

  if (status === 'low' || status === 'out') {
    // Sellable stock per product and branch, against the reorder level
    const limit = status === 'out' ? '0' : greatestSql(db, '0', `COALESCE(MAX(px.reorder_level), ${DEFAULT_REORDER_LEVEL})`);
    query
      .where('p.is_active', 1)
      .whereNull('p.deleted_at')
      .whereRaw(
        `(i.product_id, i.branch_id) IN (SELECT x.product_id, x.branch_id FROM inventory x
          JOIN products px ON px.id = x.product_id
          WHERE px.organization_id = ? AND x.is_active = 1 AND x.branch_id IN (${scope.branchId ? '?' : 'SELECT b.id FROM branches b WHERE b.organization_id = ?'})
          GROUP BY x.product_id, x.branch_id
          HAVING SUM(CASE WHEN ${SELLABLE_X} THEN x.quantity_in_stock ELSE 0 END) <= ${limit})`,
        [scope.organizationId, scope.branchId || scope.organizationId, onDate]
      );
  } else if (status === 'expiring') {
    const days = expiringWithinDays;
    query
      .where('i.quantity_in_stock', '>', 0)
      .whereRaw("i.expiry_date IS NOT NULL AND i.expiry_date != ''")
      .whereRaw('substr(i.expiry_date, 1, 10) >= ?', [onDate])
      .whereRaw('substr(i.expiry_date, 1, 10) <= ?', [localDateKey(addDays(new Date(), days))]);
  } else if (status === 'expired') {
    query
      .where('i.quantity_in_stock', '>', 0)
      .whereRaw("i.expiry_date IS NOT NULL AND i.expiry_date != ''")
      .whereRaw('substr(i.expiry_date, 1, 10) < ?', [onDate]);
  } else if (status === 'held') {
    // On hold: quarantined by hand or by a recall
    query.whereNotNull('i.hold_status');
  }

  // Older parameter: expiry date up to 30 days from today, expired included
  if (queryText(req.query.expiring_soon) === 'true') {
    query.where('i.expiry_date', '<=', localDateKey(addDays(new Date(), 30)));
  }
  return query;
}

// GET /api/v1/inventory - stock batches of the user's branch (another branch
// of the organization for admins, as in reports), each with its product's
// sellable stock in that branch and its low stock status. ?search= (product
// name, generic name, barcode, batch number), ?status=low|out|expiring|expired,
// ?expiring_within_days=, ?product_id=, ?sort=product_name|expiry_date|
// quantity_in_stock|created_at. Cost prices only with
// inventory.view_cost_prices or reports.view_financial. Each batch carries its
// product's unit_of_measure and packs, so its stock can be shown in packs.
router.get('/', requirePermission('inventory.view'), async (req, res, next) => {
  try {
    const list = parseListQuery(req.query, { sorts: INVENTORY_SORTS, defaultSort: 'product_name' });
    const scope = await reportScope(db, req, 'stock');
    const statuses = parseStatusList(req.query.status, INVENTORY_STATUSES);
    if (statuses && statuses.length > 1) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Choose one stock status at a time');
    }
    let status = statuses?.[0] || null;
    if (queryText(req.query.low_stock) === 'true') status = 'low'; // older parameter
    const onDate = today();
    // Expiring: within ?expiring_within_days=, else Settings > System "Expiring Soon (days)"
    const expiringWithinDays =
      status === 'expiring'
        ? intParam(req.query.expiring_within_days, {
            name: 'expiring_within_days',
            min: 1,
            max: MAX_EXPIRY_ALERT_DAYS,
            fallback: (await stockSettings(db, req.organizationId)).expiryAlertDays,
          })
        : null;
    const filters = { status, search: list.search, onDate, expiringWithinDays };

    const { count } = await filteredBatches(req, scope, filters).count('* as count').first();

    const productsFirst = list.sort === 'product_name';
    const rows = await applySort(filteredBatches(req, scope, { ...filters, productsFirst, withProduct: true }), INVENTORY_SORTS, list)
      .select(
        'i.*',
        'p.name as product_name',
        'p.generic_name',
        'p.reorder_level',
        'p.unit_of_measure',
        'p.is_active as product_is_active',
        'p.deleted_at as product_deleted_at'
      )
      .limit(list.limit)
      .offset(list.offset);

    // The page's products' sellable stock in each batch's branch
    const stock = new Map();
    if (rows.length > 0) {
      const productIds = [...new Set(rows.map((row) => row.product_id))];
      const branchIds = [...new Set(rows.map((row) => row.branch_id))];
      const totals = await db('inventory as x')
        .whereIn('x.product_id', productIds)
        .whereIn('x.branch_id', branchIds)
        .whereRaw(SELLABLE_X, [onDate])
        .groupBy('x.product_id', 'x.branch_id')
        .select('x.product_id', 'x.branch_id', db.raw('COALESCE(SUM(x.quantity_in_stock), 0) AS stock'));
      for (const total of totals) stock.set(`${total.product_id}|${total.branch_id}`, Number(total.stock) || 0);
    }

    const showCost = canSeeStockCost(req);
    // Status of the product (null for deactivated or deleted products)
    const inventory = rows.map(({ product_is_active, product_deleted_at, ...row }) => {
      const productStock = stock.get(`${row.product_id}|${row.branch_id}`) || 0;
      const line = {
        ...batchToApi(row),
        product_stock: productStock,
        product_stock_status:
          Number(product_is_active) === 1 && !product_deleted_at ? stockStatus(productStock, row.reorder_level) : null,
      };
      return showCost ? line : withoutCost(line);
    });

    res.json(paginatedResponse(await withPacks(db, inventory, 'product_id'), Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/inventory/low-stock - products at or below their reorder level
// (or ?threshold=N for every product), on sellable stock, worst first
router.get('/low-stock', requirePermission('inventory.view', 'reports.view_basic'), async (req, res, next) => {
  try {
    const scope = await reportScope(db, req, 'stock');
    const threshold = req.query.threshold === undefined || req.query.threshold === ''
      ? null
      : intParam(req.query.threshold, { name: 'threshold', min: 0, max: 1000000 });

    const items = (await productStockLevels(db, scope))
      .map((level) => (threshold === null ? level : { ...level, reorderLevel: threshold, status: stockStatus(level.stock, threshold) }))
      .filter((level) => needsReorder(level.status))
      .sort(byUrgency)
      .map((level) => ({
        product_id: level.productId,
        product_name: level.name,
        generic_name: level.genericName,
        total_stock: level.stock,
        expired_stock: level.expiredStock,
        reorder_level: level.reorderLevel,
        shortage: Math.max(0, level.reorderLevel - level.stock),
        status: level.status,
      }));

    res.json(successResponse(items));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/inventory/movements - the stock history of the user's branch
// (another branch of the organization for admins, ?branch_id=), newest first:
// every sale, refund, delivery, adjustment, disposal, return to a supplier,
// import and stock take (services/stockMovements.js). ?product_id=,
// ?batch_number= (with product_id), ?kind= (MOVEMENT_KINDS), ?search=
// (product, batch or document number), ?date_from= / ?date_to= or ?period=.
router.get('/movements', requirePermission('inventory.view'), async (req, res, next) => {
  try {
    const list = parseListQuery(req.query);
    const scope = await reportScope(db, req, 'stock');
    const window = parseDateWindow(req.query);
    const kinds = parseStatusList(req.query.kind, Object.keys(MOVEMENT_KINDS), 'kind');
    const productId = queryText(req.query.product_id);
    const batchNumber = queryText(req.query.batch_number);
    if (batchNumber && !productId) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Choose the product of the batch (product_id)');
    }

    const filtered = () => {
      const query = db('stock_movements as m')
        .join('products as p', 'm.product_id', 'p.id')
        .where('p.organization_id', scope.organizationId);
      whereInScope(query, scope, 'm.branch_id');
      if (productId) query.where('m.product_id', productId);
      if (batchNumber) query.where('m.batch_number', batchNumber);
      if (kinds) {
        query.where((inner) => {
          for (const kind of kinds) {
            const { movementType, referenceType } = MOVEMENT_KINDS[kind];
            inner.orWhere((pair) => pair.where('m.movement_type', movementType).where('m.reference_type', referenceType));
          }
        });
      }
      whereSearch(query, ['p.name', 'm.batch_number', 'm.reference_number'], list.search);
      whereInWindow(query, 'm.created_at', window);
      return query;
    };

    const { count } = await filtered().count('* as count').first();
    const rows = await filtered()
      .leftJoin('users as u', 'm.created_by', 'u.id')
      .select('m.*', 'p.name as product_name', 'u.full_name as user_full_name', 'u.username as user_username')
      .orderByRaw('m.created_at DESC, m.rowid DESC')
      .limit(list.limit)
      .offset(list.offset);

    res.json(paginatedResponse(rows.map(movementToApi), Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/inventory/reconciliation - does each batch's history add up?
// Compares every active batch of the branch (?branch_id= for admins) with
// the quantity its last stock movement left. Batches that differ, and
// batches with stock but no history, are listed (at most 100 each, with the
// counts of all).
router.get('/reconciliation', requirePermission('inventory.adjust_stock', 'inventory.stock_take', 'inventory.approve_stock_take'), async (req, res, next) => {
  try {
    const scope = await reportScope(db, req, 'stock');
    const query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', scope.organizationId)
      .where('i.is_active', 1)
      .select(
        'i.id',
        'i.product_id',
        'i.batch_number',
        'i.quantity_in_stock',
        'p.name as product_name',
        // The batch's last movement (index stock_movements_batch_history)
        db.raw(`(SELECT m.new_quantity FROM stock_movements m
          WHERE m.branch_id = i.branch_id AND m.product_id = i.product_id AND m.batch_number = i.batch_number
          ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) AS history_quantity`)
      )
      .orderByRaw(`${nocaseSql(db, 'p.name')}, i.batch_number, i.id`);
    whereInScope(query, scope, 'i.branch_id');
    const rows = await query;

    const differences = [];
    const withoutHistory = [];
    for (const row of rows) {
      const stock = Number(row.quantity_in_stock) || 0;
      const line = {
        inventory_id: row.id,
        product_id: row.product_id,
        product_name: row.product_name,
        batch_number: row.batch_number,
        quantity_in_stock: stock,
      };
      if (row.history_quantity === null || row.history_quantity === undefined) {
        if (stock !== 0) withoutHistory.push(line);
        continue;
      }
      const history = Number(row.history_quantity) || 0;
      const difference = roundQuantity(stock - history);
      if (difference !== 0) differences.push({ ...line, history_quantity: history, difference });
    }

    res.json(successResponse({
      checked_at: now(),
      batches_checked: rows.length,
      matching: rows.length - differences.length - withoutHistory.length,
      differences_count: differences.length,
      differences: differences.slice(0, 100),
      without_history_count: withoutHistory.length,
      without_history: withoutHistory.slice(0, 100),
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/inventory/:id/hold - { reason }: put a batch on hold
// (quarantine): the till can't sell it until it is released
// (services/batchHolds.js). The user's branch, any branch for an admin.
router.post('/:id/hold', requirePermission('inventory.manage_batches'), async (req, res, next) => {
  try {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
    if (!reason) throw new ApiError(400, 'VALIDATION_ERROR', 'Say why the batch is put on hold');
    const batch = await db.transaction(async (trx) => {
      const row = await trx('inventory as i')
        .join('products as p', 'i.product_id', 'p.id')
        .where('i.id', req.params.id)
        .where('p.organization_id', req.organizationId)
        .first('i.*', 'p.name as product_name');
      if (!row) throw new ApiError(404, 'NOT_FOUND', 'Inventory record not found');
      await assertBranchWritable(trx, req, row.branch_id, BATCH_OF_ANOTHER_BRANCH);
      if (!(await holdBatch(trx, requestActor(req), row, { reason }))) throw new ApiError(409, 'ALREADY_ON_HOLD', 'This batch is already on hold');
      return trx('inventory').where('id', row.id).first();
    });
    res.json(successResponse(canSeeStockCost(req) ? batchToApi(batch) : withoutCost(batchToApi(batch))));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/inventory/:id/release - { notes }: take a batch off hold
// (refused while an open recall holds it)
router.post('/:id/release', requirePermission('inventory.manage_batches'), async (req, res, next) => {
  try {
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 500) || null : null;
    const batch = await db.transaction(async (trx) => {
      const row = await trx('inventory as i')
        .join('products as p', 'i.product_id', 'p.id')
        .where('i.id', req.params.id)
        .where('p.organization_id', req.organizationId)
        .first('i.*', 'p.name as product_name');
      if (!row) throw new ApiError(404, 'NOT_FOUND', 'Inventory record not found');
      await assertBranchWritable(trx, req, row.branch_id, BATCH_OF_ANOTHER_BRANCH);
      await releaseBatch(trx, requestActor(req), row, { notes });
      return trx('inventory').where('id', row.id).first();
    });
    res.json(successResponse(canSeeStockCost(req) ? batchToApi(batch) : withoutCost(batchToApi(batch))));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/inventory/:id - one batch of the user's branch (any branch of
// the organization for admins); 404 otherwise
router.get('/:id', requirePermission('inventory.view', 'inventory.adjust_stock', 'inventory.add_stock'), async (req, res, next) => {
  try {
    const query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .join('branches as b', 'i.branch_id', 'b.id')
      .where('i.id', req.params.id)
      .where('p.organization_id', req.organizationId)
      .where('b.organization_id', req.organizationId)
      .select('i.*', 'p.name as product_name', 'p.generic_name');
    if (req.branchId && req.user.role !== 'admin') query.where('i.branch_id', req.branchId);
    const inventory = await query.first();

    if (!inventory) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Inventory record not found'));
    }

    res.json(successResponse(canSeeStockCost(req) ? batchToApi(inventory) : withoutCost(batchToApi(inventory))));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/inventory/adjust - Stock adjustment
router.post('/adjust', requireFeature('stockAdjustments'), requirePermission('inventory.adjust_stock'), async (req, res, next) => {
  try {
    const { branch_id, product_id, batch_number, reason } = req.body;
    const adjustment = parseNumber(req.body.adjustment_quantity);

    if (!product_id || !batch_number || req.body.adjustment_quantity === undefined) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Product, batch number, and adjustment quantity are required'));
    }
    if (adjustment === null || adjustment === 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Adjustment quantity must be a number other than zero'));
    }

    // The user's own branch; another one only for an admin (services/branchWrites.js)
    const targetBranch = await writeBranch(db, req, branch_id);

    const updated = await db.transaction(async trx => {
      // Find existing inventory record
      const inventory = await trx('inventory as i')
        .join('products as p', 'i.product_id', 'p.id')
        .where('i.branch_id', targetBranch)
        .where('i.product_id', product_id)
        .where('i.batch_number', batch_number)
        .where('p.organization_id', req.organizationId)
        .select('i.*', 'p.name as product_name')
        .first();

      if (!inventory) {
        throw new ApiError(404, 'NOT_FOUND', 'Inventory record not found');
      }

      // Guarded update: refuses to take stock below zero
      const changed = await trx('inventory')
        .where('id', inventory.id)
        .where('quantity_in_stock', '>=', -adjustment)
        .update({
          quantity_in_stock: trx.raw('quantity_in_stock + ?', [adjustment]),
          updated_at: now()
        });

      if (changed === 0) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Adjustment would result in negative stock');
      }

      const { quantity_in_stock: newQuantity } = await trx('inventory').where('id', inventory.id).first('quantity_in_stock');
      const previousQuantity = parseFloat(newQuantity) - adjustment;

      // Record stock movement
      await trx('stock_movements').insert({
        id: generateId(),
        branch_id: targetBranch,
        product_id,
        batch_number,
        movement_type: 'adjustment',
        quantity: Math.abs(adjustment),
        previous_quantity: previousQuantity,
        new_quantity: newQuantity,
        reference_type: 'adjustment',
        reason: reason || 'Manual stock adjustment',
        created_by: req.user.id,
        created_at: now()
      });

      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: targetBranch,
        entityType: 'inventory',
        entityId: inventory.id,
        action: 'adjustment',
        description: `Stock adjustment for ${inventory.product_name} (${batch_number}): ${adjustment > 0 ? '+' : ''}${adjustment}`,
        oldValues: { quantity: previousQuantity },
        newValues: { quantity: newQuantity, reason },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      return trx('inventory').where('id', inventory.id).first();
    });

    res.json(successResponse(batchToApi(updated)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/inventory - Create new inventory record (Add Stock). With
// pack_id (one of the product's packs, migration 044) the quantity and the
// cost price are per pack: stock gets quantity x size units, each costing the
// pack's cost / size to the pesewa. The selling price is of one unit.
router.post('/', requirePermission('inventory.add_stock'), async (req, res, next) => {
  try {
    const {
      branch_id,
      product_id,
      batch_number,
      expiry_date,
      cost_price,
      selling_price,
      supplier_id,
      date_received,
      invoice_number
    } = req.body;
    const quantity = parseNumber(req.body.quantity);

    if (!product_id || !batch_number || !req.body.quantity) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Product, batch number, and quantity are required'));
    }
    if (quantity === null || quantity <= 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Quantity must be a number above zero'));
    }
    // Whole pesewas only: a price such as 1.005 would block the till (the
    // sale total the app sends would not match the server's). Both prices
    // are optional for an existing batch, which keeps its own.
    const packCost = readPrice(cost_price, 'The cost price');
    const sellingPrice = readPrice(selling_price, 'The selling price', { allowZero: false });

    // The user's own branch; another one only for an admin (services/branchWrites.js)
    const targetBranch = await writeBranch(db, req, branch_id);

    const { status, inventory } = await db.transaction(async trx => {
      // Verify product belongs to organization
      const product = await trx('products')
        .where('id', product_id)
        .where('organization_id', req.organizationId)
        .first();

      if (!product) {
        throw new ApiError(404, 'NOT_FOUND', 'Product not found');
      }

      // Received in packs or by the unit; stock counts the unit
      const pack = await linePack(trx, product_id, req.body.pack_id);
      assertWholePacks(quantity, pack, 'The quantity');
      const units = quantity * (pack ? pack.size : 1);
      const costPrice = packCost === null ? null : unitCostOfPack(packCost, pack ? pack.size : 1);

      // Check if batch already exists
      const existing = await trx('inventory')
        .where('branch_id', targetBranch)
        .where('product_id', product_id)
        .where('batch_number', batch_number)
        .first();

      let inventoryId;
      if (existing) {
        // Receiving more of a batch must not quietly reprice the stock
        // already on the shelf: that needs inventory.edit_prices
        if (sellingPrice !== null && !samePrice(sellingPrice, existing.selling_price)
          && !hasPermission(req, 'inventory.edit_prices')) {
          throw new ApiError(403, 'FORBIDDEN',
            `Batch ${batch_number} already sells at ${formatPlain(fromDbOr0(existing.selling_price))}. `
            + 'Changing its selling price needs the "Change Selling Prices" permission: '
            + 'enter the same price, or ask an administrator.');
        }
        inventoryId = existing.id;
        await trx('inventory')
          .where('id', inventoryId)
          .update({
            quantity_in_stock: trx.raw('quantity_in_stock + ?', [units]),
            cost_price: costPrice === null ? existing.cost_price : toDb(costPrice),
            selling_price: sellingPrice === null ? existing.selling_price : toDb(sellingPrice),
            updated_at: now()
          });
      } else {
        if (sellingPrice === null) {
          throw new ApiError(400, 'VALIDATION_ERROR', 'A new batch needs a selling price.');
        }
        inventoryId = generateId();
        await trx('inventory').insert({
          id: inventoryId,
          branch_id: targetBranch,
          product_id,
          batch_number,
          expiry_date: expiry_date || null,
          quantity_in_stock: units,
          cost_price: toDb(costPrice ?? 0),
          selling_price: toDb(sellingPrice),
          supplier_id: supplier_id || null,
          date_received: date_received || now().split('T')[0],
          invoice_number: invoice_number || null,
          is_active: 1,
          created_at: now(),
          updated_at: now()
        });
      }
      const { quantity_in_stock: newQuantity } = await trx('inventory').where('id', inventoryId).first('quantity_in_stock');

      // Log stock movement
      await trx('stock_movements').insert({
        id: generateId(),
        branch_id: targetBranch,
        product_id,
        batch_number,
        movement_type: 'in',
        quantity: units,
        previous_quantity: parseFloat(newQuantity) - units,
        new_quantity: newQuantity,
        reference_type: 'purchase',
        reason: 'Stock received',
        created_by: req.user.id,
        created_at: now()
      });

      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: targetBranch,
        entityType: 'inventory',
        entityId: inventoryId,
        action: 'receive',
        description: `Received stock for ${product.name} (${batch_number}): ${pack ? `${quantity} ${pack.name} of ${pack.size} = ` : ''}${units} units`,
        // Audit entries keep cedis
        newValues: { batch_number, quantity: units, ...(pack ? { pack_name: pack.name, pack_size: pack.size, packs: quantity, pack_cost: toApi(packCost) } : {}), cost_price: toApi(costPrice), selling_price: toApi(sellingPrice) },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      // Return with product details
      const inventory = await trx('inventory as i')
        .join('products as p', 'i.product_id', 'p.id')
        .where('i.id', inventoryId)
        .select('i.*', 'p.name as product_name', 'p.generic_name', 'p.reorder_level')
        .first();

      return { status: existing ? 200 : 201, inventory };
    });

    res.status(status).json(successResponse(batchToApi(inventory)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/inventory/product/:productId - Get all batches for a product
router.get('/product/:productId', requirePermission('inventory.view', 'pos.access'), async (req, res, next) => {
  try {
    const { productId } = req.params;
    const { include_zero_stock } = req.query;
    const scope = await reportScope(db, req, 'stock');

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('i.product_id', productId)
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .select('i.*');
    whereInScope(query, scope, 'i.branch_id');

    if (include_zero_stock !== 'true') {
      query = query.where('i.quantity_in_stock', '>', 0);
    }

    const inventory = await query.orderBy('i.expiry_date', 'asc');

    const batches = inventory.map(batchToApi);
    res.json(successResponse(canSeeStockCost(req) ? batches : batches.map(withoutCost)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// PATCH /api/v1/inventory/:id - Update inventory record (e.g., apply discount)
router.patch('/:id', requirePermission('inventory.edit_prices'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { selling_price, notes } = req.body;
    const newPrice = readPrice(selling_price, 'The selling price', { allowZero: false });

    // Find inventory and verify ownership
    const inventory = await db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('i.id', id)
      .where('p.organization_id', req.organizationId)
      .select('i.*', 'p.name as product_name')
      .first();

    if (!inventory) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Inventory record not found'));
    }
    // A batch of another branch: admins only
    await assertBranchWritable(db, req, inventory.branch_id, BATCH_OF_ANOTHER_BRANCH);

    const oldPrice = inventory.selling_price;
    const updates = { updated_at: now() };
    if (newPrice !== null) updates.selling_price = toDb(newPrice);

    await db.transaction(async (trx) => {
      await trx('inventory').where('id', id).update(updates);
      if (newPrice === null || samePrice(newPrice, oldPrice)) return;

      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: inventory.branch_id,
        entityType: 'inventory',
        entityId: id,
        action: 'price_update',
        description: notes || `Price updated for ${inventory.product_name} (${inventory.batch_number})`,
        // Audit entries keep cedis
        oldValues: { selling_price: toApi(fromDb(oldPrice)) },
        newValues: { selling_price: toApi(newPrice) },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });
    });

    const updated = await db('inventory').where('id', id).first();
    res.json(successResponse(batchToApi(updated)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/inventory/:id/dispose - Dispose of expired/damaged inventory
router.post('/:id/dispose', requirePermission('inventory.adjust_stock'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    const previousQuantity = await db.transaction(async trx => {
      // Find inventory and verify ownership
      const inventory = await trx('inventory as i')
        .join('products as p', 'i.product_id', 'p.id')
        .where('i.id', id)
        .where('p.organization_id', req.organizationId)
        .select('i.*', 'p.name as product_name')
        .first();

      if (!inventory) {
        throw new ApiError(404, 'NOT_FOUND', 'Inventory record not found');
      }
      // A batch of another branch: admins only
      await assertBranchWritable(trx, req, inventory.branch_id, BATCH_OF_ANOTHER_BRANCH);

      const previousQuantity = inventory.quantity_in_stock;

      // Set quantity to zero
      await trx('inventory').where('id', id).update({
        quantity_in_stock: 0,
        updated_at: now()
      });

      // Record stock movement
      await trx('stock_movements').insert({
        id: generateId(),
        branch_id: inventory.branch_id,
        product_id: inventory.product_id,
        batch_number: inventory.batch_number,
        movement_type: 'out',
        quantity: previousQuantity,
        previous_quantity: previousQuantity,
        new_quantity: 0,
        reference_type: 'disposal',
        reason: reason || 'Disposed - expired/damaged',
        created_by: req.user.id,
        created_at: now()
      });

      // Audit log for disposal
      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: inventory.branch_id,
        entityType: 'inventory',
        entityId: id,
        action: 'disposal',
        description: `Disposed ${previousQuantity} units of ${inventory.product_name} (${inventory.batch_number})`,
        oldValues: { quantity: previousQuantity },
        newValues: { quantity: 0, reason },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      return previousQuantity;
    });

    res.json(successResponse({
      success: true,
      disposedQuantity: previousQuantity,
      message: `${previousQuantity} units disposed successfully`
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/inventory/:id/return - Mark inventory for return to supplier
router.post('/:id/return', requirePermission('inventory.adjust_stock'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { reason, quantity } = req.body;

    const requestedQuantity = quantity === undefined || quantity === null || quantity === '' ? null : parseNumber(quantity);
    if (requestedQuantity !== null && requestedQuantity <= 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Return quantity must be above zero'));
    }
    if (requestedQuantity === null && quantity !== undefined && quantity !== null && quantity !== '') {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Return quantity must be a number'));
    }

    const result = await db.transaction(async trx => {
      // Find inventory and verify ownership
      const inventory = await trx('inventory as i')
        .join('products as p', 'i.product_id', 'p.id')
        .where('i.id', id)
        .where('p.organization_id', req.organizationId)
        .select('i.*', 'p.name as product_name')
        .first();

      if (!inventory) {
        throw new ApiError(404, 'NOT_FOUND', 'Inventory record not found');
      }
      // A batch of another branch: admins only
      await assertBranchWritable(trx, req, inventory.branch_id, BATCH_OF_ANOTHER_BRANCH);

      const returnQuantity = requestedQuantity ?? parseFloat(inventory.quantity_in_stock);

      // Guarded update: refuses to return more than is in stock
      const changed = await trx('inventory')
        .where('id', id)
        .where('quantity_in_stock', '>=', returnQuantity)
        .update({
          quantity_in_stock: trx.raw('quantity_in_stock - ?', [returnQuantity]),
          updated_at: now()
        });

      if (changed === 0) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Return quantity exceeds available stock');
      }

      const { quantity_in_stock: newQuantity } = await trx('inventory').where('id', id).first('quantity_in_stock');
      const previousQuantity = parseFloat(newQuantity) + returnQuantity;

      // Record stock movement
      await trx('stock_movements').insert({
        id: generateId(),
        branch_id: inventory.branch_id,
        product_id: inventory.product_id,
        batch_number: inventory.batch_number,
        movement_type: 'out',
        quantity: returnQuantity,
        previous_quantity: previousQuantity,
        new_quantity: newQuantity,
        reference_type: 'return',
        reason: reason || 'Return to supplier',
        created_by: req.user.id,
        created_at: now()
      });

      // Audit log for return
      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: inventory.branch_id,
        entityType: 'inventory',
        entityId: id,
        action: 'return',
        description: `Marked ${returnQuantity} units of ${inventory.product_name} (${inventory.batch_number}) for return to supplier`,
        oldValues: { quantity: previousQuantity },
        newValues: { quantity: newQuantity, reason },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      return { returnQuantity, newQuantity };
    });

    res.json(successResponse({
      success: true,
      returnedQuantity: result.returnQuantity,
      remainingStock: result.newQuantity,
      message: `${result.returnQuantity} units marked for return to supplier`
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
