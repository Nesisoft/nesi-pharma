import db, { generateId, now } from './database/db';
import bcrypt from 'bcryptjs';
import { logAuditEvent, ENTITY_TYPES, ACTION_TYPES } from './auditTrail';

/**
 * User Service
 * Handles all user management operations
 */

// Available roles
export const USER_ROLES = {
  ADMIN: 'admin',
  PHARMACIST: 'pharmacist',
  TECHNICIAN: 'technician',
  CASHIER: 'cashier',
};

export const ROLE_LABELS = {
  admin: 'Administrator',
  pharmacist: 'Pharmacist',
  technician: 'Technician',
  cashier: 'Cashier',
};

export const ROLE_DESCRIPTIONS = {
  admin: 'Full access to all features',
  pharmacist: 'Sales, inventory, reports, prescriptions, customers',
  technician: 'Inventory management only',
  cashier: 'Point of Sale only',
};

// Get all users for an organization
export const getUsers = async (organizationId, options = {}) => {
  try {
    const { searchTerm, includeInactive = false } = options;

    let users = await db.users
      .where('organization_id')
      .equals(organizationId)
      .toArray();

    // Filter inactive users unless explicitly requested
    if (!includeInactive) {
      users = users.filter(u => u.is_active === 1);
    }

    // Filter by search term
    if (searchTerm) {
      const search = searchTerm.toLowerCase();
      users = users.filter(u =>
        u.username?.toLowerCase().includes(search) ||
        u.full_name?.toLowerCase().includes(search) ||
        u.email?.toLowerCase().includes(search)
      );
    }

    // Sort by created_at descending
    users.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    // Remove password_hash from results
    return users.map(({ password_hash, ...user }) => user);
  } catch (error) {
    console.error('Error getting users:', error);
    throw error;
  }
};

// Get a single user by ID
export const getUser = async (userId) => {
  try {
    const user = await db.users.get(userId);
    if (user) {
      const { password_hash, ...userData } = user;
      return userData;
    }
    return null;
  } catch (error) {
    console.error('Error getting user:', error);
    throw error;
  }
};

// Check if username is available
export const isUsernameAvailable = async (username, excludeUserId = null) => {
  try {
    const existingUser = await db.users
      .where('username')
      .equals(username)
      .first();

    if (!existingUser) return true;
    if (excludeUserId && existingUser.id === excludeUserId) return true;
    return false;
  } catch (error) {
    console.error('Error checking username:', error);
    throw error;
  }
};

// Check if email is available
export const isEmailAvailable = async (email, excludeUserId = null) => {
  try {
    if (!email) return true;

    const existingUser = await db.users
      .where('email')
      .equals(email)
      .first();

    if (!existingUser) return true;
    if (excludeUserId && existingUser.id === excludeUserId) return true;
    return false;
  } catch (error) {
    console.error('Error checking email:', error);
    throw error;
  }
};

// Create a new user
export const createUser = async (organizationId, branchId, userData, currentUserId = null) => {
  try {
    // Validate required fields
    if (!userData.username || !userData.password) {
      throw new Error('Username and password are required');
    }

    // Check if username is available
    const usernameAvailable = await isUsernameAvailable(userData.username);
    if (!usernameAvailable) {
      throw new Error('Username already exists');
    }

    // Check if email is available
    if (userData.email) {
      const emailAvailable = await isEmailAvailable(userData.email);
      if (!emailAvailable) {
        throw new Error('Email already exists');
      }
    }

    // Hash password
    const password_hash = await bcrypt.hash(userData.password, 10);

    const user = {
      id: generateId(),
      organization_id: organizationId,
      branch_id: branchId,
      username: userData.username.toLowerCase().trim(),
      email: userData.email?.toLowerCase().trim() || null,
      password_hash,
      full_name: userData.full_name?.trim() || null,
      role: userData.role || USER_ROLES.CASHIER,
      is_active: 1,
      last_login_at: null,
      created_at: now(),
      updated_at: now(),
    };

    await db.users.add(user);

    // Log user creation
    await logAuditEvent({
      organizationId,
      branchId,
      userId: currentUserId || user.id, // If no currentUser, use the created user's ID
      entityType: ENTITY_TYPES.USER,
      entityId: user.id,
      action: ACTION_TYPES.CREATE,
      description: `Created user: ${user.username} (${ROLE_LABELS[user.role]})`,
      newValues: {
        username: user.username,
        email: user.email,
        full_name: user.full_name,
        role: user.role,
        is_active: user.is_active,
        // Don't log password_hash for security
      },
    });

    // Return user without password_hash
    const { password_hash: _, ...userWithoutPassword } = user;
    return userWithoutPassword;
  } catch (error) {
    console.error('Error creating user:', error);
    throw error;
  }
};

