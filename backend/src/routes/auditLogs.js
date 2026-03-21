import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import { successResponse, parsePagination, paginatedResponse } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/audit-logs/summary - Get audit summary statistics
router.get('/summary', requirePermission('audit.view_logs'), async (req, res, next) => {
  try {
    const { period = 'today', branch_id } = req.query;

    // Calculate date range based on period
    const now = new Date();
    let startDate = new Date();

    switch (period) {
      case 'today':
        startDate.setHours(0, 0, 0, 0);
        break;
      case 'yesterday':
        startDate.setDate(startDate.getDate() - 1);
        startDate.setHours(0, 0, 0, 0);
        break;
      case 'week':
        startDate.setDate(startDate.getDate() - 7);
        break;
      case 'month':
        startDate.setMonth(startDate.getMonth() - 1);
        break;
      default:
        startDate.setHours(0, 0, 0, 0);
    }

    // Use table-qualified column names to avoid ambiguity when joining
    let baseQuery = db('audit_logs')
      .where('audit_logs.organization_id', req.organizationId)
      .where('audit_logs.created_at', '>=', startDate.toISOString());

    if (branch_id) {
      baseQuery = baseQuery.where('audit_logs.branch_id', branch_id);
    }

    // Total events
    const totalResult = await baseQuery.clone().count('* as count').first();
    const totalEvents = parseInt(totalResult.count) || 0;

    // Entity counts
    const entityResults = await baseQuery.clone()
      .select('audit_logs.entity_type')
      .count('* as count')
      .groupBy('audit_logs.entity_type');

    const entityCounts = {};
    entityResults.forEach(row => {
      entityCounts[row.entity_type] = parseInt(row.count) || 0;
    });

    // Action counts
    const actionResults = await baseQuery.clone()
      .select('audit_logs.action')
      .count('* as count')
      .groupBy('audit_logs.action');

    const actionCounts = {};
    actionResults.forEach(row => {
      actionCounts[row.action] = parseInt(row.count) || 0;
    });

    // User counts (top users by activity)
    const userResults = await baseQuery.clone()
      .leftJoin('users as u', 'audit_logs.user_id', 'u.id')
      .select('audit_logs.user_id', 'u.full_name', 'u.username')
      .count('* as count')
      .groupBy('audit_logs.user_id', 'u.full_name', 'u.username')
      .orderBy('count', 'desc')
      .limit(10);

    const userCounts = {};
    userResults.forEach(row => {
      const userName = row.full_name || row.username || 'Unknown';
      userCounts[userName] = parseInt(row.count) || 0;
    });

    res.json(successResponse({
      totalEvents,
      entityCounts,
      actionCounts,
      userCounts,
      period
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/audit-logs
router.get('/', requirePermission('audit.view_logs'), async (req, res, next) => {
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
