import db from "@/services/database/db";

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
	const setting = await db.system_settings
		.where({ organization_id: organizationId, setting_key: "feature_config" })
		.first();

	if (setting && setting.setting_value) {
		try {
			const parsed = JSON.parse(setting.setting_value);
			if (parsed && typeof parsed === "object") {
				return parsed;
			}
		} catch (e) {
			console.warn("Invalid feature config in database, using defaults");
		}
	}

	// Default to basic tier
	return TIER_FEATURES.basic;
}

// Update feature configuration
export async function updateFeatureConfig(organizationId, features) {
	const existing = await db.system_settings
		.where({ organization_id: organizationId, setting_key: "feature_config" })
		.first();

	const data = {
		organization_id: organizationId,
		setting_key: "feature_config",
		setting_value: JSON.stringify(features),
		setting_type: "json",
		updated_at: new Date().toISOString(),
	};

	if (existing) {
		await db.system_settings.update(existing.id, data);
	} else {
		await db.system_settings.add({
			id: crypto.randomUUID(),
			...data,
		});
	}
}

// Check if a feature is enabled
export async function isFeatureEnabled(organizationId, featureName) {
	const config = await getFeatureConfig(organizationId);
	return config[featureName] ?? false;
}
