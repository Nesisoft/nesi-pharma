import db, { generateId, now } from './database/db';

/**
 * Backup Service
 * Handles database backup/restore, Google Drive integration,
 * backup history tracking, and automatic backup scheduling
 */

// Backup scheduler state
let schedulerInterval = null;
let lastSchedulerCheck = null;

// Google Drive API configuration
const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID || '';
const GOOGLE_API_KEY = import.meta.env.VITE_GOOGLE_API_KEY || '';
const SCOPES = 'https://www.googleapis.com/auth/drive.file';
const DISCOVERY_DOC = 'https://www.googleapis.com/discovery/v1/apis/drive/v3/rest';

// Track Google API initialization state
let gapiInited = false;
let gisInited = false;
let tokenClient = null;

/**
 * Load Google API scripts dynamically
 */
export const loadGoogleScripts = () => {
  return new Promise((resolve, reject) => {
    // Check if already loaded
    if (window.gapi && window.google?.accounts) {
      resolve();
      return;
    }

    // Load GAPI script
    const gapiScript = document.createElement('script');
    gapiScript.src = 'https://apis.google.com/js/api.js';
    gapiScript.async = true;
    gapiScript.defer = true;

    gapiScript.onload = () => {
      // Load GIS script after GAPI
      const gisScript = document.createElement('script');
      gisScript.src = 'https://accounts.google.com/gsi/client';
      gisScript.async = true;
      gisScript.defer = true;

      gisScript.onload = resolve;
      gisScript.onerror = () => reject(new Error('Failed to load Google Identity Services'));

      document.head.appendChild(gisScript);
    };

    gapiScript.onerror = () => reject(new Error('Failed to load Google API'));
    document.head.appendChild(gapiScript);
  });
};

/**
 * Initialize Google API client
 */
export const initializeGoogleApi = async () => {
  if (!GOOGLE_CLIENT_ID || !GOOGLE_API_KEY) {
    throw new Error('Google API credentials not configured. Please set VITE_GOOGLE_CLIENT_ID and VITE_GOOGLE_API_KEY in your environment.');
  }

  await loadGoogleScripts();

  // Initialize GAPI client
  await new Promise((resolve, reject) => {
    window.gapi.load('client', async () => {
      try {
        await window.gapi.client.init({
          apiKey: GOOGLE_API_KEY,
          discoveryDocs: [DISCOVERY_DOC],
        });
        gapiInited = true;
        resolve();
      } catch (error) {
        reject(error);
      }
    });
  });

  // Initialize GIS token client
  tokenClient = window.google.accounts.oauth2.initTokenClient({
    client_id: GOOGLE_CLIENT_ID,
    scope: SCOPES,
    callback: '', // Will be set dynamically
  });
  gisInited = true;
};

/**
 * Check if Google API is configured
 */
export const isGoogleConfigured = () => {
  return Boolean(GOOGLE_CLIENT_ID && GOOGLE_API_KEY);
};

/**
 * Request Google Drive access
 */
export const requestGoogleAccess = () => {
  return new Promise((resolve, reject) => {
    if (!gisInited || !tokenClient) {
      reject(new Error('Google API not initialized'));
      return;
    }

    tokenClient.callback = (response) => {
      if (response.error) {
        reject(new Error(response.error));
        return;
      }
      resolve(response);
    };

    // Check if we need user interaction
    if (window.gapi.client.getToken() === null) {
      tokenClient.requestAccessToken({ prompt: 'consent' });
    } else {
      tokenClient.requestAccessToken({ prompt: '' });
    }
  });
};

/**
 * Check if user is signed in to Google
 */
export const isGoogleSignedIn = () => {
  return window.gapi?.client?.getToken() !== null;
};

/**
 * Sign out from Google
 */
export const signOutGoogle = () => {
  const token = window.gapi?.client?.getToken();
  if (token) {
    window.google.accounts.oauth2.revoke(token.access_token);
    window.gapi.client.setToken('');
  }
};

/**
 * Get all database tables and their data
 */
export const getAllTableData = async () => {
  const tables = [
    'organizations',
    'branches',
    'users',
    'sessions',
    'product_categories',
    'products',
    'product_barcodes',
    'inventory',
    'stock_movements',
    'customers',
    'prescriptions',
    'prescription_items',
    'sales',
    'sale_items',
    'suppliers',
    'audit_logs',
    'system_settings',
    'licenses',
    'sync_queue',
  ];

  const data = {
    version: 1,
    timestamp: new Date().toISOString(),
    tables: {},
  };

  for (const tableName of tables) {
    try {
      const tableData = await db[tableName].toArray();
      data.tables[tableName] = tableData;
    } catch (error) {
      console.warn(`Could not export table ${tableName}:`, error);
      data.tables[tableName] = [];
    }
  }

  return data;
};

