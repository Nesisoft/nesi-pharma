/**
 * Backup and restore routes (Settings > Backup & Restore)
 *
 * The work is done by services/backups.js. Every route needs
 * settings.manage_backups; everything except the status needs the paid-tier
 * backupRestore feature.
 */
import express from 'express';
import bcrypt from 'bcryptjs';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import { successResponse, handleRouteError, ApiError, createAuditLog } from '../utils/helpers.js';
import {
  getBackupOverview,
  createBackup,
  saveSettings,
  inspectBackup,
  restoreBackup,
  isBackupLicensed,
} from '../services/backups.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);
router.use(requirePermission('settings.manage_backups'));

async function requireBackupLicence(req, res, next) {
  try {
    if (!(await isBackupLicensed())) {
      throw new ApiError(
        403,
        'FEATURE_NOT_LICENSED',
        'Backups are included in the Standard, Professional and Enterprise plans.'
      );
    }
    next();
  } catch (error) {
    handleRouteError(error, res, next);
  }
}

function auditContext(req) {
  return {
    organizationId: req.organizationId,
    branchId: req.branchId || null,
    userId: req.user.id,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  };
}

/**
 * GET /api/v1/backups/status
 * Settings, folders, the last results and the list of backups on this PC
 */
router.get('/status', async (req, res, next) => {
  try {
    res.json(successResponse(await getBackupOverview()));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

/**
 * POST /api/v1/backups
 * Back up now
 */
router.post('/', requireBackupLicence, async (req, res, next) => {
  try {
    const result = await createBackup('manual');
    await createAuditLog(db, {
      ...auditContext(req),
      entityType: 'backup',
      action: 'create',
      description: `Backup created: ${result.backup.name}`,
      metadata: { file: result.backup.path, mirror: result.mirror },
    });
    res.status(201).json(successResponse(result));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

/**
 * PUT /api/v1/backups/settings
 * { automatic?, intervalHours?, keepDays?, mirrorFolder? }
 */
router.put('/settings', requireBackupLicence, async (req, res, next) => {
  try {
    const { automatic, intervalHours, keepDays, mirrorFolder } = req.body || {};
    const settings = await saveSettings({ automatic, intervalHours, keepDays, mirrorFolder });
    await createAuditLog(db, {
      ...auditContext(req),
      entityType: 'backup',
      action: 'update_settings',
      description: 'Backup settings changed',
      newValues: settings,
    });
    res.json(successResponse({
      automatic: settings.automatic,
      intervalHours: settings.intervalHours,
      keepDays: settings.keepDays,
      mirrorFolder: settings.mirrorFolder,
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

/**
 * POST /api/v1/backups/inspect { path }
 * What a backup file contains, before restoring it
 */
router.post('/inspect', requireBackupLicence, async (req, res, next) => {
  try {
    const preview = await inspectBackup(req.body?.path);
    const current = await db('organizations').where('id', req.organizationId).first('id', 'name');
    res.json(successResponse({
      ...preview,
      current: { organizationName: current?.name || null },
      sameOrganization: Boolean(preview.organization && current && preview.organization.id === current.id),
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

/**
 * POST /api/v1/backups/restore { path, password }
 * Replace all data on this PC with the backup. The signed-in user confirms
 * with their password; afterwards everyone signs in again.
 */
router.post('/restore', requireBackupLicence, async (req, res, next) => {
  try {
    const { path: filePath, password } = req.body || {};
    if (typeof password !== 'string' || !password) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Enter your password to confirm the restore.');
    }
    const user = await db('users').where('id', req.user.id).first('password_hash');
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      throw new ApiError(401, 'WRONG_PASSWORD', 'That password is not correct.');
    }

    // ownRequests: this request is itself in flight while the restore waits
    // for every other request to finish
    const result = await restoreBackup(filePath, { ownRequests: 1 });

    // Recorded in the restored database, so it shows in its audit trail
    await createAuditLog(db, {
      ...auditContext(req),
      organizationId: result.restored.organization?.id || req.organizationId,
      branchId: null,
      entityType: 'backup',
      action: 'restore',
      description: `Data restored from backup ${result.restored.file.name} by ${req.user.username}`,
      metadata: { file: result.restored.file.path, safetyCopy: result.safetyCopy?.path || null },
    });

    res.json(successResponse(result));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
