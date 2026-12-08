import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import { generateId, now, successResponse, errorResponse } from '../utils/helpers.js';
import { entitlement, clampToEntitlement } from '../services/entitlement.js';
import { FREE_PLAN_KEY } from '../services/freePlan.js';
import { throughCloud } from '../services/cloudFirst.js';
import { LOCAL_SETTING_KEYS } from '../sync/syncTables.js';

const router = express.Router();

// Kept by the licence check and activation, never edited from Settings:
// what plan was applied, the licence notice, the cached free plan
const RESERVED_KEYS = new Set(['plan_features_applied', 'licence_notice', FREE_PLAN_KEY]);
const FEATURE_CONFIG_KEY = 'feature_config';

function reserved(res, key) {
  return res
    .status(403)
    .json(errorResponse('RESERVED_SETTING', `The ${key} setting is kept by the licence and can't be changed here.`));
}

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/system-settings/:key
// Get a specific setting by key
router.get('/:key', requirePermission('settings.view'), async (req, res, next) => {
  try {
    const { key } = req.params;

    const setting = await db('system_settings')
      .where('organization_id', req.organizationId)
      .where('setting_key', key)
      .first();

    if (!setting) {
      return res.json(successResponse(null));
    }

    // Try to parse JSON setting values
    if (setting.setting_type === 'json' && setting.setting_value) {
      try {
        setting.setting_value = JSON.parse(setting.setting_value);
      } catch {
        // Keep as string if parsing fails
      }
    }

    res.json(successResponse(setting));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/system-settings
// Get all settings for the organization
router.get('/', requirePermission('settings.view'), async (req, res, next) => {
  try {
    const settings = await db('system_settings')
      .where('organization_id', req.organizationId);

    // Parse JSON values
    const parsed = settings.map(setting => {
      if (setting.setting_type === 'json' && setting.setting_value) {
        try {
          setting.setting_value = JSON.parse(setting.setting_value);
        } catch {
          // Keep as string if parsing fails
        }
      }
      return setting;
    });

    res.json(successResponse(parsed));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/system-settings
// Create or update a setting
// On a joined PC, saved on the cloud first (services/cloudFirst.js), but for
// the settings each PC keeps for itself (sync/syncTables.js)
router.post('/', requirePermission('settings.edit_general'), throughCloud({ keepHere: (req) => LOCAL_SETTING_KEYS.includes(req.body?.setting_key) }), async (req, res, next) => {
  try {
    const { setting_key, setting_value, setting_type } = req.body;

    if (!setting_key) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Setting key is required'));
    }
    if (RESERVED_KEYS.has(setting_key)) return reserved(res, setting_key);

    // Feature switches: on only within what the licence allows (a feature
    // outside the plan, or switched off by licence enforcement, stays off)
    let value = setting_value;
    if (setting_key === FEATURE_CONFIG_KEY) {
      let parsed = value;
      if (typeof parsed === 'string') {
        try {
          parsed = JSON.parse(parsed);
        } catch {
          return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Feature settings must be a JSON object'));
        }
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Feature settings must be a JSON object'));
      }
      const { features: entitled } = await entitlement(db, req.organizationId);
      value = clampToEntitlement(parsed, entitled);
    }

    // Check if setting exists
    const existing = await db('system_settings')
      .where('organization_id', req.organizationId)
      .where('setting_key', setting_key)
      .first();

    const valueToStore = typeof value === 'object'
      ? JSON.stringify(value)
      : value;

    if (existing) {
      // Update existing setting
      await db('system_settings')
        .where('id', existing.id)
        .update({
          setting_value: valueToStore,
          setting_type: setting_type || existing.setting_type || 'string',
          updated_at: now()
        });

      const updated = await db('system_settings').where('id', existing.id).first();
      res.json(successResponse(updated));
    } else {
      // Create new setting
      const setting = {
        id: generateId(),
        organization_id: req.organizationId,
        setting_key,
        setting_value: valueToStore,
        setting_type: setting_type || 'string',
        created_at: now(),
        updated_at: now()
      };

      await db('system_settings').insert(setting);
      res.status(201).json(successResponse(setting));
    }
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/system-settings/:key
// Delete a setting
router.delete('/:key', requirePermission('settings.edit_general'), throughCloud({ keepHere: (req) => LOCAL_SETTING_KEYS.includes(req.params.key) }), async (req, res, next) => {
  try {
    const { key } = req.params;
    if (RESERVED_KEYS.has(key)) return reserved(res, key);

    const deleted = await db('system_settings')
      .where('organization_id', req.organizationId)
      .where('setting_key', key)
      .del();

    if (deleted === 0) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Setting not found'));
    }

    res.json(successResponse({ message: 'Setting deleted successfully' }));
  } catch (error) {
    next(error);
  }
});

export default router;