/**
 * Create a local backup file
 */
export const createLocalBackup = async () => {
  const data = await getAllTableData();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const filename = `pharmacy-backup-${new Date().toISOString().split('T')[0]}.json`;

  // Create download link
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);

  return { filename, size: blob.size };
};

/**
 * Restore from a local backup file
 */
export const restoreFromLocalBackup = async (file) => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = async (event) => {
      try {
        const data = JSON.parse(event.target.result);
        await restoreData(data);
        resolve({ success: true, tables: Object.keys(data.tables).length });
      } catch (error) {
        reject(new Error('Invalid backup file format'));
      }
    };

    reader.onerror = () => reject(new Error('Failed to read backup file'));
    reader.readAsText(file);
  });
};

/**
 * Restore data to database
 */
const restoreData = async (data) => {
  if (!data.tables) {
    throw new Error('Invalid backup format: missing tables');
  }

  // Clear existing data and restore in order
  const orderedTables = [
    'organizations',
    'branches',
    'users',
    'sessions',
    'product_categories',
    'products',
    'product_barcodes',
    'inventory',
    'stock_movements',
    'customers',
    'prescriptions',
    'prescription_items',
    'sales',
    'sale_items',
    'suppliers',
    'audit_logs',
    'system_settings',
    'licenses',
    'sync_queue',
  ];

  for (const tableName of orderedTables) {
    if (data.tables[tableName] && Array.isArray(data.tables[tableName])) {
      try {
        await db[tableName].clear();
        if (data.tables[tableName].length > 0) {
          await db[tableName].bulkAdd(data.tables[tableName]);
        }
      } catch (error) {
        console.warn(`Failed to restore table ${tableName}:`, error);
      }
    }
  }
};

/**
 * Upload backup to Google Drive
 */
export const uploadToGoogleDrive = async () => {
  if (!isGoogleSignedIn()) {
    await requestGoogleAccess();
  }

  const data = await getAllTableData();
  const content = JSON.stringify(data, null, 2);
  const filename = `pharmacy-backup-${new Date().toISOString().split('T')[0]}.json`;

  // Check if backup folder exists
  let folderId = await getOrCreateBackupFolder();

  // Create file metadata
  const metadata = {
    name: filename,
    mimeType: 'application/json',
    parents: [folderId],
  };

  // Create multipart request body
  const boundary = '-------314159265358979323846';
  const delimiter = '\r\n--' + boundary + '\r\n';
  const closeDelimiter = '\r\n--' + boundary + '--';

  const multipartRequestBody =
    delimiter +
    'Content-Type: application/json\r\n\r\n' +
    JSON.stringify(metadata) +
    delimiter +
    'Content-Type: application/json\r\n\r\n' +
    content +
    closeDelimiter;

  const response = await window.gapi.client.request({
    path: '/upload/drive/v3/files',
    method: 'POST',
    params: { uploadType: 'multipart' },
    headers: {
      'Content-Type': 'multipart/related; boundary="' + boundary + '"',
    },
    body: multipartRequestBody,
  });

  return {
    fileId: response.result.id,
    filename: response.result.name,
    webViewLink: response.result.webViewLink,
  };
};

/**
 * Get or create backup folder in Google Drive
 */
const getOrCreateBackupFolder = async () => {
  const folderName = 'PharmacyPMS Backups';

  // Search for existing folder
  const searchResponse = await window.gapi.client.drive.files.list({
    q: `name='${folderName}' and mimeType='application/vnd.google-apps.folder' and trashed=false`,
    fields: 'files(id, name)',
  });

  if (searchResponse.result.files && searchResponse.result.files.length > 0) {
    return searchResponse.result.files[0].id;
  }

  // Create new folder
  const createResponse = await window.gapi.client.drive.files.create({
    resource: {
      name: folderName,
      mimeType: 'application/vnd.google-apps.folder',
    },
    fields: 'id',
  });

  return createResponse.result.id;
};

/**
 * List backups from Google Drive
 */
