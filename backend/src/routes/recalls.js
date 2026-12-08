/**
 * Recalls (1.5.0, migration 042, services/batchHolds.js): a product's batch
 * number recalled (an FDA alert, a manufacturer's or supplier's notice, or
 * the pharmacy's own decision), numbered RC-YYYY-NNNN per organization.
 *
 * Owner's decision: recording a recall holds that batch in every branch of
 * the organization (the till can't sell it), and lists the sales of it with
 * their customers, so they can be contacted. Afterwards the held stock is
 * disposed of or returned (as any batch), or released once the recall is
 * closed. Every plan (a safety matter); inventory.manage_batches records and
 * closes recalls, inventory.view sees them.
 *
 * On the cloud (cloud phase 3 step 4), a branch with its own PC holds and
 * releases its batches itself when the recall reaches its PC
 * (services/cloudFetch.js; release_on_close says closing released them):
 * the cloud holds only the batches of branches without one. A joined PC
 * records and closes recalls on the cloud first (services/cloudFirst.js), so
 * the cloud numbers every recall, and answers once the recall is back with
 * this PC's batches held or released.
 */
import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import { generateId, now, successResponse, paginatedResponse, createAuditLog, nextDocumentNumber, ApiError, handleRouteError } from '../utils/helpers.js';
import { parseListQuery, queryText, whereSearch } from '../utils/listQuery.js';
import { holdBatch, releaseBatch, requestActor } from '../services/batchHolds.js';
import { branchesWithPc } from '../sync/branchPcs.js';
import { RECALL_SOURCES } from '../constants/recalls.js';
import { throughCloud } from '../services/cloudFirst.js';

const router = express.Router();
router.use(authenticate);
router.use(tenantIsolation);

const VIEW = ['inventory.view', 'inventory.manage_batches'];
// Sales whose lines are counted as sold to customers
const SOLD_STATUSES = ['completed', 'partially_refunded', 'refunded'];

function text(value, label, { required = false, max = 500 } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new ApiError(400, 'VALIDATION_ERROR', `${label} is required`);
    return null;
  }
  if (typeof value !== 'string') throw new ApiError(400, 'VALIDATION_ERROR', `${label} must be text`);
  const trimmed = value.trim();
  if (!trimmed && required) throw new ApiError(400, 'VALIDATION_ERROR', `${label} is required`);
  return trimmed.slice(0, max) || null;
}

async function findRecall(conn, req, id) {
  const recall = await conn('recalls as r')
    .join('products as p', 'r.product_id', 'p.id')
    .leftJoin('users as u', 'r.created_by', 'u.id')
    .where('r.id', String(id))
    .where('r.organization_id', req.organizationId)
    .first('r.*', 'p.name as product_name', 'p.generic_name', 'u.full_name as created_by_name');
  if (!recall) throw new ApiError(404, 'NOT_FOUND', 'Recall not found');
  return recall;
}

// The organization's batches with this product and batch number, in any branch
const batchesOf = (conn, organizationId, productId, batchNumber) =>
  conn('inventory as i')
    .join('products as p', 'i.product_id', 'p.id')
    .join('branches as b', 'i.branch_id', 'b.id')
    .where('p.organization_id', organizationId)
    .where('b.organization_id', organizationId)
    .where('i.product_id', productId)
    .where('i.batch_number', batchNumber)
    .select('i.*', 'p.name as product_name', 'b.name as branch_name');

// The sale lines of this product and batch number in the organization
const buyersOf = (conn, organizationId, recall) =>
  conn('sale_items as si')
    .join('sales as s', 'si.sale_id', 's.id')
    .join('branches as b', 's.branch_id', 'b.id')
    .leftJoin('customers as c', 's.customer_id', 'c.id')
    .where('b.organization_id', organizationId)
    .where('si.product_id', recall.product_id)
    .where('si.batch_number', recall.batch_number)
    .whereIn('s.status', SOLD_STATUSES);

