/**
 * License API Service
 * Handles communication with external license management API
 */

// API Base URL - can be configured via environment variable
const API_BASE_URL = import.meta.env.VITE_LICENSE_API_URL || 'http://localhost:3000';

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
    'Accept': 'application/json',
  };

  try {
    const response = await fetch(url, {
      ...options,
      mode: 'cors',
      headers: {
        ...defaultHeaders,
        ...options.headers,
      },
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.message || data.error || `API request failed with status ${response.status}`);
    }

    // Handle wrapped response format: { success, data, message }
    if (data.success !== undefined) {
      if (!data.success) {
        throw new Error(data.message || data.error || 'API request failed');
      }
      // Return the data property if it exists, otherwise return the whole response
      return data.data !== undefined ? { ...data.data, message: data.message } : data;
    }

    return data;
  } catch (error) {
    // Check for CORS errors
    if (error.name === 'TypeError' && (error.message.includes('fetch') || error.message.includes('NetworkError') || error.message.includes('Failed to fetch'))) {
      throw new Error('CORS_ERROR: Unable to connect to license server. This may be a CORS configuration issue.');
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
 * Actual Response format from server:
 * {
 *   success: true,
 *   message: "License is valid",
 *   data: {
 *     valid: true,
 *     license: { tier, status, features, validFrom, validUntil, expiresAt },
 *     pharmacy: null
 *   }
 * }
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

  // Normalize the response - handle both direct and nested formats
  const result = {
    valid: response.valid ?? false,
    license: response.license || null,
    pharmacy: response.pharmacy || null,
    message: response.message || '',
  };

  // Extract tier from license object and normalize to lowercase
  if (result.license && result.license.tier) {
    result.tier = result.license.tier.toLowerCase();
    result.status = result.license.status?.toLowerCase() || 'unknown';
  }

  return result;
};

/**
 * Activate a license key on this device
 * POST /api/public/license/activate
 *
 * Request body:
 * - licenseKey: The license key to activate
 * - deviceFingerprint: Unique device identifier
 * - deviceInfo: Additional device information
 * - pharmacyName: Name of the pharmacy (optional)
 *
 * Response format:
 * {
 *   success: true,
 *   message: "License activated successfully",
 *   data: {
 *     activation: { id, licenseId, deviceFingerprint, activatedAt },
 *     license: { tier, status, features, validFrom, expiresAt, duration }
 *   }
 * }
 */
export const activateLicense = async (licenseKey, pharmacyName = '') => {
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
      pharmacyName,
    }),
  });

  // Store device fingerprint for future deactivation
  localStorage.setItem('pms_device_fingerprint', deviceFingerprint);

  // Normalize the response
  const result = {
    success: true,
    activation: response.activation || null,
    license: response.license || null,
    message: response.message || 'License activated successfully',
  };

  // Normalize tier to lowercase
  if (result.license && result.license.tier) {
    result.license.tier = result.license.tier.toLowerCase();
  }

  return result;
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

  return {
    success: true,
    message: response.message || 'License deactivated successfully',
  };
};

/**
 * Get available license tiers
 * GET /api/public/license/tiers
 *
 * Response format:
 * {
 *   success: true,
 *   data: [
 *     { id, tier, name, description, price, features }
 *   ]
 * }
 */
export const getLicenseTiers = async () => {
  const response = await apiRequest('/api/public/license/tiers', {
    method: 'GET',
  });

  // Handle array response (data is already unwrapped by apiRequest)
  const tiers = Array.isArray(response) ? response : (response.tiers || response.data || []);

  // Normalize tier IDs to lowercase
  return {
    tiers: tiers.map(tier => ({
      ...tier,
      id: tier.tier?.toLowerCase() || tier.id?.toLowerCase() || tier.name?.toLowerCase(),
      tier: tier.tier?.toLowerCase(),
    })),
  };
};

/**
 * Check if license server is reachable
 */
export const checkServerConnection = async () => {
  try {
    await getLicenseTiers();
    return { connected: true };
  } catch (error) {
    const isCorsError = error.message.includes('CORS');
    return {
      connected: false,
      error: error.message,
      isCorsError,
    };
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
