/**
 * License API Service
 * Handles communication with external license management API
 */

// API Base URL - can be configured via environment variable
const API_BASE_URL =
	import.meta.env.VITE_LICENSE_API_URL || "http://localhost:3300";

/**
 * Generate device fingerprint for license activation
 * Creates a unique identifier based on browser and device characteristics
 */
export const generateDeviceFingerprint = async () => {
	const components = [];

	// Screen properties
	components.push(
		`screen:${screen.width}x${screen.height}x${screen.colorDepth}`
	);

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
		const canvas = document.createElement("canvas");
		const gl =
			canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
		if (gl) {
			const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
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
	const fingerprint = components.join("|");
	const encoder = new TextEncoder();
	const data = encoder.encode(fingerprint);
	const hashBuffer = await crypto.subtle.digest("SHA-256", data);
	const hashArray = Array.from(new Uint8Array(hashBuffer));
	const hashHex = hashArray
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");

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
 * An error from the licence server: status is the HTTP status (undefined
 * when no answer came), body the parsed answer, network true when the server
 * could not be reached at all, unexpected true for an answer that isn't the
 * server's own (an HTML error page from a proxy, say)
 */
const serverError = (message, { status, body = null, network = false, unexpected = false } = {}) =>
	Object.assign(new Error(message), {
		status,
		body,
		code: body && typeof body.code === "string" ? body.code : undefined,
		network,
		unexpected,
	});

// What a pharmacist sees when the licence server can't be reached (the
// error also has network: true, which is what code should test)
export const NO_CONNECTION_MESSAGE =
	"Could not reach the licence server. Check the internet connection and try again.";
const CONNECTION_LOST_MESSAGE =
	"The connection to the licence server was cut off. Check the internet connection and try again.";

/**
 * Make API request with error handling
 */
const apiRequest = async (endpoint, options = {}) => {
	const url = `${API_BASE_URL}${endpoint}`;

	const defaultHeaders = {
		"Content-Type": "application/json",
		Accept: "application/json",
	};

	let response;
	try {
		response = await fetch(url, {
			...options,
			mode: "cors",
			headers: {
				...defaultHeaders,
				...options.headers,
			},
		});
	} catch (error) {
		// No answer at all: offline, DNS, a blocked connection (or CORS). The
		// message is shown to the pharmacist as it is (e.g. on Activate); the
		// technical reason stays in cause.
		throw Object.assign(serverError(NO_CONNECTION_MESSAGE, { network: true }), { cause: error });
	}

	// An HTML error page (a proxy, a server waking up) is not JSON
	let text;
	try {
		text = await response.text();
	} catch (error) {
		throw Object.assign(
			serverError(CONNECTION_LOST_MESSAGE, { status: response.status, network: true }),
			{ cause: error }
		);
	}
	let data = null;
	try {
		data = text ? JSON.parse(text) : null;
	} catch {
		data = null;
	}

	if (!response.ok) {
		throw serverError(
			data?.error || data?.message || `The licence server answered with an error (${response.status})`,
			// An error page that isn't the server's own answer says nothing about the key
			{ status: response.status, body: data, unexpected: !data }
		);
	}
	if (!data || typeof data !== "object") {
		throw serverError("The licence server sent an answer this app does not understand", {
			status: response.status,
			unexpected: true,
		});
	}

	// Handle wrapped response format: { success, data, message }
	if (data.success !== undefined) {
		if (!data.success) {
			throw serverError(data.message || data.error || "API request failed", {
				status: response.status,
				body: data,
			});
		}
		// Return the data property if it exists, otherwise return the whole response
		return data.data !== undefined
			? { ...data.data, message: data.message }
			: data;
	}

	return data;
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
	if (!licenseKey || typeof licenseKey !== "string") {
		throw new Error("License key is required");
	}

	const response = await apiRequest("/api/public/license/verify", {
		method: "POST",
		body: JSON.stringify({
			licenseKey: licenseKey.trim().toUpperCase(),
		}),
	});

	// Normalize the response - handle both direct and nested formats
	const result = {
		valid: response.valid ?? false,
		license: response.license || null,
		pharmacy: response.pharmacy || null,
		message: response.message || "",
	};

	// Extract tier from license object and normalize to lowercase
	if (result.license && result.license.tier) {
		result.tier = result.license.tier.toLowerCase();
		result.status = result.license.status?.toLowerCase() || "unknown";
	}

	return result;
};

/**
 * Generate a unique device ID for this installation
 * Uses stored ID if available, otherwise generates a new one
 */
export const getOrCreateDeviceId = () => {
	let deviceId = localStorage.getItem("pms_device_id");
	if (!deviceId) {
		// Generate a UUID-like device ID
		deviceId = "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(
			/[xy]/g,
			function (c) {
				const r = (Math.random() * 16) | 0;
				const v = c === "x" ? r : (r & 0x3) | 0x8;
				return v.toString(16);
			}
		);
		localStorage.setItem("pms_device_id", deviceId);
	}
	return deviceId;
};

/**
 * Get a human-readable device name
 */
export const getDeviceName = () => {
	const platform = navigator.platform || "Unknown";
	const userAgent = navigator.userAgent || "";

	// Try to extract browser name
	let browser = "Browser";
	if (userAgent.includes("Chrome")) browser = "Chrome";
	else if (userAgent.includes("Firefox")) browser = "Firefox";
	else if (userAgent.includes("Safari")) browser = "Safari";
	else if (userAgent.includes("Edge")) browser = "Edge";

	return `${platform} - ${browser}`;
};

/**
 * Activate a license key on this device
 * POST /api/public/license/activate
 *
 * Request body:
 * - licenseKey: The license key to activate
 * - deviceId: Unique device identifier (options.deviceId, else the one this
 *   browser storage keeps)
 * - deviceName: Human-readable device name
 * - deviceFingerprint: Optional hardware fingerprint
 * - pharmacy: Optional pharmacy information object
 *
 * Response format:
 * {
 *   success: true,
 *   message: "License activated successfully",
 *   data: {
 *     activation: { id, licenseId, deviceId, activatedAt },
 *     license: { tier, status, features, validFrom, expiresAt, duration }
 *   }
 * }
 */
export const activateLicense = async (licenseKey, pharmacy = null, options = {}) => {
	if (!licenseKey || typeof licenseKey !== "string") {
		throw new Error("License key is required");
	}

	const deviceId = options.deviceId || getOrCreateDeviceId();
	const deviceName = getDeviceName();
	const deviceFingerprint = await generateDeviceFingerprint();

	const requestBody = {
		licenseKey: licenseKey.trim().toUpperCase(),
		deviceId,
		deviceName,
		deviceFingerprint,
	};

	// Add pharmacy info if provided
	if (pharmacy && typeof pharmacy === "object") {
		requestBody.pharmacy = pharmacy;
	}

	const response = await apiRequest("/api/public/license/activate", {
		method: "POST",
		body: JSON.stringify(requestBody),
	});

	// Store device ID for future deactivation
	localStorage.setItem("pms_device_id", deviceId);

	// Normalize the response
	const result = {
		success: true,
		activation: response.activation || null,
		license: response.license || null,
		// The licence signed for this PC (admin platforms with signing, desktop 1.4.0+)
		token: typeof response.token === "string" ? response.token : null,
		message: response.message || "License activated successfully",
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
 * - deviceId: The device ID used during activation
 * OR
 * - licenseKey: The license key to deactivate
 * - activationId: The activation UUID from the activation response
 *
 * Response:
 * - success: boolean
 * - message: string
 */
export const deactivateLicense = async (licenseKey, activationId = null) => {
	if (!licenseKey || typeof licenseKey !== "string") {
		throw new Error("License key is required");
	}

	const requestBody = {
		licenseKey: licenseKey.trim().toUpperCase(),
	};

	// Prefer activationId if provided, otherwise use deviceId
	if (activationId) {
		requestBody.activationId = activationId;
	} else {
		// Get stored device ID
		const deviceId = localStorage.getItem("pms_device_id");
		if (!deviceId) {
			throw new Error("No device ID found. License may not have been activated on this device.");
		}
		requestBody.deviceId = deviceId;
	}

	const response = await apiRequest("/api/public/license/deactivate", {
		method: "POST",
		body: JSON.stringify(requestBody),
	});

	// Clear stored device ID and fingerprint
	localStorage.removeItem("pms_device_id");
	localStorage.removeItem("pms_device_fingerprint");

	return {
		success: true,
		message: response.message || "License deactivated successfully",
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
	const response = await apiRequest("/api/public/license/tiers", {
		method: "GET",
	});

	// Handle array response (data is already unwrapped by apiRequest)
	const tiers = Array.isArray(response)
		? response
		: response.tiers || response.data || [];

	// Normalize tier IDs to lowercase
	return {
		tiers: tiers.map((tier) => ({
			...tier,
			id:
				tier.tier?.toLowerCase() ||
				tier.id?.toLowerCase() ||
				tier.name?.toLowerCase(),
			tier: tier.tier?.toLowerCase(),
		})),
	};
};

/**
 * The plans on offer, each with its limits and features, and the feature
 * catalogue: { plans, features } (admin platform: GET /api/public/license/plans)
 */
export const getLicensePlans = async () => {
	const response = await apiRequest("/api/public/license/plans", {
		method: "GET",
	});
	return {
		plans: Array.isArray(response?.plans) ? response.plans : [],
		features: Array.isArray(response?.features) ? response.features : [],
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
		return {
			connected: false,
			error: error.message,
			// No answer at all (offline, blocked), as opposed to an error answer
			network: error.network === true,
		};
	}
};

export default {
	generateDeviceFingerprint,
	getDeviceInfo,
	getOrCreateDeviceId,
	getDeviceName,
	verifyLicense,
	activateLicense,
	deactivateLicense,
	getLicenseTiers,
	getLicensePlans,
	checkServerConnection,
};
