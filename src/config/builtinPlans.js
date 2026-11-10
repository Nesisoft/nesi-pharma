/**
 * The built-in plans, for a PC that has never reached the licence server.
 * The real plans (their names, limits and features) are set in the admin
 * platform and come from GET /api/public/license/plans (src/services/plans.js).
 * The built-in features per plan are TIER_FEATURES in src/config/features.js.
 */

export const TIER_DISPLAY_NAMES = {
  basic: 'Basic',
  standard: 'Standard',
  professional: 'Professional',
  enterprise: 'Enterprise',
};

export const TIER_DESCRIPTIONS = {
  basic: 'Essential features for small pharmacies',
  standard: 'Advanced features for growing businesses',
  professional: 'Full-featured solution for established pharmacies',
  enterprise: 'Custom solutions for pharmacy chains',
};

export const TIER_PRICES = {
  basic: 0,
  standard: 49.99,
  professional: 99.99,
  enterprise: 'Contact Sales',
};

// -1 means unlimited
export const TIER_LIMITS = {
  basic: { users: 1, branches: 1, products: 50 },
  standard: { users: 3, branches: 1, products: 5000 },
  professional: { users: 10, branches: 3, products: -1 },
  enterprise: { users: -1, branches: -1, products: -1 },
};

/**
 * The built-in plan comparison: only shown when this PC has never reached the
 * licence server (Settings > License). These rows may not match the plans on
 * offer, so the page says so when it shows them. Each row lists the built-in
 * plans (basic, standard, professional, enterprise) that include it.
 */
export const BUILTIN_FEATURE_GROUPS = [
  {
    id: 'core',
    name: 'Core Features',
    description: 'Essential pharmacy management features',
    features: [
      { name: 'Product Management', description: 'Add, edit, and manage products', basic: true, standard: true, professional: true, enterprise: true },
      { name: 'Inventory Tracking', description: 'Track stock levels and movements', basic: true, standard: true, professional: true, enterprise: true },
      { name: 'Point of Sale (POS)', description: 'Process sales transactions', basic: true, standard: true, professional: true, enterprise: true },
      { name: 'Basic Reports', description: 'View sales and inventory summaries', basic: true, standard: true, professional: true, enterprise: true },
      { name: 'User Management', description: 'Create and manage user accounts', basic: true, standard: true, professional: true, enterprise: true },
      { name: 'Stock Adjustments', description: 'Adjust inventory quantities manually', basic: true, standard: true, professional: true, enterprise: true },
    ],
  },
  {
    id: 'sales',
    name: 'Sales & POS',
    description: 'Enhanced sales and checkout features',
    features: [
      { name: 'Sales Refunds', description: 'Process refunds on sales transactions', basic: false, standard: true, professional: true, enterprise: true },
      { name: 'Cart Holding', description: 'Hold and retrieve carts during checkout', basic: false, standard: true, professional: true, enterprise: true },
      { name: 'Barcode Scanning', description: 'Scan barcodes for quick product lookup', basic: false, standard: true, professional: true, enterprise: true },
      { name: 'Cash Reconciliation', description: 'Track cash drawer and reconcile sessions', basic: false, standard: true, professional: true, enterprise: true },
    ],
  },
  {
    id: 'customers',
    name: 'Customer Management',
    description: 'Customer and prescription management',
    features: [
      { name: 'Customer Database', description: 'Store customer information and history', basic: false, standard: true, professional: true, enterprise: true },
      { name: 'Prescription Management', description: 'Manage prescriptions and refills', basic: false, standard: true, professional: true, enterprise: true },
      { name: 'Customer Purchase History', description: 'View customer transaction history', basic: false, standard: true, professional: true, enterprise: true },
    ],
  },
  {
    id: 'suppliers',
    name: 'Supplier & Procurement',
    description: 'Supplier and purchase order management',
    features: [
      { name: 'Supplier Management', description: 'Manage supplier information', basic: false, standard: true, professional: true, enterprise: true },
      { name: 'Purchase Orders', description: 'Create and track purchase orders', basic: false, standard: true, professional: true, enterprise: true },
      { name: 'Goods Receiving', description: 'Record and track incoming inventory', basic: false, standard: true, professional: true, enterprise: true },
      { name: 'Supplier Invoicing', description: 'Track and manage supplier invoices', basic: false, standard: true, professional: true, enterprise: true },
    ],
  },
  {
    id: 'inventory',
    name: 'Inventory Management',
    description: 'Advanced inventory features',
    features: [
      { name: 'FEFO Recommendations', description: 'First Expiry First Out suggestions', basic: false, standard: true, professional: true, enterprise: true },
      { name: 'Expiry Alerts', description: 'Automatic expiry date notifications', basic: false, standard: true, professional: true, enterprise: true },
      { name: 'Low Stock Alerts', description: 'Notifications for low inventory levels', basic: false, standard: true, professional: true, enterprise: true },
      { name: 'Inventory Reports', description: 'Detailed inventory analysis reports', basic: false, standard: true, professional: true, enterprise: true },
    ],
  },
  {
    id: 'analytics',
    name: 'Analytics & Dashboard',
    description: 'Business intelligence and insights',
    features: [
      { name: 'Dashboard Analytics', description: 'Sales trends, profit analysis charts', basic: false, standard: true, professional: true, enterprise: true },
      { name: 'Sales Analytics', description: 'Revenue trends, payment methods analysis', basic: false, standard: true, professional: true, enterprise: true },
      { name: 'Period Comparison', description: 'Compare performance across time periods', basic: false, standard: true, professional: true, enterprise: true },
    ],
  },
  {
    id: 'reports',
    name: 'Reporting',
    description: 'Comprehensive reporting capabilities',
    features: [
      { name: 'Basic Reports', description: 'Sales summaries and basic reports', basic: true, standard: true, professional: true, enterprise: true },
      { name: 'Advanced Reporting', description: 'Detailed reports, trends, forecasting', basic: false, standard: false, professional: true, enterprise: true },
    ],
  },
  {
    id: 'notifications',
    name: 'Notifications & Alerts',
    description: 'System notifications and alerts',
    features: [
      { name: 'In-App Notifications', description: 'Real-time alerts and notifications', basic: false, standard: true, professional: true, enterprise: true },
      { name: 'Browser Notifications', description: 'Desktop push notifications', basic: false, standard: true, professional: true, enterprise: true },
      { name: 'Notification Settings', description: 'Customize notification preferences', basic: false, standard: true, professional: true, enterprise: true },
    ],
  },
  {
    id: 'security',
    name: 'Security & Compliance',
    description: 'Security and audit features',
    features: [
      { name: 'Audit Trail', description: 'Track all user actions and changes', basic: false, standard: false, professional: true, enterprise: true },
      { name: 'Multi-User Access', description: 'Multiple user accounts with roles', basic: false, standard: true, professional: true, enterprise: true, note: 'Standard: 3 users, Professional: 10 users, Enterprise: Unlimited' },
    ],
  },
  {
    id: 'backup',
    name: 'Backup & Recovery',
    description: 'Data backup and restoration',
    features: [
      { name: 'Automatic Backups', description: 'Complete, verified backups while the app is open', basic: false, standard: true, professional: true, enterprise: true },
      { name: 'Copy to Another Drive', description: 'Each backup also copied to a USB drive, network folder or OneDrive folder', basic: false, standard: true, professional: true, enterprise: true },
      { name: 'Restore', description: 'Restore on this PC or a new one, with a safety copy first', basic: false, standard: true, professional: true, enterprise: true },
    ],
  },
];
