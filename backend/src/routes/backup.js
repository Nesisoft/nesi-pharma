import express from 'express';
import db from '../config/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import { successResponse, errorResponse, generateId, now } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('backup');

const router = express.Router();

// Apply authentication and tenant isolation to all routes
router.use(authenticate);
router.use(tenantIsolation);

// Tables to include in backup (in order for proper foreign key handling)
const BACKUP_TABLES = [
  'organizations',
  'branches',
  'users',
  'product_categories',
  'products',
  'inventory',
  'customers',
  'suppliers',
  'purchase_orders',
  'purchase_order_items',
  'goods_receipts',
  'goods_receipt_items',
  'supplier_invoices',
  'supplier_invoice_items',
  'supplier_payments',
  'sales',
  'sale_items',
  'returns',
  'return_items',
  'prescriptions',
  'cash_sessions',
  'held_carts',
  'system_settings',
  'audit_logs',
  'backup_history',
  'backup_schedules'
];

// GET /api/v1/backup/export - Export all data for backup
router.get('/export', requireRole('admin'), async (req, res, next) => {
  try {
    const organizationId = req.organizationId;

    const backupData = {
      version: '1.0',
      created_at: now(),
      organization_id: organizationId,
      tables: {}
    };

    // Export data from each table
    for (const tableName of BACKUP_TABLES) {
      try {
        // Check if table exists
        const exists = await db.schema.hasTable(tableName);
        if (!exists) continue;

        // Get table data filtered by organization
        let query = db(tableName);

        // Most tables have organization_id
        const hasOrgColumn = await db.schema.hasColumn(tableName, 'organization_id');
        if (hasOrgColumn) {
          query = query.where('organization_id', organizationId);
        }

        const data = await query.select('*');
        backupData.tables[tableName] = data;
      } catch (tableError) {
        log.error({ table: tableName, err: tableError }, 'Error exporting table');
        // Continue with other tables
      }
    }

    res.json(successResponse(backupData));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/backup/restore - Restore data from backup
router.post('/restore', requireRole('admin'), async (req, res, next) => {
  try {
    const organizationId = req.organizationId;
    const { data } = req.body;

    if (!data || !data.tables) {
      return res.status(400).json(errorResponse('INVALID_DATA', 'Invalid backup data format'));
    }

    // Verify backup is for the same organization or user is admin
    if (data.organization_id && data.organization_id !== organizationId) {
      return res.status(403).json(errorResponse('FORBIDDEN', 'Cannot restore backup from different organization'));
    }

    const restoredTables = [];
    const errors = [];

    // Restore tables in reverse order (to handle foreign keys)
    const restoreOrder = [...BACKUP_TABLES].reverse();

    await db.transaction(async (trx) => {
      for (const tableName of restoreOrder) {
        if (!data.tables[tableName]) continue;

        try {
          const exists = await trx.schema.hasTable(tableName);
          if (!exists) continue;

          // Delete existing data for this organization
          const hasOrgColumn = await trx.schema.hasColumn(tableName, 'organization_id');
          if (hasOrgColumn) {
            await trx(tableName).where('organization_id', organizationId).delete();
          }
        } catch (err) {
          errors.push({ table: tableName, error: err.message, phase: 'delete' });
        }
      }

      // Now insert in forward order
      for (const tableName of BACKUP_TABLES) {
        if (!data.tables[tableName] || data.tables[tableName].length === 0) continue;

        try {
          const exists = await trx.schema.hasTable(tableName);
          if (!exists) continue;

          // Insert records in batches
          const records = data.tables[tableName];
          const batchSize = 100;

          for (let i = 0; i < records.length; i += batchSize) {
            const batch = records.slice(i, i + batchSize);
            await trx(tableName).insert(batch);
          }

          restoredTables.push({ table: tableName, count: records.length });
        } catch (err) {
          errors.push({ table: tableName, error: err.message, phase: 'insert' });
        }
      }
    });

    res.json(successResponse({
      restored: restoredTables,
      errors: errors.length > 0 ? errors : undefined,
      tables_count: restoredTables.length
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/backup/stats - Get database statistics
router.get('/stats', requirePermission('settings.manage_features'), async (req, res, next) => {
  try {
    const organizationId = req.organizationId;

    const tableStats = {};
    let totalRecords = 0;
    let estimatedSize = 0;

    for (const tableName of BACKUP_TABLES) {
      try {
        const exists = await db.schema.hasTable(tableName);
        if (!exists) continue;

        let query = db(tableName);

        const hasOrgColumn = await db.schema.hasColumn(tableName, 'organization_id');
        if (hasOrgColumn) {
          query = query.where('organization_id', organizationId);
        }

        const [{ count }] = await query.count('* as count');
        const recordCount = parseInt(count) || 0;

        tableStats[tableName] = recordCount;
        totalRecords += recordCount;

        // Rough estimate: ~500 bytes per record
        estimatedSize += recordCount * 500;
      } catch (err) {
        log.error({ table: tableName, err }, 'Error getting stats for table');
      }
    }

    res.json(successResponse({
      totalRecords,
      estimatedSize,
      tableStats,
      lastUpdated: now()
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/backup/schedule - Get backup schedule settings
router.get('/schedule', requirePermission('settings.manage_features'), async (req, res, next) => {
  try {
    const organizationId = req.organizationId;

    let schedule = await db('backup_schedules')
      .where('organization_id', organizationId)
      .first();

    if (!schedule) {
      // Auto-create a default schedule for this organization
      const newSchedule = {
        id: generateId(),
        organization_id: organizationId,
        schedule_type: 'daily',
        enabled: false,
        backup_destination: 'local',
        preferred_time: '02:00',
        preferred_day: 0,
        last_run: null,
        next_run: null,
        created_at: now(),
        updated_at: now()
      };

      await db('backup_schedules').insert(newSchedule);
      schedule = newSchedule;
    }

    res.json(successResponse(schedule));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/backup/schedule - Update backup schedule settings
router.put('/schedule', requireRole('admin'), async (req, res, next) => {
  try {
    const organizationId = req.organizationId;
    const {
      schedule_type,
      enabled,
      backup_destination,
      preferred_time,
      preferred_day
    } = req.body;

    // Check if schedule exists
    const existing = await db('backup_schedules')
      .where('organization_id', organizationId)
      .first();

    // Calculate next run time
    const nextRun = calculateNextRun(schedule_type, preferred_time, preferred_day, enabled);

    if (existing) {
      // Update existing schedule
      await db('backup_schedules')
        .where('id', existing.id)
        .update({
          schedule_type: schedule_type || existing.schedule_type,
          enabled: enabled !== undefined ? enabled : existing.enabled,
          backup_destination: backup_destination || existing.backup_destination,
          preferred_time: preferred_time || existing.preferred_time,
          preferred_day: preferred_day !== undefined ? preferred_day : existing.preferred_day,
          next_run: nextRun,
          updated_at: now()
        });

      const updated = await db('backup_schedules').where('id', existing.id).first();
      return res.json(successResponse(updated));
    } else {
      // Create new schedule
      const newSchedule = {
        id: generateId(),
        organization_id: organizationId,
        schedule_type: schedule_type || 'daily',
        enabled: enabled || false,
        backup_destination: backup_destination || 'local',
        preferred_time: preferred_time || '02:00',
        preferred_day: preferred_day || 0,
        last_run: null,
        next_run: nextRun,
        created_at: now(),
        updated_at: now()
      };

      await db('backup_schedules').insert(newSchedule);
      return res.json(successResponse(newSchedule));
    }
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/backup/run-scheduled - Run a scheduled backup
router.post('/run-scheduled', requireRole('admin'), async (req, res, next) => {
  try {
    const organizationId = req.organizationId;

    // Get schedule settings
    const schedule = await db('backup_schedules')
      .where('organization_id', organizationId)
      .first();

    if (!schedule || !schedule.enabled) {
      return res.status(400).json(errorResponse('NOT_ENABLED', 'Scheduled backups are not enabled'));
    }

    // Perform the backup
    const backupData = {
      version: '1.0',
      created_at: now(),
      organization_id: organizationId,
      tables: {}
    };

    for (const tableName of BACKUP_TABLES) {
      try {
        const exists = await db.schema.hasTable(tableName);
        if (!exists) continue;

        let query = db(tableName);
        const hasOrgColumn = await db.schema.hasColumn(tableName, 'organization_id');
        if (hasOrgColumn) {
          query = query.where('organization_id', organizationId);
        }

        backupData.tables[tableName] = await query.select('*');
      } catch (err) {
        log.error({ table: tableName, err }, 'Error in scheduled backup for table');
      }
    }

    // Calculate next run
    const nextRun = calculateNextRun(
      schedule.schedule_type,
      schedule.preferred_time,
      schedule.preferred_day,
      true
    );

    // Update schedule with last_run and next_run
    await db('backup_schedules')
      .where('id', schedule.id)
      .update({
        last_run: now(),
        next_run: nextRun,
        updated_at: now()
      });

    // Record in history
    const historyEntry = {
      id: generateId(),
      organization_id: organizationId,
      backup_type: `auto_${schedule.backup_destination}`,
      status: 'success',
      filename: `scheduled-backup-${new Date().toISOString().split('T')[0]}.json`,
      record_count: Object.values(backupData.tables).reduce((sum, arr) => sum + arr.length, 0),
      created_at: now()
    };
    await db('backup_history').insert(historyEntry);

    res.json(successResponse({
      backup: backupData,
      history: historyEntry
    }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/backup/history - Record a backup in history
router.post('/history', requireRole('admin'), async (req, res, next) => {
  try {
    const organizationId = req.organizationId;
    const {
      type,
      status,
      filename,
      fileId,
      size,
      recordCount,
      errorMessage
    } = req.body;

    const historyEntry = {
      id: generateId(),
      organization_id: organizationId,
      backup_type: type,
      status: status,
      filename: filename || null,
      file_id: fileId || null,
      file_size: size || null,
      record_count: recordCount || null,
      error_message: errorMessage || null,
      created_at: now()
    };

    await db('backup_history').insert(historyEntry);

    res.json(successResponse(historyEntry));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/backup/history - Get backup history
router.get('/history', requirePermission('settings.manage_features'), async (req, res, next) => {
  try {
    const organizationId = req.organizationId;
    const { limit = 50, offset = 0, type, status } = req.query;

    let query = db('backup_history')
      .where('organization_id', organizationId)
      .orderBy('created_at', 'desc');

    if (type) {
      query = query.where('backup_type', type);
    }

    if (status) {
      query = query.where('status', status);
    }

    const history = await query
      .limit(parseInt(limit))
      .offset(parseInt(offset));

    res.json(successResponse(history));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/backup/history/cleanup - Delete old backup history records
router.post('/history/cleanup', requireRole('admin'), async (req, res, next) => {
  try {
    const organizationId = req.organizationId;
    const { keepLast = 100 } = req.body;

    // Get IDs to keep
    const toKeep = await db('backup_history')
      .where('organization_id', organizationId)
      .orderBy('created_at', 'desc')
      .limit(keepLast)
      .pluck('id');

    // Delete older records
    const deleted = await db('backup_history')
      .where('organization_id', organizationId)
      .whereNotIn('id', toKeep)
      .delete();

    res.json(successResponse({ deleted }));
  } catch (error) {
    next(error);
  }
});

// Helper function to calculate next run time
function calculateNextRun(scheduleType, preferredTime, preferredDay, enabled) {
  if (!enabled) return null;

  const [hours, minutes] = (preferredTime || '02:00').split(':').map(Number);
  const nextRun = new Date();
  nextRun.setHours(hours, minutes, 0, 0);

  // If time has passed today, move to next occurrence
  if (nextRun <= new Date()) {
    switch (scheduleType) {
      case 'hourly':
        nextRun.setHours(nextRun.getHours() + 1);
        break;
      case 'daily':
        nextRun.setDate(nextRun.getDate() + 1);
        break;
      case 'weekly':
        nextRun.setDate(nextRun.getDate() + 1);
        // Move to next preferred day of week
        while (nextRun.getDay() !== (preferredDay || 0)) {
          nextRun.setDate(nextRun.getDate() + 1);
        }
        break;
    }
  } else if (scheduleType === 'weekly') {
    // Ensure we're on the right day
    while (nextRun.getDay() !== (preferredDay || 0)) {
      nextRun.setDate(nextRun.getDate() + 1);
    }
  }

  return nextRun.toISOString();
}

export default router;
