import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { successResponse, parsePagination, paginatedResponse } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/audit-logs
router.get('/', async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const { entity_type, user_id, action, date_from, date_to } = req.query;

    let query = db('audit_logs as al')
      .leftJoin('users as u', 'al.user_id', 'u.id')
      .where('al.organization_id', req.organizationId)
      .select('al.*', 'u.full_name as user_name', 'u.username');

    if (entity_type) query = query.where('al.entity_type', entity_type);
    if (user_id) query = query.where('al.user_id', user_id);
    if (action) query = query.where('al.action', action);
    if (date_from) query = query.where('al.created_at', '>=', date_from);
    if (date_to) query = query.where('al.created_at', '<=', date_to);

    const total = await query.clone().count('* as count').first();
    const logs = await query.orderBy('al.created_at', 'desc').limit(limit).offset(offset);

    // Parse JSON fields
    const logsWithParsedJson = logs.map(log => ({
      ...log,
      old_values: log.old_values ? JSON.parse(log.old_values) : null,
      new_values: log.new_values ? JSON.parse(log.new_values) : null,
      metadata: log.metadata ? JSON.parse(log.metadata) : null
    }));

    res.json(paginatedResponse(logsWithParsedJson, total.count, page, limit));
  } catch (error) {
    next(error);
  }
});

export default router;
