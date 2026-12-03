/**
 * Backup and restore routes (Settings > Backup & Restore)
 *
 * The work is done by services/backups.js. Every route needs
 * settings.manage_backups. Making backups, changing settings and restoring
 * need the paid-tier backupRestore feature, except restoring one of this
 * PC's safety copies: that is the undo for a restore, and the restored data
 * may not be licensed.
 */
import express from 'express';
import bcrypt from 'bcryptjs';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import { mainPcOnly } from '../middleware/network.js';
import { successResponse, handleRouteError, ApiError, createAuditLog } from '../utils/helpers.js';
import {
  getBackupOverview,
  createBackup,
  saveSettings,
  inspectBackup,
  restoreBackup,
  isBackupLicensed,
  isSafetyCopyPath,
  publicSettings,
  setBackupPassword,
  changeBackupPassword,
  newRecoveryKey,
  bringBackAttachmentsNow,
} from '../services/backups.js';

const router = express.Router();

// The backups, their folders and restores are the main PC's (its own files)
router.use(mainPcOnly);
router.use(authenticate);
router.use(tenantIsolation);
router.use(requirePermission('settings.manage_backups'));

const NOT_LICENSED = () => new ApiError(403, 'FEATURE_NOT_LICENSED', 'Backups aren\'t included in your current plan.');

async function assertLicensed(filePath = null) {
  if (filePath && isSafetyCopyPath(filePath)) {
    return;
  }
  if (!(await isBackupLicensed())) {
    throw NOT_LICENSED();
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

async function signedInUser(req) {
  const row = await db('users').where('id', req.user.id).first('username', 'password_hash');
  return row ? { username: row.username, passwordHash: row.password_hash } : null;
}

/**
 * GET /api/v1/backups/status
 * Health, settings, folders, the last results and the backups on this PC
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
router.post('/', async (req, res, next) => {
  try {
    await assertLicensed();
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
 * { automatic?, onClose?, intervalHours?, keepDays?, mirrorFolder? }
 * onClose: also back up when Adurofie closes (while automatic is on)
 */
router.put('/settings', async (req, res, next) => {
  try {
    await assertLicensed();
    const { automatic, onClose, intervalHours, keepDays, mirrorFolder } = req.body || {};
    const settings = await saveSettings({ automatic, onClose, intervalHours, keepDays, mirrorFolder });
    await createAuditLog(db, {
      ...auditContext(req),
      entityType: 'backup',
      action: 'update_settings',
      description: 'Backup settings changed',
      newValues: settings,
    });
    res.json(successResponse(publicSettings(settings)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

/**
 * POST /api/v1/backups/inspect { path }
 * What a backup file contains, and what restoring it would remove
 */
router.post('/inspect', async (req, res, next) => {
  try {
    const filePath = req.body?.path;
    await assertLicensed(filePath);
    // backup_password: the backup password or recovery key of an encrypted copy
    const preview = await inspectBackup(filePath, { user: await signedInUser(req), backupPassword: req.body?.backup_password || null });

    const current = await db('organizations').where('id', req.organizationId).first('id', 'name');
    const since = preview.dataAsOf || preview.file.createdAt;
    const newerSales = since
      ? await db('sales').where('created_at', '>', since).count('id as count').max('created_at as newest').first()
      : null;
    const openCashSessions = await db('cash_sessions').where('status', 'open').count('id as count').first();

    res.json(successResponse({
      ...preview,
      current: {
        organizationName: current?.name || null,
        salesAfterBackup: Number(newerSales?.count || 0),
        newestSaleAfterBackup: newerSales?.newest || null,
        openCashSessions: Number(openCashSessions?.count || 0),
      },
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
router.post('/restore', async (req, res, next) => {
  try {
    const { path: filePath, password, backup_password: backupPassword } = req.body || {};
    await assertLicensed(filePath);
    if (typeof password !== 'string' || !password) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Enter your password to confirm the restore.');
    }
    const user = await signedInUser(req);
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      throw new ApiError(401, 'INVALID_PASSWORD', 'That password isn\'t correct.');
    }

    // ownRequests: this request is itself in flight while the restore waits
    // for every other request to finish
    const result = await restoreBackup(filePath, {
      actor: { id: req.user.id, username: req.user.username },
      user,
      ownRequests: 1,
      backupPassword: backupPassword || null,
    });
    res.json(successResponse(result));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

/**
 * POST /api/v1/backups/attachments/bring-back { folder?, backup_password? }
 * Bring back the photos and scans the data names that aren't on this PC:
 * from `folder` (an extra folder, or another PC's data folder), else this
 * PC's extra folder and where the last restore came from. backup_password:
 * of the PC that made encrypted copies (never logged). Answers
 * { restored, missing, code?, message? }.
 */
router.post('/attachments/bring-back', async (req, res, next) => {
  try {
    await assertLicensed();
    const result = await bringBackAttachmentsNow({ folder: req.body?.folder || null, secret: req.body?.backup_password || null });
    if (result.restored > 0) {
      await createAuditLog(db, {
        ...auditContext(req),
        entityType: 'backup',
        action: 'attachments_brought_back',
        description: `${result.restored} photo(s) and scan(s) brought back from a backup folder`,
        newValues: { restored: result.restored, missing: result.missing },
      });
    }
    res.json(successResponse(result));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

/**
 * Encrypted copies in the extra folder (services/backupEncryption.js). The
 * passwords and the recovery key are never logged or audited.
 *
 * POST /api/v1/backups/password { password }: set the backup password the
 * first time; answers { recovery_key }, shown once
 * PUT /api/v1/backups/password { current, password }: change it (current:
 * the backup password or the recovery key)
 * POST /api/v1/backups/recovery-key { password }: a new recovery key
 */
router.post('/password', async (req, res, next) => {
  try {
    await assertLicensed();
    const { recoveryKey } = await setBackupPassword(req.body?.password);
    await createAuditLog(db, { ...auditContext(req), entityType: 'backup', action: 'backup_password_set', description: 'Backup password set: copies in the extra folder are encrypted' });
    res.status(201).json(successResponse({ recovery_key: recoveryKey }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.put('/password', async (req, res, next) => {
  try {
    await assertLicensed();
    await changeBackupPassword({ current: req.body?.current, password: req.body?.password });
    await createAuditLog(db, { ...auditContext(req), entityType: 'backup', action: 'backup_password_changed', description: 'Backup password changed' });
    res.json(successResponse({ changed: true }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.post('/recovery-key', async (req, res, next) => {
  try {
    await assertLicensed();
    const { recoveryKey } = await newRecoveryKey({ password: req.body?.password });
    await createAuditLog(db, { ...auditContext(req), entityType: 'backup', action: 'backup_recovery_key_renewed', description: 'New backup recovery key made' });
    res.status(201).json(successResponse({ recovery_key: recoveryKey }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
