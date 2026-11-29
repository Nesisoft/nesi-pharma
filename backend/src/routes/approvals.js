/**
 * POST /api/v1/approvals - a supervisor approves a discount or refund on the
 * user's screen (services/approvals.js). Body: { action: 'discount' | 'refund',
 * username, password, amount (cedis: the most it allows), note }.
 * Answers { approval_id, approved_by_name, amount, expires_at }.
 *
 * The user asking must be allowed to give discounts (pos.apply_discount)
 * or refunds (sales.process_refund) at all, and the plan must include them.
 */
import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission, hasPermission } from '../middleware/permissions.js';
import { assertPlanIncludes } from '../middleware/features.js';
import { successResponse, ApiError, handleRouteError } from '../utils/helpers.js';
import { logRefusal } from '../utils/refusals.js';
import { parseMoney } from '../constants/money.js';
import { toApi } from '../utils/moneyDb.js';
import { grantApproval } from '../services/approvals.js';

const router = express.Router();
router.use(authenticate);
router.use(tenantIsolation);

const ASKING = {
  discount: { permission: 'pos.apply_discount', feature: 'discounts' },
  refund: { permission: 'sales.process_refund', feature: 'salesRefund' },
  // Medicines needing a pharmacist (1.5.0): every plan
  pharmacist: { permission: 'pos.process_sale', feature: null },
};

router.post('/', requirePermission('pos.apply_discount', 'sales.process_refund', 'pos.process_sale'), async (req, res, next) => {
  try {
    const { action, username, password, note } = req.body || {};
    const asking = ASKING[action];
    if (!asking) throw new ApiError(400, 'VALIDATION_ERROR', 'Choose what is being approved: discount, refund or pharmacist');
    if (!hasPermission(req, asking.permission)) {
      logRefusal(req, 'permission');
      throw new ApiError(403, 'FORBIDDEN', 'You don\'t have permission to do this');
    }
    if (asking.feature) await assertPlanIncludes(db, req.organizationId, asking.feature, req);
    const { value: amount, error } = parseMoney(req.body?.amount, { label: 'The amount', allowZero: false });
    if (error) throw new ApiError(400, 'VALIDATION_ERROR', error);

    const approval = await grantApproval(db, req, { action, username, password, amount, note });
    res.status(201).json(successResponse({
      approval_id: approval.id,
      action: approval.action,
      amount: toApi(approval.amount),
      approved_by_name: approval.approvedByName,
      expires_at: approval.expiresAt,
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
