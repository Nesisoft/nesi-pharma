/**
 * Setup Routes
 *
 * Handles first-run system initialization.
 * These endpoints are only available when system is UNINITIALIZED.
 *
 * A new branch's PC can instead join its pharmacy on the cloud with a code an
 * administrator made there (services/branchPcSetup.js, cloud phase 3 step 5):
 *   GET  /setup/cloud        { available, pending }: whether the cloud's
 *                            address is set, and a join waiting for its data
 *   POST /setup/cloud/check  { pharmacyCode, code }: which pharmacy and branch
 *                            they join, from the cloud
 *   POST /setup/cloud/join   { pharmacyCode, code }: join and save the data
 *                            (a join waiting for its data: fetch it again)
 *   POST /setup/cloud/stop   forget a join waiting for its data
 * While a join waits for its data, setting up a new pharmacy and restoring a
 * backup are refused (409 BRANCH_JOIN_PENDING).
 */

import express from 'express';
import { isUniqueViolation } from '../db/dialect.js';
import bcrypt from 'bcryptjs';
import db from '../config/database.js';
import { generateId, now, successResponse, errorResponse, ApiError, handleRouteError } from '../utils/helpers.js';
import { isSystemInitialized, clearSetupCache } from '../middleware/setupGuard.js';
import { inspectBackup, restoreBackup, withJobLock } from '../services/backups.js';
import { branchJoinState, checkBranchJoin, joinAsBranchPc, stopBranchJoin, assertNoBranchJoin } from '../services/branchPcSetup.js';
import { createLogger } from '../utils/logger.js';
import { passwordProblem } from '../constants/passwordRules.js';

const log = createLogger('setup');

const router = express.Router();

/**
 * Throw unless the PC is still not set up. Always reads the database: the
 * cached status could be up to 5 seconds old.
 */
async function assertNotInitialized() {
  if (await isSystemInitialized({ fresh: true })) {
    throw new ApiError(
      403,
      'ALREADY_INITIALIZED',
      'This PC is already set up. To restore a backup, sign in and open Settings > Backup & Restore.'
    );
  }
}

/**
 * GET /api/v1/setup/status
 * Returns the current setup state of the system
 */
