import db, { generateId, now } from './database/db';

/**
 * Permissions Service
 * Handles granular role-based access control
 */

// All available permissions grouped by module
export const PERMISSIONS = {
  // Dashboard
  DASHBOARD: {
    VIEW: 'dashboard.view',
    VIEW_ANALYTICS: 'dashboard.view_analytics',
  },

  // Point of Sale
  POS: {
    ACCESS: 'pos.access',
    PROCESS_SALE: 'pos.process_sale',
    APPLY_DISCOUNT: 'pos.apply_discount',
    HOLD_CART: 'pos.hold_cart',
  },

  // Sales
  SALES: {
    VIEW: 'sales.view',
    VIEW_ALL: 'sales.view_all', // View all users' sales
    EXPORT: 'sales.export',
    PROCESS_REFUND: 'sales.process_refund',
  },

  // Products
  PRODUCTS: {
    VIEW: 'products.view',
    CREATE: 'products.create',
    EDIT: 'products.edit',
    DELETE: 'products.delete',
    MANAGE_CATEGORIES: 'products.manage_categories',
  },

  // Inventory
  INVENTORY: {
    VIEW: 'inventory.view',
    ADD_STOCK: 'inventory.add_stock',
    ADJUST_STOCK: 'inventory.adjust_stock',
    VIEW_COST_PRICES: 'inventory.view_cost_prices',
    MANAGE_BATCHES: 'inventory.manage_batches',
  },

  // Suppliers
  SUPPLIERS: {
    VIEW: 'suppliers.view',
    CREATE: 'suppliers.create',
    EDIT: 'suppliers.edit',
    DELETE: 'suppliers.delete',
  },

  // Customers
  CUSTOMERS: {
    VIEW: 'customers.view',
    CREATE: 'customers.create',
    EDIT: 'customers.edit',
    DELETE: 'customers.delete',
    VIEW_PURCHASE_HISTORY: 'customers.view_purchase_history',
  },

  // Prescriptions
  PRESCRIPTIONS: {
    VIEW: 'prescriptions.view',
    CREATE: 'prescriptions.create',
    EDIT: 'prescriptions.edit',
    DELETE: 'prescriptions.delete',
    DISPENSE: 'prescriptions.dispense',
  },

  // Reports
  REPORTS: {
    VIEW_BASIC: 'reports.view_basic',
    VIEW_ADVANCED: 'reports.view_advanced',
    VIEW_FINANCIAL: 'reports.view_financial',
    EXPORT: 'reports.export',
  },

  // Users
  USERS: {
    VIEW: 'users.view',
    CREATE: 'users.create',
    EDIT: 'users.edit',
    DELETE: 'users.delete',
    RESET_PASSWORD: 'users.reset_password',
    MANAGE_PERMISSIONS: 'users.manage_permissions',
  },

  // Settings
  SETTINGS: {
    VIEW: 'settings.view',
    EDIT_GENERAL: 'settings.edit_general',
    EDIT_RECEIPT: 'settings.edit_receipt',
    MANAGE_FEATURES: 'settings.manage_features',
  },

  // Audit
  AUDIT: {
    VIEW_LOGS: 'audit.view_logs',
  },
};

// Flatten permissions for easy lookup
export const ALL_PERMISSIONS = Object.values(PERMISSIONS).flatMap(
  module => Object.values(module)
);

