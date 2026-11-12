import api from "@/api/client";
// The plan features and the rules for applying a plan live in ONE place,
// shared with the backend that applies them - never copy them here
import {
	FEATURE_MODULES,
	APP_FEATURE_KEYS,
	toAppFeatures,
	mergePlanFeatures,
	sameAppFeatures,
	isCompletePlan,
	planLimits,
} from "../../backend/src/constants/features.js";

export { APP_FEATURE_KEYS, toAppFeatures, mergePlanFeatures, sameAppFeatures, isCompletePlan, planLimits };

// In-memory feature cache (fallback when API is unavailable)
let featureCache = null;

// Sent on window when this session's features changed (a licence check, the
// free plan, an activation), so every useFeature() reads them again
export const FEATURES_CHANGED_EVENT = "adurofie:features-changed";

export const FEATURES = {
	// Core features (always enabled)
	CORE: {
		PRODUCTS: "products",
		INVENTORY: "inventory",
		POS: "pos",
		BASIC_REPORTS: "basicReports",
		USERS: "users",
	},

	// Optional modules (backend/src/constants/features.js)
	MODULES: FEATURE_MODULES,
};

// Names to show for the plan features (e.g. in the notice that features
// outside the plan were switched off)
export const FEATURE_LABELS = {
	customers: "Customer Management",
	prescriptions: "Prescription Management",
	suppliers: "Supplier Management",
	barcodeScanning: "Barcode Scanning",
	multiUser: "Multiple Users",
	advancedReporting: "Advanced Reporting",
	stockAdjustments: "Stock Adjustments",
	auditLog: "Audit Logging",
	notifications: "Notifications",
	cartHolding: "Cart Holding",
	cashReconciliation: "Cash Reconciliation",
	expiryAlerts: "Expiry Alerts",
	lowStockAlerts: "Low Stock Alerts",
	purchaseOrders: "Purchase Orders",
	goodsReceiving: "Goods Receiving",
	supplierInvoicing: "Supplier Invoicing",
	dashboardAnalytics: "Dashboard Analytics",
	salesRefund: "Sales Refunds",
	fefoRecommendations: "FEFO Recommendations",
	inventoryReports: "Inventory Reports",
	periodComparison: "Period Comparison",
	salesAnalytics: "Sales Analytics",
	backupRestore: "Backup & Restore",
};

export const featureLabel = (key) =>
	FEATURE_LABELS[key] || String(key).replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (letter) => letter.toUpperCase());

