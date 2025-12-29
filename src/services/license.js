import db, { generateId, now } from './database/db';
import { TIER_FEATURES, updateFeatureConfig } from '@/config/features';

/**
 * License Service
 * Handles license key generation, validation, and tier management
 */

// License key format: TIER-XXXX-XXXX-XXXX-CHECKSUM
// TIER: B (Basic), S (Standard), P (Professional), E (Enterprise)
// XXXX: Random alphanumeric segments
// CHECKSUM: Verification digits

const TIER_CODES = {
  basic: 'B',
  standard: 'S',
  professional: 'P',
  enterprise: 'E',
};

const CODE_TO_TIER = {
  B: 'basic',
  S: 'standard',
  P: 'professional',
  E: 'enterprise',
};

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

/**
 * Generate a random alphanumeric string
 */
const generateSegment = (length = 4) => {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let result = '';
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
};

/**
 * Calculate checksum for license validation
 */
const calculateChecksum = (segments) => {
  const str = segments.join('');
  let sum = 0;
  for (let i = 0; i < str.length; i++) {
    sum += str.charCodeAt(i) * (i + 1);
  }
  return (sum % 100).toString().padStart(2, '0');
};

/**
 * Generate a new license key
 */
export const generateLicenseKey = (tier = 'basic') => {
  const tierCode = TIER_CODES[tier] || 'B';
  const segments = [
    tierCode + generateSegment(3),
    generateSegment(4),
    generateSegment(4),
    generateSegment(4),
  ];
  const checksum = calculateChecksum(segments);
  return `${segments.join('-')}-${checksum}`;
};

/**
 * Validate license key format and checksum
 */
export const validateLicenseFormat = (licenseKey) => {
  if (!licenseKey || typeof licenseKey !== 'string') {
    return { valid: false, error: 'License key is required' };
  }

  // Remove spaces and convert to uppercase
  const key = licenseKey.trim().toUpperCase();

  // Check format: X###-####-####-####-##
  const pattern = /^([BSPE][A-Z0-9]{3})-([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4})-(\d{2})$/;
  const match = key.match(pattern);

  if (!match) {
    return { valid: false, error: 'Invalid license key format' };
  }

  const [, seg1, seg2, seg3, seg4, checksum] = match;
  const segments = [seg1, seg2, seg3, seg4];
  const expectedChecksum = calculateChecksum(segments);

  if (checksum !== expectedChecksum) {
    return { valid: false, error: 'Invalid license key checksum' };
  }

  const tierCode = seg1[0];
  const tier = CODE_TO_TIER[tierCode];

  if (!tier) {
    return { valid: false, error: 'Unknown license tier' };
  }

  return {
    valid: true,
    tier,
    tierName: TIER_DISPLAY_NAMES[tier],
    normalizedKey: key,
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

  return {
    id: license.id,
    active: license.status === 'active' && !isExpired,
    tier: license.tier,
    tierName: TIER_DISPLAY_NAMES[license.tier],
    licenseKey: maskLicenseKey(license.license_key),
    activatedAt: license.activated_at,
    expiresAt: license.expires_at,
    isExpired,
    features: TIER_FEATURES[license.tier] || TIER_FEATURES.basic,
    limits: TIER_LIMITS[license.tier] || TIER_LIMITS.basic,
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
 * Activate a license key
 */
export const activateLicense = async (organizationId, licenseKey) => {
  // Validate the license key
  const validation = validateLicenseFormat(licenseKey);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  // Check if license key is already in use
  const existingLicense = await db.licenses
    .where('license_key')
    .equals(validation.normalizedKey)
    .first();

  if (existingLicense && existingLicense.organization_id !== organizationId) {
    throw new Error('This license key is already activated on another account');
  }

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

  // Calculate expiry (1 year from activation)
  const expiresAt = new Date();
  expiresAt.setFullYear(expiresAt.getFullYear() + 1);

  // Create new license
  const newLicense = {
    id: generateId(),
    organization_id: organizationId,
    license_key: validation.normalizedKey,
    tier: validation.tier,
    status: 'active',
    activated_at: now(),
    expires_at: expiresAt.toISOString(),
    created_at: now(),
    updated_at: now(),
  };

  await db.licenses.add(newLicense);

  // Update organization tier
  await db.organizations.update(organizationId, {
    subscription_tier: validation.tier,
    updated_at: now(),
  });

  // Update feature configuration based on tier
  await updateFeatureConfig(organizationId, TIER_FEATURES[validation.tier]);

  return {
    success: true,
    tier: validation.tier,
    tierName: validation.tierName,
    expiresAt: expiresAt.toISOString(),
  };
};

/**
 * Deactivate current license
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

  await db.licenses.update(license.id, {
    status: 'deactivated',
    updated_at: now(),
  });

  // Reset organization to basic tier
  await db.organizations.update(organizationId, {
    subscription_tier: 'basic',
    updated_at: now(),
  });

  // Reset features to basic tier
  await updateFeatureConfig(organizationId, TIER_FEATURES.basic);

  return { success: true };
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
 * Get all available tiers
 */
export const getAllTiers = () => {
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
      activatedAt: license.activated_at,
      expiresAt: license.expires_at,
      createdAt: license.created_at,
    }));
};

/**
 * Generate demo license keys for testing
 */
export const generateDemoLicenses = () => {
  return {
    basic: generateLicenseKey('basic'),
    standard: generateLicenseKey('standard'),
    professional: generateLicenseKey('professional'),
    enterprise: generateLicenseKey('enterprise'),
  };
};

export default {
  generateLicenseKey,
  validateLicenseFormat,
  getCurrentLicense,
  activateLicense,
  deactivateLicense,
  getTierInfo,
  getAllTiers,
  checkLimit,
  getLicenseHistory,
  generateDemoLicenses,
};
