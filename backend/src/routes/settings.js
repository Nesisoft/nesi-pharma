import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import { successResponse, errorResponse } from '../utils/helpers.js';
import { organizationForViewer } from '../utils/licenceKey.js';
import { readRuntimeSettings } from '../services/runtimeSettings.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/settings/runtime - The settings the till and receipts need, for
// every signed-in role: no permission key, since a cashier has no
// settings.view. Never add admin-only data here (services/runtimeSettings.js).
router.get('/runtime', async (req, res, next) => {
  try {
    res.json(successResponse(await readRuntimeSettings(db, { organizationId: req.organizationId, branchId: req.branchId })));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/settings/receipt - What a receipt prints: the runtime
// settings' receipt, so the two never disagree
router.get('/receipt', requirePermission('settings.view'), async (req, res, next) => {
  try {
    const organization = await db('organizations').where('id', req.organizationId).first('id');
    if (!organization) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Organization not found'));
    }

    const { receipt } = await readRuntimeSettings(db, { organizationId: req.organizationId, branchId: req.branchId });
    res.json(successResponse(receipt));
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
