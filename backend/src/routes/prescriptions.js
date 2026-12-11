import express from 'express';
import db from '../config/database.js';
import { PRESCRIPTION_STATUSES, OPEN_PRESCRIPTION, isExpired } from '../services/prescriptionDispensing.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requireFeature } from '../middleware/features.js';
import { requirePermission } from '../middleware/permissions.js';
import { generateId, now, today, successResponse, errorResponse, paginatedResponse, nextDocumentNumber, createAuditLog, handleRouteError, ApiError } from '../utils/helpers.js';
import { parseListQuery, applySort, parseDateWindow, whereInWindow, whereSearch, queryText } from '../utils/listQuery.js';
import { reportScope, whereInScope, whereVisibleBranch } from '../services/reportAccess.js';
import { writeBranch, assertBranchWritable } from '../services/branchWrites.js';
import { assertOwnRecords } from '../services/ownRecords.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);
// Plan features on the server (middleware/features.js)
router.use(requireFeature('prescriptions'));

/** What is wrong with a prescription's items (null when nothing): at least one, each a product of the pharmacy with a quantity above 0 */
async function prescriptionItemsProblem(req, items) {
  if (!Array.isArray(items) || items.length === 0) return 'At least one item is required';
  for (const item of items) {
    const quantity = Number(item?.quantity);
    if (!item?.product_id || !Number.isFinite(quantity) || quantity <= 0) return 'Each item needs a product and a quantity above 0';
  }
  const productIds = [...new Set(items.map((item) => String(item.product_id)))];
  const known = await db('products').where('organization_id', req.organizationId).whereIn('id', productIds).count('* as count').first();
  return Number(known.count) === productIds.length ? null : 'An item is not one of your pharmacy\'s products';
}

/**
 * The form's other details present in a request body (prescription date,
 * clinic, prescriber's phone, a patient who isn't a customer), trimmed; a
 * message when one is wrong
 */
function prescriptionDetails(body) {
  const details = {};
  for (const [column, length] of [['hospital_clinic', 200], ['prescriber_phone', 50], ['patient_name', 200], ['patient_phone', 50]]) {
    if (body[column] !== undefined) details[column] = typeof body[column] === 'string' && body[column].trim() ? body[column].trim().slice(0, length) : null;
  }
  if (body.prescription_date !== undefined) {
    const day = typeof body.prescription_date === 'string' ? body.prescription_date.slice(0, 10) : '';
    if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) return 'The prescription date must be a date (YYYY-MM-DD)';
    if (day > today()) return 'The prescription date can\'t be in the future';
    details.prescription_date = day || null;
  }
  return details;
}

const PRESCRIPTION_SORTS = {
  created_at: { columns: ['pr.created_at', 'pr.id'], order: 'desc' },
  prescription_number: { columns: ['pr.prescription_number', 'pr.id'], order: 'desc' },
};

// A prescription's scanned pages (attachments not removed, 1.5.0), for rows aliased pr
const SCAN_COUNT_SQL = "(SELECT COUNT(*) FROM attachments AS a WHERE a.entity_type = 'prescription' AND a.entity_id = pr.id AND a.removed_at IS NULL) AS scan_count";

