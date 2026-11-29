/**
 * Supervisor approvals at the till (1.5.0, migration 039).
 *
 * A discount above Settings' limit, or a refund above it
 * (services/controlSettings.js), needs a supervisor when the user doesn't
 * have the permission themselves. The supervisor types their own username
 * and password on the user's screen (POST /approvals): their password is
 * checked like a sign-in (wrong ones count towards their lockout), and they
 * must have the permission. That gives an approval for one action up to an
 * amount, usable once, by the user who asked, within APPROVAL_MINUTES. The
 * sale or refund then sends approval_id and uses it in its transaction.
 */
import bcrypt from 'bcryptjs';
import { getUserPermissions } from '../middleware/permissions.js';
import { generateId, now, createAuditLog, ApiError } from '../utils/helpers.js';
import { minutesLocked, lockedMessage, recordFailedSignIn, CLEAR_LOCKOUT } from './signInLockout.js';
import { toDb, fromDb, toApi } from '../utils/moneyDb.js';
import { formatMoney } from '../constants/money.js';

export const APPROVAL_MINUTES = 10;

// What each action needs from the supervisor
export const APPROVAL_ACTIONS = Object.freeze({
  discount: { permission: 'pos.approve_discounts', label: 'discount' },
  refund: { permission: 'sales.approve_refunds', label: 'refund' },
  // A sale of prescription-only, controlled or pharmacy medicines (1.5.0,
  // services/medicineRules.js): a pharmacist approves it
  pharmacist: { permission: 'prescriptions.dispense', label: 'sale of medicines needing a pharmacist' },
});

const REFUSED = 'That username and password can\'t approve this. Check them, or ask someone else who can.';

/**
 * Check the supervisor's username and password and give an approval:
 * { id, action, amount (pesewas), approvedBy, approvedByName, expiresAt }.
 * Throws 401 APPROVER_REFUSED (wrong username or password, a user of
 * another pharmacy, inactive), 403 APPROVER_NOT_ALLOWED (no permission, or
 * the user asking), 429 ACCOUNT_LOCKED.
 */
export async function grantApproval(db, req, { action, username, password, amount, note = null }) {
  const spec = APPROVAL_ACTIONS[action];
  if (!spec) throw new ApiError(400, 'VALIDATION_ERROR', 'Unknown approval');
  if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' || !password) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Enter the supervisor\'s username and password');
  }

  const supervisor = await db('users')
    .where('username', username.trim().toLowerCase())
    .where('organization_id', req.organizationId)
    .where('is_active', 1)
    .first();
  if (!supervisor) throw new ApiError(401, 'APPROVER_REFUSED', REFUSED);

  const locked = minutesLocked(supervisor);
  if (locked > 0) throw new ApiError(429, 'ACCOUNT_LOCKED', lockedMessage(locked));

  if (!(await bcrypt.compare(password, supervisor.password_hash))) {
    const { failures, minutes } = await recordFailedSignIn(db, supervisor.id);
    if (minutes > 0) {
      await createAuditLog(db, {
        organizationId: req.organizationId,
        userId: supervisor.id,
        branchId: supervisor.branch_id,
        entityType: 'user',
        entityId: supervisor.id,
        action: 'sign_in_locked',
        description: `${failures} wrong passwords in a row for ${supervisor.username} (approval at the till): no sign-in for ${minutes} minutes`,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      });
      throw new ApiError(429, 'ACCOUNT_LOCKED', lockedMessage(minutes));
    }
    throw new ApiError(401, 'APPROVER_REFUSED', REFUSED);
  }
  if (Number(supervisor.failed_sign_ins) > 0) await db('users').where('id', supervisor.id).update(CLEAR_LOCKOUT);

  if (supervisor.id === req.user.id) {
    throw new ApiError(403, 'APPROVER_NOT_ALLOWED', 'Someone else has to approve this.');
  }
  const permissions = await getUserPermissions(supervisor.id, supervisor.role);
  if (supervisor.role !== 'admin' && !permissions.includes(spec.permission)) {
    throw new ApiError(403, 'APPROVER_NOT_ALLOWED', `${supervisor.full_name || supervisor.username} can't approve a ${spec.label}. Ask someone who can.`);
  }

  const created = new Date();
  const approval = {
    id: generateId(),
    organization_id: req.organizationId,
    branch_id: req.branchId || null,
    action,
    amount: toDb(amount),
    requested_by: req.user.id,
    approved_by: supervisor.id,
    note: note ? String(note).slice(0, 500) : null,
    created_at: created.toISOString(),
    expires_at: new Date(created.getTime() + APPROVAL_MINUTES * 60_000).toISOString(),
  };
  await db('approvals').insert(approval);
  await createAuditLog(db, {
    organizationId: req.organizationId,
    userId: supervisor.id,
    branchId: req.branchId,
    entityType: 'approval',
    entityId: approval.id,
    action: 'approval_given',
    description: `${supervisor.full_name || supervisor.username} approved a ${spec.label} of up to ${formatMoney(amount)} for ${req.user.full_name || req.user.username || 'another user'}`,
    newValues: { action, amount: toApi(amount), requested_by: req.user.id, note: approval.note },
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  });
  return {
    id: approval.id,
    action,
    amount,
    approvedBy: supervisor.id,
    approvedByName: supervisor.full_name || supervisor.username,
    expiresAt: approval.expires_at,
  };
}

/**
 * Inside the sale's or refund's transaction: use approval `id` for
 * `action` of `amount` pesewas, by the user asking, for record `usedFor`.
 * Returns the supervisor's user id. Without an id: 403 APPROVAL_REQUIRED
 * with `requiredMessage`; a wrong, used, expired or too small one: 403
 * APPROVAL_INVALID.
 */
export async function useApproval(trx, req, { id, action, amount, usedFor, requiredMessage, requiredCode = 'APPROVAL_REQUIRED', invalidCode = 'APPROVAL_INVALID' }) {
  if (!id) throw new ApiError(403, requiredCode, requiredMessage);
  const approval = await trx('approvals')
    .where({ id: String(id), organization_id: req.organizationId, action, requested_by: req.user.id })
    .first();
  const stamp = now();
  if (!approval || approval.used_at || approval.expires_at <= stamp) {
    throw new ApiError(403, invalidCode, 'That approval has been used or has expired. Ask for it again.');
  }
  if (fromDb(approval.amount) < amount) {
    throw new ApiError(403, invalidCode, `The approval covers up to ${formatMoney(fromDb(approval.amount))}, not ${formatMoney(amount)}. Ask for it again.`);
  }
  const claimed = await trx('approvals').where({ id: approval.id }).whereNull('used_at').update({ used_at: stamp, used_for: usedFor });
  if (claimed === 0) throw new ApiError(403, invalidCode, 'That approval has been used. Ask for it again.');
  return approval.approved_by;
}
