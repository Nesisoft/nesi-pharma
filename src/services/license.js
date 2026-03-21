import { TIER_FEATURES, updateFeatureConfig } from "@/config/features";
import * as licenseApi from "./licenseApi";
import api from "../api/client";
import { createLogger } from "../utils/logger";

const log = createLogger("license");

/**
 * License Service
 * Handles license key validation, activation, and tier management
 * Integrates with external license management API
 */

const TIER_DISPLAY_NAMES = {
	basic: "Basic",
	standard: "Standard",
	professional: "Professional",
	enterprise: "Enterprise",
};

const TIER_DESCRIPTIONS = {
	basic: "Essential features for small pharmacies",
	standard: "Advanced features for growing businesses",
	professional: "Full-featured solution for established pharmacies",
	enterprise: "Custom solutions for pharmacy chains",
};

const TIER_PRICES = {
	basic: 0,
	standard: 49.99,
	professional: 99.99,
	enterprise: "Contact Sales",
};

const TIER_LIMITS = {
	basic: {
		users: 1,
		branches: 1,
		products: 50,
	},
	standard: {
		users: 3,
		branches: 1,
		products: 5000,
	},
	professional: {
		users: 10,
		branches: 3,
		products: -1, // Unlimited
	},
	enterprise: {
		users: -1, // Unlimited
		branches: -1, // Unlimited
		products: -1, // Unlimited
	},
};

// Storage key for the full license key (needed for deactivation)
const LICENSE_KEY_STORAGE = "pms_license_key";

/**
 * Map server features to frontend feature format
 * IMPORTANT: Uses ONLY the features specified by the server.
 * Features not included in server payload will be disabled (false).
 * Server sends features with exact same keys as frontend expects:
 * { customers: true, prescriptions: true, suppliers: true, ... }
 *
 * @param {object} serverFeatures - Features from server API response
 * @param {string} tier - The tier name (lowercase) - used only as fallback when no server features
 * @returns {object} - Features in frontend format
 */
const mapServerFeaturesToFrontend = (serverFeatures, tier) => {
	// List of all frontend feature keys
	const featureKeys = [
		"customers",
		"prescriptions",
		"suppliers",
		"barcodeScanning",
		"multiUser",
		"advancedReporting",
		"stockAdjustments",
		"auditLog",
		"notifications",
		"cartHolding",
		"cashReconciliation",
		"expiryAlerts",
		"lowStockAlerts",
		"purchaseOrders",
		"goodsReceiving",
		"supplierInvoicing",
		"dashboardAnalytics",
		"salesRefund",
		"fefoRecommendations",
		"inventoryReports",
		"periodComparison",
		"salesAnalytics",
		"backupRestore",
	];

	// If no server features provided, fall back to tier defaults
	if (!serverFeatures || typeof serverFeatures !== "object") {
		return { ...TIER_FEATURES[tier] };
	}

	// Initialize all features as false - only enable what server explicitly specifies
	const frontendFeatures = {};
	featureKeys.forEach((key) => {
		frontendFeatures[key] = false;
	});

	// Apply ONLY features that server explicitly sends
	featureKeys.forEach((key) => {
		if (serverFeatures[key] !== undefined) {
			frontendFeatures[key] = Boolean(serverFeatures[key]);
		}
	});

	return frontendFeatures;
};

/**
 * Map server limits to frontend format
 * Server sends: { maxUsers, maxBranches, maxProducts }
 * Frontend expects: { users, branches, products }
 *
 * @param {object} serverFeatures - Features from server API response
 * @returns {object} - Limits in frontend format
 */
const mapServerLimitsToFrontend = (serverFeatures) => {
	if (!serverFeatures || typeof serverFeatures !== "object") {
		return null;
	}

	return {
		users: serverFeatures.maxUsers ?? 1,
		branches: serverFeatures.maxBranches ?? 1,
		products: serverFeatures.maxProducts ?? 50,
	};
};

/**
 * Get current license for an organization via API
 */
