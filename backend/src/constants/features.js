/**
 * Plan features (single source of truth, shared with the frontend:
 * src/config/features.js re-exports this file, as src/services/permissions.js
 * does for the permission catalogue - never copy these keys)
 *
 * system_settings.feature_config holds the plan's features plus the
 * pharmacy's own switches (Settings > Features). The rules for bringing it
 * up to date with a plan are here, so the licence check (backend) and the
 * free plan on a PC without a licence (applyFreePlanIfUnlicensed, also in the
 * licence check) apply the same rule.
 */

// The optional modules a plan can include
export const FEATURE_MODULES = {
  CUSTOMERS: 'customers',
  PRESCRIPTIONS: 'prescriptions',
  SUPPLIERS: 'suppliers',
  BARCODE_SCANNING: 'barcodeScanning',
  MULTI_USER: 'multiUser',
  ADVANCED_REPORTS: 'advancedReporting',
  STOCK_ADJUSTMENTS: 'stockAdjustments',
  AUDIT_LOG: 'auditLog',
  NOTIFICATIONS: 'notifications',
  CART_HOLDING: 'cartHolding',
  // Discounts at the till (with the pos.apply_discount permission) and
  // paying one sale with more than one method (1.5.0)
  DISCOUNTS: 'discounts',
  MULTI_PAYMENT: 'multiPayment',
  CASH_RECONCILIATION: 'cashReconciliation',
  EXPIRY_ALERTS: 'expiryAlerts',
  LOW_STOCK_ALERTS: 'lowStockAlerts',
  PURCHASE_ORDERS: 'purchaseOrders',
  GOODS_RECEIVING: 'goodsReceiving',
  SUPPLIER_INVOICING: 'supplierInvoicing',
  // Expenses (1.5.0): a plan feature of its own (owner's decision); plans
  // get it in the admin platform's Tier Configs
  EXPENSES: 'expenses',
  // Tier-restricted features
  DASHBOARD_ANALYTICS: 'dashboardAnalytics',
  SALES_REFUND: 'salesRefund',
  FEFO_RECOMMENDATIONS: 'fefoRecommendations',
  INVENTORY_REPORTS: 'inventoryReports',
  PERIOD_COMPARISON: 'periodComparison',
  SALES_ANALYTICS: 'salesAnalytics',
  BACKUP_RESTORE: 'backupRestore',
  // Other PCs in the pharmacy connect to this one over the shop network
  // (LAN, roadmap section 8; Professional and Enterprise), as many as the
  // plan's maxPcs allows
  MULTI_PC: 'multiPc',
  // The cloud (roadmap section 8; Enterprise only, owner's decision): the main
  // PC joins with an invite code and its branches sync with the cloud
  CLOUD_SYNC: 'cloudSync',
};

// The plan features this app implements. The admin platform's feature
// catalogue also has keys this app doesn't use (e.g. apiAccess).
export const APP_FEATURE_KEYS = Object.values(FEATURE_MODULES);

// The limits the licence server sends inside a plan's features (-1 = unlimited)
export const PLAN_LIMIT_KEYS = ['maxUsers', 'maxBranches', 'maxProducts'];
// Sent with them since the admin platform has it (2026-12-03), so never
// needed for a whole plan: PCs on the shop network, the main PC included
export const PC_LIMIT_KEY = 'maxPcs';

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * A plan's features from the licence server, as this app's feature config:
 * every app feature, on only where the server turns it on (other keys, such
 * as the maxUsers limits sent with them, are left out)
 */
export function toAppFeatures(serverFeatures) {
  const source = isObject(serverFeatures) ? serverFeatures : {};
  return Object.fromEntries(APP_FEATURE_KEYS.map((key) => [key, source[key] === true]));
}

/**
 * Is this the whole plan? The licence server always sends the plan's limits
 * with its features, so features without all three limits mean the server
 * could not read the plan (it answers {} then): never apply such an answer,
 * or every feature would be switched off.
 */
export function isCompletePlan(serverFeatures) {
  return (
    isObject(serverFeatures) &&
    PLAN_LIMIT_KEYS.every((key) => typeof serverFeatures[key] === 'number' && Number.isFinite(serverFeatures[key]))
  );
}

/**
 * The plan's limits as the app stores them, or null unless all three are
 * there (Settings > License shows users, branches and products). pcs (the
 * PCs on the shop network) only when the plan sends it.
 */
export function planLimits(serverFeatures) {
  if (!isCompletePlan(serverFeatures)) return null;
  const limits = {
    users: serverFeatures.maxUsers,
    branches: serverFeatures.maxBranches,
    products: serverFeatures.maxProducts,
  };
  const pcs = serverFeatures[PC_LIMIT_KEY];
  if (typeof pcs === 'number' && Number.isFinite(pcs)) limits.pcs = pcs;
  return limits;
}

/**
 * Bring a pharmacy's feature config up to date with its plan (pure):
 * - a feature the plan doesn't include is switched off;
 * - a feature the plan includes is switched on if it is new in the plan
 *   (previousPlan, the plan applied last time, didn't include it) or the
 *   config doesn't have it yet;
 * - otherwise the pharmacy's own on/off choice stays.
 * Keys that are not plan features are kept as they are.
 *
 * stored: the saved feature_config (object or null)
 * previousPlan: the plan's app features applied last time
 * plan: the plan's app features now (toAppFeatures)
 */
export function mergePlanFeatures(stored, previousPlan, plan) {
  const current = isObject(stored) ? stored : {};
  const previous = isObject(previousPlan) ? previousPlan : {};
  const next = { ...current };
  for (const key of APP_FEATURE_KEYS) {
    if (plan?.[key] !== true) {
      next[key] = false;
    } else if (!(key in current) || previous[key] !== true) {
      next[key] = true;
    } else {
      next[key] = current[key] === true;
    }
  }
  return next;
}

/**
 * The plan features that were on in `before` and are off in `after`
 */
export function featuresSwitchedOff(before, after) {
  const was = isObject(before) ? before : {};
  return APP_FEATURE_KEYS.filter((key) => was[key] === true && after?.[key] !== true);
}

/**
 * Do two feature configs switch the same plan features on?
 */
export function sameAppFeatures(a, b) {
  return APP_FEATURE_KEYS.every((key) => (a?.[key] === true) === (b?.[key] === true));
}

export default {
  FEATURE_MODULES,
  APP_FEATURE_KEYS,
  PC_LIMIT_KEY,
  PLAN_LIMIT_KEYS,
  toAppFeatures,
  isCompletePlan,
  planLimits,
  mergePlanFeatures,
  featuresSwitchedOff,
  sameAppFeatures,
};