// Permission labels for UI display
export const PERMISSION_LABELS = {
  // Dashboard
  'dashboard.view': 'View Dashboard',
  'dashboard.view_analytics': 'View Analytics & Charts',

  // POS
  'pos.access': 'Access Point of Sale',
  'pos.process_sale': 'Process Sales',
  'pos.apply_discount': 'Apply Discounts',
  'pos.hold_cart': 'Hold/Retrieve Carts',

  // Sales
  'sales.view': 'View Sales History',
  'sales.view_all': 'View All Users\' Sales',
  'sales.export': 'Export Sales Data',
  'sales.process_refund': 'Process Refunds',

  // Products
  'products.view': 'View Products',
  'products.create': 'Create Products',
  'products.edit': 'Edit Products',
  'products.delete': 'Delete Products',
  'products.manage_categories': 'Manage Categories',

  // Inventory
  'inventory.view': 'View Inventory',
  'inventory.add_stock': 'Add Stock',
  'inventory.adjust_stock': 'Adjust Stock Levels',
  'inventory.view_cost_prices': 'View Cost Prices',
  'inventory.manage_batches': 'Manage Batches & Expiry',

  // Suppliers
  'suppliers.view': 'View Suppliers',
  'suppliers.create': 'Create Suppliers',
  'suppliers.edit': 'Edit Suppliers',
  'suppliers.delete': 'Delete Suppliers',

  // Customers
  'customers.view': 'View Customers',
  'customers.create': 'Create Customers',
  'customers.edit': 'Edit Customers',
  'customers.delete': 'Delete Customers',
  'customers.view_purchase_history': 'View Customer Purchase History',

  // Prescriptions
  'prescriptions.view': 'View Prescriptions',
  'prescriptions.create': 'Create Prescriptions',
  'prescriptions.edit': 'Edit Prescriptions',
  'prescriptions.delete': 'Delete Prescriptions',
  'prescriptions.dispense': 'Dispense Prescriptions',

  // Reports
  'reports.view_basic': 'View Basic Reports',
  'reports.view_advanced': 'View Advanced Reports',
  'reports.view_financial': 'View Financial Reports',
  'reports.export': 'Export Reports',

  // Users
  'users.view': 'View Users',
  'users.create': 'Create Users',
  'users.edit': 'Edit Users',
  'users.delete': 'Delete/Deactivate Users',
  'users.reset_password': 'Reset User Passwords',
  'users.manage_permissions': 'Manage User Permissions',

  // Settings
  'settings.view': 'View Settings',
  'settings.edit_general': 'Edit General Settings',
  'settings.edit_receipt': 'Edit Receipt Settings',
  'settings.manage_features': 'Manage Feature Flags',

  // Audit
  'audit.view_logs': 'View Audit Logs',
};

// Permission groups for organized display
export const PERMISSION_GROUPS = {
  'Dashboard': ['dashboard.view', 'dashboard.view_analytics'],
  'Point of Sale': ['pos.access', 'pos.process_sale', 'pos.apply_discount', 'pos.hold_cart'],
  'Sales': ['sales.view', 'sales.view_all', 'sales.export', 'sales.process_refund'],
  'Products': ['products.view', 'products.create', 'products.edit', 'products.delete', 'products.manage_categories'],
  'Inventory': ['inventory.view', 'inventory.add_stock', 'inventory.adjust_stock', 'inventory.view_cost_prices', 'inventory.manage_batches'],
  'Suppliers': ['suppliers.view', 'suppliers.create', 'suppliers.edit', 'suppliers.delete'],
  'Customers': ['customers.view', 'customers.create', 'customers.edit', 'customers.delete', 'customers.view_purchase_history'],
  'Prescriptions': ['prescriptions.view', 'prescriptions.create', 'prescriptions.edit', 'prescriptions.delete', 'prescriptions.dispense'],
  'Reports': ['reports.view_basic', 'reports.view_advanced', 'reports.view_financial', 'reports.export'],
  'User Management': ['users.view', 'users.create', 'users.edit', 'users.delete', 'users.reset_password', 'users.manage_permissions'],
  'Settings': ['settings.view', 'settings.edit_general', 'settings.edit_receipt', 'settings.manage_features'],
  'Audit': ['audit.view_logs'],
};

// Default permissions for each role
export const ROLE_DEFAULT_PERMISSIONS = {
  admin: ALL_PERMISSIONS, // Admin has all permissions

  pharmacist: [
    // Dashboard
    'dashboard.view',
    'dashboard.view_analytics',
    // POS
    'pos.access',
    'pos.process_sale',
    'pos.apply_discount',
    'pos.hold_cart',
    // Sales
    'sales.view',
    'sales.view_all',
    'sales.export',
    'sales.process_refund',
    // Products
    'products.view',
    'products.create',
    'products.edit',
    // Inventory
    'inventory.view',
    'inventory.add_stock',
    'inventory.adjust_stock',
    'inventory.view_cost_prices',
    'inventory.manage_batches',
    // Suppliers
    'suppliers.view',
    // Customers
    'customers.view',
    'customers.create',
    'customers.edit',
    'customers.view_purchase_history',
    // Prescriptions
    'prescriptions.view',
    'prescriptions.create',
    'prescriptions.edit',
    'prescriptions.dispense',
    // Reports
    'reports.view_basic',
    'reports.view_advanced',
    'reports.export',
    // Settings
    'settings.view',
  ],

  technician: [
    // Dashboard
    'dashboard.view',
    // Products
    'products.view',
    'products.create',
    'products.edit',
    // Inventory
    'inventory.view',
    'inventory.add_stock',
    'inventory.adjust_stock',
    'inventory.manage_batches',
    // Suppliers
    'suppliers.view',
    // Reports
    'reports.view_basic',
    // Settings
    'settings.view',
  ],

  cashier: [
    // Dashboard
    'dashboard.view',
    // POS
    'pos.access',
    'pos.process_sale',
    'pos.hold_cart',
    // Sales
    'sales.view',
    // Products
    'products.view',
    // Inventory (view only)
    'inventory.view',
    // Customers
    'customers.view',
    'customers.create',
  ],
};