export const getCurrentLicense = async () => {
	try {
		const response = await api.get("/licenses/current");
		if (!response.success || !response.data) {
			return {
				active: false,
				tier: "basic",
				tierName: "Basic (Free)",
				features: TIER_FEATURES.basic,
				limits: TIER_LIMITS.basic,
			};
		}

		const license = response.data;
		const isExpired =
			license.expires_at && new Date(license.expires_at) < new Date();

		// Use stored features if available (from server during activation)
		let features = TIER_FEATURES[license.tier] || TIER_FEATURES.basic;
		if (license.features) {
			try {
				const storedFeatures =
					typeof license.features === "string"
						? JSON.parse(license.features)
						: license.features;
				features = storedFeatures;
			} catch (e) {
				log.warn("Could not parse stored features, using tier defaults");
			}
		}

		// Use stored limits if available (from server during activation)
		let limits = TIER_LIMITS[license.tier] || TIER_LIMITS.basic;
		if (license.limits) {
			try {
				const storedLimits =
					typeof license.limits === "string"
						? JSON.parse(license.limits)
						: license.limits;
				limits = storedLimits;
			} catch (e) {
				log.warn("Could not parse stored limits, using tier defaults");
			}
		}

		return {
			id: license.id,
			active: license.status === "active" && !isExpired,
			tier: license.tier,
			tierName: TIER_DISPLAY_NAMES[license.tier],
			licenseKey: maskLicenseKey(license.license_key),
			activatedAt: license.activated_at,
			expiresAt: license.expires_at,
			validFrom: license.valid_from,
			duration: license.duration,
			isExpired,
			features,
			limits,
			activationId: license.activation_id,
		};
	} catch (error) {
		log.error("Error getting current license:", error);
		return {
			active: false,
			tier: "basic",
			tierName: "Basic (Free)",
			features: TIER_FEATURES.basic,
			limits: TIER_LIMITS.basic,
		};
	}
};

/**
 * Mask license key for display (show only first and last segments)
 */
const maskLicenseKey = (key) => {
	if (!key) return "";
	const parts = key.split("-");
	if (parts.length < 5) return key;
	return `${parts[0]}-****-****-${parts[3]}-${parts[4]}`;
};

/**
 * Get the full (unmasked) license key for API operations
 */
const getStoredLicenseKey = () => {
	return localStorage.getItem(LICENSE_KEY_STORAGE);
};

/**
 * Store the full license key securely
 */
const storeLicenseKey = (key) => {
	localStorage.setItem(LICENSE_KEY_STORAGE, key);
};

/**
 * Clear the stored license key
 */
const clearStoredLicenseKey = () => {
	localStorage.removeItem(LICENSE_KEY_STORAGE);
};

/**
 * Verify a license key with the external API
 * Returns license information without activating
 */
export const verifyLicenseKey = async (licenseKey) => {
	try {
		const response = await licenseApi.verifyLicense(licenseKey);

		if (!response.valid) {
			return {
				valid: false,
				error: response.message || "Invalid license key",
			};
		}

		// Tier is already normalized to lowercase by licenseApi
		const tier = response.tier || response.license?.tier?.toLowerCase();

		return {
			valid: true,
			tier: tier,
			tierName: TIER_DISPLAY_NAMES[tier] || tier,
			status: response.status || response.license?.status?.toLowerCase(),
			license: response.license,
			message: response.message,
		};
	} catch (error) {
		// Check for CORS errors
		if (error.message.includes("CORS")) {
			log.warn(
				"CORS error when verifying license, falling back to offline validation:",
				error.message
			);
			const offlineResult = validateLicenseOffline(licenseKey);
			if (offlineResult.valid) {
				offlineResult.corsError = true;
				offlineResult.message =
					"License format validated offline (CORS issue - server verification unavailable)";
			}
			return offlineResult;
		}

		// If API is unreachable for other reasons, fall back to offline validation
		log.warn(
			"License API unreachable, falling back to offline validation:",
			error.message
		);
		return validateLicenseOffline(licenseKey);
	}
};

/**
 * Offline license validation (fallback when API is unreachable)
 * Only validates format, cannot verify with server
 *
 * Server generates keys in format: XXXX-XXXX-XXXX-XXXX-XXXX
 * Example: S2PQ-UACH-4MLL-UZHH-9CPQ
 * First character indicates tier: B=Basic, S=Standard, P=Professional, E=Enterprise
 */
const validateLicenseOffline = (licenseKey) => {
	if (!licenseKey || typeof licenseKey !== "string") {
		return { valid: false, error: "License key is required" };
	}

	const key = licenseKey.trim().toUpperCase();

	// Pattern: 5 segments of 4 alphanumeric characters each
	const pattern =
		/^([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4})$/;
	const match = key.match(pattern);

	if (!match) {
		return {
			valid: false,
			error:
				"Invalid license key format. Expected format: XXXX-XXXX-XXXX-XXXX-XXXX",
		};
	}

	// First character of first segment indicates tier
	const tierCode = match[1][0];
	const CODE_TO_TIER = {
		B: "basic",
		S: "standard",
		P: "professional",
		E: "enterprise",
	};
	const tier = CODE_TO_TIER[tierCode] || "basic";

	return {
		valid: true,
		tier,
		tierName: TIER_DISPLAY_NAMES[tier],
		offlineValidation: true,
		message: "License validated offline. Online verification recommended.",
	};
};