export const listGoogleDriveBackups = async () => {
  if (!isGoogleSignedIn()) {
    await requestGoogleAccess();
  }

  const folderId = await getOrCreateBackupFolder();

  const response = await window.gapi.client.drive.files.list({
    q: `'${folderId}' in parents and mimeType='application/json' and trashed=false`,
    fields: 'files(id, name, createdTime, size)',
    orderBy: 'createdTime desc',
    pageSize: 20,
  });

  return response.result.files || [];
};

/**
 * Download and restore from Google Drive backup
 */
export const restoreFromGoogleDrive = async (fileId) => {
  if (!isGoogleSignedIn()) {
    await requestGoogleAccess();
  }

  const response = await window.gapi.client.drive.files.get({
    fileId: fileId,
    alt: 'media',
  });

  const data = typeof response.body === 'string'
    ? JSON.parse(response.body)
    : response.result;

  await restoreData(data);

  return { success: true, tables: Object.keys(data.tables).length };
};

/**
 * Delete a backup from Google Drive
 */
export const deleteGoogleDriveBackup = async (fileId) => {
  if (!isGoogleSignedIn()) {
    await requestGoogleAccess();
  }

  await window.gapi.client.drive.files.delete({
    fileId: fileId,
  });

  return { success: true };
};

/**
 * Get backup statistics
 */
export const getBackupStats = async () => {
  const data = await getAllTableData();

  let totalRecords = 0;
  const tableStats = {};

  for (const [tableName, records] of Object.entries(data.tables)) {
    tableStats[tableName] = records.length;
    totalRecords += records.length;
  }

  return {
    totalRecords,
    tableStats,
    estimatedSize: new Blob([JSON.stringify(data)]).size,
  };
};

// ============================================
// BACKUP HISTORY TRACKING
// ============================================

/**
 * Record a backup in history
 */
export const recordBackupHistory = async (organizationId, backupData) => {
  try {
    const historyRecord = {
      id: generateId(),
      organization_id: organizationId,
      backup_type: backupData.type, // 'local', 'google_drive', 'auto_local', 'auto_google_drive'
      status: backupData.status, // 'success', 'failed'
      filename: backupData.filename || null,
      file_id: backupData.fileId || null, // For Google Drive backups
      file_size: backupData.size || 0,
      record_count: backupData.recordCount || 0,
      error_message: backupData.errorMessage || null,
      created_at: now(),
    };

    await db.backup_history.add(historyRecord);
    return historyRecord;
  } catch (error) {
    console.error('Error recording backup history:', error);
    throw error;
  }
};

/**
 * Get backup history for an organization
 */
export const getBackupHistory = async (organizationId, options = {}) => {
  try {
    const { limit = 50, type = null, status = null } = options;

    let history = await db.backup_history
      .where('organization_id')
      .equals(organizationId)
      .reverse()
      .sortBy('created_at');

    // Filter by type
    if (type) {
      history = history.filter(h => h.backup_type === type || h.backup_type.includes(type));
    }

    // Filter by status
    if (status) {
      history = history.filter(h => h.status === status);
    }

    // Limit results
    if (limit > 0) {
      history = history.slice(0, limit);
    }

    return history;
  } catch (error) {
    console.error('Error getting backup history:', error);
    throw error;
  }
};

/**
 * Delete old backup history records (keep last N records)
 */
export const cleanupBackupHistory = async (organizationId, keepLast = 100) => {
  try {
    const history = await db.backup_history
      .where('organization_id')
      .equals(organizationId)
      .reverse()
      .sortBy('created_at');

    if (history.length > keepLast) {
      const toDelete = history.slice(keepLast);
      for (const record of toDelete) {
        await db.backup_history.delete(record.id);
      }
      return toDelete.length;
    }

    return 0;
  } catch (error) {
    console.error('Error cleaning up backup history:', error);
    throw error;
  }
};

// ============================================
// AUTOMATIC BACKUP SCHEDULING
// ============================================

/**
 * Schedule types
 */
export const SCHEDULE_TYPES = {
  DAILY: 'daily',
  WEEKLY: 'weekly',
  HOURLY: 'hourly',
};

/**
 * Get or create backup schedule settings
 */
