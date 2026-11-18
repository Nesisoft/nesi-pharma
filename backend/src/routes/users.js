import express from 'express';
import bcrypt from 'bcryptjs';
import db from '../config/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { generateId, now, successResponse, errorResponse, paginatedResponse, createAuditLog, handleRouteError } from '../utils/helpers.js';
import { parseListQuery, applySort, parseActiveFilter, whereSearch, queryText } from '../utils/listQuery.js';
import {
  ROLE_DEFAULT_PERMISSIONS,
  ALL_PERMISSIONS,
  VALID_ROLES,
  getEffectivePermissions,
  computePermissionsDiff,
  validatePermissions
} from '../constants/permissions.js';
import { clearPermissionCache, loadPermissions, hasPermission } from '../middleware/permissions.js';
import { isOrganizationBranch } from '../services/branchWrites.js';

const router = express.Router();

const UNKNOWN_BRANCH = 'Choose one of your pharmacy\'s branches for this user';

router.use(authenticate);
router.use(tenantIsolation);
router.use(loadPermissions);

// Staff records are visible to users.view; everyone may read their own
const canViewUser = (req, userId) => hasPermission(req, 'users.view') || req.user.id === userId;

const USER_SORTS = {
  name: { columns: ['full_name COLLATE NOCASE', 'id'], order: 'asc' },
  username: { columns: ['username COLLATE NOCASE', 'id'], order: 'asc' },
  created_at: { columns: ['created_at', 'id'], order: 'desc' },
  last_login_at: { columns: ['last_login_at', 'id'], order: 'desc' },
};

