import api from "@/api/client";

// In-memory feature cache (fallback when API is unavailable)
let featureCache = null;

export const FEATURES = {
	// Core features (always enabled)
	CORE: {
		PRODUCTS: "products",
		INVENTORY: "inventory",
		POS: "pos",
		BASIC_REPORTS: "basicReports",
		USERS: "users",
	},

	// Optional modules
	MODULES: {
		CUSTOMERS: "customers",
		PRESCRIPTIONS: "prescriptions",
		SUPPLIERS: "suppliers",
		BARCODE_SCANNING: "barcodeScanning",
		MULTI_USER: "multiUser",
		ADVANCED_REPORTS: "advancedReporting",
		STOCK_ADJUSTMENTS: "stockAdjustments",
		AUDIT_LOG: "auditLog",
		NOTIFICATIONS: "notifications",
		CART_HOLDING: "cartHolding",
		CASH_RECONCILIATION: "cashReconciliation",
		EXPIRY_ALERTS: "expiryAlerts",
		LOW_STOCK_ALERTS: "lowStockAlerts",
		PURCHASE_ORDERS: "purchaseOrders",
		GOODS_RECEIVING: "goodsReceiving",
		SUPPLIER_INVOICING: "supplierInvoicing",
		// Tier-restricted features
		DASHBOARD_ANALYTICS: "dashboardAnalytics",
		SALES_REFUND: "salesRefund",
		FEFO_RECOMMENDATIONS: "fefoRecommendations",
		INVENTORY_REPORTS: "inventoryReports",
		PERIOD_COMPARISON: "periodComparison",
		SALES_ANALYTICS: "salesAnalytics",
		BACKUP_RESTORE: "backupRestore",
	},
};

// The plan features this app implements. The admin platform's feature
// catalogue also has keys this app doesn't use (e.g. apiAccess).
export const APP_FEATURE_KEYS = Object.values(FEATURES.MODULES);

/**
 * A plan's features from the licence server, as this app's feature config:
 * every app feature, on only where the server turns it on (other keys, such
 * as the maxUsers limits sent with them, are left out)
 */
export function toAppFeatures(serverFeatures) {
	const source = serverFeatures && typeof serverFeatures === "object" ? serverFeatures : {};
	return Object.fromEntries(APP_FEATURE_KEYS.map((key) => [key, source[key] === true]));
}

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

// Get feature configuration
export async function getFeatureConfig(organizationId) {
	// Return cached features if available
	if (featureCache) {
		return featureCache;
	}

	try {
		// Try to get from API
		const response = await api.get("/system-settings/feature_config");
		if (response.success && response.data?.setting_value) {
			try {
				const parsed = typeof response.data.setting_value === 'string'
					? JSON.parse(response.data.setting_value)
					: response.data.setting_value;
				if (parsed && typeof parsed === "object") {
					featureCache = parsed;
					return parsed;
				}
			} catch (e) {
				console.warn("Invalid feature config from API, using defaults");
			}
		}
	} catch (error) {
		console.warn("Could not fetch feature config from API:", error.message);
	}

	// Default to basic tier
	return TIER_FEATURES.basic;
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

// Update feature configuration
// Can be called with just features (uses in-memory cache) or with organizationId and features
// Resolves to true once saved in the database, false if only this session has it
export async function updateFeatureConfig(featuresOrOrgId, features) {
	// Handle both calling conventions:
	// updateFeatureConfig(features) - from license.js
	// updateFeatureConfig(organizationId, features) - legacy
	let featuresToSave = features;
	if (typeof featuresOrOrgId === 'object' && !features) {
		featuresToSave = featuresOrOrgId;
	}

	// Update in-memory cache immediately
	featureCache = featuresToSave;

	// Try to persist to backend API
	try {
		await api.post("/system-settings", {
			setting_key: "feature_config",
			setting_value: JSON.stringify(featuresToSave),
			setting_type: "json",
		});
		return true;
	} catch (error) {
		console.warn("Could not persist feature config to API:", error.message);
		// Continue anyway - in-memory cache is updated
		return false;
	}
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
