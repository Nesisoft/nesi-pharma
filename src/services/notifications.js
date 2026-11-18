/**
 * Notifications Service - API-Only Mode
 *
 * All notification operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from "../api/client";
import { createLogger } from "../utils/logger";

const log = createLogger("notifications");

// Notification types
export const NOTIFICATION_TYPES = {
	STOCK_CRITICAL: "stock_critical",
	STOCK_OUT: "stock_out",
	EXPIRY_SOON: "expiry_soon",
	EXPIRY_CRITICAL: "expiry_critical",
	CASH_SESSION_LONG: "cash_session_long",
	CASH_SESSION_CRITICAL: "cash_session_critical",
	ACTION_CONFIRM: "action_confirm",
};

// Notification settings (stored in localStorage)
const STORAGE_KEY = "pms_notification_settings";
const LAST_CHECK_KEY = "pms_last_notification_check";

// Default settings
const DEFAULT_SETTINGS = {
	enabled: true,
	stockAlerts: {
		enabled: true,
		criticalThreshold: 25,
	},
	expiryAlerts: {
		enabled: true,
		warningDays: 30,
		criticalDays: 7,
	},
	cashSessionAlerts: {
		enabled: true,
		longSessionHours: 8,
		criticalSessionHours: 12,
	},
	actionConfirmations: {
		enabled: true,
	},
};

/**
 * Check if running in Electron
 */
const isElectron = () => {
	return !!(window.electronAPI && window.electronAPI.isElectron);
};

/**
 * Request browser notification permission
 * In Electron, notifications are always available without permission
 */
export const requestNotificationPermission = async () => {
	// In Electron, no permission needed for native notifications
	if (isElectron()) {
		const supported = await window.electronAPI.isNotificationSupported();
		return supported;
	}

	if (!("Notification" in window)) {
		log.warn("Browser does not support notifications");
		return false;
	}

	if (Notification.permission === "granted") {
		return true;
	}

	if (Notification.permission !== "denied") {
		const permission = await Notification.requestPermission();
		return permission === "granted";
	}

	return false;
};

/**
 * Get notification settings
 */
export const getNotificationSettings = () => {
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		if (stored) {
			return { ...DEFAULT_SETTINGS, ...JSON.parse(stored) };
		}
		return DEFAULT_SETTINGS;
	} catch (error) {
		log.error("Error getting notification settings:", error);
		return DEFAULT_SETTINGS;
	}
};

/**
 * Update notification settings
 */
export const updateNotificationSettings = (settings) => {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
		return true;
	} catch (error) {
		log.error("Error updating notification settings:", error);
		return false;
	}
};

/**
 * Save notification to backend
 */
export const saveNotification = async (organizationId, userId, type, data) => {
	try {
		const response = await api.notifications.create({
			type,
			title: data.title,
			message: data.message,
			data: JSON.stringify(data.metadata || {}),
		});
		return response.data;
	} catch (error) {
		log.error("Error saving notification:", error);
		return null;
	}
};

/**
 * Get user notifications
 */
export const getUserNotifications = async (userId, options = {}) => {
	try {
		const { unreadOnly = false, limit = 50, type = null } = options;

		const response = await api.notifications.list({
			unread_only: unreadOnly,
			limit,
			type,
		});

		return (response.data || []).map((n) => ({
			...n,
			data: n.data ? JSON.parse(n.data) : {},
		}));
	} catch (error) {
		log.error("Error getting notifications:", error);
		return [];
	}
};

/**
 * Mark notification as read
 */
export const markNotificationAsRead = async (notificationId) => {
	try {
		await api.notifications.update(notificationId, { read: true });
		return true;
	} catch (error) {
		log.error("Error marking notification as read:", error);
		return false;
	}
};

/**
 * Mark all notifications as read for a user
 */
export const markAllAsRead = async (userId) => {
	try {
		await api.post("/notifications/mark-all-read");
		return true;
	} catch (error) {
		log.error("Error marking all as read:", error);
		return false;
	}
};

/**
 * Get unread count
 */
export const getUnreadCount = async (userId) => {
	try {
		const response = await api.get("/notifications/unread-count");
		return response.data?.count || 0;
	} catch (error) {
		log.error("Error getting unread count:", error);
		return 0;
	}
};

/**
 * Delete old notifications
 */
export const deleteOldNotifications = async (userId, daysOld = 30) => {
	try {
		const response = await api.post("/notifications/cleanup", {
			days_old: daysOld,
		});
		return response.data?.deleted || 0;
	} catch (error) {
		log.error("Error deleting old notifications:", error);
		return 0;
	}
};

/**
 * Show a notification (uses native Electron notifications when available)
 */