// GET /api/v1/prescriptions - prescriptions of the user's branch (another
// branch of the organization for admins, as in reports), newest first.
// ?search= (number, prescriber, patient name or phone), ?customer_id=,
// ?period= or ?date_from=&date_to= (date written), ?status= (pending,
// partial, dispensed, cancelled, comma-separated, or open). Rows carry
// is_expired (open and past valid_until) and scan_count (its scanned pages).
router.get('/', requirePermission('prescriptions.view'), async (req, res, next) => {
  try {
    const list = parseListQuery(req.query, { sorts: PRESCRIPTION_SORTS, defaultSort: 'created_at' });
    const scope = await reportScope(db, req, 'prescriptions');

    const query = db('prescriptions as pr')
      .leftJoin('customers as c', 'pr.customer_id', 'c.id')
      .where('pr.organization_id', req.organizationId);
    whereInScope(query, scope, 'pr.branch_id');
    const customerId = queryText(req.query.customer_id);
    if (customerId) query.where('pr.customer_id', customerId);
    // ?status= one or more of PRESCRIPTION_STATUSES, or 'open' (pending and part-dispensed)
    const statusText = queryText(req.query.status);
    if (statusText === 'open') query.whereIn('pr.status', OPEN_PRESCRIPTION);
    else if (statusText) {
      const statuses = statusText.split(',').map((value) => value.trim()).filter((value) => PRESCRIPTION_STATUSES.includes(value));
      if (statuses.length) query.whereIn('pr.status', statuses);
    }
    whereInWindow(query, 'pr.created_at', parseDateWindow(req.query));
    whereSearch(query, ['pr.prescription_number', 'pr.prescriber_name', 'pr.patient_name', 'pr.patient_phone', 'c.full_name', 'c.phone'], list.search);

    const { count } = await query.clone().count('* as count').first();
    const prescriptions = await applySort(query, PRESCRIPTION_SORTS, list)
      .select('pr.*', 'c.full_name as customer_name', 'c.phone as customer_phone',
        db.raw('(SELECT COUNT(*) FROM prescription_items AS pi WHERE pi.prescription_id = pr.id) AS item_count'),
        db.raw(SCAN_COUNT_SQL))
      .limit(list.limit)
      .offset(list.offset);

    const onDate = today();
    res.json(paginatedResponse(
      prescriptions.map((row) => ({ ...row, is_expired: OPEN_PRESCRIPTION.includes(row.status) && isExpired(row, onDate) })),
      Number(count) || 0,
      list.page,
      list.limit
    ));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/prescriptions/stats - the Prescriptions page's cards, by the
// list's branch rule: how many prescriptions are in each status, how many
// open ones are past their valid-until date, and how many were added today
router.get('/stats', requirePermission('prescriptions.view'), async (req, res, next) => {
  try {
    const scope = await reportScope(db, req, 'prescriptions');
    const base = () => {
      const query = db('prescriptions as pr').where('pr.organization_id', req.organizationId);
      whereInScope(query, scope, 'pr.branch_id');
      return query;
    };
    const counts = Object.fromEntries(PRESCRIPTION_STATUSES.map((status) => [status, 0]));
    for (const row of await base().select('pr.status').count('* as count').groupBy('pr.status')) {
      if (row.status in counts) counts[row.status] = Number(row.count) || 0;
    }
    const expired = await base().whereIn('pr.status', OPEN_PRESCRIPTION).where('pr.valid_until', '<', today()).count('* as count').first();
    const addedToday = base();
    whereInWindow(addedToday, 'pr.created_at', parseDateWindow({ period: 'today' }));
    const todayCount = await addedToday.count('* as count').first();

    res.json(successResponse({
      total: Object.values(counts).reduce((sum, value) => sum + value, 0),
      ...counts,
      open: counts.pending + counts.partial,
      expired: Number(expired.count) || 0,
      todayCount: Number(todayCount.count) || 0,
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/prescriptions/:id
const PRESCRIPTION_OF_ANOTHER_BRANCH = 'This prescription belongs to another branch: change it there.';

router.get('/:id', requirePermission('prescriptions.view'), async (req, res, next) => {
  try {
    const prescription = await whereVisibleBranch(db('prescriptions as pr'), req, 'pr.branch_id')
      .leftJoin('customers as c', 'pr.customer_id', 'c.id')
      .leftJoin('branches as b', 'pr.branch_id', 'b.id')
      .where('pr.id', req.params.id)
      .where('pr.organization_id', req.organizationId)
      // branch_name: the till names the branch that recorded it (dispensed only there)
      .select('pr.*', 'c.full_name as customer_name', 'c.phone as customer_phone', 'b.name as branch_name')
      .first();

    if (!prescription) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Prescription not found'));
    }

    // Get items
    const items = await db('prescription_items as pi')
      .join('products as p', 'pi.product_id', 'p.id')
      .where('pi.prescription_id', prescription.id)
      .select('pi.*', 'p.name as product_name', 'p.generic_name', 'p.strength', 'p.dosage_form', 'p.medicine_class', 'p.controlled_drug');
    // The sales that dispensed it, with who sold and the pharmacist who checked
    const dispensings = await db('sales as s')
      .leftJoin('users as seller', 's.created_by', 'seller.id')
      .leftJoin('users as pharmacist', 's.pharmacist_approved_by', 'pharmacist.id')
      .where('s.prescription_id', prescription.id)
      .orderBy('s.sale_date', 'desc')
      .select('s.id', 's.sale_number', 's.sale_date', 's.status', 'seller.full_name as sold_by', 'pharmacist.full_name as checked_by');
    const { scan_count: scanCount } = await db('prescriptions as pr').where('pr.id', prescription.id).first(db.raw(SCAN_COUNT_SQL));

    res.json(successResponse({
      ...prescription,
      is_expired: OPEN_PRESCRIPTION.includes(prescription.status) && isExpired(prescription),
      scan_count: Number(scanCount) || 0,
      items: items.map((item) => ({
        ...item,
        quantity: Number(item.quantity),
        quantity_dispensed: Number(item.quantity_dispensed || 0),
        quantity_left: Math.max(0, Math.round((Number(item.quantity) - Number(item.quantity_dispensed || 0)) * 100) / 100),
      })),
      dispensings,
    }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/prescriptions
router.post('/', requirePermission('prescriptions.create'), async (req, res, next) => {
  try {
    const { branch_id, customer_id, prescriber_name, prescriber_license, diagnosis, notes, items } = req.body;
    const details = prescriptionDetails(req.body);
    if (typeof details === 'string') return res.status(400).json(errorResponse('VALIDATION_ERROR', details));

    const itemProblem = await prescriptionItemsProblem(req, items);
    if (itemProblem) return res.status(400).json(errorResponse('VALIDATION_ERROR', itemProblem));
    // The pharmacy's own customer only (services/ownRecords.js)
    await assertOwnRecords(db, 'customer', customer_id, req.organizationId);
    // Valid until (optional local day, today or later)
    const validUntil = queryText(req.body.valid_until) || null;
    if (validUntil && (!/^\d{4}-\d{2}-\d{2}$/.test(validUntil) || validUntil < today())) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Valid until must be today or a later date (YYYY-MM-DD)'));
    }

    // The user's own branch; another one only for an admin (services/branchWrites.js)
    const targetBranch = await writeBranch(db, req, branch_id);

    // The prescription, its items and the audit entry are saved together,
    // with a number from the counter
    const prescription = await db.transaction(async (trx) => {
      const prescriptionNumber = await nextDocumentNumber(trx, 'prescription', req.organizationId, { branchId: targetBranch });

      const prescription = {
        id: generateId(),
        organization_id: req.organizationId,
        branch_id: targetBranch,
        prescription_number: prescriptionNumber,
        customer_id: customer_id || null,
        prescriber_name: prescriber_name || null,
        prescriber_license: prescriber_license || null,
        diagnosis: diagnosis || null,
        notes: notes || null,
        ...details,
        status: 'pending',
        valid_until: validUntil,
        created_at: now(),
        updated_at: now()
      };

      await trx('prescriptions').insert(prescription);

      // Insert items
      for (const item of items) {
        await trx('prescription_items').insert({
          id: generateId(),
          prescription_id: prescription.id,
          product_id: item.product_id,
          quantity: Number(item.quantity),
          quantity_dispensed: 0,
          dosage: item.dosage || null,
          frequency: item.frequency || null,
          duration: item.duration || null,
          notes: item.notes || null
        });
      }

      // Audit log for prescription creation
      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: prescription.branch_id,
        entityType: 'prescription',
        entityId: prescription.id,
        action: 'create',
        description: `Created prescription ${prescription.prescription_number}${prescriber_name ? ` by ${prescriber_name}` : ''}`,
        newValues: { prescription_number: prescription.prescription_number, prescriber_name, items_count: items.length },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      return prescription;
    });

    res.status(201).json(successResponse(prescription));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// PUT /api/v1/prescriptions/:id
router.put('/:id', requirePermission('prescriptions.edit'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { customer_id, prescriber_name, prescriber_license, diagnosis, notes, items } = req.body;

    const existing = await db('prescriptions')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Prescription not found'));
    }
    await assertBranchWritable(db, req, existing.branch_id, PRESCRIPTION_OF_ANOTHER_BRANCH);

    // Once something is dispensed (or it is closed), its items are fixed
    if (items && existing.status !== 'pending') {
      return res.status(409).json(errorResponse('PRESCRIPTION_DISPENSED', 'Part of this prescription has been dispensed (or it is closed): its items can\'t change'));
    }
    if (items) {
      const itemProblem = await prescriptionItemsProblem(req, items);
      if (itemProblem) return res.status(400).json(errorResponse('VALIDATION_ERROR', itemProblem));
    }
    const updates = { updated_at: now() };
    if (req.body.valid_until !== undefined) {
      const validUntil = queryText(req.body.valid_until) || null;
      if (validUntil && !/^\d{4}-\d{2}-\d{2}$/.test(validUntil)) {
        return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Valid until must be a date (YYYY-MM-DD)'));
      }
      updates.valid_until = validUntil;
    }
    const details = prescriptionDetails(req.body);
    if (typeof details === 'string') return res.status(400).json(errorResponse('VALIDATION_ERROR', details));
    Object.assign(updates, details);
    if (customer_id !== undefined) {
      await assertOwnRecords(db, 'customer', customer_id, req.organizationId);
      updates.customer_id = customer_id || null;
    }
    if (prescriber_name !== undefined) updates.prescriber_name = prescriber_name;
    if (prescriber_license !== undefined) updates.prescriber_license = prescriber_license;
    if (diagnosis !== undefined) updates.diagnosis = diagnosis;
    if (notes !== undefined) updates.notes = notes;

    // One transaction: new items only while it is still pending (a sale may
    // have dispensed some meanwhile)
    const prescription = await db.transaction(async (trx) => {
      const changed = await trx('prescriptions')
        .where('id', id)
        .modify((query) => { if (items) query.where('status', 'pending'); })
        .update(updates);
      if (changed === 0) throw new ApiError(409, 'PRESCRIPTION_DISPENSED', 'Part of this prescription has been dispensed (or it is closed): its items can\'t change');

      if (items) {
        // Delete old items and insert new ones
        await trx('prescription_items').where('prescription_id', id).delete();
        for (const item of items) {
          await trx('prescription_items').insert({
            id: generateId(),
            prescription_id: id,
            product_id: item.product_id,
            quantity: Number(item.quantity),
            quantity_dispensed: 0,
            dosage: item.dosage || null,
            frequency: item.frequency || null,
            duration: item.duration || null,
            notes: item.notes || null
          });
        }
      }
      return trx('prescriptions').where('id', id).first();
    });
    res.json(successResponse(prescription));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/prescriptions/:id/cancel - { reason }: a pending or part-
// dispensed prescription can't be dispensed any more (what was dispensed stays)
router.post('/:id/cancel', requirePermission('prescriptions.edit'), async (req, res, next) => {
  try {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
    if (!reason) return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Say why the prescription is cancelled'));
    const prescription = await db.transaction(async (trx) => {
      const row = await trx('prescriptions').where({ id: req.params.id, organization_id: req.organizationId }).first();
      if (!row) throw new ApiError(404, 'NOT_FOUND', 'Prescription not found');
      await assertBranchWritable(trx, req, row.branch_id, PRESCRIPTION_OF_ANOTHER_BRANCH);
      const changed = await trx('prescriptions')
        .where({ id: row.id })
        .whereIn('status', OPEN_PRESCRIPTION)
        .update({ status: 'cancelled', cancel_reason: reason, cancelled_by: req.user.id, cancelled_at: now(), updated_at: now() });
      if (changed === 0) throw new ApiError(409, 'PRESCRIPTION_CLOSED', `Prescription ${row.prescription_number} is already ${row.status}`);
      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: row.branch_id,
        entityType: 'prescription',
        entityId: row.id,
        action: 'cancel',
        description: `Prescription ${row.prescription_number} cancelled: ${reason}`,
        newValues: { status: 'cancelled', reason },
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      });
      return trx('prescriptions').where('id', row.id).first();
    });
    res.json(successResponse(prescription));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
