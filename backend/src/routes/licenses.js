import express from 'express';
import db from '../config/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { generateId, now, successResponse, errorResponse } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/licenses/current
router.get('/current', async (req, res, next) => {
  try {
    const license = await db('licenses')
      .where('organization_id', req.organizationId)
      .where('status', 'active')
      .orderBy('activated_at', 'desc')
      .first();

    if (!license) {
      return res.json(successResponse(null));
    }

    // Parse JSON fields
    if (license.features) license.features = JSON.parse(license.features);
    if (license.limits) license.limits = JSON.parse(license.limits);

    res.json(successResponse(license));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/licenses/store
// Stores license data that was already activated on remote license server
router.post('/store', requireRole('admin'), async (req, res, next) => {
  try {
    const {
      license_key,
      tier,
      status,
      activation_id,
      activated_at,
      valid_from,
      expires_at,
      duration,
      features,
      limits,
      plan_code
    } = req.body;

    if (!license_key) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'License key is required'));
    }
    if (plan_code !== undefined && plan_code !== null && (typeof plan_code !== 'string' || plan_code.length > 100)) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'plan_code must be text of up to 100 characters'));
    }

    // Deactivate any existing active license for this organization
    await db('licenses')
      .where('organization_id', req.organizationId)
      .where('status', 'active')
      .update({
        status: 'replaced',
        deactivated_at: now(),
        updated_at: now()
      });

    // Store the new license
    const license = {
      id: generateId(),
      organization_id: req.organizationId,
      license_key,
      tier: tier || 'basic',
      // The real plan (custom plans have a legacy tier of 'basic')
      plan_code: plan_code ? plan_code.toLowerCase() : null,
      status: status || 'active',
      activation_id: activation_id || null,
      duration: duration || null,
      valid_from: valid_from || now(),
      activated_at: activated_at || now(),
      expires_at: expires_at || null,
      features: typeof features === 'string' ? features : JSON.stringify(features || {}),
      limits: typeof limits === 'string' ? limits : JSON.stringify(limits || {}),
      created_at: now(),
      updated_at: now()
    };

    await db('licenses').insert(license);

    // Update organization tier
    await db('organizations')
      .where('id', req.organizationId)
      .update({
        subscription_tier: license.tier,
        license_key,
        updated_at: now()
      });

    // Parse JSON fields for response
    license.features = typeof license.features === 'string' ? JSON.parse(license.features) : license.features;
    license.limits = typeof license.limits === 'string' ? JSON.parse(license.limits) : license.limits;

    res.status(201).json(successResponse(license));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/licenses/clear
// Clears/deactivates the license from local database (after remote deactivation)
router.post('/clear', requireRole('admin'), async (req, res, next) => {
  try {
    // Find active license for this organization
    const activeLicense = await db('licenses')
      .where('organization_id', req.organizationId)
      .where('status', 'active')
      .first();

    if (!activeLicense) {
      return res.json(successResponse({ message: 'No active license found' }));
    }

    // Deactivate the license
    await db('licenses')
      .where('id', activeLicense.id)
      .update({
        status: 'deactivated',
        deactivated_at: now(),
        updated_at: now()
      });

    // Reset organization to basic tier
    await db('organizations')
      .where('id', req.organizationId)
      .update({
        subscription_tier: 'basic',
        license_key: null,
        updated_at: now()
      });

    res.json(successResponse({ message: 'License deactivated successfully' }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/licenses/limits
// Returns current usage counts for license limit checking
router.get('/limits', async (req, res, next) => {
  try {
    // Count users for this organization
    const usersCount = await db('users')
      .where('organization_id', req.organizationId)
      .where('is_deleted', false)
      .count('id as count')
      .first();

    // Count branches for this organization
    const branchesCount = await db('branches')
      .where('organization_id', req.organizationId)
      .where('is_deleted', false)
      .count('id as count')
      .first();

    // Count products for this organization
    const productsCount = await db('products')
      .where('organization_id', req.organizationId)
      .where('is_deleted', false)
      .count('id as count')
      .first();

    res.json(successResponse({
      users: parseInt(usersCount?.count || 0),
      branches: parseInt(branchesCount?.count || 0),
      products: parseInt(productsCount?.count || 0)
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/licenses/history
// Returns license activation history for this organization
router.get('/history', async (req, res, next) => {
  try {
    const licenses = await db('licenses')
      .where('organization_id', req.organizationId)
      .orderBy('created_at', 'desc')
      .limit(50);

    // Parse JSON fields
    const result = licenses.map(license => {
      if (license.features) {
        try {
          license.features = JSON.parse(license.features);
        } catch (e) {
          license.features = {};
        }
      }
      if (license.limits) {
        try {
          license.limits = JSON.parse(license.limits);
        } catch (e) {
          license.limits = {};
        }
      }
      return license;
    });

    res.json(successResponse(result));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/licenses/activate
router.post('/activate', requireRole('admin'), async (req, res, next) => {
  try {
    const { license_key } = req.body;

    if (!license_key) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'License key is required'));
    }

    // In a real implementation, this would validate the license key with a license server
    // For now, we'll create a mock license

    // Deactivate existing license
    await db('licenses')
      .where('organization_id', req.organizationId)
      .where('status', 'active')
      .update({
        status: 'replaced',
        deactivated_at: now(),
        updated_at: now()
      });

    const license = {
      id: generateId(),
      organization_id: req.organizationId,
      license_key,
      tier: 'professional', // Would be determined by license server
      status: 'active',
      duration: 365,
      valid_from: now(),
      activated_at: now(),
      expires_at: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
      features: JSON.stringify({
        multi_branch: true,
        advanced_reports: true,
        api_access: true
      }),
      limits: JSON.stringify({
        max_users: 10,
        max_branches: 5,
        max_products: 10000
      }),
      created_at: now(),
      updated_at: now()
    };

    await db('licenses').insert(license);

    // Update organization tier
    await db('organizations')
      .where('id', req.organizationId)
      .update({
        subscription_tier: license.tier,
        license_key,
        updated_at: now()
      });

    license.features = JSON.parse(license.features);
    license.limits = JSON.parse(license.limits);

    res.status(201).json(successResponse(license));
  } catch (error) {
    next(error);
  }
});

export default router;
