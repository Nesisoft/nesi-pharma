/**
 * Data Access Configuration - API-Only Mode
 *
 * All tiers use direct API calls. No IndexedDB caching.
 * Enterprise offline sync will be designed separately.
 */

import { api } from '@/api/client';

// Data access mode (API-only for now)
export const DATA_ACCESS_MODE = {
  API_ONLY: 'api_only',
};

// Professional tier network modes (for future use)
export const PROFESSIONAL_MODE = {
  LOCAL: 'local',
  ONLINE: 'online',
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

    // All tiers use API-only mode (no caching)
    currentConfig = {
      tier,
      professionalMode,
      dataAccessMode: DATA_ACCESS_MODE.API_ONLY,
      organizationId,
    };

    notifyListeners();
    console.log(`Data access initialized: tier=${tier}, mode=api_only`);

    return currentConfig;
  } catch (error) {
    console.error('Failed to initialize data access:', error);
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
 * Check if caching is enabled (always false - no caching)
 */
export function isCachingEnabled() {
  return false;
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
    await api.put(`/organizations/${organizationId}`, {
      professional_mode: mode,
    });

    currentConfig.professionalMode = mode;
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
