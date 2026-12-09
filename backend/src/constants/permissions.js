/**
 * Permission Constants
 * Mirrors frontend permissions for backend validation and enforcement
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
    // Approve a discount above Settings' limit at someone's till, and give one
    // without approval (1.5.0, services/approvals.js)
    APPROVE_DISCOUNTS: 'pos.approve_discounts',
  },

  // Sales
  SALES: {
    VIEW: 'sales.view',
    VIEW_ALL: 'sales.view_all',
    EXPORT: 'sales.export',
    PROCESS_REFUND: 'sales.process_refund',
    // Approve a refund above Settings' limit, and make one without approval
    APPROVE_REFUNDS: 'sales.approve_refunds',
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
    // Change a batch's selling price after it is received (expiry discounts)
    EDIT_PRICES: 'inventory.edit_prices',
    // Stock takes (1.5.0): start one, count and submit it; approving it
    // (which changes the stock) is separate
    STOCK_TAKE: 'inventory.stock_take',
    APPROVE_STOCK_TAKE: 'inventory.approve_stock_take',
  },

  // Suppliers
  SUPPLIERS: {
    VIEW: 'suppliers.view',
    CREATE: 'suppliers.create',
    EDIT: 'suppliers.edit',
    DELETE: 'suppliers.delete',
  },

  // Purchase orders
  PURCHASING: {
    VIEW: 'purchasing.view',
    MANAGE: 'purchasing.manage',
    APPROVE: 'purchasing.approve',
  },

  // Goods receiving (posting a receipt adds stock)
  GOODS_RECEIPTS: {
    VIEW: 'goods_receipts.view',
    MANAGE: 'goods_receipts.manage',
  },

  // Supplier invoices (accounts payable)
  SUPPLIER_INVOICES: {
    VIEW: 'supplier_invoices.view',
    MANAGE: 'supplier_invoices.manage',
    VOID: 'supplier_invoices.void',
  },

  // Supplier payments
  SUPPLIER_PAYMENTS: {
    VIEW: 'supplier_payments.view',
    CREATE: 'supplier_payments.create',
  },

  // Returns to suppliers (1.5.0): manage takes the stock out and gives the
  // supplier credit, and applies that credit to the supplier's invoices
  SUPPLIER_RETURNS: {
    VIEW: 'supplier_returns.view',
    MANAGE: 'supplier_returns.manage',
  },

  // Expenses (1.5.0; owner's decision: admins and accountants by default)
  EXPENSES: {
    VIEW: 'expenses.view',
    MANAGE: 'expenses.manage',
  },

  // Cash sessions (tills). Anyone with pos.access manages their own session;
  // close_others closes a till someone else left open. Other users' tills are
  // shown only with view_all, so close_others is used together with it.
  // pay_in_out records cash put into or taken out of a till for other
  // reasons than a sale (owner's decision: admins and pharmacists by default,
  // since a pay-out could hide missing cash).
  CASH_SESSIONS: {
    VIEW_ALL: 'cash_sessions.view_all',
    CLOSE_OTHERS: 'cash_sessions.close_others',
    PAY_IN_OUT: 'cash_sessions.pay_in_out',
    // Look into tills closed further off than Settings' tolerance (1.5.0)
    REVIEW_VARIANCES: 'cash_sessions.review_variances',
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
    // Any branch's reports, and every branch's together (on the cloud: cloud
    // phase 4, owner's decision 2026-12-09; services/reportAccess.js).
    // Admins by default
    VIEW_ALL_BRANCHES: 'reports.view_all_branches',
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
    MANAGE_BACKUPS: 'settings.manage_backups',
    // Other PCs on the shop network (LAN): sharing, pairing, removing a PC
    MANAGE_NETWORK: 'settings.manage_network',
    // Joining the cloud from the main PC (Settings > Cloud)
    MANAGE_CLOUD: 'settings.manage_cloud',
  },

  // Audit
  AUDIT: {
    VIEW_LOGS: 'audit.view_logs',
  },
};

// Flatten permissions for easy lookup
export const ALL_PERMISSIONS = Object.values(PERMISSIONS).flatMap((module) =>
  Object.values(module)
);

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
    'pos.approve_discounts',
    // Cash sessions: pay-ins and pay-outs at their till
    'cash_sessions.pay_in_out',
    // Sales
    'sales.view',
    'sales.view_all',
    'sales.export',
    'sales.process_refund',
    'sales.approve_refunds',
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
    'inventory.edit_prices',
    'inventory.stock_take',
    'inventory.approve_stock_take',
    // Suppliers
    'suppliers.view',
    // Procurement (matches what pharmacists could already do by role)
    'purchasing.view',
    'purchasing.manage',
    'goods_receipts.view',
    'goods_receipts.manage',
    'supplier_invoices.view',
    'supplier_invoices.manage',
    'supplier_payments.view',
    'supplier_returns.view',
    'supplier_returns.manage',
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
    'inventory.stock_take',
    // Suppliers
    'suppliers.view',
    // Procurement: receive deliveries
    'purchasing.view',
    'goods_receipts.view',
    'goods_receipts.manage',
    // Reports
    'reports.view_basic',
    // Settings
    'settings.view',
  ],

  // Finance: books, cash-up and supplier payables. No selling, stock
  // changes, prescriptions or user management.
  accountant: [
    // Dashboard
    'dashboard.view',
    'dashboard.view_analytics',
    // Sales (read and export only - refunds stay with the counter)
    'sales.view',
    'sales.view_all',
    'sales.export',
    // Products and stock (read only, with cost for valuation)
    'products.view',
    'inventory.view',
    'inventory.view_cost_prices',
    // Suppliers and payables
    'suppliers.view',
    'purchasing.view',
    'goods_receipts.view',
    'supplier_invoices.view',
    'supplier_invoices.manage',
    'supplier_payments.view',
    'supplier_payments.create',
    'supplier_returns.view',
    // Expenses
    'expenses.view',
    'expenses.manage',
    // Customers (credit / purchase history)
    'customers.view',
    'customers.view_purchase_history',
    // Cash reconciliation for every till, and closing tills left open
    'cash_sessions.view_all',
    'cash_sessions.close_others',
    'cash_sessions.review_variances',
    // Reports
    'reports.view_basic',
    'reports.view_advanced',
    'reports.view_financial',
    'reports.export',
    // Audit
    'audit.view_logs',
    // Settings
    'settings.view',
  ],

  // Stock control, purchasing and receiving. No selling or financial reports.
  inventory_manager: [
    // Dashboard
    'dashboard.view',
    // Products
    'products.view',
    'products.create',
    'products.edit',
    'products.manage_categories',
    // Inventory
    'inventory.view',
    'inventory.add_stock',
    'inventory.adjust_stock',
    'inventory.view_cost_prices',
    'inventory.manage_batches',
    'inventory.edit_prices',
    'inventory.stock_take',
    'inventory.approve_stock_take',
    // Suppliers and procurement
    'suppliers.view',
    'suppliers.create',
    'suppliers.edit',
    'purchasing.view',
    'purchasing.manage',
    'goods_receipts.view',
    'goods_receipts.manage',
    'supplier_invoices.view',
    'supplier_returns.view',
    'supplier_returns.manage',
    // Reports
    'reports.view_basic',
    'reports.view_advanced',
    'reports.export',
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

// Roles a user account can have
export const VALID_ROLES = Object.keys(ROLE_DEFAULT_PERMISSIONS);

/**
 * Get effective permissions for a user based on role and custom permissions
 * @param {string} role - User's role
 * @param {Array} customPermissions - Array of {permission, granted} objects from DB
 * @returns {Array} - Array of effective permission strings
 */