// GET /api/v1/recalls - newest first. ?status=open|closed, ?search=
router.get('/', requirePermission(...VIEW), async (req, res, next) => {
  try {
    const list = parseListQuery(req.query);
    const status = queryText(req.query.status);
    const filtered = () => {
      const query = db('recalls as r').join('products as p', 'r.product_id', 'p.id').where('r.organization_id', req.organizationId);
      if (status === 'open' || status === 'closed') query.where('r.status', status);
      whereSearch(query, ['r.recall_number', 'r.batch_number', 'p.name', 'r.reference'], list.search);
      return query;
    };
    const { count } = await filtered().count('* as count').first();
    const rows = await filtered()
      .select('r.*', 'p.name as product_name')
      .select(db.raw('(SELECT COUNT(*) FROM inventory i WHERE i.recall_id = r.id AND i.hold_status IS NOT NULL) AS batches_held'))
      .orderBy([{ column: 'r.created_at', order: 'desc' }, { column: 'r.id', order: 'desc' }])
      .limit(list.limit)
      .offset(list.offset);
    res.json(paginatedResponse(rows.map((row) => ({ ...row, batches_held: Number(row.batches_held) || 0 })), Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/recalls/:id - with the batches of it in each branch and how many sales it was in
router.get('/:id', requirePermission(...VIEW), async (req, res, next) => {
  try {
    const recall = await findRecall(db, req, req.params.id);
    const batches = await batchesOf(db, req.organizationId, recall.product_id, recall.batch_number);
    const sold = await buyersOf(db, req.organizationId, recall)
      .first(db.raw('COUNT(DISTINCT s.id) AS sales'), db.raw('COUNT(DISTINCT s.customer_id) AS customers'), db.raw('COALESCE(SUM(si.quantity), 0) AS units'));
    res.json(successResponse({
      ...recall,
      source_label: RECALL_SOURCES[recall.source] || recall.source,
      batches: batches.map((batch) => ({
        inventory_id: batch.id,
        branch_id: batch.branch_id,
        branch_name: batch.branch_name,
        quantity_in_stock: Number(batch.quantity_in_stock) || 0,
        expiry_date: batch.expiry_date,
        on_hold: Boolean(batch.hold_status),
        held_by_this_recall: batch.recall_id === recall.id,
      })),
      sold: { sales: Number(sold?.sales) || 0, customers: Number(sold?.customers) || 0, units: Number(sold?.units) || 0 },
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/recalls/:id/buyers - the sales of the recalled batch, newest
// first, with the customer's name and phone where the sale had one
router.get('/:id/buyers', requirePermission(...VIEW), async (req, res, next) => {
  try {
    const recall = await findRecall(db, req, req.params.id);
    const list = parseListQuery(req.query);
    const { count } = await buyersOf(db, req.organizationId, recall).countDistinct('si.id as count').first();
    const rows = await buyersOf(db, req.organizationId, recall)
      .select(
        'si.id',
        's.id as sale_id',
        's.sale_number',
        's.sale_date',
        's.status as sale_status',
        'b.name as branch_name',
        'si.quantity',
        'c.id as customer_id',
        'c.full_name as customer_name',
        'c.phone as customer_phone'
      )
      .orderBy([{ column: 's.sale_date', order: 'desc' }, { column: 'si.id', order: 'desc' }])
      .limit(list.limit)
      .offset(list.offset);
    res.json(paginatedResponse(rows.map((row) => ({ ...row, quantity: Number(row.quantity) || 0 })), Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/recalls - { product_id, batch_number, reason, source, reference }
// On a joined PC: the recall as this PC has it once it is back (its batches held)
const recallHere = async (req) => ({
  after: async (answer, { here }) => (here && answer.body?.data?.id ? successResponse(await findRecall(db, req, answer.body.data.id)) : undefined),
});

router.post('/', requirePermission('inventory.manage_batches'), throughCloud({ prepare: recallHere }), async (req, res, next) => {
  try {
    const productId = queryText(req.body?.product_id);
    const batchNumber = text(req.body?.batch_number, 'The batch number', { required: true, max: 100 });
    const reason = text(req.body?.reason, 'The reason', { required: true });
    const reference = text(req.body?.reference, 'The notice\'s number', { max: 100 });
    const source = queryText(req.body?.source) || 'internal';
    if (!RECALL_SOURCES[source]) throw new ApiError(400, 'VALIDATION_ERROR', `The source must be one of: ${Object.keys(RECALL_SOURCES).join(', ')}`);
    const product = productId ? await db('products').where({ id: productId, organization_id: req.organizationId }).first('id', 'name') : null;
    if (!product) throw new ApiError(400, 'VALIDATION_ERROR', 'Choose a product of your pharmacy');

    const id = await db.transaction(async (trx) => {
      const open = await trx('recalls').where({ organization_id: req.organizationId, product_id: product.id, batch_number: batchNumber, status: 'open' }).first('recall_number');
      if (open) throw new ApiError(409, 'RECALL_OPEN', `Recall ${open.recall_number} of this batch is still open`);
      const recallId = generateId();
      const number = await nextDocumentNumber(trx, 'recall', req.organizationId, { branchId: req.branchId });
      await trx('recalls').insert({
        id: recallId,
        organization_id: req.organizationId,
        recall_number: number,
        product_id: product.id,
        batch_number: batchNumber,
        reason,
        source,
        reference,
        status: 'open',
        created_by: req.user.id,
        created_at: now(),
        updated_at: now(),
      });
      let held = 0;
      // Branches with their own PC hold theirs when the recall reaches it
      const withPc = await branchesWithPc(trx);
      for (const batch of await batchesOf(trx, req.organizationId, product.id, batchNumber).whereNotIn('i.branch_id', withPc)) {
        if (batch.hold_status) {
          // Already held by hand: the recall takes it over
          await trx('inventory').where({ id: batch.id }).update({ recall_id: recallId, hold_reason: `Recall ${number}: ${reason}`, updated_at: now() });
          held += 1;
        } else if (await holdBatch(trx, requestActor(req), batch, { reason: `Recall ${number}: ${reason}`, recallId })) {
          held += 1;
        }
      }
      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: req.branchId,
        entityType: 'recall',
        entityId: recallId,
        action: 'create',
        description: `Recall ${number} of ${product.name} batch ${batchNumber} (${RECALL_SOURCES[source]}): ${held} ${held === 1 ? 'batch' : 'batches'} put on hold`,
        newValues: { recall_number: number, product: product.name, batch_number: batchNumber, source, reference, reason, batches_held: held },
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      });
      return recallId;
    });
    res.status(201).json(successResponse(await findRecall(db, req, id)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/recalls/:id/close - { notes, release (true: release the
// batches still held by it, e.g. a recall withdrawn) }
router.post('/:id/close', requirePermission('inventory.manage_batches'), throughCloud({ prepare: recallHere }), async (req, res, next) => {
  try {
    const notes = text(req.body?.notes, 'Notes', { required: true });
    const release = req.body?.release === true;
    await db.transaction(async (trx) => {
      const recall = await findRecall(trx, req, req.params.id);
      const changed = await trx('recalls')
        .where({ id: recall.id, status: 'open' })
        .update({ status: 'closed', closed_by: req.user.id, closed_at: now(), closing_notes: notes, release_on_close: release ? 1 : 0, updated_at: now() });
      if (changed === 0) throw new ApiError(409, 'RECALL_CLOSED', 'This recall is already closed');
      let released = 0;
      if (release) {
        // Branches with their own PC release theirs when the closed recall reaches it
        const held = await trx('inventory as i')
          .join('products as p', 'i.product_id', 'p.id')
          .where('i.recall_id', recall.id)
          .whereNotNull('i.hold_status')
          .whereNotIn('i.branch_id', await branchesWithPc(trx))
          .select('i.*', 'p.name as product_name');
        for (const batch of held) {
          if (await releaseBatch(trx, requestActor(req), batch, { notes: `Recall ${recall.recall_number} closed`, ignoreRecall: true })) released += 1;
        }
      }
      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: req.branchId,
        entityType: 'recall',
        entityId: recall.id,
        action: 'close',
        description: `Recall ${recall.recall_number} closed${release ? `: ${released} ${released === 1 ? 'batch' : 'batches'} released` : ''}. ${notes}`,
        newValues: { status: 'closed', notes, released },
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      });
    });
    res.json(successResponse(await findRecall(db, req, req.params.id)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