router.get('/status', async (req, res, next) => {
  try {
    const initialized = await isSystemInitialized();

    res.json(successResponse({
      status: initialized ? 'READY' : 'UNINITIALIZED',
      initialized
    }));
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/v1/setup/initialize
 * Performs first-time system setup
 *
 * Creates organization, main branch, and admin user in a single transaction.
 * This endpoint can only be called once - when system is UNINITIALIZED.
 */
router.post('/initialize', async (req, res, next) => {
  try {
    // One at a time, and never alongside a first-run restore
    await withJobLock('setup', () => {
      assertNoBranchJoin();
      return initializeSystem(req, res);
    });
  } catch (error) {
    // Check for unique constraint violations
    if (isUniqueViolation(error)) {
      return res.status(400).json(errorResponse(
        'DUPLICATE_ERROR',
        'A user with that username already exists'
      ));
    }
    if (error instanceof ApiError) {
      return handleRouteError(error, res, next);
    }

    log.error({ err: error }, 'Setup error');
    next(error);
  }
});

async function initializeSystem(req, res) {
    const initialized = await isSystemInitialized({ fresh: true });

    if (initialized) {
      return res.status(403).json(errorResponse(
        'ALREADY_INITIALIZED',
        'System has already been initialized. Setup cannot be run again.'
      ));
    }

    // Validate required fields
    const {
      organization,
      branch,
      admin,
      settings
    } = req.body;

    // Validate organization
    if (!organization?.name) {
      return res.status(400).json(errorResponse(
        'VALIDATION_ERROR',
        'Organization name is required'
      ));
    }

    // Validate branch
    if (!branch?.name) {
      return res.status(400).json(errorResponse(
        'VALIDATION_ERROR',
        'Branch name is required'
      ));
    }

    // Validate admin user
    if (!admin?.username || !admin?.password || !admin?.full_name) {
      return res.status(400).json(errorResponse(
        'VALIDATION_ERROR',
        'Admin username, password, and full name are required'
      ));
    }

    // The password rule (constants/passwordRules.js)
    const weakPassword = passwordProblem(admin.password, { username: admin.username });
    if (weakPassword) {
      return res.status(400).json(errorResponse('WEAK_PASSWORD', weakPassword));
    }

    // Run setup in a transaction
    const result = await db.transaction(async (trx) => {
      const timestamp = now();

      // 1. Create Organization
      const organizationId = generateId();
      const organizationData = {
        id: organizationId,
        name: organization.name,
        address: organization.address || null,
        phone: organization.phone || null,
        email: organization.email || null,
        subscription_tier: 'basic',
        license_key: null,
        is_active: 1,
        created_at: timestamp,
        updated_at: timestamp
      };

      await trx('organizations').insert(organizationData);

      // 2. Create Main Branch
      const branchId = generateId();
      const branchData = {
        id: branchId,
        organization_id: organizationId,
        name: branch.name,
        address: branch.address || organization.address || null,
        phone: branch.phone || organization.phone || null,
        email: branch.email || organization.email || null,
        is_main: 1,
        is_active: 1,
        created_at: timestamp
      };

      await trx('branches').insert(branchData);

      // 3. Create Admin User
      const userId = generateId();
      const hashedPassword = await bcrypt.hash(admin.password, 12);
      const userData = {
        id: userId,
        organization_id: organizationId,
        branch_id: branchId,
        username: admin.username.toLowerCase().trim(),
        password_hash: hashedPassword,
        full_name: admin.full_name,
        email: admin.email || null,
        phone: admin.phone || null,
        role: 'admin',
        is_active: 1,
        is_deletable: 0, // First admin cannot be deleted (added by migration 019)
        password_reset_required: false,
        created_at: timestamp,
        updated_at: timestamp
      };

      await trx('users').insert(userData);

      // 4. Create Default System Settings (optional)
      if (settings) {
        const defaultSettings = [
          { key: 'currency', value: settings.currency || 'GHS', type: 'string' },
          { key: 'tax_rate', value: settings.tax_rate || '0', type: 'number' },
          { key: 'low_stock_threshold', value: settings.low_stock_threshold || '10', type: 'number' },
          { key: 'expiry_alert_days', value: settings.expiry_alert_days || '90', type: 'number' },
          { key: 'require_cash_session', value: settings.require_cash_session ? 'true' : 'false', type: 'boolean' }
        ];

        for (const setting of defaultSettings) {
          await trx('system_settings').insert({
            id: generateId(),
            organization_id: organizationId,
            setting_key: setting.key,
            setting_value: setting.value,
            setting_type: setting.type,
            created_at: timestamp,
            updated_at: timestamp
          });
        }
      }

      // 5. Create default product category
      await trx('product_categories').insert({
        id: generateId(),
        organization_id: organizationId,
        name: 'General',
        description: 'Default product category',
        is_active: 1,
        created_at: timestamp,
        updated_at: timestamp
      });

      return {
        organization: {
          id: organizationId,
          name: organization.name
        },
        branch: {
          id: branchId,
          name: branch.name
        },
        admin: {
          id: userId,
          username: admin.username
        }
      };
    });

    // Clear the setup cache so subsequent requests know system is initialized
    clearSetupCache();

    res.status(201).json(successResponse({
      message: 'System initialized successfully',
      ...result
    }));
}

/**
 * POST /api/v1/setup/restore/inspect { path }
 * First run on a new PC: describe a backup before restoring it
 */
router.post('/restore/inspect', async (req, res, next) => {
  try {
    await assertNotInitialized();
    // backup_password: the backup password or recovery key of an encrypted copy
    res.json(successResponse(await inspectBackup(req.body?.path, { backupPassword: req.body?.backup_password || null })));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

/**
 * POST /api/v1/setup/restore { path, username, password }
 * First run on a new PC: restore a backup instead of setting up a new
 * pharmacy. The person restoring signs in with an administrator account
 * from the backup first (so nobody restores data they then can't open).
 * Only allowed while the PC has no users, so it can never overwrite a
 * pharmacy's data.
 */
router.post('/restore', async (req, res, next) => {
  try {
    const { path: filePath, username, password, backup_password: backupPassword } = req.body || {};
    const result = await restoreBackup(filePath, {
      beforeRestore: async () => {
        await assertNotInitialized();
        assertNoBranchJoin();
      },
      setupLogin: { username, password },
      ownRequests: 1,
      backupPassword: backupPassword || null,
    });
    clearSetupCache();
    log.info({ file: result.restored.file.path }, 'First-run restore finished');
    res.json(successResponse(result));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// --- A new branch's PC joining from the cloud --------------------------------

router.get('/cloud', async (req, res, next) => {
  try {
    await assertNotInitialized();
    res.json(successResponse(branchJoinState()));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.post('/cloud/check', async (req, res, next) => {
  try {
    await assertNotInitialized();
    res.json(successResponse(await checkBranchJoin(req.body || {})));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.post('/cloud/join', async (req, res, next) => {
  try {
    // Never alongside setting up or a first-run restore
    const joined = await withJobLock('setup', async () => {
      await assertNotInitialized();
      return joinAsBranchPc(db, req.body || {});
    });
    clearSetupCache();
    res.json(successResponse(joined));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.post('/cloud/stop', async (req, res, next) => {
  try {
    await assertNotInitialized();
    res.json(successResponse(stopBranchJoin()));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

/**
 * GET /api/v1/setup/requirements
 * Returns the requirements for setup (useful for frontend validation)
 */
router.get('/requirements', async (req, res) => {
  res.json(successResponse({
    organization: {
      name: { required: true, minLength: 2, maxLength: 200 },
      address: { required: false, maxLength: 500 },
      phone: { required: false, maxLength: 20 },
      email: { required: false, maxLength: 100 },
      tax_number: { required: false, maxLength: 50 },
      license_number: { required: false, maxLength: 50 }
    },
    branch: {
      name: { required: true, minLength: 2, maxLength: 100 },
      code: { required: false, maxLength: 20, default: 'MAIN' },
      address: { required: false, maxLength: 500 },
      phone: { required: false, maxLength: 20 },
      email: { required: false, maxLength: 100 }
    },
    admin: {
      username: { required: true, minLength: 3, maxLength: 50 },
      password: { required: true, minLength: 8, maxLength: 100 },
      full_name: { required: true, minLength: 2, maxLength: 100 },
      email: { required: false, maxLength: 100 },
      phone: { required: false, maxLength: 20 }
    },
    settings: {
      currency: { required: false, default: 'GHS' },
      tax_rate: { required: false, default: '0' },
      low_stock_threshold: { required: false, default: '10' },
      expiry_alert_days: { required: false, default: '90' },
      require_cash_session: { required: false, default: false }
    }
  }));
});

export default router;
