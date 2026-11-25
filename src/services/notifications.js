/**
 * Notifications: the bell, the Notifications page and the alert check.
 *
 * About once an hour the app asks the server to check for problems
 * (POST /notifications/check, backend/src/services/alertCheck.js): products
 * out of stock or running low, batches expired or expiring, tills left open.
 * The server tells each user about a problem once while it lasts, in one
 * notification per kind of problem; the app shows each new one as a Windows
 * notification and in the bell.
 *
 * The levels (Settings > Notifications) are kept on this PC (localStorage)
 * and sent with each check.
 */

import { api } from "../api/client";
import { createLogger } from "../utils/logger";

const log = createLogger("notifications");

// Notification types (backend ALERT_TYPES)
export const NOTIFICATION_TYPES = {
	STOCK_OUT: "stock_out",
	STOCK_CRITICAL: "stock_critical",
	STOCK_LOW: "stock_low",
	EXPIRY_SOON: "expiry_soon",
	EXPIRY_CRITICAL: "expiry_critical",
	CASH_SESSION_LONG: "cash_session_long",
	CASH_SESSION_CRITICAL: "cash_session_critical",
};

export const STOCK_TYPES = [NOTIFICATION_TYPES.STOCK_OUT, NOTIFICATION_TYPES.STOCK_CRITICAL, NOTIFICATION_TYPES.STOCK_LOW];
export const EXPIRY_TYPES = [NOTIFICATION_TYPES.EXPIRY_CRITICAL, NOTIFICATION_TYPES.EXPIRY_SOON];
export const CASH_SESSION_TYPES = [NOTIFICATION_TYPES.CASH_SESSION_CRITICAL, NOTIFICATION_TYPES.CASH_SESSION_LONG];

// Where a notification leads when it has no link of its own
export function notificationLink(notification) {
	if (notification?.link) return notification.link;
	if (STOCK_TYPES.includes(notification?.type)) return "/low-stock-alerts";
	if (EXPIRY_TYPES.includes(notification?.type)) return "/expiry-alerts";
	if (CASH_SESSION_TYPES.includes(notification?.type)) return "/cash-reconciliation";
	return null;
}

// "Notify when a product is ..." choices (backend STOCK_NOTIFY_AT)
export const STOCK_NOTIFY_AT_OPTIONS = [
	{ value: "out_of_stock", label: "Out of stock" },
	{ value: "critical", label: "Critically low or out of stock" },
	{ value: "low", label: "Low, critically low or out of stock" },
];

// Open screens reload their notifications on this event
export const NOTIFICATIONS_CHANGED_EVENT = "adurofie:notifications-changed";

const STORAGE_KEY = "pms_notification_settings";
const LAST_CHECK_KEY = "pms_last_notification_check";
const CHECK_EVERY_MS = 60 * 60 * 1000;

export const DEFAULT_SETTINGS = Object.freeze({
	enabled: true,
	stockAlerts: { enabled: true, notifyAt: "critical" },
	expiryAlerts: { enabled: true, warningDays: 30, criticalDays: 7 },
	cashSessionAlerts: { enabled: true, longSessionHours: 8, criticalSessionHours: 12 },
});

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function wholeNumber(value, min, max, fallback) {
	const number = Number(value);
	return value !== "" && value !== null && Number.isInteger(number) && number >= min && number <= max ? number : fallback;
}

/**
 * Settings as saved, made whole: each section over its defaults, numbers in
 * range, and older keys (stockAlerts.criticalThreshold, actionConfirmations)
 * dropped
 */
export function normalizeNotificationSettings(stored) {
	const source = isObject(stored) ? stored : {};
	const stock = isObject(source.stockAlerts) ? source.stockAlerts : {};
	const expiry = isObject(source.expiryAlerts) ? source.expiryAlerts : {};
	const tills = isObject(source.cashSessionAlerts) ? source.cashSessionAlerts : {};
	const defaults = DEFAULT_SETTINGS;

	const warningDays = wholeNumber(expiry.warningDays, 1, 365, defaults.expiryAlerts.warningDays);
	const criticalDays = Math.min(wholeNumber(expiry.criticalDays, 0, 365, defaults.expiryAlerts.criticalDays), warningDays);
	const longSessionHours = wholeNumber(tills.longSessionHours, 1, 168, defaults.cashSessionAlerts.longSessionHours);
	const criticalSessionHours = Math.max(
		wholeNumber(tills.criticalSessionHours, 1, 168, defaults.cashSessionAlerts.criticalSessionHours),
		longSessionHours
	);
	return {
		enabled: source.enabled !== false,
		stockAlerts: {
			enabled: stock.enabled !== false,
			notifyAt: STOCK_NOTIFY_AT_OPTIONS.some((option) => option.value === stock.notifyAt)
				? stock.notifyAt
				: defaults.stockAlerts.notifyAt,
		},
		expiryAlerts: { enabled: expiry.enabled !== false, warningDays, criticalDays },
		cashSessionAlerts: { enabled: tills.enabled !== false, longSessionHours, criticalSessionHours },
	};
}

/**
 * Request browser notification permission
 * In Electron, notifications are always available without permission
 */
export const requestNotificationPermission = async () => {
	if (isElectron()) {
		return window.electronAPI.isNotificationSupported();
	}
	if (!("Notification" in window)) {
		log.warn("Browser does not support notifications");
		return false;
	}
	if (Notification.permission === "granted") return true;
	if (Notification.permission !== "denied") {
		return (await Notification.requestPermission()) === "granted";
	}
	return false;
};

