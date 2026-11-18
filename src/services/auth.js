/**
 * Auth Service - API-Only Mode
 *
 * All auth operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from "../api/client";
import { createLogger } from "../utils/logger";
import { clearRuntimeSettingsCache } from "./runtimeSettings";

const log = createLogger("auth");

/**
 * Login user via API
 */
export async function login(username, password) {
	try {
		if (!username || !password) {
			throw new Error("Username and password are required");
		}

		const response = await api.auth.login(username, password);
		const { token, user, permissions, organization, branch } = response.data;

		// Store token in localStorage
		localStorage.setItem("auth_token", token);

		return {
			// Effective permissions travel with the user (see useAuth)
			user: { ...user, permissions: permissions || [] },
			token,
			organization,
			branch,
			passwordResetRequired: user.password_reset_required === true,
		};
	} catch (error) {
		log.error("Login error:", error);
		throw error;
	}
}

/**
 * Logout user
 */
export async function logout() {
	const token = localStorage.getItem("auth_token");

	try {
		if (token) {
			try {
				await api.auth.logout();
			} catch (e) {
				log.warn("API logout failed:", e.message);
			}
		}
	} catch (e) {
		log.warn("Logout error:", e);
	}

	// Always clear local token, and the settings read for this user
	localStorage.removeItem("auth_token");
	clearRuntimeSettingsCache();
}

/**
 * Get current authenticated user
 */
export async function getCurrentUser() {
	const token = localStorage.getItem("auth_token");
	if (!token) return null;

	try {
		const response = await api.auth.me();
		const user = response.data?.user;
		return user ? { ...user, permissions: response.data.permissions || [] } : null;
	} catch (error) {
		if (error.status === 401) {
			localStorage.removeItem("auth_token");
			return null;
		}
		log.error("Error getting current user:", error);
		throw error;
	}
}

/**
 * Change password
 */
export async function changePassword(userId, oldPassword, newPassword) {
	try {
		await api.auth.changePassword(oldPassword, newPassword);
		return { success: true };
	} catch (error) {
		log.error("Change password error:", error);
		throw error;
	}
}

/**
 * Admin-initiated password reset
 */
export async function resetUserPassword(adminUserId, targetUserId) {
	try {
		const response = await api.users.resetPassword(targetUserId);
		return response.data;
	} catch (error) {
		log.error("Reset password error:", error);
		throw error;
	}
}

/**
 * Check if user requires password change
 */
export async function requiresPasswordChange(userId) {
	try {
		const response = await api.auth.me();
		return response.data?.user?.password_reset_required === true;
	} catch (error) {
		log.error("Error checking password change requirement:", error);
		return false;
	}
}

/**
 * Complete password reset (after admin reset)
 */
export async function completePasswordReset(userId, newPassword) {
	try {
		if (newPassword.length < 6) {
			throw new Error("Password must be at least 6 characters long");
		}

		await api.auth.changePassword(null, newPassword);
		return { success: true, message: "Password changed successfully" };
	} catch (error) {
		log.error("Complete password reset error:", error);
		throw error;
	}
}

export default {
	login,
	logout,
	getCurrentUser,
	changePassword,
	resetUserPassword,
	requiresPasswordChange,
	completePasswordReset,
};