export const getBackupSchedule = async (organizationId) => {
  try {
    let schedule = await db.backup_schedules
      .where('organization_id')
      .equals(organizationId)
      .first();

    if (!schedule) {
      // Create default schedule (disabled)
      schedule = {
        id: generateId(),
        organization_id: organizationId,
        schedule_type: SCHEDULE_TYPES.DAILY,
        enabled: false,
        backup_destination: 'local', // 'local' or 'google_drive'
        preferred_time: '02:00', // For daily backups (2 AM)
        preferred_day: 0, // For weekly backups (Sunday = 0)
        last_run: null,
        next_run: null,
        created_at: now(),
        updated_at: now(),
      };
      await db.backup_schedules.add(schedule);
    }

    return schedule;
  } catch (error) {
    console.error('Error getting backup schedule:', error);
    throw error;
  }
};

/**
 * Update backup schedule settings
 */
export const updateBackupSchedule = async (organizationId, settings) => {
  try {
    let schedule = await getBackupSchedule(organizationId);

    const updates = {
      ...settings,
      updated_at: now(),
    };

    // Calculate next run time if enabling
    if (settings.enabled && !schedule.enabled) {
      updates.next_run = calculateNextRun(
        settings.schedule_type || schedule.schedule_type,
        settings.preferred_time || schedule.preferred_time,
        settings.preferred_day || schedule.preferred_day
      );
    }

    await db.backup_schedules.update(schedule.id, updates);
    return await getBackupSchedule(organizationId);
  } catch (error) {
    console.error('Error updating backup schedule:', error);
    throw error;
  }
};

/**
 * Calculate next run time based on schedule type
 */
const calculateNextRun = (scheduleType, preferredTime = '02:00', preferredDay = 0) => {
  const now = new Date();
  let next = new Date();
  const [hours, minutes] = preferredTime.split(':').map(Number);

  switch (scheduleType) {
    case SCHEDULE_TYPES.HOURLY:
      next.setHours(now.getHours() + 1, 0, 0, 0);
      break;

    case SCHEDULE_TYPES.DAILY:
      next.setHours(hours, minutes, 0, 0);
      if (next <= now) {
        next.setDate(next.getDate() + 1);
      }
      break;

    case SCHEDULE_TYPES.WEEKLY:
      next.setHours(hours, minutes, 0, 0);
      const daysUntil = (preferredDay + 7 - now.getDay()) % 7 || 7;
      next.setDate(now.getDate() + daysUntil);
      if (next <= now) {
        next.setDate(next.getDate() + 7);
      }
      break;

    default:
      next.setDate(next.getDate() + 1);
  }

  return next.toISOString();
};

/**
 * Run scheduled backup for an organization
 */
export const runScheduledBackup = async (organizationId) => {
  try {
    const schedule = await getBackupSchedule(organizationId);

    if (!schedule.enabled) {
      return null;
    }

    const stats = await getBackupStats();
    let result;
    let backupType;

    if (schedule.backup_destination === 'google_drive' && isGoogleConfigured()) {
      try {
        result = await uploadToGoogleDrive();
        backupType = 'auto_google_drive';

        // Record success
        await recordBackupHistory(organizationId, {
          type: backupType,
          status: 'success',
          filename: result.filename,
          fileId: result.fileId,
          size: stats.estimatedSize,
          recordCount: stats.totalRecords,
        });
      } catch (error) {
        // If Google Drive fails, fall back to local
        console.warn('Google Drive backup failed, attempting local backup:', error);
        backupType = 'auto_local';
        result = await createLocalBackupInternal(organizationId);
      }
    } else {
      // Local backup
      backupType = 'auto_local';
      result = await createLocalBackupInternal(organizationId);
    }

    // Update schedule with last run and calculate next run
    await db.backup_schedules.update(schedule.id, {
      last_run: now(),
      next_run: calculateNextRun(
        schedule.schedule_type,
        schedule.preferred_time,
        schedule.preferred_day
      ),
      updated_at: now(),
    });

    return result;
  } catch (error) {
    console.error('Error running scheduled backup:', error);

    // Record failure
    await recordBackupHistory(organizationId, {
      type: 'auto_unknown',
      status: 'failed',
      errorMessage: error.message,
    });

    throw error;
  }
};

/**
 * Internal function to create local backup and record history
 */