function isElectron() {
	return Boolean(window.electronAPI && window.electronAPI.isElectron);
}

/**
 * The levels of Settings > Notifications on this PC
 */
export const getNotificationSettings = () => {
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		return normalizeNotificationSettings(stored ? JSON.parse(stored) : null);
	} catch (error) {
		log.error("Error getting notification settings:", error);
		return normalizeNotificationSettings(null);
	}
};

export const updateNotificationSettings = (settings) => {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeNotificationSettings(settings)));
		return true;
	} catch (error) {
		log.error("Error updating notification settings:", error);
		return false;
	}
};

/**
 * The signed-in user's notifications, newest first
 */
export const getUserNotifications = async (userId, options = {}) => {
	try {
		const { unreadOnly = false, limit = 50, type = null } = options;
		const response = await api.get("/notifications", {
			...(unreadOnly ? { unread_only: true } : {}),
			limit,
			...(type ? { type } : {}),
		});
		return response.data || [];
	} catch (error) {
		log.error("Error getting notifications:", error);
		return [];
	}
};

export const markNotificationAsRead = async (notificationId) => {
	try {
		await api.put(`/notifications/${notificationId}`, { read: true });
		return true;
	} catch (error) {
		log.error("Error marking notification as read:", error);
		return false;
	}
};

export const markAllAsRead = async () => {
	try {
		await api.post("/notifications/mark-all-read");
		return true;
	} catch (error) {
		log.error("Error marking all as read:", error);
		return false;
	}
};

export const getUnreadCount = async () => {
	try {
		const response = await api.get("/notifications/unread-count");
		return response.data?.count || 0;
	} catch (error) {
		log.error("Error getting unread count:", error);
		return 0;
	}
};

export const deleteOldNotifications = async (userId, daysOld = 30) => {
	try {
		const response = await api.post("/notifications/cleanup", { days_old: daysOld });
		return response.data?.deleted || 0;
	} catch (error) {
		log.error("Error deleting old notifications:", error);
		return 0;
	}
};

/**
 * Show a Windows notification (a browser one outside the desktop app);
 * clickAction is an app page to open when it is clicked
 */
export const showNotification = async (title, options = {}) => {
	if (isElectron()) {
		try {
			const result = await window.electronAPI.showNotification({
				title,
				body: options.body || "",
				silent: options.silent || false,
				urgency: options.urgency || "normal",
				clickAction: options.clickAction || null,
			});
			return Boolean(result?.success);
		} catch (error) {
			log.error("Error showing notification:", error);
			return false;
		}
	}
	if (typeof Notification === "undefined" || Notification.permission !== "granted") return false;
	try {
		const notification = new Notification(title, { body: options.body || "" });
		setTimeout(() => notification.close(), 10000);
		return true;
	} catch (error) {
		log.error("Error showing notification:", error);
		return false;
	}
};

// The body of POST /notifications/check
export function checkRequestBody(settings) {
	return {
		stock: { enabled: settings.stockAlerts.enabled, notifyAt: settings.stockAlerts.notifyAt },
		expiry: {
			enabled: settings.expiryAlerts.enabled,
			warningDays: settings.expiryAlerts.warningDays,
			criticalDays: settings.expiryAlerts.criticalDays,
		},
		cashSessions: {
			enabled: settings.cashSessionAlerts.enabled,
			longHours: settings.cashSessionAlerts.longSessionHours,
			criticalHours: settings.cashSessionAlerts.criticalSessionHours,
		},
	};
}

function lastCheck() {
	try {
		const value = Date.parse(localStorage.getItem(LAST_CHECK_KEY) || "");
		return Number.isFinite(value) ? value : 0;
	} catch {
		return 0;
	}
}

/**
 * Run the alert check: at most once an hour unless force. Shows each new
 * notification and tells open screens. Returns the new notifications, or
 * null when the check didn't run (notifications off, checked recently, or
 * the server couldn't be asked).
 */
export const runNotificationChecks = async ({ force = false } = {}) => {
	const settings = getNotificationSettings();
	if (!settings.enabled) return null;
	if (!force && Date.now() - lastCheck() < CHECK_EVERY_MS) return null;

	try {
		const response = await api.post("/notifications/check", checkRequestBody(settings));
		try {
			localStorage.setItem(LAST_CHECK_KEY, new Date().toISOString());
		} catch {
			// a later check runs again
		}
		const created = response?.data?.created || [];
		for (const notification of created) {
			await showNotification(notification.title, {
				body: notification.message,
				clickAction: notificationLink(notification),
				urgency: [NOTIFICATION_TYPES.STOCK_OUT, NOTIFICATION_TYPES.EXPIRY_CRITICAL, NOTIFICATION_TYPES.CASH_SESSION_CRITICAL].includes(
					notification.type
				)
					? "critical"
					: "normal",
			});
		}
		if (created.length > 0 && typeof window !== "undefined") {
			window.dispatchEvent(new CustomEvent(NOTIFICATIONS_CHANGED_EVENT));
		}
		return created;
	} catch (error) {
		log.error("Error running notification checks:", error);
		return null;
	}
};

export default {
	NOTIFICATION_TYPES,
	NOTIFICATIONS_CHANGED_EVENT,
	DEFAULT_SETTINGS,
	normalizeNotificationSettings,
	notificationLink,
	requestNotificationPermission,
	getNotificationSettings,
	updateNotificationSettings,
	showNotification,
	runNotificationChecks,
	getUserNotifications,
	markNotificationAsRead,
	markAllAsRead,
	getUnreadCount,
	deleteOldNotifications,
};
