/**
 * Stock takes (1.5.0, migration 038): count a branch's stock and, once a
 * second look approves it, set each counted batch to what was found.
 *
 * - Start (inventory.stock_take): the branch's active batches with stock
 *   (optionally one category, optionally empty batches too) are copied onto
 *   count lines with the quantity the system expects. One stock take open
 *   per branch (409 STOCK_TAKE_OPEN).
 * - Count: each line gets the counted quantity, and a reason when it
 *   differs. A blind stock take hides the expected quantities (and so the
 *   differences) from everyone while it is being counted.
 * - Submit: at least one line counted; lines not counted are left as they
 *   are. Approvers (inventory.approve_stock_take) see the differences, write
 *   the reasons a blind count couldn't, and approve, send it back for a
 *   recount (reopen), or cancel it.
 * - Approve: every counted line that differs needs a reason. Each batch
 *   changes by counted - expected (the difference found), so sales made
 *   while counting stay counted; a batch never goes below 0 (what was
 *   applied is kept on the line). Each change is a stock movement
 *   (adjustment / stock_take) and the stock take an audit entry.
 *
 * Plan feature: stockAdjustments (the same as POST /inventory/adjust).
 */
import express from 'express';
import db from '../config/database.js';
import { nocaseSql } from '../db/dialect.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requireFeature } from '../middleware/features.js';
import { requirePermission, hasPermission } from '../middleware/permissions.js';
import {
  generateId,
  now,
  successResponse,
  paginatedResponse,
  createAuditLog,
  ApiError,
  handleRouteError,
  nextDocumentNumber,
} from '../utils/helpers.js';
import { parseListQuery, parseStatusList, queryText, whereSearch } from '../utils/listQuery.js';
import { reportScope, whereInScope, canSeeStockCost, seesEveryBranch } from '../services/reportAccess.js';
import { writeBranch, assertBranchWritable } from '../services/branchWrites.js';
import { roundQuantity } from '../services/stockMovements.js';
import { fromDb, toApi } from '../utils/moneyDb.js';
import { multiply, sum } from '../constants/money.js';
import { withPacks } from '../services/productPacks.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);
router.use(requireFeature('stockAdjustments'));

const COUNT = 'inventory.stock_take';
const APPROVE = 'inventory.approve_stock_take';
const OPEN_STATUSES = ['counting', 'submitted'];
const STATUSES = ['counting', 'submitted', 'approved', 'cancelled'];
const LINE_FILTERS = ['uncounted', 'counted', 'variance'];
const MAX_QUANTITY = 1_000_000_000;
const MAX_TEXT = 500;

// Inside a transaction: insert this many lines at a time
const LINE_CHUNK = 100;

const audit = (trx, req, take, action, description, newValues = null) =>
  createAuditLog(trx, {
    organizationId: req.organizationId,
    userId: req.user.id,
    branchId: take.branch_id,
    entityType: 'stock_take',
    entityId: take.id,
    action,
    description,
    newValues,
    ipAddress: req.ip || req.connection?.remoteAddress,
    userAgent: req.headers['user-agent'],
  });

/** Optional text from the body, trimmed and at most MAX_TEXT characters; null when empty */
function optionalText(value, label) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new ApiError(400, 'VALIDATION_ERROR', `${label} must be text`);
  const text = value.trim();
  if (text.length > MAX_TEXT) throw new ApiError(400, 'VALIDATION_ERROR', `${label} can be at most ${MAX_TEXT} characters`);
  return text || null;
}

/** A counted quantity: null clears it; otherwise 0 or more with at most 2 decimals */
function countedQuantity(value) {
  if (value === null || value === '') return null;
  const number = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(number) || number < 0 || number > MAX_QUANTITY || roundQuantity(number) !== number) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'The counted quantity must be 0 or more, with at most 2 decimals');
  }
  return number;
}

/** Are the expected quantities hidden? On a blind stock take while it is being counted */
const expectedHidden = (take) => Number(take.blind) === 1 && take.status === 'counting';