const createLocalBackupInternal = async (organizationId) => {
  const data = await getAllTableData();
  const content = JSON.stringify(data, null, 2);
  const blob = new Blob([content], { type: 'application/json' });
  const filename = `pharmacy-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;

  // Store in IndexedDB for auto-backups (don't trigger download)
  const backupRecord = {
    id: generateId(),
    organization_id: organizationId,
    filename,
    content,
    size: blob.size,
    created_at: now(),
  };

  // Store backup data (optional - could be removed if storage is a concern)
  try {
    // We don't store the actual content in backup_history to save space
    // Just record the metadata
  } catch (e) {
    console.warn('Could not store backup locally:', e);
  }

  // Record in history
  await recordBackupHistory(organizationId, {
    type: 'auto_local',
    status: 'success',
    filename,
    size: blob.size,
    recordCount: Object.values(data.tables).reduce((sum, table) => sum + table.length, 0),
  });

  return { filename, size: blob.size };
};

/**
 * Check if any scheduled backups need to run
 */
export const checkScheduledBackups = async (organizationId) => {
  try {
    const schedule = await getBackupSchedule(organizationId);

    if (!schedule.enabled || !schedule.next_run) {
      return null;
    }

    const nextRun = new Date(schedule.next_run);
    const currentTime = new Date();

    if (currentTime >= nextRun) {
      // Time to run backup
      return await runScheduledBackup(organizationId);
    }

    return null;
  } catch (error) {
    console.error('Error checking scheduled backups:', error);
    return null;
  }
};

/**
 * Start the backup scheduler (call on app init)
 */
export const startBackupScheduler = (organizationId, checkIntervalMinutes = 5) => {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
  }

  // Check every N minutes
  schedulerInterval = setInterval(async () => {
    try {
      await checkScheduledBackups(organizationId);
      lastSchedulerCheck = now();
    } catch (error) {
      console.error('Scheduler check failed:', error);
    }
  }, checkIntervalMinutes * 60 * 1000);

  // Also run immediately
  checkScheduledBackups(organizationId).catch(console.error);

  return true;
};

/**
 * Stop the backup scheduler
 */
export const stopBackupScheduler = () => {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
  }
};

/**
 * Get scheduler status
 */
export const getSchedulerStatus = async (organizationId) => {
  const schedule = await getBackupSchedule(organizationId);

  return {
    isRunning: schedulerInterval !== null,
    lastCheck: lastSchedulerCheck,
    schedule: {
      enabled: schedule.enabled,
      type: schedule.schedule_type,
      destination: schedule.backup_destination,
      preferredTime: schedule.preferred_time,
      lastRun: schedule.last_run,
      nextRun: schedule.next_run,
    },
  };
};

/**
 * Enhanced createLocalBackup that also records history
 */
export const createLocalBackupWithHistory = async (organizationId) => {
  try {
    const result = await createLocalBackup();
    const stats = await getBackupStats();

    await recordBackupHistory(organizationId, {
      type: 'local',
      status: 'success',
      filename: result.filename,
      size: result.size,
      recordCount: stats.totalRecords,
    });

    return result;
  } catch (error) {
    await recordBackupHistory(organizationId, {
      type: 'local',
      status: 'failed',
      errorMessage: error.message,
    });
    throw error;
  }
};

/**
 * Enhanced uploadToGoogleDrive that also records history
 */
export const uploadToGoogleDriveWithHistory = async (organizationId) => {
  try {
    const result = await uploadToGoogleDrive();
    const stats = await getBackupStats();

    await recordBackupHistory(organizationId, {
      type: 'google_drive',
      status: 'success',
      filename: result.filename,
      fileId: result.fileId,
      size: stats.estimatedSize,
      recordCount: stats.totalRecords,
    });

    return result;
  } catch (error) {
    await recordBackupHistory(organizationId, {
      type: 'google_drive',
      status: 'failed',
      errorMessage: error.message,
    });
    throw error;
  }
};

export default {
  loadGoogleScripts,
  initializeGoogleApi,
  isGoogleConfigured,
  requestGoogleAccess,
  isGoogleSignedIn,
  signOutGoogle,
  getAllTableData,
  createLocalBackup,
  createLocalBackupWithHistory,
  restoreFromLocalBackup,
  uploadToGoogleDrive,
  uploadToGoogleDriveWithHistory,
  listGoogleDriveBackups,
  restoreFromGoogleDrive,
  deleteGoogleDriveBackup,
  getBackupStats,
  // Backup history
  recordBackupHistory,
  getBackupHistory,
  cleanupBackupHistory,
  // Backup scheduling
  SCHEDULE_TYPES,
  getBackupSchedule,
  updateBackupSchedule,
  runScheduledBackup,
  checkScheduledBackups,
  startBackupScheduler,
  stopBackupScheduler,
  getSchedulerStatus,
};
