import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import { successResponse, errorResponse } from '../utils/helpers.js';
import { organizationForViewer } from '../utils/licenceKey.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/settings/receipt - Get receipt settings
router.get('/receipt', requirePermission('settings.view'), async (req, res, next) => {
  try {
    // Get organization details
    const organization = await db('organizations')
      .where('id', req.organizationId)
      .first();

    if (!organization) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Organization not found'));
    }

    // Get receipt-specific settings from system_settings if they exist
    const receiptSettings = await db('system_settings')
      .where('organization_id', req.organizationId)
      .where('setting_key', 'receipt_settings')
      .first();

    let customSettings = {};
    if (receiptSettings && receiptSettings.setting_value) {
      try {
        customSettings = JSON.parse(receiptSettings.setting_value);
      } catch (e) {
        // Ignore parse errors
      }
    }

    // Combine organization details with custom receipt settings
    const settings = {
      pharmacyName: customSettings.pharmacyName || organization.name || 'Pharmacy',
      address: customSettings.address || organization.address || '',
      phone: customSettings.phone || organization.phone || '',
      email: customSettings.email || organization.email || '',
      taxNumber: customSettings.taxNumber || '',
      currency: customSettings.currency || 'GHS',
      taxRate: customSettings.taxRate || 0,
      receiptHeader: customSettings.receiptHeader || '',
      receiptFooter: customSettings.receiptFooter || 'Thank you for your patronage!',
      showLogo: customSettings.showLogo || false,
      logoUrl: customSettings.logoUrl || '',
    };

    res.json(successResponse(settings));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/settings/organization - Get organization settings
router.get('/organization', requirePermission('settings.view'), async (req, res, next) => {
  try {
    const organization = await db('organizations')
      .where('id', req.organizationId)
      .first();

    if (!organization) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Organization not found'));
    }

    // The licence key only for admins
    res.json(successResponse(organizationForViewer(organization, req.user?.role)));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/settings/branch - Get current branch settings
router.get('/branch', requirePermission('settings.view'), async (req, res, next) => {
  try {
    const branch = await db('branches')
      .where('id', req.branchId)
      .first();

    if (!branch) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Branch not found'));
    }

    res.json(successResponse(branch));
  } catch (error) {
    next(error);
  }
});

export default router;