// Update a user
export const updateUser = async (userId, userData, currentUserId = null) => {
  try {
    const existingUser = await db.users.get(userId);
    if (!existingUser) {
      throw new Error('User not found');
    }

    // Check if username is available (if changed)
    if (userData.username && userData.username !== existingUser.username) {
      const usernameAvailable = await isUsernameAvailable(userData.username, userId);
      if (!usernameAvailable) {
        throw new Error('Username already exists');
      }
    }

    // Check if email is available (if changed)
    if (userData.email && userData.email !== existingUser.email) {
      const emailAvailable = await isEmailAvailable(userData.email, userId);
      if (!emailAvailable) {
        throw new Error('Email already exists');
      }
    }

    const updates = {
      updated_at: now(),
    };

    // Only update provided fields
    if (userData.username !== undefined) {
      updates.username = userData.username.toLowerCase().trim();
    }
    if (userData.email !== undefined) {
      updates.email = userData.email?.toLowerCase().trim() || null;
    }
    if (userData.full_name !== undefined) {
      updates.full_name = userData.full_name?.trim() || null;
    }
    if (userData.phone !== undefined) {
      updates.phone = userData.phone?.trim() || null;
    }
    if (userData.role !== undefined) {
      updates.role = userData.role;
    }

    await db.users.update(userId, updates);

    // Get updated user
    const updatedUser = await getUser(userId);

    // Log user update with old and new values
    await logAuditEvent({
      organizationId: existingUser.organization_id,
      branchId: existingUser.branch_id,
      userId: currentUserId || userId,
      entityType: ENTITY_TYPES.USER,
      entityId: userId,
      action: ACTION_TYPES.UPDATE,
      description: `Updated user: ${updatedUser.username}`,
      oldValues: {
        username: existingUser.username,
        email: existingUser.email,
        full_name: existingUser.full_name,
        phone: existingUser.phone,
        role: existingUser.role,
      },
      newValues: {
        username: updatedUser.username,
        email: updatedUser.email,
        full_name: updatedUser.full_name,
        phone: updatedUser.phone,
        role: updatedUser.role,
      },
    });

    return updatedUser;
  } catch (error) {
    console.error('Error updating user:', error);
    throw error;
  }
};

// Reset user password (admin function)
export const resetUserPassword = async (userId, newPassword, currentUserId = null) => {
  try {
    if (!newPassword || newPassword.length < 6) {
      throw new Error('Password must be at least 6 characters');
    }

    const user = await db.users.get(userId);
    if (!user) {
      throw new Error('User not found');
    }

    const password_hash = await bcrypt.hash(newPassword, 10);

    await db.users.update(userId, {
      password_hash,
      updated_at: now(),
    });

    // Log password reset (admin action) - NEVER log the actual password
    await logAuditEvent({
      organizationId: user.organization_id,
      branchId: user.branch_id,
      userId: currentUserId || userId,
      entityType: ENTITY_TYPES.USER,
      entityId: userId,
      action: ACTION_TYPES.UPDATE,
      description: `Admin reset password for user: ${user.username}`,
      metadata: {
        resetBy: currentUserId ? 'admin' : 'self',
        resetAt: now(),
        // SECURITY: Never log actual passwords
      },
    });

    return true;
  } catch (error) {
    console.error('Error resetting password:', error);
    throw error;
  }
};

// Toggle user active status
export const toggleUserStatus = async (userId, currentUserId = null) => {
  try {
    const user = await db.users.get(userId);
    if (!user) {
      throw new Error('User not found');
    }

    const newStatus = user.is_active === 1 ? 0 : 1;

    await db.users.update(userId, {
      is_active: newStatus,
      updated_at: now(),
    });

    // Log status change
    await logAuditEvent({
      organizationId: user.organization_id,
      branchId: user.branch_id,
      userId: currentUserId || userId,
      entityType: ENTITY_TYPES.USER,
      entityId: userId,
      action: ACTION_TYPES.UPDATE,
      description: `${newStatus === 1 ? 'Activated' : 'Deactivated'} user: ${user.username}`,
      oldValues: { is_active: user.is_active },
      newValues: { is_active: newStatus },
    });

    return newStatus;
  } catch (error) {
    console.error('Error toggling user status:', error);
    throw error;
  }
};

// Activate user
export const activateUser = async (userId, currentUserId = null) => {
  try {
    const user = await db.users.get(userId);
    if (!user) {
      throw new Error('User not found');
    }

    await db.users.update(userId, {
      is_active: 1,
      updated_at: now(),
    });

    // Log activation
    await logAuditEvent({
      organizationId: user.organization_id,
      branchId: user.branch_id,
      userId: currentUserId || userId,
      entityType: ENTITY_TYPES.USER,
      entityId: userId,
      action: ACTION_TYPES.UPDATE,
      description: `Activated user: ${user.username}`,
      oldValues: { is_active: user.is_active },
      newValues: { is_active: 1 },
    });

    return true;
  } catch (error) {
    console.error('Error activating user:', error);
    throw error;
  }
};

