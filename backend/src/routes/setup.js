/**
 * Setup Routes
 *
 * Handles first-run system initialization.
 * These endpoints are only available when system is UNINITIALIZED.
 */

import express from 'express';
import bcrypt from 'bcryptjs';
import db from '../config/database.js';
import { generateId, now, successResponse, errorResponse } from '../utils/helpers.js';
import { isSystemInitialized, clearSetupCache } from '../middleware/setupGuard.js';

const router = express.Router();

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
    // Check if system is already initialized
    const initialized = await isSystemInitialized();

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

    // Validate password strength
    if (admin.password.length < 8) {
      return res.status(400).json(errorResponse(
        'VALIDATION_ERROR',
        'Admin password must be at least 8 characters long'
      ));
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
        tax_number: organization.tax_number || null,
        license_number: organization.license_number || null,
        logo_url: null,
        settings: JSON.stringify({}),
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
        code: branch.code || 'MAIN',
        address: branch.address || organization.address || null,
        phone: branch.phone || organization.phone || null,
        email: branch.email || organization.email || null,
        is_main: 1,
        is_active: 1,
        settings: JSON.stringify({}),
        created_at: timestamp,
        updated_at: timestamp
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
        permissions: JSON.stringify(['*']), // Full permissions
        is_active: 1,
        is_deletable: 0, // First admin cannot be deleted
        must_change_password: 0,
        failed_login_attempts: 0,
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

  } catch (error) {
    // Check for unique constraint violations
    if (error.code === 'SQLITE_CONSTRAINT' || error.message?.includes('UNIQUE')) {
      return res.status(400).json(errorResponse(
        'DUPLICATE_ERROR',
        'A user with that username already exists'
      ));
    }

    console.error('Setup error:', error);
    next(error);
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