/**
 * The stock take `id` of the organization, in the user's branch; 404
 * otherwise. Any branch of the organization: to look at (`read`), for users
 * who see every branch (the lists' rule, cloud phase 4); to change, for an
 * admin.
 */
async function findTake(conn, req, id, { read = false } = {}) {
  const query = conn('stock_takes').where({ id: String(id), organization_id: req.organizationId });
  const anyBranch = read ? seesEveryBranch(req) : req.user.role === 'admin';
  if (!anyBranch) query.where('branch_id', req.branchId || '');
  const take = await query.first();
  if (!take) throw new ApiError(404, 'NOT_FOUND', 'Stock take not found');
  return take;
}

/** Change a stock take's status from `from` to `fields.status` (409 if it was no longer `from`) */
async function moveStatus(trx, take, from, fields) {
  const changed = await trx('stock_takes')
    .where({ id: take.id })
    .whereIn('status', Array.isArray(from) ? from : [from])
    .update({ ...fields, updated_at: now() });
  if (changed === 0) {
    throw new ApiError(409, 'STOCK_TAKE_CHANGED', 'This stock take was changed meanwhile. Refresh and try again.');
  }
}

/** Line counts and differences of stock takes, by id */
async function lineSummaries(conn, takeIds, { withValue }) {
  if (takeIds.length === 0) return new Map();
  const rows = await conn('stock_take_lines as l')
    .leftJoin('inventory as i', 'l.inventory_id', 'i.id')
    .whereIn('l.stock_take_id', takeIds)
    .select('l.stock_take_id', 'l.expected_quantity', 'l.counted_quantity', 'l.applied_quantity', 'i.cost_price');
  const summaries = new Map(
    takeIds.map((id) => [id, { lines: 0, counted: 0, variances: 0, unitsOver: 0, unitsShort: 0, valueOver: [], valueShort: [], applied: 0 }])
  );
  for (const row of rows) {
    const summary = summaries.get(row.stock_take_id);
    summary.lines += 1;
    if (row.applied_quantity !== null && Number(row.applied_quantity) !== 0) summary.applied += 1;
    if (row.counted_quantity === null) continue;
    summary.counted += 1;
    const variance = roundQuantity(Number(row.counted_quantity) - Number(row.expected_quantity));
    if (variance === 0) continue;
    summary.variances += 1;
    const cost = withValue ? fromDb(row.cost_price) : null;
    if (variance > 0) {
      summary.unitsOver = roundQuantity(summary.unitsOver + variance);
      if (cost !== null) summary.valueOver.push(multiply(cost, variance));
    } else {
      summary.unitsShort = roundQuantity(summary.unitsShort - variance);
      if (cost !== null) summary.valueShort.push(multiply(cost, -variance));
    }
  }
  return summaries;
}

/** A stock take as the API sends it, with its line summary */
function takeToApi(take, summary, { names = {}, showCost }) {
  const hidden = expectedHidden(take);
  return {
    id: take.id,
    branch_id: take.branch_id,
    branch_name: take.branch_name ?? null,
    stock_take_number: take.stock_take_number,
    status: take.status,
    blind: Number(take.blind) === 1,
    category_id: take.category_id,
    category_name: take.category_name ?? null,
    notes: take.notes,
    created_by: take.created_by,
    created_by_name: names[take.created_by] ?? null,
    created_at: take.created_at,
    submitted_by: take.submitted_by,
    submitted_by_name: names[take.submitted_by] ?? null,
    submitted_at: take.submitted_at,
    decided_by: take.decided_by,
    decided_by_name: names[take.decided_by] ?? null,
    decided_at: take.decided_at,
    decision_notes: take.decision_notes,
    updated_at: take.updated_at,
    expected_hidden: hidden,
    lines_total: summary.lines,
    lines_counted: summary.counted,
    lines_with_variance: hidden ? null : summary.variances,
    lines_adjusted: summary.applied,
    units_over: hidden ? null : summary.unitsOver,
    units_short: hidden ? null : summary.unitsShort,
    value_over: hidden || !showCost ? null : toApi(sum(summary.valueOver)),
    value_short: hidden || !showCost ? null : toApi(sum(summary.valueShort)),
  };
}

