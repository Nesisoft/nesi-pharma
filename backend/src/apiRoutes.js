/**
 * The API's routes and its error answers, mounted by the desktop app's
 * backend (src/index.js) and by the cloud server (src/cloud.js), so both serve
 * the same API. The first-run setup routes and the setup guard stay in
 * index.js: the cloud has no first-run wizard (roadmap section 8).
 */
import { branchHasPc } from './utils/helpers.js';
import authRoutes from './routes/auth.js';
import organizationsRoutes from './routes/organizations.js';
import branchesRoutes from './routes/branches.js';
import usersRoutes from './routes/users.js';
import productCategoriesRoutes from './routes/productCategories.js';
import productsRoutes from './routes/products.js';
import inventoryRoutes from './routes/inventory.js';
import stockTakesRoutes from './routes/stockTakes.js';
import approvalsRoutes from './routes/approvals.js';
import supplierReturnsRoutes from './routes/supplierReturns.js';
import expensesRoutes from './routes/expenses.js';
import recallsRoutes from './routes/recalls.js';
import customersRoutes from './routes/customers.js';
import suppliersRoutes from './routes/suppliers.js';
import purchaseOrdersRoutes from './routes/purchaseOrders.js';
import goodsReceiptsRoutes from './routes/goodsReceipts.js';
import supplierInvoicesRoutes from './routes/supplierInvoices.js';
import supplierPaymentsRoutes from './routes/supplierPayments.js';
import salesRoutes from './routes/sales.js';
import returnsRoutes from './routes/returns.js';
import prescriptionsRoutes from './routes/prescriptions.js';
import cashSessionsRoutes from './routes/cashSessions.js';
import heldCartsRoutes from './routes/heldCarts.js';
import auditLogsRoutes from './routes/auditLogs.js';
import reportsRoutes from './routes/reports.js';
import licensesRoutes from './routes/licenses.js';
import systemSettingsRoutes from './routes/systemSettings.js';
import settingsRoutes from './routes/settings.js';
import alertsRoutes from './routes/alerts.js';
import notificationsRoutes from './routes/notifications.js';
import feedbackRoutes from './routes/feedback.js';
import backupsRoutes from './routes/backups.js';
import attachmentsRoutes from './routes/attachments.js';
import networkRoutes from './routes/network.js';
import cloudRoutes from './routes/cloud.js';

// [path under /api/v1, router], in the order they are mounted
export const API_ROUTES = Object.freeze([
  ['auth', authRoutes],
  ['organizations', organizationsRoutes],
  ['branches', branchesRoutes],
  ['users', usersRoutes],
  ['product-categories', productCategoriesRoutes],
  ['products', productsRoutes],
  ['inventory', inventoryRoutes],
  ['stock-takes', stockTakesRoutes],
  ['approvals', approvalsRoutes],
  ['supplier-returns', supplierReturnsRoutes],
  ['expenses', expensesRoutes],
  ['recalls', recallsRoutes],
  ['customers', customersRoutes],
  ['suppliers', suppliersRoutes],
  ['purchase-orders', purchaseOrdersRoutes],
  ['goods-receipts', goodsReceiptsRoutes],
  ['supplier-invoices', supplierInvoicesRoutes],
  ['supplier-payments', supplierPaymentsRoutes],
  ['sales', salesRoutes],
  ['returns', returnsRoutes],
  ['prescriptions', prescriptionsRoutes],
  ['attachments', attachmentsRoutes],
  ['cash-sessions', cashSessionsRoutes],
  ['held-carts', heldCartsRoutes],
  ['audit-logs', auditLogsRoutes],
  ['reports', reportsRoutes],
  ['licenses', licensesRoutes],
  ['system-settings', systemSettingsRoutes],
  ['settings', settingsRoutes],
  ['alerts', alertsRoutes],
  ['notifications', notificationsRoutes],
  ['feedback', feedbackRoutes],
  ['backups', backupsRoutes],
  ['network', networkRoutes],
  ['cloud', cloudRoutes],
]);

/** Mount the API's routes, leaving out those named in leaveOut */
export function mountApiRoutes(app, { leaveOut = [] } = {}) {
  for (const [path, router] of API_ROUTES) {
    if (!leaveOut.includes(path)) app.use(`/api/v1/${path}`, router);
  }
}

/** The error and "no such route" answers, after every route */
export function addApiErrorHandlers(app, log) {
  // Express knows an error handler by its 4 arguments
  app.use((err, req, res, next) => {
    const errorLog = req.log || log;
    errorLog.error({ err, path: req.path, method: req.method }, 'Request error');
    // The whole-pesewa triggers (utils/moneyDb.js) refused an amount: a bug,
    // reported as one rather than as a database error
    if (String(err.message).includes('MONEY_NOT_PESEWAS')) {
      return res.status(500).json({
        success: false,
        error: {
          code: 'MONEY_NOT_PESEWAS',
          message: 'An amount could not be saved because it was not in whole pesewas. Nothing was saved. Please report this to Adurofie support.',
        },
      });
    }
    // A change the cloud keeps for a branch's own PC (routes that pass errors on)
    const kept = branchHasPc(err);
    if (kept) return res.status(kept.status).json({ success: false, error: { code: kept.code, message: kept.message } });
    res.status(err.status || 500).json({
      success: false,
      error: {
        code: err.code || 'INTERNAL_ERROR',
        message: err.message || 'An unexpected error occurred',
      },
    });
  });

  app.use((req, res) => {
    res.status(404).json({
      success: false,
      error: {
        code: 'NOT_FOUND',
        message: `Route ${req.method} ${req.path} not found`,
      },
    });
  });
}
