/**
 * Auth Service - API-Only Mode
 *
 * All auth operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from "../api/client";
import { isCloud, setPharmacyCode } from "../api/cloud";
import { normalizePharmacyCode, pharmacyCodeProblem } from "../../backend/src/constants/pharmacyCodes.js";
import { createLogger } from "../utils/logger";
import { clearRuntimeSettingsCache } from "./runtimeSettings";
import { passwordProblem } from "../../backend/src/constants/passwordRules.js";

const log = createLogger("auth");

/**
 * Must this user choose a new password before using the app? Set for new
 * users and after an administrator reset the password. The backend sends a
 * boolean; older backends sent SQLite's 1.
 */
export const mustChangePassword = (user) => {
	const flag = user?.password_reset_required;
	return flag === true || flag === 1 || flag === "1";
};

/**
 * Login user via API. On the cloud, pharmacyCode says which pharmacy (kept
 * in this browser for every request after, and for the next sign-in).
 */
export async function login(username, password, { pharmacyCode } = {}) {
	try {
		if (!username || !password) {
			throw new Error("Username and password are required");
		}
		if (isCloud()) {
			const problem = pharmacyCodeProblem(normalizePharmacyCode(pharmacyCode));
			if (problem) throw new Error(problem);
			setPharmacyCode(pharmacyCode);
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
			passwordResetRequired: mustChangePassword(user),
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
 * Admin-initiated password reset: resolves to { temporaryPassword }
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
export async function requiresPasswordChange() {
	try {
		const response = await api.auth.me();
		return mustChangePassword(response.data?.user);
	} catch (error) {
		log.error("Error checking password change requirement:", error);
		return false;
	}
}

/**
 * Choose a new password after an administrator set or reset it. The user
 * signed in with that password just now, so the backend doesn't ask for it.
 */
export async function completePasswordReset(userId, newPassword) {
	try {
		// The server's password rule (it also checks the username)
		const problem = passwordProblem(newPassword);
		if (problem) throw new Error(problem);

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