/** Names of users by id */
async function userNames(conn, ids) {
  const wanted = [...new Set(ids.filter(Boolean))];
  if (wanted.length === 0) return {};
  const rows = await conn('users').whereIn('id', wanted).select('id', 'full_name', 'username');
  return Object.fromEntries(rows.map((row) => [row.id, row.full_name || row.username]));
}

/** One stock take with its branch and category names, ready for the API */
async function takeForApi(conn, req, id) {
  const take = await conn('stock_takes as s')
    .leftJoin('branches as b', 's.branch_id', 'b.id')
    .leftJoin('product_categories as c', 's.category_id', 'c.id')
    .where('s.id', id)
    .first('s.*', 'b.name as branch_name', 'c.name as category_name');
  const showCost = canSeeStockCost(req);
  const summary = (await lineSummaries(conn, [take.id], { withValue: showCost })).get(take.id);
  const names = await userNames(conn, [take.created_by, take.submitted_by, take.decided_by]);
  return takeToApi(take, summary, { names, showCost });
}

// GET /api/v1/stock-takes - the branch's stock takes (?branch_id= for
// admins), newest first. ?status= (one or more of STATUSES, or 'open').
router.get('/', requirePermission(COUNT, APPROVE), async (req, res, next) => {
  try {
    const list = parseListQuery(req.query);
    const scope = await reportScope(db, req, 'stock takes');
    const askedStatus = queryText(req.query.status);
    const statuses = askedStatus === 'open' ? OPEN_STATUSES : parseStatusList(req.query.status, STATUSES);

    const filtered = () => {
      const query = db('stock_takes as s').where('s.organization_id', scope.organizationId);
      whereInScope(query, scope, 's.branch_id');
      if (statuses) query.whereIn('s.status', statuses);
      whereSearch(query, ['s.stock_take_number', 's.notes'], list.search);
      return query;
    };
    const { count } = await filtered().count('* as count').first();
    const takes = await filtered()
      .leftJoin('branches as b', 's.branch_id', 'b.id')
      .leftJoin('product_categories as c', 's.category_id', 'c.id')
      .select('s.*', 'b.name as branch_name', 'c.name as category_name')
      .orderBy([{ column: 's.created_at', order: 'desc' }, { column: 's.id', order: 'desc' }])
      .limit(list.limit)
      .offset(list.offset);

    const showCost = canSeeStockCost(req);
    const summaries = await lineSummaries(db, takes.map((take) => take.id), { withValue: showCost });
    const names = await userNames(db, takes.flatMap((take) => [take.created_by, take.submitted_by, take.decided_by]));
    const data = takes.map((take) => takeToApi(take, summaries.get(take.id), { names, showCost }));
    res.json(paginatedResponse(data, Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/stock-takes - start a stock take in the user's branch (another
// branch for admins: branch_id). Body: { blind, category_id, include_empty, notes }
router.post('/', requirePermission(COUNT), async (req, res, next) => {
  try {
    const branchId = await writeBranch(db, req, req.body?.branch_id);
    const blind = req.body?.blind === true || req.body?.blind === 1 || req.body?.blind === '1';
    const includeEmpty = req.body?.include_empty === true;
    const notes = optionalText(req.body?.notes, 'Notes');
    const categoryId = queryText(req.body?.category_id) || null;
    if (categoryId) {
      const category = await db('product_categories').where({ id: categoryId, organization_id: req.organizationId }).first('id');
      if (!category) throw new ApiError(400, 'VALIDATION_ERROR', 'That category is not one of your pharmacy\'s categories');
    }

    const id = await db.transaction(async (trx) => {
      const open = await trx('stock_takes').where({ branch_id: branchId }).whereIn('status', OPEN_STATUSES).first('stock_take_number');
      if (open) {
        throw new ApiError(409, 'STOCK_TAKE_OPEN', `Stock take ${open.stock_take_number} is still open in this branch. Finish or cancel it first.`);
      }

      const batches = trx('inventory as i')
        .join('products as p', 'i.product_id', 'p.id')
        .where('i.branch_id', branchId)
        .where('p.organization_id', req.organizationId)
        .where('i.is_active', 1)
        .where('p.is_active', 1)
        .whereNull('p.deleted_at')
        .select('i.id', 'i.product_id', 'i.batch_number', 'i.quantity_in_stock');
      if (!includeEmpty) batches.where('i.quantity_in_stock', '>', 0);
      if (categoryId) batches.where('p.category_id', categoryId);
      const rows = await batches;
      if (rows.length === 0) {
        throw new ApiError(400, 'NOTHING_TO_COUNT', categoryId ? 'This category has no stock to count in this branch.' : 'This branch has no stock to count.');
      }

      const takeId = generateId();
      const stamp = now();
      const number = await nextDocumentNumber(trx, 'stock_take', branchId);
      const take = {
        id: takeId,
        organization_id: req.organizationId,
        branch_id: branchId,
        stock_take_number: number,
        status: 'counting',
        blind: blind ? 1 : 0,
        category_id: categoryId,
        notes,
        created_by: req.user.id,
        created_at: stamp,
        updated_at: stamp,
      };
      await trx('stock_takes').insert(take);
      const lines = rows.map((row) => ({
        id: generateId(),
        stock_take_id: takeId,
        inventory_id: row.id,
        product_id: row.product_id,
        batch_number: row.batch_number,
        expected_quantity: Number(row.quantity_in_stock) || 0,
      }));
      for (let start = 0; start < lines.length; start += LINE_CHUNK) {
        await trx('stock_take_lines').insert(lines.slice(start, start + LINE_CHUNK));
      }
      await audit(trx, req, take, 'stock_take_started', `Stock take ${number} started (${lines.length} batches${blind ? ', blind count' : ''})`, {
        batches: lines.length,
        blind,
        categoryId,
      });
      return takeId;
    });

    res.status(201).json(successResponse(await takeForApi(db, req, id)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/stock-takes/:id - one stock take with its line summary
router.get('/:id', requirePermission(COUNT, APPROVE), async (req, res, next) => {
  try {
    const take = await findTake(db, req, req.params.id, { read: true });
    res.json(successResponse(await takeForApi(db, req, take.id)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/stock-takes/:id/lines - the count sheet, by product name.
// ?search= (product, generic name, batch), ?filter=uncounted|counted|variance
// (variance not while the expected quantities are hidden). Each line carries
// its product's unit_of_measure and packs: the app counts in packs plus loose
// units and sends the total in the smallest unit.
router.get('/:id/lines', requirePermission(COUNT, APPROVE), async (req, res, next) => {
  try {
    const take = await findTake(db, req, req.params.id, { read: true });
    const list = parseListQuery(req.query);
    const hidden = expectedHidden(take);
    const showCost = canSeeStockCost(req) && !hidden;
    const filter = queryText(req.query.filter) || null;
    if (filter && !LINE_FILTERS.includes(filter)) {
      throw new ApiError(400, 'VALIDATION_ERROR', `Unknown filter "${filter}". Use one of: ${LINE_FILTERS.join(', ')}.`);
    }
    if (filter === 'variance' && hidden) {
      throw new ApiError(400, 'EXPECTED_HIDDEN', 'Differences are shown once this blind stock take is submitted.');
    }

    const filtered = () => {
      const query = db('stock_take_lines as l')
        .join('products as p', 'l.product_id', 'p.id')
        .where('l.stock_take_id', take.id);
      whereSearch(query, ['p.name', 'p.generic_name', 'l.batch_number'], list.search);
      if (filter === 'uncounted') query.whereNull('l.counted_quantity');
      if (filter === 'counted') query.whereNotNull('l.counted_quantity');
      if (filter === 'variance') query.whereNotNull('l.counted_quantity').whereRaw('ABS(l.counted_quantity - l.expected_quantity) >= 0.005');
      return query;
    };
    const { count } = await filtered().count('* as count').first();
    const rows = await filtered()
      .leftJoin('inventory as i', 'l.inventory_id', 'i.id')
      .leftJoin('users as u', 'l.counted_by', 'u.id')
      .select(
        'l.*',
        'p.name as product_name',
        'p.generic_name',
        'p.unit_of_measure',
        'i.expiry_date',
        'i.quantity_in_stock as current_quantity',
        'i.cost_price',
        'u.full_name as counted_by_full_name',
        'u.username as counted_by_username'
      )
      .orderByRaw(`${nocaseSql(db, 'p.name')}, l.batch_number, l.id`)
      .limit(list.limit)
      .offset(list.offset);

    const data = rows.map((row) => {
      const counted = row.counted_quantity === null ? null : Number(row.counted_quantity);
      const expected = Number(row.expected_quantity);
      const variance = counted === null ? null : roundQuantity(counted - expected);
      const cost = showCost ? fromDb(row.cost_price) : null;
      return {
        id: row.id,
        inventory_id: row.inventory_id,
        product_id: row.product_id,
        product_name: row.product_name,
        generic_name: row.generic_name,
        unit_of_measure: row.unit_of_measure || null,
        batch_number: row.batch_number,
        expiry_date: row.expiry_date ?? null,
        expected_quantity: hidden ? null : expected,
        counted_quantity: counted,
        variance: hidden ? null : variance,
        unit_cost: cost === null ? null : toApi(cost),
        variance_value: cost === null || variance === null ? null : toApi(multiply(cost, variance)),
        reason: row.reason,
        counted_by_name: row.counted_by_full_name || row.counted_by_username || null,
        counted_at: row.counted_at,
        applied_quantity: row.applied_quantity === null ? null : Number(row.applied_quantity),
      };
    });
    res.json({ ...paginatedResponse(await withPacks(db, data, 'product_id'), Number(count) || 0, list.page, list.limit), expected_hidden: hidden });
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// PUT /api/v1/stock-takes/:id/lines/:lineId - { counted_quantity, reason }.
// While counting (inventory.stock_take): the count and its reason. Once
// submitted (inventory.approve_stock_take): the reason only; a recount needs
// the stock take sent back (reopen).
router.put('/:id/lines/:lineId', requirePermission(COUNT, APPROVE), async (req, res, next) => {
  try {
    const body = req.body || {};
    const changesCount = Object.prototype.hasOwnProperty.call(body, 'counted_quantity');
    const changesReason = Object.prototype.hasOwnProperty.call(body, 'reason');
    if (!changesCount && !changesReason) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Send the counted quantity or a reason');
    }
    const counted = changesCount ? countedQuantity(body.counted_quantity) : undefined;
    const reason = changesReason ? optionalText(body.reason, 'The reason') : undefined;

    await db.transaction(async (trx) => {
      const take = await findTake(trx, req, req.params.id);
      await assertBranchWritable(trx, req, take.branch_id, 'This stock take belongs to another branch.');
      if (take.status === 'counting') {
        if (!hasPermission(req, COUNT)) throw new ApiError(403, 'FORBIDDEN', 'You don\'t have permission to count stock');
      } else if (take.status === 'submitted') {
        if (!hasPermission(req, APPROVE)) throw new ApiError(403, 'FORBIDDEN', 'Only someone who approves stock takes can change it now');
        if (changesCount) {
          throw new ApiError(409, 'STOCK_TAKE_SUBMITTED', 'This stock take has been submitted. Send it back for a recount to change a count.');
        }
      } else {
        throw new ApiError(409, 'STOCK_TAKE_CLOSED', `This stock take is ${take.status}.`);
      }

      const fields = {};
      if (changesCount) {
        fields.counted_quantity = counted;
        fields.counted_by = counted === null ? null : req.user.id;
        fields.counted_at = counted === null ? null : now();
      }
      if (changesReason) fields.reason = reason;
      const changed = await trx('stock_take_lines').where({ id: String(req.params.lineId), stock_take_id: take.id }).update(fields);
      if (changed === 0) throw new ApiError(404, 'NOT_FOUND', 'Count line not found');
      await trx('stock_takes').where({ id: take.id }).update({ updated_at: now() });
    });

    const line = await db('stock_take_lines').where({ id: String(req.params.lineId) }).first('id', 'counted_quantity', 'reason', 'counted_at');
    res.json(successResponse({
      id: line.id,
      counted_quantity: line.counted_quantity === null ? null : Number(line.counted_quantity),
      reason: line.reason,
      counted_at: line.counted_at,
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/stock-takes/:id/submit - counting -> submitted (at least one line counted)
router.post('/:id/submit', requirePermission(COUNT), async (req, res, next) => {
  try {
    const id = await db.transaction(async (trx) => {
      const take = await findTake(trx, req, req.params.id);
      await assertBranchWritable(trx, req, take.branch_id, 'This stock take belongs to another branch.');
      if (take.status !== 'counting') throw new ApiError(409, 'STOCK_TAKE_NOT_COUNTING', `This stock take is ${take.status}.`);
      const { counted } = await trx('stock_take_lines').where({ stock_take_id: take.id }).whereNotNull('counted_quantity').count('* as counted').first();
      if (Number(counted) === 0) throw new ApiError(400, 'NOTHING_COUNTED', 'Count at least one batch before submitting.');
      await moveStatus(trx, take, 'counting', { status: 'submitted', submitted_by: req.user.id, submitted_at: now() });
      await audit(trx, req, take, 'stock_take_submitted', `Stock take ${take.stock_take_number} submitted for approval (${counted} batches counted)`);
      return take.id;
    });
    res.json(successResponse(await takeForApi(db, req, id)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/stock-takes/:id/reopen - submitted -> counting, for a recount. Body: { notes }
router.post('/:id/reopen', requirePermission(APPROVE), async (req, res, next) => {
  try {
    const notes = optionalText(req.body?.notes, 'Notes');
    const id = await db.transaction(async (trx) => {
      const take = await findTake(trx, req, req.params.id);
      await assertBranchWritable(trx, req, take.branch_id, 'This stock take belongs to another branch.');
      if (take.status !== 'submitted') throw new ApiError(409, 'STOCK_TAKE_NOT_SUBMITTED', `This stock take is ${take.status}.`);
      await moveStatus(trx, take, 'submitted', { status: 'counting', decided_by: req.user.id, decided_at: now(), decision_notes: notes });
      await audit(trx, req, take, 'stock_take_reopened', `Stock take ${take.stock_take_number} sent back for a recount`, { notes });
      return take.id;
    });
    res.json(successResponse(await takeForApi(db, req, id)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/stock-takes/:id/cancel - cancel an open stock take: one being
// counted by whoever started it or an approver; a submitted one by an approver.
// Body: { notes }
router.post('/:id/cancel', requirePermission(COUNT, APPROVE), async (req, res, next) => {
  try {
    const notes = optionalText(req.body?.notes, 'Notes');
    const id = await db.transaction(async (trx) => {
      const take = await findTake(trx, req, req.params.id);
      await assertBranchWritable(trx, req, take.branch_id, 'This stock take belongs to another branch.');
      if (!OPEN_STATUSES.includes(take.status)) throw new ApiError(409, 'STOCK_TAKE_CLOSED', `This stock take is ${take.status}.`);
      const mayCancel = hasPermission(req, APPROVE) || (take.status === 'counting' && take.created_by === req.user.id);
      if (!mayCancel) throw new ApiError(403, 'FORBIDDEN', 'Only whoever started it, or someone who approves stock takes, can cancel it');
      await moveStatus(trx, take, take.status, { status: 'cancelled', decided_by: req.user.id, decided_at: now(), decision_notes: notes });
      await audit(trx, req, take, 'stock_take_cancelled', `Stock take ${take.stock_take_number} cancelled`, { notes });
      return take.id;
    });
    res.json(successResponse(await takeForApi(db, req, id)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/stock-takes/:id/approve - apply the differences found. Body: { notes }
router.post('/:id/approve', requirePermission(APPROVE), async (req, res, next) => {
  try {
    const notes = optionalText(req.body?.notes, 'Notes');
    const id = await db.transaction(async (trx) => {
      const take = await findTake(trx, req, req.params.id);
      await assertBranchWritable(trx, req, take.branch_id, 'This stock take belongs to another branch.');
      if (take.status !== 'submitted') throw new ApiError(409, 'STOCK_TAKE_NOT_SUBMITTED', `This stock take is ${take.status}.`);

      const lines = await trx('stock_take_lines as l')
        .join('products as p', 'l.product_id', 'p.id')
        .where('l.stock_take_id', take.id)
        .whereNotNull('l.counted_quantity')
        .select('l.*', 'p.name as product_name');
      const withVariance = lines
        .map((line) => ({ ...line, variance: roundQuantity(Number(line.counted_quantity) - Number(line.expected_quantity)) }))
        .filter((line) => line.variance !== 0);
      const missing = withVariance.filter((line) => !line.reason);
      if (missing.length > 0) {
        throw new ApiError(
          400,
          'REASONS_REQUIRED',
          `Give a reason for every difference before approving: ${missing.length} ${missing.length === 1 ? 'batch has' : 'batches have'} none (${missing
            .slice(0, 3)
            .map((line) => `${line.product_name} ${line.batch_number}`)
            .join(', ')}${missing.length > 3 ? ', ...' : ''}).`
        );
      }

      await moveStatus(trx, take, 'submitted', { status: 'approved', decided_by: req.user.id, decided_at: now(), decision_notes: notes });

      let unitsUp = 0;
      let unitsDown = 0;
      let clamped = 0;
      for (const line of withVariance) {
        const batch = await trx('inventory').where({ id: line.inventory_id, branch_id: take.branch_id }).first('id', 'quantity_in_stock');
        if (!batch) {
          await trx('stock_take_lines').where({ id: line.id }).update({ applied_quantity: 0 });
          continue;
        }
        const previous = Number(batch.quantity_in_stock) || 0;
        const next = Math.max(0, roundQuantity(previous + line.variance));
        const applied = roundQuantity(next - previous);
        if (applied !== line.variance) clamped += 1;
        await trx('stock_take_lines').where({ id: line.id }).update({ applied_quantity: applied });
        if (applied === 0) continue;

        // Conditional update: the quantity read above, in this transaction
        const changed = await trx('inventory')
          .where({ id: batch.id, quantity_in_stock: batch.quantity_in_stock })
          .update({ quantity_in_stock: next, updated_at: now() });
        if (changed === 0) throw new ApiError(409, 'STOCK_CHANGED', 'Stock changed while approving. Try again.');
        await trx('stock_movements').insert({
          id: generateId(),
          branch_id: take.branch_id,
          product_id: line.product_id,
          batch_number: line.batch_number,
          movement_type: 'adjustment',
          quantity: Math.abs(applied),
          previous_quantity: previous,
          new_quantity: next,
          reference_type: 'stock_take',
          reference_id: take.id,
          reference_number: take.stock_take_number,
          reason: line.reason,
          created_by: req.user.id,
          created_at: now(),
        });
        if (applied > 0) unitsUp = roundQuantity(unitsUp + applied);
        else unitsDown = roundQuantity(unitsDown - applied);
      }

      await audit(
        trx,
        req,
        take,
        'stock_take_approved',
        `Stock take ${take.stock_take_number} approved: ${withVariance.length} ${withVariance.length === 1 ? 'batch' : 'batches'} adjusted (+${unitsUp} / -${unitsDown} units)`,
        { batchesCounted: lines.length, batchesAdjusted: withVariance.length, unitsUp, unitsDown, clampedAtZero: clamped, notes }
      );
      return take.id;
    });
    res.json(successResponse(await takeForApi(db, req, id)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
