import express from 'express';
import db from '../config/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { generateId, now, successResponse, errorResponse, parsePagination, paginatedResponse, generateReferenceNumber } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/prescriptions
router.get('/', async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const { branch_id, customer_id, search } = req.query;

    let query = db('prescriptions as pr')
      .leftJoin('customers as c', 'pr.customer_id', 'c.id')
      .where('pr.organization_id', req.organizationId)
      .select('pr.*', 'c.full_name as customer_name', 'c.phone as customer_phone');

    if (branch_id) query = query.where('pr.branch_id', branch_id);
    if (customer_id) query = query.where('pr.customer_id', customer_id);
    if (search) {
      query = query.where(function() {
        this.where('pr.prescription_number', 'like', `%${search}%`)
          .orWhere('pr.prescriber_name', 'like', `%${search}%`)
          .orWhere('c.full_name', 'like', `%${search}%`);
      });
    }

    const total = await query.clone().count('* as count').first();
    const prescriptions = await query.orderBy('pr.created_at', 'desc').limit(limit).offset(offset);

    res.json(paginatedResponse(prescriptions, total.count, page, limit));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/prescriptions/:id
router.get('/:id', async (req, res, next) => {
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
router.post('/', requireRole('admin', 'pharmacist'), async (req, res, next) => {
  try {
    const { branch_id, customer_id, prescriber_name, prescriber_license, diagnosis, notes, items } = req.body;

    if (!items || items.length === 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'At least one item is required'));
    }

    const prescriptionNumber = await generateReferenceNumber(db, 'prescriptions', 'prescription_number', 'RX', req.organizationId);

    const prescription = {
      id: generateId(),
      organization_id: req.organizationId,
      branch_id: branch_id || req.branchId,
      prescription_number: prescriptionNumber,
      customer_id: customer_id || null,
      prescriber_name: prescriber_name || null,
      prescriber_license: prescriber_license || null,
      diagnosis: diagnosis || null,
      notes: notes || null,
      created_at: now()
    };

    await db('prescriptions').insert(prescription);

    // Insert items
    for (const item of items) {
      await db('prescription_items').insert({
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

    res.status(201).json(successResponse(prescription));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/prescriptions/:id
router.put('/:id', requireRole('admin', 'pharmacist'), async (req, res, next) => {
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
