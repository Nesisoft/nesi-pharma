/**
 * Sync Manager - Phase 5: Multi-User Sync
 *
 * Handles sync version tracking and change detection
 * for Professional tier multi-user scenarios.
 */

import db from '../config/database.js';
import { generateId, now } from './helpers.js';
import { createLogger } from './logger.js';

const log = createLogger('syncManager');

// Global sync version counter (in-memory, persisted to DB)
let globalSyncVersion = 0;
let initialized = false;

// Tables that support sync tracking
const SYNC_TABLES = [
  'products',
  'product_categories',
  'inventory',
  'customers',
  'suppliers',
  'sales',
  'sale_items',
  'purchase_orders',
  'purchase_order_items',
  'goods_receipts',
  'goods_receipt_items',
  'supplier_invoices',
  'supplier_payments',
  'returns',
  'return_items',
  'prescriptions',
  'cash_sessions',
  'held_carts',
  'users',
  'branches',
];

/**
 * Initialize sync manager
 */
export async function initSyncManager() {
  if (initialized) return;

  try {
    // Get the highest sync_version across all tables
    let maxVersion = 0;

    for (const table of SYNC_TABLES) {
      try {
        const result = await db(table)
          .max('sync_version as max')
          .first();

        if (result && result.max > maxVersion) {
          maxVersion = result.max;
        }
      } catch (e) {
        // Table might not have sync_version column yet
      }
    }

    globalSyncVersion = maxVersion;
    initialized = true;

    log.info({ version: globalSyncVersion }, 'Sync manager initialized');
  } catch (error) {
    log.error({ err: error }, 'Failed to initialize sync manager');
  }
}

/**
 * Get next sync version
 */
export function getNextSyncVersion() {
  globalSyncVersion++;
  return globalSyncVersion;
}

/**
 * Get current sync version
 */
export function getCurrentSyncVersion() {
  return globalSyncVersion;
}

/**
 * Record a sync operation
 */
export async function recordSyncOperation(options) {
  const {
    organizationId,
    tableName,
    recordId,
    operation, // 'insert', 'update', 'delete'
    changedFields = [],
    changedBy = null,
  } = options;

  const syncVersion = getNextSyncVersion();

  try {
    // Log the sync operation
    await db('sync_log').insert({
      id: generateId(),
      organization_id: organizationId,
      table_name: tableName,
      record_id: recordId,
      operation,
      sync_version: syncVersion,
      changed_fields: JSON.stringify(changedFields),
      changed_by: changedBy,
      created_at: now(),
    });
  } catch (e) {
    // Sync log table might not exist yet
    log.warn({ err: e }, 'Could not log sync operation');
  }

  return syncVersion;
}

/**
 * Update record with sync version
 */
export async function updateWithSyncVersion(tableName, recordId, data, options = {}) {
  const { organizationId, userId, operation = 'update' } = options;

  const syncVersion = getNextSyncVersion();

  // Add sync_version to data
  const dataWithSync = {
    ...data,
    sync_version: syncVersion,
    updated_at: now(),
  };

  // Update the record
  await db(tableName).where('id', recordId).update(dataWithSync);

  // Record the operation
  if (organizationId) {
    await recordSyncOperation({
      organizationId,
      tableName,
      recordId,
      operation,
      changedFields: Object.keys(data),
      changedBy: userId,
    });
  }

  return syncVersion;
}

/**
 * Insert record with sync version
 */
export async function insertWithSyncVersion(tableName, data, options = {}) {
  const { organizationId, userId } = options;

  const syncVersion = getNextSyncVersion();

  // Add sync_version to data
  const dataWithSync = {
    ...data,
    sync_version: syncVersion,
  };

  // Insert the record
  await db(tableName).insert(dataWithSync);

  // Record the operation
  if (organizationId) {
    await recordSyncOperation({
      organizationId,
      tableName,
      recordId: data.id,
      operation: 'insert',
      changedFields: Object.keys(data),
      changedBy: userId,
    });
  }

  return syncVersion;
}

/**
 * Get changes since a specific version
 */
