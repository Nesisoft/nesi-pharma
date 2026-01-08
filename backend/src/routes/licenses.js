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