/**
 * Activate a license key
 * 1. Activates on remote license server via licenseApi
 * 2. Stores license info locally via backend API
 */
export const activateLicense = async (licenseKey, pharmacyInfo = null) => {
	// First verify the license
	const verification = await verifyLicenseKey(licenseKey);
	if (!verification.valid) {
		throw new Error(verification.error || "Invalid license key");
	}

	// Build pharmacy object for remote API if pharmacyInfo provided
	let pharmacy = null;
	if (pharmacyInfo) {
		if (typeof pharmacyInfo === "string") {
			// Simple pharmacy name string
			pharmacy = { name: pharmacyInfo };
		} else if (typeof pharmacyInfo === "object") {
			// Full pharmacy object
			pharmacy = pharmacyInfo;
		}
	}

	// Activate on REMOTE license server
	const remoteResult = await licenseApi.activateLicense(licenseKey, pharmacy);

	if (!remoteResult.success) {
		throw new Error(remoteResult.message || "License activation failed on server");
	}

	// Extract license data from remote response
	const license = remoteResult.license || {};
	const activation = remoteResult.activation || {};

	// Map server features and limits to frontend format
	const tier = license.tier || verification.tier || "basic";
	const features = license.features
		? mapServerFeaturesToFrontend(license.features, tier)
		: TIER_FEATURES[tier] || TIER_FEATURES.basic;
	const limits = license.limits
		? mapServerLimitsToFrontend(license.limits)
		: TIER_LIMITS[tier] || TIER_LIMITS.basic;

	// Store license info in local backend database
	try {
		await api.post("/licenses/store", {
			license_key: licenseKey.trim().toUpperCase(),
			tier: tier,
			status: "active",
			activation_id: activation.id,
			activated_at: activation.activatedAt || new Date().toISOString(),
			valid_from: license.validFrom,
			expires_at: license.expiresAt,
			duration: license.duration,
			features: JSON.stringify(features),
			limits: JSON.stringify(limits),
		});
	} catch (storeError) {
		log.warn("Could not store license locally:", storeError.message);
		// Continue anyway - remote activation succeeded
	}

	// Store full license key for future deactivation
	storeLicenseKey(licenseKey.trim().toUpperCase());

	// Update feature configuration
	await updateFeatureConfig(features);

	return {
		success: true,
		tier: tier,
		tierName: TIER_DISPLAY_NAMES[tier],
		duration: license.duration,
		validFrom: license.validFrom,
		expiresAt: license.expiresAt,
		features: features,
		limits: limits,
		activationId: activation.id,
		message: remoteResult.message || "License activated successfully",
	};
};

/**
 * Deactivate current license
 * 1. Deactivates on remote license server via licenseApi
 * 2. Clears license info from local backend
 */
export const deactivateLicense = async () => {
	// Get the full license key for API deactivation
	const fullLicenseKey = getStoredLicenseKey();

	if (!fullLicenseKey) {
		throw new Error("No active license found to deactivate");
	}

	// Get activation ID if stored (for more reliable deactivation)
	let activationId = null;
	try {
		const currentLicense = await getCurrentLicense();
		activationId = currentLicense.activationId;
	} catch (e) {
		// Continue without activation ID
	}

	// Deactivate on REMOTE license server
	try {
		await licenseApi.deactivateLicense(fullLicenseKey, activationId);
	} catch (remoteError) {
		// If remote deactivation fails, still try to clean up locally
		log.error("Remote deactivation failed:", remoteError.message);
		// Re-throw if it's not a network error - the license might still be active on server
		if (!remoteError.message.includes("CORS") && !remoteError.message.includes("fetch")) {
			throw remoteError;
		}
	}

	// Clear license info from local backend
	try {
		await api.post("/licenses/clear");
	} catch (clearError) {
		log.warn("Could not clear license from backend:", clearError.message);
	}

	// Clear stored license key
	clearStoredLicenseKey();

	// Reset features to basic tier
	await updateFeatureConfig(TIER_FEATURES.basic);

	return {
		success: true,
		message: "License deactivated successfully",
	};
};

/**
 * Get tier information
 */
