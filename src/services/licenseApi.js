/**
 * License API Service
 * Handles communication with external license management API
 */

// API Base URL - can be configured via environment variable
const API_BASE_URL = import.meta.env.VITE_LICENSE_API_URL || 'https://api.nesisoft.com';

/**
 * Generate device fingerprint for license activation
 * Creates a unique identifier based on browser and device characteristics
 */
export const generateDeviceFingerprint = async () => {
  const components = [];

  // Screen properties
  components.push(`screen:${screen.width}x${screen.height}x${screen.colorDepth}`);

  // Timezone
  components.push(`tz:${Intl.DateTimeFormat().resolvedOptions().timeZone}`);

  // Language
  components.push(`lang:${navigator.language}`);

  // Platform
  components.push(`platform:${navigator.platform}`);

  // Hardware concurrency (CPU cores)
  if (navigator.hardwareConcurrency) {
    components.push(`cores:${navigator.hardwareConcurrency}`);
  }

  // Device memory (if available)
  if (navigator.deviceMemory) {
    components.push(`memory:${navigator.deviceMemory}`);
  }

  // WebGL renderer
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (gl) {
      const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
      if (debugInfo) {
        const renderer = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
        components.push(`gpu:${renderer}`);
      }
    }
  } catch (e) {
    // WebGL not available
  }

  // User agent
  components.push(`ua:${navigator.userAgent}`);

  // Generate hash from components
  const fingerprint = components.join('|');
  const encoder = new TextEncoder();
  const data = encoder.encode(fingerprint);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');

  return hashHex;
};

/**
 * Get device information for API requests
 */
export const getDeviceInfo = () => {
  return {
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    language: navigator.language,
    screenResolution: `${screen.width}x${screen.height}`,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
};

/**
 * Make API request with error handling
 */
const apiRequest = async (endpoint, options = {}) => {
  const url = `${API_BASE_URL}${endpoint}`;

  const defaultHeaders = {
    'Content-Type': 'application/json',
  };

  try {
    const response = await fetch(url, {
      ...options,
      headers: {
        ...defaultHeaders,
        ...options.headers,
      },
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.message || data.error || `API request failed with status ${response.status}`);
    }

    return data;
  } catch (error) {
    if (error.name === 'TypeError' && error.message.includes('fetch')) {
      throw new Error('Unable to connect to license server. Please check your internet connection.');
    }
    throw error;
  }
};

/**
 * Verify a license key
 * POST /api/public/license/verify
 *
 * Request body:
 * - licenseKey: The license key to verify
 *
 * Response:
 * - valid: boolean
 * - tier: string (basic, standard, professional, enterprise)
 * - status: string (active, inactive, expired, revoked)
 * - message: string
 * - license: object (if valid)
 *   - id, key, tier, status, duration, validFrom, expiresAt, features, limits
 */
export const verifyLicense = async (licenseKey) => {
  if (!licenseKey || typeof licenseKey !== 'string') {
    throw new Error('License key is required');
  }

  const response = await apiRequest('/api/public/license/verify', {
    method: 'POST',
    body: JSON.stringify({
      licenseKey: licenseKey.trim().toUpperCase(),
    }),
  });

  return response;
};

/**
 * Activate a license key on this device
 * POST /api/public/license/activate
 *
 * Request body:
 * - licenseKey: The license key to activate
 * - deviceFingerprint: Unique device identifier
 * - deviceInfo: Additional device information
 * - organizationName: Name of the organization (optional)
 *
 * Response:
 * - success: boolean
 * - message: string
 * - activation: object (if successful)
 *   - id, licenseId, deviceFingerprint, activatedAt
 * - license: object
 *   - id, key, tier, status, duration, validFrom, expiresAt, features, limits
 */
export const activateLicense = async (licenseKey, organizationName = '') => {
  if (!licenseKey || typeof licenseKey !== 'string') {
    throw new Error('License key is required');
  }

  const deviceFingerprint = await generateDeviceFingerprint();
  const deviceInfo = getDeviceInfo();

  const response = await apiRequest('/api/public/license/activate', {
    method: 'POST',
    body: JSON.stringify({
      licenseKey: licenseKey.trim().toUpperCase(),
      deviceFingerprint,
      deviceInfo,
      organizationName,
    }),
  });

  // Store device fingerprint for future deactivation
  localStorage.setItem('pms_device_fingerprint', deviceFingerprint);

  return response;
};

/**
 * Deactivate a license on this device
 * POST /api/public/license/deactivate
 *
 * Request body:
 * - licenseKey: The license key to deactivate
 * - deviceFingerprint: The device fingerprint used during activation
 *
 * Response:
 * - success: boolean
 * - message: string
 */
export const deactivateLicense = async (licenseKey) => {
  if (!licenseKey || typeof licenseKey !== 'string') {
    throw new Error('License key is required');
  }

  // Get stored device fingerprint or generate new one
  let deviceFingerprint = localStorage.getItem('pms_device_fingerprint');
  if (!deviceFingerprint) {
    deviceFingerprint = await generateDeviceFingerprint();
  }

  const response = await apiRequest('/api/public/license/deactivate', {
    method: 'POST',
    body: JSON.stringify({
      licenseKey: licenseKey.trim().toUpperCase(),
      deviceFingerprint,
    }),
  });

  // Clear stored fingerprint
  localStorage.removeItem('pms_device_fingerprint');

  return response;
};

/**
 * Get available license tiers
 * GET /api/public/license/tiers
 *
 * Response:
 * - tiers: array of tier objects
 *   - id, name, description, price, features, limits
 */
export const getLicenseTiers = async () => {
  const response = await apiRequest('/api/public/license/tiers', {
    method: 'GET',
  });

  return response;
};

/**
 * Check if license server is reachable
 */
export const checkServerConnection = async () => {
  try {
    await apiRequest('/api/public/license/tiers', {
      method: 'GET',
    });
    return { connected: true };
  } catch (error) {
    return { connected: false, error: error.message };
  }
};

export default {
  generateDeviceFingerprint,
  getDeviceInfo,
  verifyLicense,
  activateLicense,
  deactivateLicense,
  getLicenseTiers,
  checkServerConnection,
};