export async function getChangesSince(organizationId, sinceVersion, options = {}) {
  const { tables = SYNC_TABLES, limit = 1000 } = options;

  const changes = {};
  let totalChanges = 0;

  for (const table of tables) {
    if (!SYNC_TABLES.includes(table)) continue;

    try {
      let query = db(table)
        .where('sync_version', '>', sinceVersion)
        .orderBy('sync_version', 'asc')
        .limit(limit);

      // Add organization filter for org-scoped tables
      const orgScopedTables = [
        'products', 'product_categories', 'customers', 'suppliers',
        'purchase_orders', 'purchase_order_items', 'goods_receipts',
        'goods_receipt_items', 'supplier_invoices', 'supplier_payments',
        'prescriptions', 'users', 'branches',
      ];

      if (orgScopedTables.includes(table)) {
        query = query.where('organization_id', organizationId);
      }

      const records = await query.select('*');

      if (records.length > 0) {
        changes[table] = records;
        totalChanges += records.length;
      }
    } catch (e) {
      // Table might not have sync_version column
      log.warn({ table, err: e }, 'Could not get changes for table');
    }
  }

  return {
    changes,
    totalChanges,
    currentVersion: globalSyncVersion,
    hasMore: totalChanges >= limit,
  };
}

/**
 * Get sync log entries since a version
 */
export async function getSyncLog(organizationId, sinceVersion, options = {}) {
  const { limit = 100 } = options;

  try {
    const logs = await db('sync_log')
      .where('organization_id', organizationId)
      .where('sync_version', '>', sinceVersion)
      .orderBy('sync_version', 'asc')
      .limit(limit)
      .select('*');

    return logs;
  } catch (e) {
    return [];
  }
}

/**
 * Clean up old sync logs
 */
export async function cleanupSyncLogs(daysToKeep = 7) {
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - daysToKeep);

  try {
    const deleted = await db('sync_log')
      .where('created_at', '<', cutoffDate.toISOString())
      .delete();

    log.info({ deleted }, 'Cleaned up old sync log entries');
    return deleted;
  } catch (e) {
    log.warn({ err: e }, 'Could not clean up sync logs');
    return 0;
  }
}

/**
 * Get sync status for a client
 */
export async function getSyncStatus(organizationId, clientId) {
  try {
    const metadata = await db('sync_metadata')
      .where('organization_id', organizationId)
      .where('client_id', clientId)
      .first();

    return {
      lastSyncVersion: metadata?.last_sync_version || 0,
      lastSyncAt: metadata?.last_sync_at || null,
      currentVersion: globalSyncVersion,
      behindBy: globalSyncVersion - (metadata?.last_sync_version || 0),
    };
  } catch (e) {
    return {
      lastSyncVersion: 0,
      lastSyncAt: null,
      currentVersion: globalSyncVersion,
      behindBy: globalSyncVersion,
    };
  }
}

/**
 * Update sync status for a client
 */
export async function updateSyncStatus(organizationId, clientId, syncVersion) {
  try {
    const existing = await db('sync_metadata')
      .where('organization_id', organizationId)
      .where('client_id', clientId)
      .first();

    if (existing) {
      await db('sync_metadata')
        .where('id', existing.id)
        .update({
          last_sync_version: syncVersion,
          last_sync_at: now(),
          updated_at: now(),
        });
    } else {
      await db('sync_metadata').insert({
        id: generateId(),
        organization_id: organizationId,
        table_name: 'all',
        last_sync_version: syncVersion,
        last_sync_at: now(),
        client_id: clientId,
        created_at: now(),
        updated_at: now(),
      });
    }
  } catch (e) {
    log.warn({ err: e }, 'Could not update sync status');
  }
}

export default {
  initSyncManager,
  getNextSyncVersion,
  getCurrentSyncVersion,
  recordSyncOperation,
  updateWithSyncVersion,
  insertWithSyncVersion,
  getChangesSince,
  getSyncLog,
  cleanupSyncLogs,
  getSyncStatus,
  updateSyncStatus,
  SYNC_TABLES,
};
