import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requireFeature } from '../middleware/features.js';
import { requirePermission } from '../middleware/permissions.js';
import { successResponse, paginatedResponse, handleRouteError } from '../utils/helpers.js';
import { parseListQuery, applySort, parseDateWindow, whereInWindow, whereSearch, queryText, isExport, assertExportWindow } from '../utils/listQuery.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);
// Plan features on the server (middleware/features.js)
router.use(requireFeature('auditLog'));

// The Audit Trail covers the whole organization (every branch): the list and
// its summary read the same rows.

// GET /api/v1/audit-logs/summary - Get audit summary statistics
// ?period=today (default), yesterday, week, month, quarter, year or all, or
// ?date_from=&date_to= (local days)
router.get('/summary', requirePermission('audit.view_logs'), async (req, res, next) => {
  try {
    const window = parseDateWindow(req.query, { defaultPeriod: 'today' });

    // Use table-qualified column names to avoid ambiguity when joining
    const baseQuery = db('audit_logs').where('audit_logs.organization_id', req.organizationId);
    whereInWindow(baseQuery, 'audit_logs.created_at', window);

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
      period: window ? window.period : 'all'
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// Newest first; rowid keeps ties stable and lets the
// (organization_id, created_at) index give the order
const AUDIT_SORTS = {
  created_at: { columns: ['al.created_at', 'al.rowid'], order: 'desc' },
};

// GET /api/v1/audit-logs - ?search= (description, entity, action, user name),
// ?entity_type=, ?user_id=, ?action=, ?period= or ?date_from=&date_to=
// (local days)
router.get('/', requirePermission('audit.view_logs'), async (req, res, next) => {
  try {
    const list = parseListQuery(req.query, { sorts: AUDIT_SORTS, defaultSort: 'created_at' });

    const query = db('audit_logs as al').where('al.organization_id', req.organizationId);
    for (const filter of ['entity_type', 'user_id', 'action']) {
      const value = queryText(req.query[filter]);
      if (value) query.where(`al.${filter}`, value);
    }
    const window = parseDateWindow(req.query);
    if (isExport(req.query)) assertExportWindow(window, 'audit entries');
    whereInWindow(query, 'al.created_at', window);
    if (list.search) {
      query.where(function matches() {
        whereSearch(this, ['al.description', 'al.entity_type', 'al.action'], list.search).orWhereIn(
          'al.user_id',
          whereSearch(
            db('users as su').select('su.id').where('su.organization_id', req.organizationId),
            ['su.full_name', 'su.username'],
            list.search
          )
        );
      });
    }

    const { count } = await query.clone().count('* as count').first();
    const logs = await applySort(query, AUDIT_SORTS, list)
      .leftJoin('users as u', 'al.user_id', 'u.id')
      .select('al.*', 'u.full_name as user_name', 'u.username')
      .limit(list.limit)
      .offset(list.offset);

    // Parse JSON fields
    const logsWithParsedJson = logs.map(log => ({
      ...log,
      old_values: log.old_values ? JSON.parse(log.old_values) : null,
      new_values: log.new_values ? JSON.parse(log.new_values) : null,
      metadata: log.metadata ? JSON.parse(log.metadata) : null
    }));

    res.json(paginatedResponse(logsWithParsedJson, Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
