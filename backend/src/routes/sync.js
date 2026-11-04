import express from 'express';
import db from '../config/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { successResponse, errorResponse, generateId, now } from '../utils/helpers.js';
import syncManager from '../utils/syncManager.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('sync');

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);
// Sync is raw table access (used only by the one-off IndexedDB migration);
// letting other roles use it would bypass every permission check
router.use(requireRole('admin'));

// Tables that must only change through their own routes (validation, audit log)
const PROTECTED_TABLES = new Set([
  'users', 'sessions', 'user_permissions', 'licenses', 'system_settings',
  'audit_logs', 'organizations', 'branches', 'knex_migrations', 'knex_migrations_lock'
]);

// GET /api/v1/sync/changes - Get changes since timestamp (for polling)
router.get('/changes', async (req, res, next) => {
  try {
    const { since } = req.query;

    if (!since) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'since parameter is required'));
    }

    const sinceDate = new Date(parseInt(since)).toISOString();
    const tables = [
      'products', 'product_categories', 'inventory', 'customers', 'suppliers',
      'sales', 'purchase_orders', 'goods_receipts'
    ];

    const changes = {};

    for (const table of tables) {
      try {
        let query = db(table).where('updated_at', '>', sinceDate);

        // Add organization filter for org-scoped tables
        if (['products', 'product_categories', 'customers', 'suppliers', 'purchase_orders', 'goods_receipts'].includes(table)) {
          query = query.where('organization_id', req.organizationId);
        }

        // Add branch filter for branch-scoped tables
        if (['inventory', 'sales'].includes(table) && req.branchId) {
          query = query.where('branch_id', req.branchId);
        }

        changes[table] = await query.select('*');
      } catch (e) {
        // Table might not have updated_at column
        changes[table] = [];
      }
    }

    res.json(successResponse({
      changes,
      server_time: Date.now()
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/sync/changes-v2 - Get changes since sync version (Professional tier)
router.get('/changes-v2', async (req, res, next) => {
  try {
    const { since_version, tables: requestedTables, client_id } = req.query;
    const sinceVersion = parseInt(since_version) || 0;

    // Get changes using sync manager (only for tables the sync layer knows)
    const tablesToSync = requestedTables
      ? requestedTables.split(',').filter((table) => syncManager.SYNC_TABLES.includes(table))
      : syncManager.SYNC_TABLES;

    const result = await syncManager.getChangesSince(
      req.organizationId,
      sinceVersion,
      { tables: tablesToSync, limit: 1000 }
    );

    // Update client sync status if client_id provided
    if (client_id) {
      await syncManager.updateSyncStatus(
        req.organizationId,
        client_id,
        result.currentVersion
      );
    }

    res.json(successResponse({
      changes: result.changes,
      total_changes: result.totalChanges,
      current_version: result.currentVersion,
      has_more: result.hasMore,
      server_time: Date.now(),
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/sync/status - Get sync status for client
router.get('/status', async (req, res, next) => {
  try {
    const { client_id } = req.query;

    if (!client_id) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'client_id is required'));
    }

    const status = await syncManager.getSyncStatus(req.organizationId, client_id);

    res.json(successResponse({
      ...status,
      server_time: Date.now(),
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/sync/version - Get current sync version
router.get('/version', async (req, res, next) => {
  try {
    res.json(successResponse({
      current_version: syncManager.getCurrentSyncVersion(),
      server_time: Date.now(),
    }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/sync/ack - Acknowledge sync (update client status)
router.post('/ack', async (req, res, next) => {
  try {
    const { client_id, sync_version } = req.body;

    if (!client_id || sync_version === undefined) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'client_id and sync_version are required'));
    }

    await syncManager.updateSyncStatus(
      req.organizationId,
      client_id,
      sync_version
    );

    res.json(successResponse({
      acknowledged: true,
      sync_version,
    }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/sync/import/:table - Import data from frontend migration
router.post('/import/:table', requireRole('admin'), async (req, res, next) => {
  try {
    const { table } = req.params;
    const { records } = req.body;

    if (!records || !Array.isArray(records) || records.length === 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Records array is required'));
    }

    const allowedTables = [
      'organizations', 'branches', 'users', 'product_categories', 'products',
      'product_barcodes', 'suppliers', 'customers', 'inventory', 'stock_movements',
      'purchase_orders', 'purchase_order_items', 'goods_receipts', 'goods_receipt_items',
      'supplier_invoices', 'supplier_invoice_items', 'supplier_accounts', 'supplier_payments',
      'prescriptions', 'prescription_items', 'sales', 'sale_items', 'sale_payments',
      'returns', 'return_items', 'cash_sessions', 'held_carts', 'notifications',
      'audit_logs', 'system_settings', 'licenses'
    ];

    if (!allowedTables.includes(table)) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Invalid table name'));
    }

    // Insert records in batches
    const batchSize = 100;
    let imported = 0;
    let skipped = 0;
    const errors = [];

    for (let i = 0; i < records.length; i += batchSize) {
      const batch = records.slice(i, i + batchSize);
      try {
        await db(table).insert(batch).onConflict('id').merge();
        imported += batch.length;
      } catch (e) {
        log.error({ table, err: e }, 'Error importing to table');
        // Try individual inserts for failed batch
        for (const record of batch) {
          try {
            await db(table).insert(record).onConflict('id').merge();
            imported++;
          } catch (individualError) {
            skipped++;
            errors.push({ id: record.id, error: individualError.message });
          }
        }
      }
    }

    res.json(successResponse({
      table,
      imported,
      skipped,
      total: records.length,
      errors: errors.length > 0 ? errors.slice(0, 10) : undefined // Return first 10 errors
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/sync/migration-status - Check migration status
router.get('/migration-status', async (req, res, next) => {
  try {
    const counts = {};
    const tables = [
      'organizations', 'branches', 'users', 'products', 'product_categories',
      'customers', 'suppliers', 'inventory', 'sales', 'purchase_orders'
    ];

    for (const table of tables) {
      try {
        const result = await db(table).count('id as count').first();
        counts[table] = parseInt(result.count) || 0;
      } catch (e) {
        counts[table] = 0;
      }
    }

    res.json(successResponse({
      counts,
      timestamp: new Date().toISOString()
    }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/sync/verify-migration - Verify migration data integrity
router.post('/verify-migration', requireRole('admin'), async (req, res, next) => {
  try {
    const { expected_counts } = req.body;
    const results = {};
    let allMatch = true;

    for (const [table, expectedCount] of Object.entries(expected_counts)) {
      try {
        const result = await db(table).count('id as count').first();
        const actualCount = parseInt(result.count) || 0;
        const matches = actualCount >= expectedCount;

        results[table] = {
          expected: expectedCount,
          actual: actualCount,
          matches
        };

        if (!matches) allMatch = false;
      } catch (e) {
        results[table] = {
          expected: expectedCount,
          actual: 0,
          matches: false,
          error: e.message
        };
        allMatch = false;
      }
    }

    res.json(successResponse({
      verified: allMatch,
      results
    }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/sync/push - Push offline changes (Enterprise tier)
router.post('/push', async (req, res, next) => {
  try {
    const { entity_type, entity_id, operation, data, client_timestamp } = req.body;

    if (typeof entity_type !== 'string' || !/^[a-z_]+$/.test(entity_type) || PROTECTED_TABLES.has(entity_type)) {
      return res.status(403).json(errorResponse('FORBIDDEN', `Cannot sync ${entity_type}`));
    }

    // Check for conflicts
    const existing = await db(entity_type).where('id', entity_id).first();

    if (existing && existing.updated_at && new Date(existing.updated_at) > new Date(client_timestamp)) {
      return res.json({
        success: false,
        conflict: true,
        server_version: existing,
        message: 'Server has newer version'
      });
    }

    // Apply change
    if (operation === 'create') {
      await db(entity_type).insert(data).onConflict('id').ignore();
    } else if (operation === 'update') {
      await db(entity_type).where('id', entity_id).update(data);
    } else if (operation === 'delete') {
      await db(entity_type).where('id', entity_id).update({ is_active: 0 });
    }

    res.json(successResponse({ message: 'Change applied successfully' }));
  } catch (error) {
    next(error);
  }
});

export default router;
