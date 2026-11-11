import express from 'express';
import bcrypt from 'bcryptjs';
import db from '../config/database.js';
import { generateToken, authenticate } from '../middleware/auth.js';
import { getUserPermissions } from '../middleware/permissions.js';
import { generateId, now, successResponse, errorResponse, createAuditLog } from '../utils/helpers.js';
import { organizationForViewer } from '../utils/licenceKey.js';

const router = express.Router();

// POST /api/v1/auth/login
router.post('/login', async (req, res, next) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Username and password are required'));
    }

    // Find user by username (case-insensitive)
    const user = await db('users')
      .where('username', username.toLowerCase())
      .where('is_active', 1)
      .first();

    if (!user) {
      return res.status(401).json(errorResponse('INVALID_CREDENTIALS', 'Invalid username or password'));
    }

    // Verify password
    const isValid = await bcrypt.compare(password, user.password_hash);
    if (!isValid) {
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

    // Update last login
    await db('users')
      .where('id', user.id)
      .update({ last_login_at: now() });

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

    // Remove password hash from response
    const { password_hash, ...userWithoutPassword } = user;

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
      user: userWithoutPassword,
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
    const user = await db('users')
      .where('id', req.user.id)
      .first();

    if (!user) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'User not found'));
    }

    const organization = await db('organizations')
      .where('id', user.organization_id)
      .first();

    let branch = null;
    if (user.branch_id) {
      branch = await db('branches')
        .where('id', user.branch_id)
        .first();
    }

    const { password_hash, ...userWithoutPassword } = user;

    res.json(successResponse({
      user: userWithoutPassword,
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

    if (!current_password || !new_password) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Current and new password are required'));
    }

    if (new_password.length < 6) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'New password must be at least 6 characters'));
    }

    const user = await db('users').where('id', req.user.id).first();

    const isValid = await bcrypt.compare(current_password, user.password_hash);
    if (!isValid) {
      return res.status(401).json(errorResponse('INVALID_PASSWORD', 'Current password is incorrect'));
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