export const showNotification = async (
	title,
	options = {},
	organizationId = null,
	userId = null,
	type = null
) => {
	const settings = getNotificationSettings();

	// Save to database first
	if (organizationId && userId && type) {
		await saveNotification(organizationId, userId, type, {
			title,
			message: options.body || "",
			metadata: options.metadata || {},
		});
	}

	if (!settings.enabled) {
		return null;
	}

	// Use Electron native notifications if available
	if (isElectron()) {
		try {
			const result = await window.electronAPI.showNotification({
				title,
				body: options.body || "",
				silent: options.silent || false,
				requireInteraction: options.requireInteraction || false,
				urgency: options.urgency || "normal",
				clickAction: options.clickAction || null,
			});
			return result.success ? { close: () => {} } : null;
		} catch (error) {
			log.error("Error showing Electron notification:", error);
			return null;
		}
	}

	// Fallback to browser notifications
	if (Notification.permission !== "granted") {
		return null;
	}

	try {
		const notification = new Notification(title, {
			icon: "/icon-192.png",
			badge: "/badge-72.png",
			requireInteraction: options.requireInteraction || false,
			...options,
		});

		if (!options.requireInteraction) {
			setTimeout(() => notification.close(), 10000);
		}

		return notification;
	} catch (error) {
		log.error("Error showing notification:", error);
		return null;
	}
};

/**
 * Check for critical stock alerts
 */
export const checkStockAlerts = async (branchId) => {
	const settings = getNotificationSettings();
	if (!settings.stockAlerts.enabled) return [];

	try {
		const response = await api.get("/alerts/stock", {
			threshold: settings.stockAlerts.criticalThreshold,
		});
		return response.data || [];
	} catch (error) {
		log.error("Error checking stock alerts:", error);
		return [];
	}
};

/**
 * Check for expiring products
 */
export const checkExpiryAlerts = async (branchId) => {
	const settings = getNotificationSettings();
	if (!settings.expiryAlerts.enabled) return [];

	try {
		const response = await api.get("/alerts/expiry", {
			warning_days: settings.expiryAlerts.warningDays,
			critical_days: settings.expiryAlerts.criticalDays,
		});
		return response.data || [];
	} catch (error) {
		log.error("Error checking expiry alerts:", error);
		return [];
	}
};

/**
 * Check for long-running cash sessions
 */
export const checkCashSessionAlerts = async (branchId, userId) => {
	const settings = getNotificationSettings();
	if (!settings.cashSessionAlerts.enabled) return null;

	try {
		const response = await api.get("/alerts/cash-session", {
			long_session_hours: settings.cashSessionAlerts.longSessionHours,
			critical_session_hours: settings.cashSessionAlerts.criticalSessionHours,
			// The notification shows how long a till has been open, not its
			// drawer, so the server needn't work the figures out on every check
			with_figures: false,
		});
		return response.data;
	} catch (error) {
		log.error("Error checking cash session alerts:", error);
		return null;
	}
};

/**
 * Run all notification checks
 */
export const runNotificationChecks = async (branchId, userId) => {
	const settings = getNotificationSettings();
	if (!settings.enabled) return null;

	// Don't check too frequently
	const lastCheck = localStorage.getItem(LAST_CHECK_KEY);
	if (lastCheck) {
		const lastCheckTime = new Date(lastCheck);
		const hoursSinceLastCheck = (new Date() - lastCheckTime) / (1000 * 60 * 60);
		if (hoursSinceLastCheck < 1) return null;
	}

	try {
		const [stockAlerts, expiryAlerts, cashSessionAlert] = await Promise.all([
			checkStockAlerts(branchId),
			checkExpiryAlerts(branchId),
			checkCashSessionAlerts(branchId, userId),
		]);

		localStorage.setItem(LAST_CHECK_KEY, new Date().toISOString());

		return {
			stockAlerts,
			expiryAlerts,
			cashSessionAlert,
			timestamp: new Date().toISOString(),
		};
	} catch (error) {
		log.error("Error running notification checks:", error);
		return null;
	}
};

/**
 * Show action confirmation notification
 */
export const showActionConfirmation = (message, options = {}) => {
	const settings = getNotificationSettings();
	if (!settings.actionConfirmations.enabled) return null;

	return showNotification("✅ Action Confirmed", {
		body: message,
		tag: `action-${Date.now()}`,
		requireInteraction: false,
		...options,
	});
};

export default {
	NOTIFICATION_TYPES,
	requestNotificationPermission,
	getNotificationSettings,
	updateNotificationSettings,
	showNotification,
	checkStockAlerts,
	checkExpiryAlerts,
	checkCashSessionAlerts,
	runNotificationChecks,
	showActionConfirmation,
	getUserNotifications,
	markNotificationAsRead,
	markAllAsRead,
	getUnreadCount,
	deleteOldNotifications,
};