export const getEffectivePermissions = (role, customPermissions = []) => {
  // Start with role defaults
  const roleDefaults = ROLE_DEFAULT_PERMISSIONS[role] || [];
  const effectiveSet = new Set(roleDefaults);

  // Apply custom permissions (diff from defaults)
  for (const custom of customPermissions) {
    if (custom.granted) {
      // Add permission beyond defaults
      effectiveSet.add(custom.permission);
    } else {
      // Remove permission from defaults
      effectiveSet.delete(custom.permission);
    }
  }

  return Array.from(effectiveSet);
};

/**
 * Compute the diff between desired permissions and role defaults
 * @param {string} role - User's role
 * @param {Array} desiredPermissions - Array of permission strings user should have
 * @returns {Array} - Array of {permission, granted} objects to store
 */
export const computePermissionsDiff = (role, desiredPermissions) => {
  const roleDefaults = new Set(ROLE_DEFAULT_PERMISSIONS[role] || []);
  const desired = new Set(desiredPermissions);
  const diff = [];

  // Find permissions added beyond defaults
  for (const permission of desired) {
    if (!roleDefaults.has(permission)) {
      diff.push({ permission, granted: true });
    }
  }

  // Find permissions removed from defaults
  for (const permission of roleDefaults) {
    if (!desired.has(permission)) {
      diff.push({ permission, granted: false });
    }
  }

  return diff;
};

/**
 * Validate that all permissions in the array are valid
 * @param {Array} permissions - Array of permission strings
 * @returns {Object} - { valid: boolean, invalid: Array }
 */
export const validatePermissions = (permissions) => {
  const invalid = permissions.filter(p => !ALL_PERMISSIONS.includes(p));
  return {
    valid: invalid.length === 0,
    invalid,
  };
};

export default {
  PERMISSIONS,
  ALL_PERMISSIONS,
  ROLE_DEFAULT_PERMISSIONS,
  VALID_ROLES,
  getEffectivePermissions,
  computePermissionsDiff,
  validatePermissions,
};