// Deactivate user
export const deactivateUser = async (userId, currentUserId = null) => {
  try {
    const user = await db.users.get(userId);
    if (!user) {
      throw new Error('User not found');
    }

    await db.users.update(userId, {
      is_active: 0,
      updated_at: now(),
    });

    // Log deactivation
    await logAuditEvent({
      organizationId: user.organization_id,
      branchId: user.branch_id,
      userId: currentUserId || userId,
      entityType: ENTITY_TYPES.USER,
      entityId: userId,
      action: ACTION_TYPES.UPDATE,
      description: `Deactivated user: ${user.username}`,
      oldValues: { is_active: user.is_active },
      newValues: { is_active: 0 },
    });

    return true;
  } catch (error) {
    console.error('Error deactivating user:', error);
    throw error;
  }
};

// Delete user (soft delete - just deactivates)
export const deleteUser = async (userId, currentUserId) => {
  try {
    // Prevent self-deletion
    if (userId === currentUserId) {
      throw new Error('You cannot delete your own account');
    }

    const user = await db.users.get(userId);
    if (!user) {
      throw new Error('User not found');
    }

    await db.users.update(userId, {
      is_active: 0,
      updated_at: now(),
    });

    // Log deletion (soft delete)
    await logAuditEvent({
      organizationId: user.organization_id,
      branchId: user.branch_id,
      userId: currentUserId,
      entityType: ENTITY_TYPES.USER,
      entityId: userId,
      action: ACTION_TYPES.DELETE,
      description: `Deleted user: ${user.username}`,
      oldValues: {
        username: user.username,
        email: user.email,
        full_name: user.full_name,
        role: user.role,
        is_active: user.is_active,
      },
    });

    return true;
  } catch (error) {
    console.error('Error deleting user:', error);
    throw error;
  }
};

// Get user statistics
export const getUserStats = async (userId, branchId) => {
  try {
    // Get sales created by this user
    const sales = await db.sales
      .where('branch_id')
      .equals(branchId)
      .filter(sale => sale.created_by === userId && sale.status === 'completed')
      .toArray();

    const totalSales = sales.length;
    const totalRevenue = sales.reduce((sum, sale) => sum + (sale.total_amount || 0), 0);
    const averageSale = totalSales > 0 ? totalRevenue / totalSales : 0;

    // Get today's sales
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todaySales = sales.filter(sale => new Date(sale.sale_date) >= today);
    const todayRevenue = todaySales.reduce((sum, sale) => sum + (sale.total_amount || 0), 0);

    return {
      totalSales,
      totalRevenue,
      averageSale,
      todaySales: todaySales.length,
      todayRevenue,
    };
  } catch (error) {
    console.error('Error getting user stats:', error);
    throw error;
  }
};

// Count active users for an organization
export const countActiveUsers = async (organizationId) => {
  try {
    const count = await db.users
      .where('organization_id')
      .equals(organizationId)
      .filter(u => u.is_active === 1)
      .count();
    return count;
  } catch (error) {
    console.error('Error counting users:', error);
    throw error;
  }
};

// Update user password (user self-service)
export const updateUserPassword = async (userId, { currentPassword, newPassword }) => {
  try {
    if (!currentPassword || !newPassword) {
      throw new Error('Current password and new password are required');
    }

    if (newPassword.length < 6) {
      throw new Error('Password must be at least 6 characters');
    }

    const user = await db.users.get(userId);
    if (!user) {
      throw new Error('User not found');
    }

    // Verify current password
    const isValidPassword = await bcrypt.compare(currentPassword, user.password_hash);
    if (!isValidPassword) {
      throw new Error('Current password is incorrect');
    }

    // Hash new password
    const password_hash = await bcrypt.hash(newPassword, 10);

    await db.users.update(userId, {
      password_hash,
      updated_at: now(),
    });

    // Log password change
    await logAuditEvent({
      organizationId: user.organization_id,
      branchId: user.branch_id,
      userId,
      entityType: ENTITY_TYPES.USER,
      entityId: userId,
      action: ACTION_TYPES.UPDATE,
      description: `User ${user.username} changed their password`,
      metadata: {
        changedAt: now(),
        // SECURITY: Never log actual passwords
      },
    });

    return true;
  } catch (error) {
    console.error('Error updating password:', error);
    throw error;
  }
};

export default {
  USER_ROLES,
  ROLE_LABELS,
  ROLE_DESCRIPTIONS,
  getUsers,
  getUser,
  isUsernameAvailable,
  isEmailAvailable,
  createUser,
  updateUser,
  updateUserPassword,
  resetUserPassword,
  toggleUserStatus,
  activateUser,
  deactivateUser,
  deleteUser,
  getUserStats,
  countActiveUsers,
};
