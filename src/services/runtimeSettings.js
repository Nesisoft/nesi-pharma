/**
 * Runtime settings: what the till and receipts need, readable by every
 * signed-in role (GET /settings/runtime; the Settings pages need
 * settings.view, which cashiers don't have).
 *
 * { requireCashSession, receipt: { pharmacyName, address, phone, email,
 *   taxNumber, branchName, currency, receiptHeader, receiptFooter, ... },
 *   stock: { defaultReorderLevel, expiryAlertDays } }
 *
 * Kept for a few minutes per signed-in user. Settings calls
 * notifySettingsChanged() after saving, and signing out clears it.
 */
import api from "../api/client";

export const SETTINGS_CHANGED_EVENT = "adurofie:settings-changed";

const MAX_AGE_MS = 5 * 60 * 1000;

let cache = null; // { token, at, value }
let pending = null; // { token, promise }

function currentToken() {
	try {
		return localStorage.getItem("auth_token") || null;
	} catch {
		return null;
	}
}

/**
 * The runtime settings (cached; refresh: true asks the server again).
 * Throws when the server can't be asked: callers decide what to fall back to.
 */
export async function getRuntimeSettings({ refresh = false } = {}) {
	const token = currentToken();
	if (!refresh && cache && cache.token === token && Date.now() - cache.at < MAX_AGE_MS) {
		return cache.value;
	}
	if (!refresh && pending && pending.token === token) {
		return pending.promise;
	}

	const promise = (async () => {
		const response = await api.get("/settings/runtime");
		if (!response?.success || !response.data) {
			throw new Error("The pharmacy's settings could not be loaded");
		}
		cache = { token, at: Date.now(), value: response.data };
		return response.data;
	})();
	pending = { token, promise };
	try {
		return await promise;
	} finally {
		if (pending?.promise === promise) pending = null;
	}
}

// Settings > System stock levels when the server can't be asked (the setup
// wizard's defaults, as backend/src/services/stockSettings.js)
export const DEFAULT_STOCK_SETTINGS = Object.freeze({ defaultReorderLevel: 10, expiryAlertDays: 90 });

/**
 * { defaultReorderLevel, expiryAlertDays } from Settings > System; the
 * defaults if the server can't be asked (never throws)
 */
// Settings > System cash-up and approvals (backend services/controlSettings.js
// defaults) when the server can't be asked
export const DEFAULT_CONTROL_SETTINGS = Object.freeze({
	cashUp: Object.freeze({ blindCount: true, varianceTolerance: 5 }),
	approvals: Object.freeze({ discountPercent: 10, refundAmount: 100 }),
});

/** { cashUp: { blindCount, varianceTolerance }, approvals: { discountPercent, refundAmount } } */
export async function getControlSettings() {
	try {
		const { cashUp, approvals } = await getRuntimeSettings();
		return {
			cashUp: { ...DEFAULT_CONTROL_SETTINGS.cashUp, ...(cashUp || {}) },
			approvals: { ...DEFAULT_CONTROL_SETTINGS.approvals, ...(approvals || {}) },
		};
	} catch {
		return DEFAULT_CONTROL_SETTINGS;
	}
}

export async function getStockSettings() {
	try {
		const { stock } = await getRuntimeSettings();
		return { ...DEFAULT_STOCK_SETTINGS, ...(stock || {}) };
	} catch {
		return DEFAULT_STOCK_SETTINGS;
	}
}

export function clearRuntimeSettingsCache() {
	cache = null;
	pending = null;
}

/**
 * Settings were saved: the next read asks the server, and open screens
 * listening for SETTINGS_CHANGED_EVENT can reload
 */
export function notifySettingsChanged() {
	clearRuntimeSettingsCache();
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent(SETTINGS_CHANGED_EVENT));
	}
}

export default {
	SETTINGS_CHANGED_EVENT,
	DEFAULT_STOCK_SETTINGS,
	getRuntimeSettings,
	getStockSettings,
	clearRuntimeSettingsCache,
	notifySettingsChanged,
};