export const getTierInfo = (tier) => {
	return {
		name: TIER_DISPLAY_NAMES[tier] || tier,
		description: TIER_DESCRIPTIONS[tier] || "",
		price: TIER_PRICES[tier] ?? 0,
		features: TIER_FEATURES[tier] || {},
		limits: TIER_LIMITS[tier] || {},
	};
};

/**
 * Get all available tiers (from API or local fallback)
 */
export const getAllTiers = async () => {
	try {
		const apiResponse = await licenseApi.getLicenseTiers();
		if (apiResponse.tiers && Array.isArray(apiResponse.tiers)) {
			return apiResponse.tiers.map((tier) => ({
				id: tier.id || tier.name?.toLowerCase(),
				name: tier.name || TIER_DISPLAY_NAMES[tier.id],
				description: tier.description || TIER_DESCRIPTIONS[tier.id],
				price: tier.price ?? TIER_PRICES[tier.id],
				features: tier.features || TIER_FEATURES[tier.id],
				limits: tier.limits || TIER_LIMITS[tier.id],
			}));
		}
	} catch (error) {
		log.warn(
			"Could not fetch tiers from API, using local defaults:",
			error.message
		);
	}

	// Fall back to local tier definitions
	return Object.keys(TIER_DISPLAY_NAMES).map((tier) => ({
		id: tier,
		...getTierInfo(tier),
	}));
};

/**
 * Get all available tiers (sync version for backward compatibility)
 */
export const getAllTiersSync = () => {
	return Object.keys(TIER_DISPLAY_NAMES).map((tier) => ({
		id: tier,
		...getTierInfo(tier),
	}));
};

/**
 * Check if organization has reached a limit via API
 */
export const checkLimit = async (limitType) => {
	const license = await getCurrentLicense();
	const limit = license.limits[limitType];

	if (limit === -1) {
		return { withinLimit: true, current: 0, limit: "Unlimited" };
	}

	// Get current counts from API
	const response = await api.get("/licenses/limits");
	if (!response.success) {
		return { withinLimit: true, current: 0, limit };
	}

	const counts = response.data;
	let current = 0;

	switch (limitType) {
		case "users":
			current = counts.users || 0;
			break;
		case "branches":
			current = counts.branches || 0;
			break;
		case "products":
			current = counts.products || 0;
			break;
		default:
			return { withinLimit: true, current: 0, limit };
	}

	return {
		withinLimit: current < limit,
		current,
		limit,
		remaining: Math.max(0, limit - current),
	};
};

/**
 * Get license history via API
 */
export const getLicenseHistory = async () => {
	const response = await api.get("/licenses/history");
	if (!response.success) {
		return [];
	}

	return (response.data || []).map((license) => ({
		id: license.id,
		tier: license.tier,
		tierName: TIER_DISPLAY_NAMES[license.tier],
		status: license.status,
		licenseKey: maskLicenseKey(license.license_key),
		duration: license.duration,
		validFrom: license.valid_from,
		activatedAt: license.activated_at,
		expiresAt: license.expires_at,
		deactivatedAt: license.deactivated_at,
		createdAt: license.created_at,
	}));
};

/**
 * Check license status with remote server (periodic verification)
 */
export const verifyLicenseWithServer = async () => {
	const storedKey = getStoredLicenseKey();
	if (!storedKey) {
		return { verified: false, message: "No license key found" };
	}

	try {
		// Verify with REMOTE license server
		const response = await licenseApi.verifyLicense(storedKey);

		if (!response.valid) {
			// License was revoked or expired on server
			await updateFeatureConfig(TIER_FEATURES.basic);

			return {
				verified: false,
				revoked: true,
				message: response.message || "License is no longer valid",
			};
		}

		return {
			verified: true,
			license: response.license,
			tier: response.tier,
			message: "License verified successfully",
		};
	} catch (error) {
		// Network error - assume still valid for offline operation
		if (error.message.includes("CORS") || error.message.includes("fetch")) {
			return {
				verified: true,
				offline: true,
				message: "Offline verification - license assumed valid",
			};
		}
		// Other errors - license may be invalid
		return {
			verified: false,
			error: error.message,
			message: error.message || "License verification failed",
		};
	}
};

/**
 * Check if license server is reachable
 */
export const checkServerConnection = async () => {
	return await licenseApi.checkServerConnection();
};

export default {
	getCurrentLicense,
	verifyLicenseKey,
	activateLicense,
	deactivateLicense,
	getTierInfo,
	getAllTiers,
	getAllTiersSync,
	checkLimit,
	getLicenseHistory,
	verifyLicenseWithServer,
	checkServerConnection,
};
