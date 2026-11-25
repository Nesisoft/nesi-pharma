import express from 'express';
import db from '../config/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requireFeature } from '../middleware/features.js';
import { requirePermission } from '../middleware/permissions.js';
import { generateId, now, successResponse, errorResponse, paginatedResponse, nextDocumentNumber, createAuditLog, handleRouteError } from '../utils/helpers.js';
import { parseListQuery, applySort, parseDateWindow, whereInWindow, whereSearch, queryText } from '../utils/listQuery.js';
import { reportScope, whereInScope } from '../services/reportAccess.js';
import { writeBranch } from '../services/branchWrites.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);
// Plan features on the server (middleware/features.js)
router.use(requireFeature('prescriptions'));

const PRESCRIPTION_SORTS = {
  created_at: { columns: ['pr.created_at', 'pr.id'], order: 'desc' },
  prescription_number: { columns: ['pr.prescription_number', 'pr.id'], order: 'desc' },
};

// GET /api/v1/prescriptions - prescriptions of the user's branch (another
// branch of the organization for admins, as in reports), newest first.
// ?search= (number, prescriber, patient name or phone), ?customer_id=,
// ?period= or ?date_from=&date_to= (date written). Prescriptions have no
// status yet, so ?status= is ignored.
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
    whereInWindow(query, 'pr.created_at', parseDateWindow(req.query));
    whereSearch(query, ['pr.prescription_number', 'pr.prescriber_name', 'c.full_name', 'c.phone'], list.search);

    const { count } = await query.clone().count('* as count').first();
    const prescriptions = await applySort(query, PRESCRIPTION_SORTS, list)
      .select('pr.*', 'c.full_name as customer_name', 'c.phone as customer_phone')
      .limit(list.limit)
      .offset(list.offset);

    res.json(paginatedResponse(prescriptions, Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/prescriptions/stats - Get prescription statistics
router.get('/stats', requirePermission('prescriptions.view'), async (req, res, next) => {
  try {
    const { branch_id, period = 'month' } = req.query;
    const branchFilter = branch_id || req.branchId;

    // Calculate date range
    const now = new Date();
    let startDate = new Date();
    switch (period) {
      case 'today':
        startDate.setHours(0, 0, 0, 0);
        break;
      case 'week':
        startDate.setDate(startDate.getDate() - 7);
        break;
      case 'month':
      default:
        startDate.setMonth(startDate.getMonth() - 1);
        break;
      case 'year':
        startDate.setFullYear(startDate.getFullYear() - 1);
        break;
    }

    let baseQuery = db('prescriptions')
      .where('organization_id', req.organizationId)
      .where('created_at', '>=', startDate.toISOString());

    if (branchFilter) {
      baseQuery = baseQuery.where('branch_id', branchFilter);
    }

    // Total prescriptions
    const totalResult = await baseQuery.clone().count('* as count').first();
    const totalPrescriptions = parseInt(totalResult.count) || 0;

    // Prescriptions with customers vs walk-ins
    const withCustomer = await baseQuery.clone()
      .whereNotNull('customer_id')
      .count('* as count')
      .first();

    const walkIns = totalPrescriptions - (parseInt(withCustomer.count) || 0);

    // Get prescription items count
    const itemsQuery = db('prescription_items as pi')
      .join('prescriptions as pr', 'pi.prescription_id', 'pr.id')
      .where('pr.organization_id', req.organizationId)
      .where('pr.created_at', '>=', startDate.toISOString());

    if (branchFilter) {
      itemsQuery.where('pr.branch_id', branchFilter);
    }

    const itemsResult = await itemsQuery
      .select(
        db.raw('COUNT(*) as total_items'),
        db.raw('SUM(pi.quantity) as total_quantity')
      )
      .first();

    // Top prescribed products
    const topProducts = await db('prescription_items as pi')
      .join('prescriptions as pr', 'pi.prescription_id', 'pr.id')
      .join('products as p', 'pi.product_id', 'p.id')
      .where('pr.organization_id', req.organizationId)
      .where('pr.created_at', '>=', startDate.toISOString())
      .modify(qb => {
        if (branchFilter) qb.where('pr.branch_id', branchFilter);
      })
      .select('p.id', 'p.name', 'p.generic_name')
      .sum('pi.quantity as total_quantity')
      .count('* as prescription_count')
      .groupBy('p.id', 'p.name', 'p.generic_name')
      .orderBy('total_quantity', 'desc')
      .limit(5);

    res.json(successResponse({
      totalPrescriptions,
      withCustomer: parseInt(withCustomer.count) || 0,
      walkIns,
      totalItems: parseInt(itemsResult?.total_items) || 0,
      totalQuantity: parseInt(itemsResult?.total_quantity) || 0,
      avgItemsPerPrescription: totalPrescriptions > 0
        ? ((parseInt(itemsResult?.total_items) || 0) / totalPrescriptions).toFixed(1)
        : '0.0',
      topProducts: topProducts.map(p => ({
        id: p.id,
        name: p.name,
        genericName: p.generic_name,
        totalQuantity: parseInt(p.total_quantity) || 0,
        prescriptionCount: parseInt(p.prescription_count) || 0
      })),
      period
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/prescriptions/:id
router.get('/:id', requirePermission('prescriptions.view'), async (req, res, next) => {
  try {
    const prescription = await db('prescriptions as pr')
      .leftJoin('customers as c', 'pr.customer_id', 'c.id')
      .where('pr.id', req.params.id)
      .where('pr.organization_id', req.organizationId)
      .select('pr.*', 'c.full_name as customer_name', 'c.phone as customer_phone')
      .first();

    if (!prescription) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Prescription not found'));
    }

    // Get items
    const items = await db('prescription_items as pi')
      .join('products as p', 'pi.product_id', 'p.id')
      .where('pi.prescription_id', prescription.id)
      .select('pi.*', 'p.name as product_name', 'p.generic_name', 'p.strength', 'p.dosage_form');

    res.json(successResponse({ ...prescription, items }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/prescriptions
router.post('/', requirePermission('prescriptions.create'), async (req, res, next) => {
  try {
    const { branch_id, customer_id, prescriber_name, prescriber_license, diagnosis, notes, items } = req.body;

    if (!items || items.length === 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'At least one item is required'));
    }

    // The user's own branch; another one only for an admin (services/branchWrites.js)
    const targetBranch = await writeBranch(db, req, branch_id);

    // The prescription, its items and the audit entry are saved together,
    // with a number from the counter
    const prescription = await db.transaction(async (trx) => {
      const prescriptionNumber = await nextDocumentNumber(trx, 'prescription', req.organizationId);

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
        created_at: now()
      };

      await trx('prescriptions').insert(prescription);

      // Insert items
      for (const item of items) {
        await trx('prescription_items').insert({
          id: generateId(),
          prescription_id: prescription.id,
          product_id: item.product_id,
          quantity: item.quantity,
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

    const updates = {};
    if (customer_id !== undefined) updates.customer_id = customer_id;
    if (prescriber_name !== undefined) updates.prescriber_name = prescriber_name;
    if (prescriber_license !== undefined) updates.prescriber_license = prescriber_license;
    if (diagnosis !== undefined) updates.diagnosis = diagnosis;
    if (notes !== undefined) updates.notes = notes;

    if (Object.keys(updates).length > 0) {
      await db('prescriptions').where('id', id).update(updates);
    }

    if (items) {
      // Delete old items and insert new ones
      await db('prescription_items').where('prescription_id', id).delete();
      for (const item of items) {
        await db('prescription_items').insert({
          id: generateId(),
          prescription_id: id,
          product_id: item.product_id,
          quantity: item.quantity,
          dosage: item.dosage || null,
          frequency: item.frequency || null,
          duration: item.duration || null,
          notes: item.notes || null
        });
      }
    }

    const prescription = await db('prescriptions').where('id', id).first();
    res.json(successResponse(prescription));
  } catch (error) {
    next(error);
  }
});

export default router;
