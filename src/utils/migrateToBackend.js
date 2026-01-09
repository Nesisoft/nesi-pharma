/**
 * Data Migration Utility - Phase 3
 *
 * Migrates existing IndexedDB data to the backend database.
 * Run once per installation after upgrading to the backend-first architecture.
 */

import db from '../services/database/db';
import { api, isBackendAvailable } from '../api/client';

// Migration order - respects foreign key dependencies
const MIGRATION_ORDER = [
  'organizations',
  'branches',
  'users',
  'product_categories',
  'products',
  'product_barcodes',
  'suppliers',
  'customers',
  'inventory',
  'stock_movements',
  'purchase_orders',
  'purchase_order_items',
  'goods_receipts',
  'goods_receipt_items',
  'supplier_invoices',
  'supplier_invoice_items',
  'supplier_accounts',
  'supplier_payments',
  'prescriptions',
  'prescription_items',
  'sales',
  'sale_items',
  'sale_payments',
  'returns',
  'return_items',
  'cash_sessions',
  'held_carts',
  'notifications',
  'audit_logs',
  'system_settings',
  'licenses',
];

// Storage key for migration status
const MIGRATION_KEY = 'nesi_migration_status';
const MIGRATION_VERSION = '1.0';

/**
 * Check if migration has been completed
 */
export const isMigrationComplete = () => {
  try {
    const status = localStorage.getItem(MIGRATION_KEY);
    if (!status) return false;

    const parsed = JSON.parse(status);
    return parsed.completed === true && parsed.version === MIGRATION_VERSION;
  } catch {
    return false;
  }
};

/**
 * Check if migration is needed (has local data but not migrated)
 */
export const isMigrationNeeded = async () => {
  if (isMigrationComplete()) {
    return false;
  }

  // Check if there's any local data to migrate
  try {
    const orgCount = await db.organizations?.count() || 0;
    const productCount = await db.products?.count() || 0;
    const customerCount = await db.customers?.count() || 0;

    // Migration needed if we have significant local data
    return orgCount > 0 || productCount > 0 || customerCount > 0;
  } catch {
    return false;
  }
};

/**
 * Get counts of all tables in IndexedDB
 */
export const getLocalDataCounts = async () => {
  const counts = {};

  for (const table of MIGRATION_ORDER) {
    try {
      if (db[table]) {
        counts[table] = await db[table].count();
      } else {
        counts[table] = 0;
      }
    } catch {
      counts[table] = 0;
    }
  }

  return counts;
};

/**
 * Get total record count across all tables
 */
export const getTotalLocalRecords = async () => {
  const counts = await getLocalDataCounts();
  return Object.values(counts).reduce((sum, count) => sum + count, 0);
};

/**
 * Progress callback type
 * @callback ProgressCallback
 * @param {Object} progress
 * @param {string} progress.table - Current table being migrated
 * @param {number} progress.tableIndex - Current table index (0-based)
 * @param {number} progress.totalTables - Total number of tables
 * @param {number} progress.recordsProcessed - Records processed for current table
 * @param {number} progress.totalRecords - Total records in current table
 * @param {string} progress.status - Current status message
 */

/**
 * Migrate all data from IndexedDB to backend
 * @param {ProgressCallback} onProgress - Progress callback
 * @returns {Promise<Object>} Migration results
 */
