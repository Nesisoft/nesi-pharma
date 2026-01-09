/**
 * Data Access Configuration - Tier-Based Data Access
 *
 * Determines how data is accessed based on subscription tier and mode:
 *
 * - Basic & Standard: Direct API (no IndexedDB caching)
 * - Professional (Local): Direct API (no IndexedDB caching)
 * - Professional (Online/LAN): API + IndexedDB caching
 * - Enterprise: API + IndexedDB caching
 */

import { api } from '@/api/client';

// Data access modes
export const DATA_ACCESS_MODE = {
  API_ONLY: 'api_only',      // Direct API calls, no caching
  API_WITH_CACHE: 'api_cache', // API calls with IndexedDB cache
};

// Professional tier network modes
export const PROFESSIONAL_MODE = {
  LOCAL: 'local',   // Single PC, local SQLite - no caching
  ONLINE: 'online', // LAN/Network with MySQL - with caching
};

// Tier to data access mode mapping
const TIER_DATA_ACCESS = {
  basic: DATA_ACCESS_MODE.API_ONLY,
  standard: DATA_ACCESS_MODE.API_ONLY,
  professional: null, // Depends on professional_mode setting
  enterprise: DATA_ACCESS_MODE.API_WITH_CACHE,
};

// Store current configuration in memory
let currentConfig = {
  tier: 'basic',
  professionalMode: PROFESSIONAL_MODE.LOCAL,
  dataAccessMode: DATA_ACCESS_MODE.API_ONLY,
  organizationId: null,
};

// Listeners for config changes
const configListeners = new Set();

/**
 * Initialize data access configuration from backend
 */
export async function initializeDataAccess(organizationId) {
  try {
    // Get current license info from backend
    const response = await api.get('/licenses/current');
    const license = response.data;

    const tier = license?.tier || 'basic';

    // Get professional mode setting if applicable
    let professionalMode = PROFESSIONAL_MODE.LOCAL;
    if (tier === 'professional') {
      try {
        const settingsResponse = await api.get('/organizations/' + organizationId);
        const org = settingsResponse.data;
        professionalMode = org?.professional_mode || PROFESSIONAL_MODE.LOCAL;
      } catch (e) {
        console.warn('Could not get professional mode setting, defaulting to local');
      }
    }

    // Determine data access mode
    let dataAccessMode;
    if (tier === 'professional') {
      dataAccessMode = professionalMode === PROFESSIONAL_MODE.ONLINE
        ? DATA_ACCESS_MODE.API_WITH_CACHE
        : DATA_ACCESS_MODE.API_ONLY;
    } else {
      dataAccessMode = TIER_DATA_ACCESS[tier] || DATA_ACCESS_MODE.API_ONLY;
    }

    // Update current config
    currentConfig = {
      tier,
      professionalMode,
      dataAccessMode,
      organizationId,
    };

    // Notify listeners
    notifyListeners();

    console.log(`Data access initialized: tier=${tier}, mode=${dataAccessMode}`);

    return currentConfig;
  } catch (error) {
    console.error('Failed to initialize data access:', error);
    // Default to API-only mode on error
    currentConfig = {
      tier: 'basic',
      professionalMode: PROFESSIONAL_MODE.LOCAL,
      dataAccessMode: DATA_ACCESS_MODE.API_ONLY,
      organizationId,
    };
    return currentConfig;
  }
}

/**
 * Get current data access configuration
 */
export function getDataAccessConfig() {
  return { ...currentConfig };
}

/**
 * Check if caching is enabled for current tier
 */
export function isCachingEnabled() {
  return currentConfig.dataAccessMode === DATA_ACCESS_MODE.API_WITH_CACHE;
}

/**
 * Get current tier
 */
export function getCurrentTier() {
  return currentConfig.tier;
}

/**
 * Get current data access mode
 */
export function getDataAccessMode() {
  return currentConfig.dataAccessMode;
}

/**
 * Update professional mode setting
 */
export async function setProfessionalMode(mode, organizationId) {
  if (currentConfig.tier !== 'professional') {
    console.warn('Professional mode can only be set for professional tier');
    return;
  }

  try {
    // Update on backend
    await api.put(`/organizations/${organizationId}`, {
      professional_mode: mode,
    });

    // Update local config
    currentConfig.professionalMode = mode;
    currentConfig.dataAccessMode = mode === PROFESSIONAL_MODE.ONLINE
      ? DATA_ACCESS_MODE.API_WITH_CACHE
      : DATA_ACCESS_MODE.API_ONLY;

    // Notify listeners
    notifyListeners();

    return currentConfig;
  } catch (error) {
    console.error('Failed to update professional mode:', error);
    throw error;
  }
}

/**
 * Subscribe to config changes
 */
export function onDataAccessChange(callback) {
  configListeners.add(callback);
  return () => configListeners.delete(callback);
}

/**
 * Notify all listeners of config change
 */
function notifyListeners() {
  configListeners.forEach(callback => {
    try {
      callback(currentConfig);
    } catch (e) {
      console.error('Config listener error:', e);
    }
  });
}

/**
 * Reset configuration (for logout)
 */
export function resetDataAccess() {
  currentConfig = {
    tier: 'basic',
    professionalMode: PROFESSIONAL_MODE.LOCAL,
    dataAccessMode: DATA_ACCESS_MODE.API_ONLY,
    organizationId: null,
  };
  notifyListeners();
}

export default {
  DATA_ACCESS_MODE,
  PROFESSIONAL_MODE,
  initializeDataAccess,
  getDataAccessConfig,
  isCachingEnabled,
  getCurrentTier,
  getDataAccessMode,
  setProfessionalMode,
  onDataAccessChange,
  resetDataAccess,
};