// Get permissions for a user (combines role defaults with custom permissions)
export const getUserPermissions = async (userId) => {
  try {
    const user = await db.users.get(userId);
    if (!user) {
      throw new Error('User not found');
    }

    // Start with role default permissions
    const rolePermissions = ROLE_DEFAULT_PERMISSIONS[user.role] || [];

    // Check for custom permissions override
    const customPermissions = await db.user_permissions
      ?.where('user_id')
      .equals(userId)
      .first();

    if (customPermissions && customPermissions.permissions) {
      // If custom permissions exist, use them instead of role defaults
      return customPermissions.permissions;
    }

    return rolePermissions;
  } catch (error) {
    console.error('Error getting user permissions:', error);
    // Return empty array on error (safe default)
    return [];
  }
};

// Check if user has a specific permission
export const hasPermission = async (userId, permission) => {
  try {
    const permissions = await getUserPermissions(userId);
    return permissions.includes(permission);
  } catch (error) {
    console.error('Error checking permission:', error);
    return false;
  }
};

// Check if user has any of the specified permissions
export const hasAnyPermission = async (userId, permissionList) => {
  try {
    const permissions = await getUserPermissions(userId);
    return permissionList.some(p => permissions.includes(p));
  } catch (error) {
    console.error('Error checking permissions:', error);
    return false;
  }
};

// Check if user has all of the specified permissions
export const hasAllPermissions = async (userId, permissionList) => {
  try {
    const permissions = await getUserPermissions(userId);
    return permissionList.every(p => permissions.includes(p));
  } catch (error) {
    console.error('Error checking permissions:', error);
    return false;
  }
};

// Set custom permissions for a user
export const setUserPermissions = async (userId, permissions) => {
  try {
    // Validate permissions
    const invalidPermissions = permissions.filter(p => !ALL_PERMISSIONS.includes(p));
    if (invalidPermissions.length > 0) {
      throw new Error(`Invalid permissions: ${invalidPermissions.join(', ')}`);
    }

    // Check if user exists
    const user = await db.users.get(userId);
    if (!user) {
      throw new Error('User not found');
    }

    // Check if custom permissions already exist
    const existing = await db.user_permissions
      ?.where('user_id')
      .equals(userId)
      .first();

    if (existing) {
      // Update existing
      await db.user_permissions.update(existing.id, {
        permissions,
        updated_at: now(),
      });
    } else {
      // Create new
      await db.user_permissions.add({
        id: generateId(),
        user_id: userId,
        permissions,
        created_at: now(),
        updated_at: now(),
      });
    }

    return true;
  } catch (error) {
    console.error('Error setting user permissions:', error);
    throw error;
  }
};

// Reset user permissions to role defaults
export const resetUserPermissions = async (userId) => {
  try {
    const existing = await db.user_permissions
      ?.where('user_id')
      .equals(userId)
      .first();

    if (existing) {
      await db.user_permissions.delete(existing.id);
    }

    return true;
  } catch (error) {
    console.error('Error resetting user permissions:', error);
    throw error;
  }
};

// Check if user has custom permissions (not using role defaults)
export const hasCustomPermissions = async (userId) => {
  try {
    const existing = await db.user_permissions
      ?.where('user_id')
      .equals(userId)
      .first();

    return !!existing;
  } catch (error) {
    console.error('Error checking custom permissions:', error);
    return false;
  }
};

// Get permissions difference from role defaults
export const getPermissionsDiff = async (userId) => {
  try {
    const user = await db.users.get(userId);
    if (!user) {
      throw new Error('User not found');
    }

    const roleDefaults = ROLE_DEFAULT_PERMISSIONS[user.role] || [];
    const currentPermissions = await getUserPermissions(userId);

    const added = currentPermissions.filter(p => !roleDefaults.includes(p));
    const removed = roleDefaults.filter(p => !currentPermissions.includes(p));

    return { added, removed };
  } catch (error) {
    console.error('Error getting permissions diff:', error);
    throw error;
  }
};

export default {
  PERMISSIONS,
  ALL_PERMISSIONS,
  PERMISSION_LABELS,
  PERMISSION_GROUPS,
  ROLE_DEFAULT_PERMISSIONS,
  getUserPermissions,
  hasPermission,
  hasAnyPermission,
  hasAllPermissions,
  setUserPermissions,
  resetUserPermissions,
  hasCustomPermissions,
  getPermissionsDiff,
};