// Feature configurations per tier
export const TIER_FEATURES = {
	basic: {
		[FEATURES.MODULES.CUSTOMERS]: false,
		[FEATURES.MODULES.PRESCRIPTIONS]: false,
		[FEATURES.MODULES.SUPPLIERS]: false,
		[FEATURES.MODULES.BARCODE_SCANNING]: false,
		[FEATURES.MODULES.MULTI_USER]: false,
		[FEATURES.MODULES.ADVANCED_REPORTS]: false,
		[FEATURES.MODULES.STOCK_ADJUSTMENTS]: true,
		[FEATURES.MODULES.AUDIT_LOG]: false,
		[FEATURES.MODULES.NOTIFICATIONS]: false,
		[FEATURES.MODULES.CART_HOLDING]: false,
		[FEATURES.MODULES.CASH_RECONCILIATION]: false,
		[FEATURES.MODULES.EXPIRY_ALERTS]: false,
		[FEATURES.MODULES.LOW_STOCK_ALERTS]: false,
		[FEATURES.MODULES.PURCHASE_ORDERS]: false,
		[FEATURES.MODULES.GOODS_RECEIVING]: false,
		[FEATURES.MODULES.SUPPLIER_INVOICING]: false,
		// Tier-restricted features - disabled for basic
		[FEATURES.MODULES.DASHBOARD_ANALYTICS]: false,
		[FEATURES.MODULES.SALES_REFUND]: false,
		[FEATURES.MODULES.FEFO_RECOMMENDATIONS]: false,
		[FEATURES.MODULES.INVENTORY_REPORTS]: false,
		[FEATURES.MODULES.PERIOD_COMPARISON]: false,
		[FEATURES.MODULES.SALES_ANALYTICS]: false,
		[FEATURES.MODULES.BACKUP_RESTORE]: false,
	},

	standard: {
		[FEATURES.MODULES.CUSTOMERS]: true,
		[FEATURES.MODULES.PRESCRIPTIONS]: true,
		[FEATURES.MODULES.SUPPLIERS]: true,
		[FEATURES.MODULES.BARCODE_SCANNING]: true,
		[FEATURES.MODULES.MULTI_USER]: true, // Max 3 users
		[FEATURES.MODULES.ADVANCED_REPORTS]: false,
		[FEATURES.MODULES.STOCK_ADJUSTMENTS]: true,
		[FEATURES.MODULES.AUDIT_LOG]: false,
		[FEATURES.MODULES.NOTIFICATIONS]: true,
		[FEATURES.MODULES.CART_HOLDING]: true,
		[FEATURES.MODULES.CASH_RECONCILIATION]: true,
		[FEATURES.MODULES.EXPIRY_ALERTS]: true,
		[FEATURES.MODULES.LOW_STOCK_ALERTS]: true,
		[FEATURES.MODULES.PURCHASE_ORDERS]: true,
		[FEATURES.MODULES.GOODS_RECEIVING]: true,
		[FEATURES.MODULES.SUPPLIER_INVOICING]: true,
		// Tier-restricted features - enabled for standard+
		[FEATURES.MODULES.DASHBOARD_ANALYTICS]: true,
		[FEATURES.MODULES.SALES_REFUND]: true,
		[FEATURES.MODULES.FEFO_RECOMMENDATIONS]: true,
		[FEATURES.MODULES.INVENTORY_REPORTS]: true,
		[FEATURES.MODULES.PERIOD_COMPARISON]: true,
		[FEATURES.MODULES.SALES_ANALYTICS]: true,
		[FEATURES.MODULES.BACKUP_RESTORE]: true,
	},

	professional: {
		[FEATURES.MODULES.CUSTOMERS]: true,
		[FEATURES.MODULES.PRESCRIPTIONS]: true,
		[FEATURES.MODULES.SUPPLIERS]: true,
		[FEATURES.MODULES.BARCODE_SCANNING]: true,
		[FEATURES.MODULES.MULTI_USER]: true, // Max 10 users
		[FEATURES.MODULES.ADVANCED_REPORTS]: true,
		[FEATURES.MODULES.STOCK_ADJUSTMENTS]: true,
		[FEATURES.MODULES.AUDIT_LOG]: true,
		[FEATURES.MODULES.NOTIFICATIONS]: true,
		[FEATURES.MODULES.CART_HOLDING]: true,
		[FEATURES.MODULES.CASH_RECONCILIATION]: true,
		[FEATURES.MODULES.EXPIRY_ALERTS]: true,
		[FEATURES.MODULES.LOW_STOCK_ALERTS]: true,
		[FEATURES.MODULES.PURCHASE_ORDERS]: true,
		[FEATURES.MODULES.GOODS_RECEIVING]: true,
		[FEATURES.MODULES.SUPPLIER_INVOICING]: true,
		// Tier-restricted features - enabled for professional+
		[FEATURES.MODULES.DASHBOARD_ANALYTICS]: true,
		[FEATURES.MODULES.SALES_REFUND]: true,
		[FEATURES.MODULES.FEFO_RECOMMENDATIONS]: true,
		[FEATURES.MODULES.INVENTORY_REPORTS]: true,
		[FEATURES.MODULES.PERIOD_COMPARISON]: true,
		[FEATURES.MODULES.SALES_ANALYTICS]: true,
		[FEATURES.MODULES.BACKUP_RESTORE]: true,
	},

	enterprise: {
		[FEATURES.MODULES.CUSTOMERS]: true,
		[FEATURES.MODULES.PRESCRIPTIONS]: true,
		[FEATURES.MODULES.SUPPLIERS]: true,
		[FEATURES.MODULES.BARCODE_SCANNING]: true,
		[FEATURES.MODULES.MULTI_USER]: true, // Unlimited
		[FEATURES.MODULES.ADVANCED_REPORTS]: true,
		[FEATURES.MODULES.STOCK_ADJUSTMENTS]: true,
		[FEATURES.MODULES.AUDIT_LOG]: true,
		[FEATURES.MODULES.NOTIFICATIONS]: true,
		[FEATURES.MODULES.CART_HOLDING]: true,
		[FEATURES.MODULES.CASH_RECONCILIATION]: true,
		[FEATURES.MODULES.EXPIRY_ALERTS]: true,
		[FEATURES.MODULES.LOW_STOCK_ALERTS]: true,
		[FEATURES.MODULES.PURCHASE_ORDERS]: true,
		[FEATURES.MODULES.GOODS_RECEIVING]: true,
		[FEATURES.MODULES.SUPPLIER_INVOICING]: true,
		// Tier-restricted features - enabled for enterprise
		[FEATURES.MODULES.DASHBOARD_ANALYTICS]: true,
		[FEATURES.MODULES.SALES_REFUND]: true,
		[FEATURES.MODULES.FEFO_RECOMMENDATIONS]: true,
		[FEATURES.MODULES.INVENTORY_REPORTS]: true,
		[FEATURES.MODULES.PERIOD_COMPARISON]: true,
		[FEATURES.MODULES.SALES_ANALYTICS]: true,
		[FEATURES.MODULES.BACKUP_RESTORE]: true,
	},
};

