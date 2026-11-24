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
import { currentFreePlan } from "@/services/plans";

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

// The features a pharmacy can switch on and off itself, on Settings >
// Features (in that order, with FEATURE_LABELS as their names). Messages
// about a feature that is switched off only send users there for these:
// the others simply follow the plan.
export const SWITCHABLE_FEATURE_KEYS = Object.freeze([
	FEATURE_MODULES.CUSTOMERS,
	FEATURE_MODULES.PRESCRIPTIONS,
	FEATURE_MODULES.SUPPLIERS,
	FEATURE_MODULES.BARCODE_SCANNING,
	FEATURE_MODULES.ADVANCED_REPORTS,
	FEATURE_MODULES.AUDIT_LOG,
]);

// The built-in Basic plan of 1.2.0 and earlier, frozen. Only used as the
// plan "applied before" the first time a PC applies the free plan
// (applyFreePlanIfUnlicensed in src/services/license.js): features the
// pharmacy switched off itself stay off, and features that plan didn't have
// (such as expiry and low-stock alerts) are switched on. Never update it
// from the plans snapshot (backend/src/constants/plansSnapshot.json): those features
// would then stay off on PCs that saved them off under the old plan.
export const LEGACY_BUILTIN_FREE_FEATURES = Object.freeze({
	customers: false,
	prescriptions: false,
	suppliers: false,
	barcodeScanning: false,
	multiUser: false,
	advancedReporting: false,
	stockAdjustments: true,
	auditLog: false,
	notifications: false,
	cartHolding: false,
	cashReconciliation: false,
	expiryAlerts: false,
	lowStockAlerts: false,
	purchaseOrders: false,
	goodsReceiving: false,
	supplierInvoicing: false,
	dashboardAnalytics: false,
	salesRefund: false,
	fefoRecommendations: false,
	inventoryReports: false,
	periodComparison: false,
	salesAnalytics: false,
	backupRestore: false,
});

/**
 * The pharmacy's feature switches (system_settings.feature_config), kept for
 * this session until they change (refreshFeatureConfig). Every signed-in
 * role may read them (GET /licenses/features), so the till gets the real
 * flags too. While none are saved (a new PC) or they can't be read, falls
 * back to the free plan's features (the licence server's last answer, else
 * the built-in BASIC plan), without keeping them.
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

	// None saved yet (a new PC) or unreadable: the free plan's
	return currentFreePlan().features;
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
 * free plan here, it would take paid features off the sidebar and the till
 * (only a session that never read them gets the free plan's). The 10-minute watch (reloadFeatureConfigIfChanged) picks the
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
	return featureCache ?? currentFreePlan().features;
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
