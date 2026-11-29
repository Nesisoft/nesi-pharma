/**
 * Route access
 *
 * Permissions needed to open each page (any one of them is enough).
 * Used by both the sidebar and the route guard in router.jsx, so a role
 * never sees a menu item it can't open - or opens a page by URL that its
 * menu hides. The backend enforces the same keys on the API.
 * Pages not listed here (e.g. /support) are open to every signed-in user.
 */
export const ROUTE_PERMISSIONS = {
  '/': ['dashboard.view'],
  '/pos': ['pos.access'],
  '/sales': ['sales.view', 'sales.view_all'],
  '/products': ['products.view'],
  '/inventory': ['inventory.view'],
  '/stock-history': ['inventory.view'],
  '/stock-take': ['inventory.stock_take', 'inventory.approve_stock_take'],
  '/recalls': ['inventory.view', 'inventory.manage_batches'],
  '/customers': ['customers.view'],
  '/prescriptions': ['prescriptions.view'],
  '/reports': ['reports.view_basic', 'reports.view_advanced', 'reports.view_financial'],
  '/cash-reconciliation': ['pos.access', 'cash_sessions.view_all'],
  '/expiry-alerts': ['inventory.view'],
  '/low-stock-alerts': ['inventory.view'],
  '/suppliers': ['suppliers.view'],
  '/purchase-orders': ['purchasing.view'],
  '/goods-receiving': ['goods_receipts.view'],
  '/supplier-invoices': ['supplier_invoices.view', 'supplier_payments.view'],
  '/accounts-payable': ['supplier_invoices.view', 'supplier_returns.view', 'supplier_returns.manage'],
  '/expenses': ['expenses.view', 'expenses.manage'],
  '/users': ['users.view'],
  '/audit-trail': ['audit.view_logs'],
  '/settings': ['settings.view'],
};

/**
 * Permissions required for a path, or null if the page is open to everyone
 */
export function getRoutePermissions(pathname) {
  return ROUTE_PERMISSIONS[pathname] || null;
}