/**
 * The pharmacy's feature switches (system_settings.feature_config), kept for
 * this session until they change (refreshFeatureConfig). Every signed-in
 * role may read them (GET /licenses/features), so the till gets the real
 * flags too. Falls back to the built-in Basic plan, without keeping it.
 */
export async function getFeatureConfig() {
	// Return cached features if available
	if (featureCache) {
		return featureCache;
	}

	try {
		const response = await api.get("/licenses/features");
		const parsed = response?.data?.features;
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			featureCache = parsed;
			return parsed;
		}
	} catch (error) {
		console.warn("Could not fetch feature config from API:", error.message);
	}

	// Default to basic tier
	return TIER_FEATURES.basic;
}

/**
 * Tell this session's feature hooks (useFeature, FeaturesProvider) that the
 * features changed
 */
export function notifyFeaturesChanged(features) {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(FEATURES_CHANGED_EVENT, { detail: features }));
}

/**
 * Read the features again after the backend changed them (a licence check,
 * the free plan, an activation), and tell the feature hooks. If they can't
 * be read (the backend is busy, e.g. during a restore), this session keeps
 * the features it has and the hooks are not told: never fall back to the
 * built-in Basic plan here, it would take paid features off the sidebar and
 * the till. The 10-minute watch (reloadFeatureConfigIfChanged) picks the
 * change up later. Resolves to the features this session uses.
 */
export async function refreshFeatureConfig() {
	try {
		const response = await api.get("/licenses/features");
		const latest = response?.data?.features;
		if (latest && typeof latest === "object" && !Array.isArray(latest)) {
			featureCache = latest;
			notifyFeaturesChanged(latest);
			return latest;
		}
		console.warn("Could not read the features again: the answer has no features");
	} catch (error) {
		console.warn("Could not read the features again:", error.message);
	}
	return featureCache ?? TIER_FEATURES.basic;
}

/**
 * Pick up features the backend changed while the app is open (its licence
 * check runs on a timer): tells the feature hooks only if they differ from
 * this session's. Resolves to true when they changed.
 */
export async function reloadFeatureConfigIfChanged() {
	try {
		const response = await api.get("/licenses/features");
		const latest = response?.data?.features;
		if (!latest || typeof latest !== "object" || Array.isArray(latest)) return false;
		if (featureCache && sameAppFeatures(featureCache, latest)) return false;
		featureCache = latest;
		notifyFeaturesChanged(latest);
		return true;
	} catch {
		return false;
	}
}

/**
 * The feature config saved for this pharmacy, or null if none was saved yet.
 * Unlike getFeatureConfig it never falls back or uses the session's copy: it
 * throws if the config can't be read (e.g. the user may not view settings),
 * so a caller never replaces a config it couldn't see.
 */
export async function readSavedFeatureConfig() {
	const response = await api.get("/system-settings/feature_config");
	const value = response?.data?.setting_value;
	if (value === undefined || value === null || value === "") return null;
	const parsed = typeof value === "string" ? JSON.parse(value) : value;
	if (!parsed || typeof parsed !== "object") {
		throw new Error("The saved feature config is not valid");
	}
	return parsed;
}

// Save the feature configuration (Settings > Features)
// Can be called with just features or with organizationId and features
// Resolves to true once saved in the database. Only then does this session
// (the sidebar, the till) use the new switches: a refused or failed save
// (e.g. a user without settings.edit_general) resolves to false and changes
// nothing here.
export async function updateFeatureConfig(featuresOrOrgId, features) {
	// Handle both calling conventions:
	// updateFeatureConfig(features)
	// updateFeatureConfig(organizationId, features) - legacy
	let featuresToSave = features;
	if (typeof featuresOrOrgId === 'object' && !features) {
		featuresToSave = featuresOrOrgId;
	}

	try {
		await api.post("/system-settings", {
			setting_key: "feature_config",
			setting_value: JSON.stringify(featuresToSave),
			setting_type: "json",
		});
	} catch (error) {
		console.warn("Could not save the feature config:", error.message);
		return false;
	}

	// Saved: this session uses the new switches now
	featureCache = featuresToSave;
	notifyFeaturesChanged(featuresToSave);
	return true;
}

// Check if a feature is enabled
export async function isFeatureEnabled(organizationId, featureName) {
	const config = await getFeatureConfig(organizationId);
	return config[featureName] ?? false;
}

// Clear feature cache (useful for logout)
export function clearFeatureCache() {
	featureCache = null;
}
