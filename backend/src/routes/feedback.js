import express from 'express';
import db from '../config/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { generateId, now, successResponse, errorResponse, paginatedResponse, handleRouteError } from '../utils/helpers.js';
import { parseListQuery, applySort, parseStatusList, whereSearch } from '../utils/listQuery.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// POST /api/v1/feedback - Submit feedback
router.post('/', async (req, res, next) => {
  try {
    const { email, subject, message } = req.body;

    if (!email || !subject || !message) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Email, subject, and message are required'));
    }

    const feedback = {
      id: generateId(),
      organization_id: req.organizationId,
      branch_id: req.branchId || null,
      user_id: req.user?.id || null,
      email,
      subject,
      message,
      status: 'pending',
      created_at: now(),
      updated_at: now()
    };

    await db('feedback').insert(feedback);

    res.status(201).json(successResponse(feedback, 'Feedback submitted successfully'));
  } catch (error) {
    next(error);
  }
});

const FEEDBACK_STATUSES = ['pending', 'reviewed', 'resolved', 'archived'];
const FEEDBACK_SORTS = {
  created_at: { columns: ['f.created_at', 'f.id'], order: 'desc' },
};

// GET /api/v1/feedback - List all feedback (admin only), newest first.
// ?status= (one or a comma list), ?search= (subject, message, email)
router.get('/', requireRole('admin'), async (req, res, next) => {
  try {
    const list = parseListQuery(req.query, { sorts: FEEDBACK_SORTS, defaultSort: 'created_at' });

    const query = db('feedback as f').where('f.organization_id', req.organizationId);
    const statuses = parseStatusList(req.query.status, FEEDBACK_STATUSES);
    if (statuses) query.whereIn('f.status', statuses);
    whereSearch(query, ['f.subject', 'f.message', 'f.email'], list.search);

    const { count } = await query.clone().count('* as count').first();
    const feedbackList = await applySort(query, FEEDBACK_SORTS, list)
      .leftJoin('users as u', 'f.user_id', 'u.id')
      .select('f.*', 'u.full_name as user_name', 'u.username')
      .limit(list.limit)
      .offset(list.offset);

    res.json(paginatedResponse(feedbackList, Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/feedback/stats - Get feedback stats (admin only)
router.get('/stats', requireRole('admin'), async (req, res, next) => {
  try {
    const stats = await db('feedback')
      .where('organization_id', req.organizationId)
      .select(
        db.raw('COUNT(*) as total'),
        db.raw("COUNT(CASE WHEN status = 'pending' THEN 1 END) as pending"),
        db.raw("COUNT(CASE WHEN status = 'reviewed' THEN 1 END) as reviewed"),
        db.raw("COUNT(CASE WHEN status = 'resolved' THEN 1 END) as resolved"),
        db.raw("COUNT(CASE WHEN status = 'archived' THEN 1 END) as archived")
      )
      .first();

    res.json(successResponse({
      total: parseInt(stats.total) || 0,
      pending: parseInt(stats.pending) || 0,
      reviewed: parseInt(stats.reviewed) || 0,
      resolved: parseInt(stats.resolved) || 0,
      archived: parseInt(stats.archived) || 0
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/feedback/:id - Get single feedback (admin only)
router.get('/:id', requireRole('admin'), async (req, res, next) => {
  try {
    const feedback = await db('feedback as f')
      .leftJoin('users as u', 'f.user_id', 'u.id')
      .leftJoin('users as reviewer', 'f.reviewed_by', 'reviewer.id')
      .where('f.id', req.params.id)
      .where('f.organization_id', req.organizationId)
      .select('f.*', 'u.full_name as user_name', 'reviewer.full_name as reviewer_name')
      .first();

    if (!feedback) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Feedback not found'));
    }

    res.json(successResponse(feedback));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/feedback/:id - Update feedback status (admin only)
router.put('/:id', requireRole('admin'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { status, admin_notes } = req.body;

    const existing = await db('feedback')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Feedback not found'));
    }

    const updates = {
      updated_at: now()
    };

    if (status) {
      updates.status = status;
      if (status === 'reviewed' || status === 'resolved') {
        updates.reviewed_by = req.user.id;
        updates.reviewed_at = now();
      }
    }

    if (admin_notes !== undefined) {
      updates.admin_notes = admin_notes;
    }

    await db('feedback').where('id', id).update(updates);

    const updated = await db('feedback').where('id', id).first();
    res.json(successResponse(updated));
  } catch (error) {
    next(error);
  }
});

export default router;
