import express from 'express';
import bcrypt from 'bcryptjs';
import db from '../config/database.js';
import { generateToken, authenticate } from '../middleware/auth.js';
import { getUserPermissions } from '../middleware/permissions.js';
import { generateId, now, successResponse, errorResponse, createAuditLog } from '../utils/helpers.js';
import { organizationForViewer } from '../utils/licenceKey.js';
import { minutesLocked, lockedMessage, recordFailedSignIn, CLEAR_LOCKOUT } from '../services/signInLockout.js';
import { passwordProblem } from '../constants/passwordRules.js';
import { branchOfThisPc } from '../services/cloudLink.js';

const router = express.Router();

/**
 * A user row as the app gets it: no password hash or lockout columns, and
 * password_reset_required as a boolean (SQLite gives back 1 or 0)
 */
export function userForApp(user) {
  const { password_hash: _hash, failed_sign_ins: _failures, locked_until: _locked, ...rest } = user;
  return { ...rest, password_reset_required: Boolean(Number(user.password_reset_required)) };
}

/**
 * The user as this PC works with them: on a branch's own PC (joined from the
 * cloud) everyone works in that PC's branch, whatever their own (owner's
 * decision 2026-12-08, middleware/tenant.js), so the app's pages ask for it
 */
function atThisPc(user) {
  const pcBranch = branchOfThisPc();
  return pcBranch ? { ...user, branch_id: pcBranch.id } : user;
}

const passwordChangeRequired = (user) => Boolean(Number(user?.password_reset_required));

// POST /api/v1/auth/login
router.post('/login', async (req, res, next) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Username and password are required'));
    }

    // Find user by username (case-insensitive)
    const found = await db('users')
      .where('username', username.toLowerCase())
      .where('is_active', 1)
      .first();

    if (!found) {
      return res.status(401).json(errorResponse('INVALID_CREDENTIALS', 'Invalid username or password'));
    }
    // Their branch here: the PC's on a branch's own PC (its audit entries too)
    const user = atThisPc(found);

    // Too many wrong passwords: refused, even the right one, until the lock ends
    const locked = minutesLocked(user);
    if (locked > 0) {
      return res.status(429).json(errorResponse('ACCOUNT_LOCKED', lockedMessage(locked)));
    }

    // Verify password
    const isValid = await bcrypt.compare(password, user.password_hash);
    if (!isValid) {
      const { failures, minutes } = await recordFailedSignIn(db, user.id);
      if (minutes > 0) {
        await createAuditLog(db, {
          organizationId: user.organization_id,
          userId: user.id,
          branchId: user.branch_id,
          entityType: 'user',
          entityId: user.id,
          action: 'sign_in_locked',
          description: `${failures} wrong passwords in a row for ${user.username}: no sign-in for ${minutes} minutes`,
          ipAddress: req.ip || req.connection?.remoteAddress,
          userAgent: req.headers['user-agent']
        });
        return res.status(429).json(errorResponse('ACCOUNT_LOCKED', lockedMessage(minutes)));
      }
      return res.status(401).json(errorResponse('INVALID_CREDENTIALS', 'Invalid username or password'));
    }

    // Generate token
    const token = generateToken(user.id);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(); // 24 hours

    // Create session
    await db('sessions').insert({
      id: generateId(),
      user_id: user.id,
      token,
      expires_at: expiresAt,
      created_at: now()
    });

    // Update last login; the wrong passwords before this one no longer count
    await db('users')
      .where('id', user.id)
      .update({ last_login_at: now(), ...CLEAR_LOCKOUT });

    // Get organization and branch info
    const organization = await db('organizations')
      .where('id', user.organization_id)
      .first();

    let branch = null;
    if (user.branch_id) {
      branch = await db('branches')
        .where('id', user.branch_id)
        .first();
    }

    // Create audit log for login
    await createAuditLog(db, {
      organizationId: user.organization_id,
      userId: user.id,
      branchId: user.branch_id,
      entityType: 'user',
      entityId: user.id,
      action: 'login',
      description: `User ${user.username} logged in`,
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.json(successResponse({
      token,
      user: userForApp(user),
      // Effective permissions (role defaults + per-user overrides) so the
      // app can show each role only what it may use
      permissions: await getUserPermissions(user.id, user.role),
      // The licence key only for admins
      organization: organizationForViewer(organization, user.role),
      branch
    }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/auth/logout
router.post('/logout', authenticate, async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    const token = authHeader?.split(' ')[1];

    if (token) {
      await db('sessions').where('token', token).delete();
    }

    // Create audit log for logout
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: req.branchId,
      entityType: 'user',
      entityId: req.user.id,
      action: 'logout',
      description: `User ${req.user.username} logged out`,
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.json(successResponse({ message: 'Logged out successfully' }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/auth/me
router.get('/me', authenticate, async (req, res, next) => {
  try {
    const found = await db('users')
      .where('id', req.user.id)
      .first();

    if (!found) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'User not found'));
    }
    const user = atThisPc(found);

    const organization = await db('organizations')
      .where('id', user.organization_id)
      .first();

    let branch = null;
    if (user.branch_id) {
      branch = await db('branches')
        .where('id', user.branch_id)
        .first();
    }

    res.json(successResponse({
      user: userForApp(user),
      permissions: await getUserPermissions(user.id, user.role),
      // The licence key only for admins
      organization: organizationForViewer(organization, user.role),
      branch
    }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/auth/change-password
router.post('/change-password', authenticate, async (req, res, next) => {
  try {
    const { current_password, new_password } = req.body;

    const user = await db('users').where('id', req.user.id).first();

    // The password rule (constants/passwordRules.js)
    const weakPassword = passwordProblem(new_password, { username: user?.username });
    if (weakPassword) {
      return res.status(400).json(errorResponse('WEAK_PASSWORD', weakPassword));
    }

    // A user who must change the password the administrator gave them has
    // just signed in with it, so they aren't asked for it again. Anyone else
    // confirms their current password.
    if (!passwordChangeRequired(user)) {
      if (!current_password) {
        return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Current and new password are required'));
      }
      const isValid = await bcrypt.compare(String(current_password), user.password_hash);
      if (!isValid) {
        return res.status(401).json(errorResponse('INVALID_PASSWORD', 'Current password is incorrect'));
      }
    }

    if (await bcrypt.compare(new_password, user.password_hash)) {
      return res.status(400).json(errorResponse('SAME_PASSWORD', 'Choose a password different from the current one'));
    }

    const password_hash = await bcrypt.hash(new_password, 10);

    await db('users')
      .where('id', req.user.id)
      .update({
        password_hash,
        password_reset_required: false,
        password_reset_at: now(),
        updated_at: now()
      });

    // Create audit log for password change
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: req.branchId,
      entityType: 'user',
      entityId: req.user.id,
      action: 'password_change',
      description: `User ${req.user.username} changed their password`,
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.json(successResponse({ message: 'Password changed successfully' }));
  } catch (error) {
    next(error);
  }
});

export default router;
