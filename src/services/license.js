import db, { generateId, now } from './database/db';
import { TIER_FEATURES, updateFeatureConfig } from '@/config/features';
import * as licenseApi from './licenseApi';

/**
 * License Service
 * Handles license key validation, activation, and tier management
 * Integrates with external license management API
 */

const TIER_DISPLAY_NAMES = {
  basic: 'Basic',
  standard: 'Standard',
  professional: 'Professional',
  enterprise: 'Enterprise',
};

const TIER_DESCRIPTIONS = {
  basic: 'Essential features for small pharmacies',
  standard: 'Advanced features for growing businesses',
  professional: 'Full-featured solution for established pharmacies',
  enterprise: 'Custom solutions for pharmacy chains',
};

const TIER_PRICES = {
  basic: 0,
  standard: 49.99,
  professional: 99.99,
  enterprise: 'Contact Sales',
};

const TIER_LIMITS = {
  basic: {
    users: 1,
    branches: 1,
    products: 500,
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
const LICENSE_KEY_STORAGE = 'pms_license_key';

/**
 * Map server feature keys to frontend feature keys
 * Server sends: { prescriptionManagement: true, customerManagement: true, ... }
 * Frontend expects: { prescriptions: true, customers: true, ... }
 */
const SERVER_TO_FRONTEND_FEATURE_MAP = {
  // Server key -> Frontend key
  prescriptionManagement: 'prescriptions',
  customerManagement: 'customers',
  supplierManagement: 'suppliers',
  expiryAlerts: 'expiryAlerts',
  lowStockAlerts: 'lowStockAlerts',
  purchaseOrders: 'purchaseOrders',
  cashReconciliation: 'cashReconciliation',
  advancedAnalytics: 'advancedReporting',
  auditTrail: 'auditLog',
  multiLocation: 'multiUser', // Map multiLocation to multiUser capability
  apiAccess: 'barcodeScanning', // API access implies barcode scanning capability
  prioritySupport: 'notifications', // Priority support implies notifications
  dedicatedSupport: 'notifications',
  // Additional mappings for specific features
  salesTracking: 'salesAnalytics',
  inventoryManagement: 'stockAdjustments',
  basicReports: 'inventoryReports',
};

/**
 * Map server features to frontend feature format
 * @param {object} serverFeatures - Features from server API response
 * @param {string} tier - The tier name (lowercase)
 * @returns {object} - Features in frontend format
 */
const mapServerFeaturesToFrontend = (serverFeatures, tier) => {
  // Start with the tier's default features
  const frontendFeatures = { ...TIER_FEATURES[tier] };

  if (!serverFeatures || typeof serverFeatures !== 'object') {
    return frontendFeatures;
  }

  // Map each server feature to frontend format
  Object.entries(serverFeatures).forEach(([serverKey, serverValue]) => {
    const frontendKey = SERVER_TO_FRONTEND_FEATURE_MAP[serverKey];
    if (frontendKey) {
      // Convert to boolean (server might send numbers or strings)
      frontendFeatures[frontendKey] = Boolean(serverValue) || serverValue === -1;
    }
  });

  // Enable all features based on tier capabilities from server
  // If server says advancedAnalytics is true, enable related frontend features
  if (serverFeatures.advancedAnalytics) {
    frontendFeatures.dashboardAnalytics = true;
    frontendFeatures.salesAnalytics = true;
    frontendFeatures.periodComparison = true;
    frontendFeatures.inventoryReports = true;
    frontendFeatures.advancedReporting = true;
  }

  if (serverFeatures.prescriptionManagement) {
    frontendFeatures.prescriptions = true;
  }

  if (serverFeatures.customerManagement) {
    frontendFeatures.customers = true;
  }

  if (serverFeatures.supplierManagement) {
    frontendFeatures.suppliers = true;
    frontendFeatures.purchaseOrders = true;
    frontendFeatures.goodsReceiving = true;
    frontendFeatures.supplierInvoicing = true;
  }

  if (serverFeatures.expiryAlerts) {
    frontendFeatures.expiryAlerts = true;
    frontendFeatures.fefoRecommendations = true;
    frontendFeatures.lowStockAlerts = true;
  }

  if (serverFeatures.cashReconciliation) {
    frontendFeatures.cashReconciliation = true;
  }

  if (serverFeatures.auditTrail) {
    frontendFeatures.auditLog = true;
  }

  if (serverFeatures.multiLocation) {
    frontendFeatures.multiUser = true;
  }

  // Enable backup/restore for standard and above
  if (tier !== 'basic') {
    frontendFeatures.backupRestore = true;
    frontendFeatures.salesRefund = true;
    frontendFeatures.cartHolding = true;
    frontendFeatures.barcodeScanning = true;
    frontendFeatures.notifications = true;
  }

  return frontendFeatures;
};

/**
 * Map server limits to frontend format
 * @param {object} serverFeatures - Features from server API response
 * @returns {object} - Limits in frontend format
 */
const mapServerLimitsToFrontend = (serverFeatures) => {
  if (!serverFeatures || typeof serverFeatures !== 'object') {
    return null;
  }

  return {
    users: serverFeatures.maxUsers ?? 1,
    branches: serverFeatures.maxLocations ?? 1,
    products: serverFeatures.maxProducts ?? 500,
  };
};

/**
 * Get current license for an organization
 */
export const getCurrentLicense = async (organizationId) => {
  const license = await db.licenses
    .where('organization_id')
    .equals(organizationId)
    .first();

  if (!license) {
    return {
      active: false,
      tier: 'basic',
      tierName: 'Basic (Free)',
      features: TIER_FEATURES.basic,
      limits: TIER_LIMITS.basic,
    };
  }

  const isExpired = license.expires_at && new Date(license.expires_at) < new Date();

  // Use features from license if available, otherwise fall back to tier defaults
  let features = TIER_FEATURES[license.tier] || TIER_FEATURES.basic;
  if (license.features) {
    try {
      const storedFeatures = typeof license.features === 'string'
        ? JSON.parse(license.features)
        : license.features;
      features = { ...features, ...storedFeatures };
    } catch (e) {
      console.warn('Could not parse stored features, using tier defaults');
    }
  }

  // Use limits from license if available, otherwise fall back to tier defaults
  let limits = TIER_LIMITS[license.tier] || TIER_LIMITS.basic;
  if (license.limits) {
    try {
      const storedLimits = typeof license.limits === 'string'
        ? JSON.parse(license.limits)
        : license.limits;
      limits = { ...limits, ...storedLimits };
    } catch (e) {
      console.warn('Could not parse stored limits, using tier defaults');
    }
  }

  return {
    id: license.id,
    active: license.status === 'active' && !isExpired,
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
};

/**
 * Mask license key for display (show only first and last segments)
 */
const maskLicenseKey = (key) => {
  if (!key) return '';
  const parts = key.split('-');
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
        error: response.message || 'Invalid license key',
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
    if (error.message.includes('CORS')) {
      console.warn('CORS error when verifying license, falling back to offline validation:', error.message);
      const offlineResult = validateLicenseOffline(licenseKey);
      if (offlineResult.valid) {
        offlineResult.corsError = true;
        offlineResult.message = 'License format validated offline (CORS issue - server verification unavailable)';
      }
      return offlineResult;
    }

    // If API is unreachable for other reasons, fall back to offline validation
    console.warn('License API unreachable, falling back to offline validation:', error.message);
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
  if (!licenseKey || typeof licenseKey !== 'string') {
    return { valid: false, error: 'License key is required' };
  }

  const key = licenseKey.trim().toUpperCase();

  // Pattern: 5 segments of 4 alphanumeric characters each
  const pattern = /^([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4})$/;
  const match = key.match(pattern);

  if (!match) {
    return { valid: false, error: 'Invalid license key format. Expected format: XXXX-XXXX-XXXX-XXXX-XXXX' };
  }

  // First character of first segment indicates tier
  const tierCode = match[1][0];
  const CODE_TO_TIER = { B: 'basic', S: 'standard', P: 'professional', E: 'enterprise' };
  const tier = CODE_TO_TIER[tierCode] || 'basic';

  return {
    valid: true,
    tier,
    tierName: TIER_DISPLAY_NAMES[tier],
    offlineValidation: true,
    message: 'License validated offline. Online verification recommended.',
  };
};

/**
 * Activate a license key via external API
 * Uses license data from API response (tier, duration, features, etc.)
 */
export const activateLicense = async (organizationId, licenseKey, organizationName = '') => {
  // First verify the license
  const verification = await verifyLicenseKey(licenseKey);
  if (!verification.valid) {
    throw new Error(verification.error || 'Invalid license key');
  }

  // Check if license key is already in use by another organization
  const existingLicense = await db.licenses
    .where('license_key')
    .equals(licenseKey.trim().toUpperCase())
    .first();

  if (existingLicense && existingLicense.organization_id !== organizationId) {
    throw new Error('This license key is already activated on another account');
  }

  // Activate via API
  let apiResponse;
  try {
    apiResponse = await licenseApi.activateLicense(licenseKey, organizationName);
  } catch (error) {
    throw new Error(error.message || 'Failed to activate license with server');
  }

  if (!apiResponse.success) {
    throw new Error(apiResponse.message || 'License activation failed');
  }

  // Extract license data from API response
  const licenseData = apiResponse.license || {};
  const activationData = apiResponse.activation || {};

  // Normalize tier to lowercase (server may send "STANDARD", we need "standard")
  const rawTier = licenseData.tier || verification.tier || 'basic';
  const tier = typeof rawTier === 'string' ? rawTier.toLowerCase() : 'basic';

  // Calculate dates from API response or use defaults
  const duration = licenseData.duration || 365; // Default 1 year if not specified
  const validFrom = licenseData.validFrom || new Date().toISOString();
  const expiresAt = licenseData.expiresAt || calculateExpiryDate(validFrom, duration);

  // Map server features to frontend format, or use tier defaults
  const serverFeatures = licenseData.features;
  const features = serverFeatures
    ? mapServerFeaturesToFrontend(serverFeatures, tier)
    : TIER_FEATURES[tier];

  // Map server limits to frontend format, or use tier defaults
  const serverLimits = mapServerLimitsToFrontend(serverFeatures);
  const limits = serverLimits || TIER_LIMITS[tier];

  console.log('License activation - tier:', tier, 'features:', features, 'limits:', limits);

  // Deactivate any existing license for this organization
  const currentLicense = await db.licenses
    .where('organization_id')
    .equals(organizationId)
    .first();

  if (currentLicense) {
    await db.licenses.update(currentLicense.id, {
      status: 'replaced',
      updated_at: now(),
    });
  }

  // Create new license record with API data
  const normalizedKey = licenseKey.trim().toUpperCase();
  const newLicense = {
    id: generateId(),
    organization_id: organizationId,
    license_key: normalizedKey,
    tier: tier,
    status: 'active',
    duration: duration,
    valid_from: validFrom,
    activated_at: now(),
    expires_at: expiresAt,
    features: JSON.stringify(features),
    limits: JSON.stringify(limits),
    activation_id: activationData.id || null,
    server_license_id: licenseData.id || null,
    created_at: now(),
    updated_at: now(),
  };

  await db.licenses.add(newLicense);

  // Store full license key for future deactivation
  storeLicenseKey(normalizedKey);

  // Update organization tier
  await db.organizations.update(organizationId, {
    subscription_tier: tier,
    updated_at: now(),
  });

  // Update feature configuration based on tier/API features
  await updateFeatureConfig(organizationId, features);

  return {
    success: true,
    tier: tier,
    tierName: TIER_DISPLAY_NAMES[tier],
    duration: duration,
    validFrom: validFrom,
    expiresAt: expiresAt,
    features: features,
    limits: limits,
    message: apiResponse.message || 'License activated successfully',
  };
};

/**
 * Calculate expiry date from valid_from and duration (days)
 */
const calculateExpiryDate = (validFrom, durationDays) => {
  const date = new Date(validFrom);
  date.setDate(date.getDate() + durationDays);
  return date.toISOString();
};

/**
 * Deactivate current license via external API
 */
export const deactivateLicense = async (organizationId) => {
  const license = await db.licenses
    .where('organization_id')
    .equals(organizationId)
    .filter(l => l.status === 'active')
    .first();

  if (!license) {
    throw new Error('No active license found');
  }

  // Get the full license key for API deactivation
  const fullLicenseKey = getStoredLicenseKey() || license.license_key;

  // Attempt to deactivate via API
  try {
    const apiResponse = await licenseApi.deactivateLicense(fullLicenseKey);

    if (!apiResponse.success) {
      throw new Error(apiResponse.message || 'Deactivation failed');
    }
  } catch (error) {
    // If API call fails, still proceed with local deactivation but warn
    console.warn('API deactivation failed:', error.message);
    // We'll still deactivate locally to allow offline operation
  }

  // Update local license status
  await db.licenses.update(license.id, {
    status: 'deactivated',
    deactivated_at: now(),
    updated_at: now(),
  });

  // Clear stored license key
  clearStoredLicenseKey();

  // Reset organization to basic tier
  await db.organizations.update(organizationId, {
    subscription_tier: 'basic',
    updated_at: now(),
  });

  // Reset features to basic tier
  await updateFeatureConfig(organizationId, TIER_FEATURES.basic);

  return {
    success: true,
    message: 'License deactivated successfully',
  };
};

/**
 * Get tier information
 */
export const getTierInfo = (tier) => {
  return {
    name: TIER_DISPLAY_NAMES[tier] || tier,
    description: TIER_DESCRIPTIONS[tier] || '',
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
      return apiResponse.tiers.map(tier => ({
        id: tier.id || tier.name?.toLowerCase(),
        name: tier.name || TIER_DISPLAY_NAMES[tier.id],
        description: tier.description || TIER_DESCRIPTIONS[tier.id],
        price: tier.price ?? TIER_PRICES[tier.id],
        features: tier.features || TIER_FEATURES[tier.id],
        limits: tier.limits || TIER_LIMITS[tier.id],
      }));
    }
  } catch (error) {
    console.warn('Could not fetch tiers from API, using local defaults:', error.message);
  }

  // Fall back to local tier definitions
  return Object.keys(TIER_DISPLAY_NAMES).map(tier => ({
    id: tier,
    ...getTierInfo(tier),
  }));
};

/**
 * Get all available tiers (sync version for backward compatibility)
 */
export const getAllTiersSync = () => {
  return Object.keys(TIER_DISPLAY_NAMES).map(tier => ({
    id: tier,
    ...getTierInfo(tier),
  }));
};

/**
 * Check if organization has reached a limit
 */
export const checkLimit = async (organizationId, limitType) => {
  const license = await getCurrentLicense(organizationId);
  const limit = license.limits[limitType];

  if (limit === -1) {
    return { withinLimit: true, current: 0, limit: 'Unlimited' };
  }

  let current = 0;
  switch (limitType) {
    case 'users':
      current = await db.users
        .where('organization_id')
        .equals(organizationId)
        .count();
      break;
    case 'branches':
      current = await db.branches
        .where('organization_id')
        .equals(organizationId)
        .count();
      break;
    case 'products':
      current = await db.products
        .where('organization_id')
        .equals(organizationId)
        .count();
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
 * Get license history for an organization
 */
export const getLicenseHistory = async (organizationId) => {
  const licenses = await db.licenses
    .where('organization_id')
    .equals(organizationId)
    .toArray();

  return licenses
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .map(license => ({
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
 * Check license status with server (periodic verification)
 */
export const verifyLicenseWithServer = async (organizationId) => {
  const storedKey = getStoredLicenseKey();
  if (!storedKey) {
    return { verified: false, message: 'No license key found' };
  }

  try {
    const response = await licenseApi.verifyLicense(storedKey);

    if (!response.valid) {
      // License was revoked or expired on server - deactivate locally
      await db.licenses
        .where('organization_id')
        .equals(organizationId)
        .filter(l => l.status === 'active')
        .modify({ status: 'revoked', updated_at: now() });

      await db.organizations.update(organizationId, {
        subscription_tier: 'basic',
        updated_at: now(),
      });

      await updateFeatureConfig(organizationId, TIER_FEATURES.basic);

      return {
        verified: false,
        revoked: true,
        message: response.message || 'License is no longer valid',
      };
    }

    // Update expiry if changed on server
    const license = response.license;
    if (license && license.expiresAt) {
      await db.licenses
        .where('organization_id')
        .equals(organizationId)
        .filter(l => l.status === 'active')
        .modify({
          expires_at: license.expiresAt,
          updated_at: now(),
        });
    }

    return {
      verified: true,
      license: response.license,
      message: 'License verified successfully',
    };
  } catch (error) {
    // Network error - assume still valid for offline operation
    return {
      verified: true,
      offline: true,
      message: 'Offline verification - license assumed valid',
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