// GET /api/v1/users/summary - the Users page cards, over every user of the
// organization: all, active, active administrators, and signed in since
// midnight (this PC's day). Before /:id.
router.get('/summary', async (req, res, next) => {
  if (!hasPermission(req, 'users.view')) {
    return res.status(403).json(errorResponse('FORBIDDEN', 'Insufficient permissions. Required: users.view'));
  }
  try {
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    const row = await db('users')
      .where('organization_id', req.organizationId)
      .first(
        db.raw('COUNT(*) AS total'),
        db.raw('SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS active'),
        db.raw("SUM(CASE WHEN is_active = 1 AND role = 'admin' THEN 1 ELSE 0 END) AS admins"),
        db.raw('SUM(CASE WHEN last_login_at >= ? THEN 1 ELSE 0 END) AS signed_in_today', [midnight.toISOString()])
      );
    res.json(successResponse({
      total: Number(row?.total) || 0,
      active: Number(row?.active) || 0,
      admins: Number(row?.admins) || 0,
      signedInToday: Number(row?.signed_in_today) || 0,
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/users - ?search= (name, username, email, phone), ?role=,
// ?branch_id=, ?status=active|inactive|all (default all)
router.get('/', async (req, res, next) => {
  if (!hasPermission(req, 'users.view')) {
    return res.status(403).json(errorResponse('FORBIDDEN', 'Insufficient permissions. Required: users.view'));
  }
  try {
    const list = parseListQuery(req.query, { sorts: USER_SORTS, defaultSort: 'name' });

    const query = db('users').where('organization_id', req.organizationId);
    const role = queryText(req.query.role);
    if (role) query.where('role', role);
    const branchId = queryText(req.query.branch_id);
    if (branchId) query.where('branch_id', branchId);
    // ?status=active|inactive|all, or the older ?is_active=1|0 or
    // ?include_inactive=false (active only) / true (everyone)
    const includeInactive = queryText(req.query.include_inactive);
    const olderFilter = includeInactive && !queryText(req.query.status) && !queryText(req.query.is_active);
    const active = olderFilter ? (includeInactive === 'false' ? 1 : null) : parseActiveFilter(req.query);
    if (active !== null) query.where('is_active', active);
    whereSearch(query, ['full_name', 'username', 'email', 'phone'], list.search);

    const { count } = await query.clone().count('* as count').first();
    const users = await applySort(query, USER_SORTS, list)
      .select('id', 'organization_id', 'branch_id', 'username', 'email', 'full_name', 'phone', 'role', 'is_active', 'last_login_at', 'created_at', 'updated_at')
      .limit(list.limit)
      .offset(list.offset);

    res.json(paginatedResponse(users, Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/users/:id
router.get('/:id', async (req, res, next) => {
  if (!canViewUser(req, req.params.id)) {
    return res.status(403).json(errorResponse('FORBIDDEN', 'Insufficient permissions. Required: users.view'));
  }
  try {
    const user = await db('users')
      .where('id', req.params.id)
      .where('organization_id', req.organizationId)
      .select('id', 'organization_id', 'branch_id', 'username', 'email', 'full_name', 'phone', 'role', 'is_active', 'last_login_at', 'created_at', 'updated_at')
      .first();

    if (!user) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'User not found'));
    }

    res.json(successResponse(user));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/users
router.post('/', requireRole('admin'), async (req, res, next) => {
  try {
    const { username, password, email, full_name, phone, role, branch_id, permissions } = req.body;

    if (!username || !password) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Username and password are required'));
    }

    if (!VALID_ROLES.includes(role)) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Invalid role'));
    }

    // Validate custom permissions if provided
    if (permissions && Array.isArray(permissions) && permissions.length > 0) {
      const validation = validatePermissions(permissions);
      if (!validation.valid) {
        return res.status(400).json(errorResponse('VALIDATION_ERROR', `Invalid permissions: ${validation.invalid.join(', ')}`));
      }
    }

    // Check if username exists
    const existing = await db('users')
      .where('username', username.toLowerCase())
      .where('organization_id', req.organizationId)
      .first();

    if (existing) {
      return res.status(400).json(errorResponse('DUPLICATE', 'Username already exists'));
    }

    const password_hash = await bcrypt.hash(password, 10);

    // Staff without a branch can't sell or open a till, so default to the
    // main branch when none is chosen. A chosen branch must be one of the
    // organization's: a user in a branch that doesn't exist can't sell.
    let assignedBranchId = branch_id || null;
    if (assignedBranchId && !(await isOrganizationBranch(db, req.organizationId, assignedBranchId))) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', UNKNOWN_BRANCH));
    }
    if (!assignedBranchId) {
      const mainBranch = await db('branches')
        .where('organization_id', req.organizationId)
        .orderBy('is_main', 'desc')
        .orderBy('created_at', 'asc')
        .first();
      assignedBranchId = mainBranch?.id || null;
    }

    const user = {
      id: generateId(),
      organization_id: req.organizationId,
      branch_id: assignedBranchId,
      username: username.toLowerCase(),
      email: email?.toLowerCase() || null,
      password_hash,
      full_name: full_name || null,
      phone: phone || null,
      role,
      is_active: 1,
      password_reset_required: true,
      created_at: now(),
      updated_at: now()
    };

    await db('users').insert(user);

    // Handle custom permissions (diff storage)
    let permissionDiff = [];
    if (permissions && Array.isArray(permissions) && permissions.length > 0) {
      // Compute diff from role defaults
      permissionDiff = computePermissionsDiff(role, permissions);

      // Only store if there are differences from defaults
      if (permissionDiff.length > 0) {
        const permissionEntries = permissionDiff.map(d => ({
          id: generateId(),
          user_id: user.id,
          permission: d.permission,
          granted: d.granted ? 1 : 0,
        }));
        await db('user_permissions').insert(permissionEntries);
      }
    }

    // Audit log for user creation
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: req.branchId,
      entityType: 'user',
      entityId: user.id,
      action: 'create',
      description: `Created user ${user.username} with role ${user.role}`,
      newValues: {
        username: user.username,
        role: user.role,
        full_name: user.full_name,
        customPermissions: permissionDiff.length > 0 ? permissionDiff : 'using role defaults'
      },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    const { password_hash: _, ...userWithoutPassword } = user;

    res.status(201).json(successResponse({
      ...userWithoutPassword,
      permissions: permissions && permissions.length > 0 ? permissions : ROLE_DEFAULT_PERMISSIONS[role],
    }));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/users/:id
router.put('/:id', requireRole('admin'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { email, full_name, phone, role, branch_id, is_active, password } = req.body;

    const existing = await db('users')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'User not found'));
    }

    if (role !== undefined && !VALID_ROLES.includes(role)) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Invalid role'));
    }

    // A user's branch must be one of the organization's (a user without one,
    // or in one that doesn't exist, can't sell or open a till)
    if (branch_id !== undefined && !(await isOrganizationBranch(db, req.organizationId, branch_id))) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', UNKNOWN_BRANCH));
    }

    // The owner account created during setup must stay an active admin, so
    // the pharmacy can never be locked out of its own system
    const changesAccess = (role !== undefined && role !== existing.role) ||
      (is_active !== undefined && !is_active);
    if (changesAccess && (existing.is_deletable === 0 || existing.is_deletable === false)) {
      return res.status(403).json(errorResponse('FORBIDDEN', 'The owner account cannot be demoted or deactivated'));
    }

    const updates = { updated_at: now() };
    if (email !== undefined) updates.email = email?.toLowerCase() || null;
    if (full_name !== undefined) updates.full_name = full_name;
    if (phone !== undefined) updates.phone = phone;
    if (role !== undefined) updates.role = role;
    if (branch_id !== undefined) updates.branch_id = branch_id;
    if (is_active !== undefined) updates.is_active = is_active ? 1 : 0;

    if (password) {
      updates.password_hash = await bcrypt.hash(password, 10);
      updates.password_reset_required = true;
    }

    await db('users').where('id', id).update(updates);
    if (changesAccess) {
      clearPermissionCache(id);
    }

    const user = await db('users')
      .where('id', id)
      .select('id', 'organization_id', 'branch_id', 'username', 'email', 'full_name', 'phone', 'role', 'is_active', 'created_at', 'updated_at')
      .first();

    // Audit log for user update
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: req.branchId,
      entityType: 'user',
      entityId: id,
      action: 'update',
      description: `Updated user ${existing.username}`,
      oldValues: { role: existing.role, is_active: existing.is_active },
      newValues: updates,
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.json(successResponse(user));
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/users/:id (soft delete)
router.delete('/:id', requireRole('admin'), async (req, res, next) => {
  try {
    const { id } = req.params;

    // Prevent self-deletion
    if (id === req.user.id) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Cannot delete your own account'));
    }

    const existing = await db('users')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'User not found'));
    }

    // Prevent deletion of protected users (first admin created during setup)
    if (existing.is_deletable === 0) {
      return res.status(403).json(errorResponse('FORBIDDEN', 'This user account cannot be deleted or deactivated'));
    }

    await db('users').where('id', id).update({ is_active: 0, updated_at: now() });

    // Invalidate all sessions
    await db('sessions').where('user_id', id).delete();

    // Audit log for user deactivation
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: req.branchId,
      entityType: 'user',
      entityId: id,
      action: 'deactivate',
      description: `Deactivated user ${existing.username}`,
      oldValues: { is_active: 1 },
      newValues: { is_active: 0 },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.json(successResponse({ message: 'User deactivated successfully' }));
  } catch (error) {
    next(error);
  }
});

// ============================================
// PERMISSION MANAGEMENT ENDPOINTS
// ============================================

// GET /api/v1/users/:id/permissions - Get user's effective permissions
router.get('/:id/permissions', async (req, res, next) => {
  if (!canViewUser(req, req.params.id)) {
    return res.status(403).json(errorResponse('FORBIDDEN', 'Insufficient permissions. Required: users.view'));
  }
  try {
    const { id } = req.params;

    // Get the user to verify they exist and get their role
    const user = await db('users')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .select('id', 'role')
      .first();

    if (!user) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'User not found'));
    }

    // Get custom permissions from database (diff from role defaults)
    const customPermissions = await db('user_permissions')
      .where('user_id', id)
      .select('permission', 'granted');

    // Calculate effective permissions
    const permissions = getEffectivePermissions(user.role, customPermissions);

    // Check if user has custom permissions (not just defaults)
    const hasCustom = customPermissions.length > 0;

    res.json(successResponse({
      permissions,
      role: user.role,
      roleDefaults: ROLE_DEFAULT_PERMISSIONS[user.role] || [],
      hasCustomPermissions: hasCustom,
    }));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/users/:id/permissions - Set user's permissions (admin only)
router.put('/:id/permissions', requireRole('admin'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { permissions } = req.body;

    if (!Array.isArray(permissions)) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Permissions must be an array'));
    }

    // Validate all permissions
    const validation = validatePermissions(permissions);
    if (!validation.valid) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', `Invalid permissions: ${validation.invalid.join(', ')}`));
    }

    // Get the user to verify they exist and get their role
    const user = await db('users')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .select('id', 'role', 'username')
      .first();

    if (!user) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'User not found'));
    }

    // Compute diff from role defaults
    const diff = computePermissionsDiff(user.role, permissions);

    // Delete existing custom permissions
    await db('user_permissions').where('user_id', id).delete();

    // Insert new diff (only if there are differences from defaults)
    if (diff.length > 0) {
      const permissionEntries = diff.map(d => ({
        id: generateId(),
        user_id: id,
        permission: d.permission,
        granted: d.granted ? 1 : 0,
      }));
      await db('user_permissions').insert(permissionEntries);
    }

    // Clear permission cache for this user
    clearPermissionCache(id);

    // Audit log
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: req.branchId,
      entityType: 'user_permissions',
      entityId: id,
      action: 'update',
      description: `Updated permissions for user ${user.username}`,
      newValues: { permissions, customizations: diff },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.json(successResponse({
      message: 'Permissions updated successfully',
      permissions,
      customizations: diff.length,
    }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/users/:id/permissions/reset - Reset to role defaults (admin only)
router.post('/:id/permissions/reset', requireRole('admin'), async (req, res, next) => {
  try {
    const { id } = req.params;

    // Get the user to verify they exist
    const user = await db('users')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .select('id', 'role', 'username')
      .first();

    if (!user) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'User not found'));
    }

    // Delete all custom permissions (user will now use role defaults)
    const deletedCount = await db('user_permissions').where('user_id', id).delete();

    // Clear permission cache for this user
    clearPermissionCache(id);

    // Audit log
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: req.branchId,
      entityType: 'user_permissions',
      entityId: id,
      action: 'reset',
      description: `Reset permissions to defaults for user ${user.username}`,
      oldValues: { customPermissionsRemoved: deletedCount },
      newValues: { permissions: ROLE_DEFAULT_PERMISSIONS[user.role] },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.json(successResponse({
      message: 'Permissions reset to role defaults',
      permissions: ROLE_DEFAULT_PERMISSIONS[user.role] || [],
    }));
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/users/:id/permissions - Alias for reset (frontend compatibility)
router.delete('/:id/permissions', requireRole('admin'), async (req, res, next) => {
  // Redirect to reset endpoint
  req.url = `/${req.params.id}/permissions/reset`;
  router.handle(req, res, next);
});

export default router;