export const migrateToBackend = async (onProgress = () => {}) => {
  // Check if backend is available
  const backendAvailable = await isBackendAvailable();
  if (!backendAvailable) {
    throw new Error('Backend server is not available. Please ensure the server is running.');
  }

  const results = {
    success: true,
    tables: {},
    totalImported: 0,
    totalSkipped: 0,
    errors: [],
    startTime: new Date().toISOString(),
    endTime: null,
  };

  try {
    for (let tableIndex = 0; tableIndex < MIGRATION_ORDER.length; tableIndex++) {
      const table = MIGRATION_ORDER[tableIndex];

      onProgress({
        table,
        tableIndex,
        totalTables: MIGRATION_ORDER.length,
        recordsProcessed: 0,
        totalRecords: 0,
        status: `Preparing ${table}...`,
      });

      // Get records from IndexedDB
      let records = [];
      try {
        if (db[table]) {
          records = await db[table].toArray();
        }
      } catch (e) {
        console.warn(`Could not read table ${table}:`, e.message);
        results.tables[table] = { imported: 0, skipped: 0, total: 0, error: e.message };
        continue;
      }

      if (records.length === 0) {
        results.tables[table] = { imported: 0, skipped: 0, total: 0 };
        continue;
      }

      onProgress({
        table,
        tableIndex,
        totalTables: MIGRATION_ORDER.length,
        recordsProcessed: 0,
        totalRecords: records.length,
        status: `Migrating ${records.length} records from ${table}...`,
      });

      // Upload in batches
      const batchSize = 100;
      let tableImported = 0;
      let tableSkipped = 0;
      const tableErrors = [];

      for (let i = 0; i < records.length; i += batchSize) {
        const batch = records.slice(i, i + batchSize);

        try {
          const response = await api.post(`/sync/import/${table}`, { records: batch });

          if (response.success) {
            tableImported += response.data.imported || batch.length;
            tableSkipped += response.data.skipped || 0;

            if (response.data.errors) {
              tableErrors.push(...response.data.errors);
            }
          }
        } catch (e) {
          console.error(`Error importing batch to ${table}:`, e.message);
          tableSkipped += batch.length;
          tableErrors.push({ batch: i, error: e.message });
        }

        onProgress({
          table,
          tableIndex,
          totalTables: MIGRATION_ORDER.length,
          recordsProcessed: Math.min(i + batchSize, records.length),
          totalRecords: records.length,
          status: `Migrated ${Math.min(i + batchSize, records.length)}/${records.length} records from ${table}`,
        });
      }

      results.tables[table] = {
        imported: tableImported,
        skipped: tableSkipped,
        total: records.length,
        errors: tableErrors.length > 0 ? tableErrors : undefined,
      };

      results.totalImported += tableImported;
      results.totalSkipped += tableSkipped;

      if (tableErrors.length > 0) {
        results.errors.push({ table, errors: tableErrors });
      }
    }

    results.endTime = new Date().toISOString();

    // Mark migration as complete
    if (results.totalSkipped === 0 || results.totalImported > 0) {
      markMigrationComplete(results);
    }

    return results;
  } catch (error) {
    results.success = false;
    results.errors.push({ general: error.message });
    results.endTime = new Date().toISOString();
    throw error;
  }
};

/**
 * Mark migration as complete
 */
const markMigrationComplete = (results) => {
  localStorage.setItem(MIGRATION_KEY, JSON.stringify({
    completed: true,
    version: MIGRATION_VERSION,
    completedAt: new Date().toISOString(),
    summary: {
      totalImported: results.totalImported,
      totalSkipped: results.totalSkipped,
    },
  }));
};

/**
 * Verify migration by comparing counts
 */
export const verifyMigration = async () => {
  const localCounts = await getLocalDataCounts();

  try {
    const response = await api.post('/sync/verify-migration', {
      expected_counts: localCounts,
    });

    return response.data;
  } catch (error) {
    console.error('Error verifying migration:', error);
    return {
      verified: false,
      error: error.message,
    };
  }
};

/**
 * Get migration status from server
 */
export const getMigrationStatus = async () => {
  try {
    const response = await api.get('/sync/migration-status');
    return response.data;
  } catch (error) {
    console.error('Error getting migration status:', error);
    return null;
  }
};

/**
 * Reset migration status (for testing/retry)
 */
export const resetMigrationStatus = () => {
  localStorage.removeItem(MIGRATION_KEY);
};

/**
 * Get saved migration results
 */
export const getSavedMigrationStatus = () => {
  try {
    const status = localStorage.getItem(MIGRATION_KEY);
    return status ? JSON.parse(status) : null;
  } catch {
    return null;
  }
};

export default {
  isMigrationComplete,
  isMigrationNeeded,
  getLocalDataCounts,
  getTotalLocalRecords,
  migrateToBackend,
  verifyMigration,
  getMigrationStatus,
  resetMigrationStatus,
  getSavedMigrationStatus,
  MIGRATION_ORDER,
};
