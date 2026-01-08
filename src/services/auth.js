import db, { now } from "./database/db";
import bcrypt from "bcryptjs";
import { api, isBackendAvailable } from "../api/client";
import { logAuditEvent, ENTITY_TYPES, ACTION_TYPES } from "./auditTrail";

/**
 * Auth Service - Phase 2: API-First with IndexedDB Cache
 *
 * All auth operations go through the backend API first.
 * IndexedDB is used as cache for user/organization/branch data.
 */

export async function login(username, password) {
	try {
		// Validate input
		if (!username || !password) {
			throw new Error("Username and password are required");
		}

		// Try backend API first
		const backendAvailable = await isBackendAvailable();

		if (backendAvailable) {
			// API-based login
			const response = await api.auth.login(username, password);
			const { token, user, organization, branch } = response.data;

			// Store token
			localStorage.setItem("auth_token", token);

			// Cache user, organization, and branch data in IndexedDB
			await db.users.put(user);
			if (organization) await db.organizations.put(organization);
			if (branch) await db.branches.put(branch);

			// Create local session record for offline reference
			await db.sessions.put({
				id: crypto.randomUUID(),
				user_id: user.id,
				token: token,
				expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
				created_at: now(),
			});

			// Check if password reset is required
			const passwordResetRequired = user.password_reset_required === true;

			return {
				user,
				token,
				passwordResetRequired,
			};
		} else {
			// Fallback to local IndexedDB login (offline mode)
			console.warn("Backend unavailable, using offline login");
			return await offlineLogin(username, password);
		}
	} catch (error) {
		console.error("Login error:", error);

		// If API fails with network error, try offline login
		if (error.message === "Failed to fetch" || error.code === "NETWORK_ERROR") {
			console.warn("Network error, attempting offline login");
			return await offlineLogin(username, password);
		}

		throw error;
	}
}

/**
 * Offline login using IndexedDB (fallback when backend unavailable)
 */
async function offlineLogin(username, password) {
	// Find user in local cache
	const user = await db.users
		.where("username")
		.equals(username)
		.and((u) => u.is_active === 1)
		.first();

	if (!user) {
		throw new Error("Invalid username or password");
	}

	// Verify password
	const isValid = await bcrypt.compare(password, user.password_hash);
	if (!isValid) {
		throw new Error("Invalid username or password");
	}

	// Update last login
	await db.users.update(user.id, {
		last_login_at: now(),
	});

	// Create session
	const session = {
		id: crypto.randomUUID(),
		user_id: user.id,
		token: crypto.randomUUID(),
		expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
		created_at: now(),
	};

	await db.sessions.add(session);
	localStorage.setItem("auth_token", session.token);

	// Log successful login
	await logAuditEvent({
		organizationId: user.organization_id,
		branchId: user.branch_id,
		userId: user.id,
		entityType: ENTITY_TYPES.USER,
		entityId: user.id,
		action: ACTION_TYPES.LOGIN,
		description: `User ${user.username} logged in (offline mode)`,
		metadata: {
			username: user.username,
			loginTime: now(),
			offlineMode: true,
		},
	});

	const { password_hash, ...userData } = user;
	return {
		user: userData,
		token: session.token,
		passwordResetRequired: user.password_reset_required === true,
	};
}

export async function logout() {
	const token = localStorage.getItem("auth_token");

	try {
		// Try to logout via API
		const backendAvailable = await isBackendAvailable();
		if (backendAvailable && token) {
			try {
				await api.auth.logout();
			} catch (e) {
				console.warn("API logout failed:", e.message);
			}
		}
	} catch (e) {
		console.warn("Logout API error:", e);
	}

	// Clean up local state regardless of API result
	if (token) {
		const session = await db.sessions.where("token").equals(token).first();
		if (session) {
			const user = await db.users.get(session.user_id);
			await db.sessions.delete(session.id);

			if (user) {
				await logAuditEvent({
					organizationId: user.organization_id,
					branchId: user.branch_id,
					userId: user.id,
					entityType: ENTITY_TYPES.USER,
					entityId: user.id,
					action: ACTION_TYPES.LOGOUT,
					description: `User ${user.username} logged out`,
					metadata: {
						username: user.username,
						logoutTime: now(),
					},
				});
			}
		}
		localStorage.removeItem("auth_token");
	}
}

export async function getCurrentUser() {
	const token = localStorage.getItem("auth_token");
	if (!token) return null;

	try {
		// Try to get current user from API
		const backendAvailable = await isBackendAvailable();

		if (backendAvailable) {
			try {
				const response = await api.auth.me();
				const { user, organization, branch } = response.data;

				// Update cache
				await db.users.put(user);
				if (organization) await db.organizations.put(organization);
				if (branch) await db.branches.put(branch);

				return user;
			} catch (apiError) {
				// Token might be invalid on server
				if (apiError.status === 401) {
					localStorage.removeItem("auth_token");
					return null;
				}
				// Fall through to local cache
			}
		}

		// Fallback to local cache
		const session = await db.sessions.where("token").equals(token).first();
		if (!session) {
			localStorage.removeItem("auth_token");
			return null;
		}

		// Check if expired
		if (new Date(session.expires_at) < new Date()) {
			await db.sessions.delete(session.id);
			localStorage.removeItem("auth_token");
			return null;
		}

		// Get user from cache
		const user = await db.users.get(session.user_id);
		if (!user || user.is_active !== 1) {
			localStorage.removeItem("auth_token");
			return null;
		}

		const { password_hash, ...userData } = user;
		return userData;
	} catch (error) {
		console.error("Error getting current user:", error);
		return null;
	}
}

export async function changePassword(userId, oldPassword, newPassword) {
	try {
		// Try API first
		const backendAvailable = await isBackendAvailable();

		if (backendAvailable) {
			await api.auth.changePassword(oldPassword, newPassword);

			// Update local user record
			const user = await db.users.get(userId);
			if (user) {
				const newHash = await bcrypt.hash(newPassword, 10);
				await db.users.update(userId, {
					password_hash: newHash,
					password_reset_required: false,
					updated_at: now(),
				});
			}
		} else {
			// Offline password change
			const user = await db.users.get(userId);
			if (!user) {
				throw new Error("User not found");
			}

			const isValid = await bcrypt.compare(oldPassword, user.password_hash);
			if (!isValid) {
				throw new Error("Current password is incorrect");
			}

			const newHash = await bcrypt.hash(newPassword, 10);
			await db.users.update(userId, {
				password_hash: newHash,
				updated_at: now(),
			});
		}

		// Log password change
		const user = await db.users.get(userId);
		if (user) {
			await logAuditEvent({
				organizationId: user.organization_id,
				branchId: user.branch_id,
				userId: user.id,
				entityType: ENTITY_TYPES.USER,
				entityId: user.id,
				action: ACTION_TYPES.UPDATE,
				description: `User ${user.username} changed their password`,
				metadata: {
					username: user.username,
					changedAt: now(),
				},
			});
		}
	} catch (error) {
		console.error("Change password error:", error);
		throw error;
	}
}

/**
 * Admin-initiated password reset
 */
export async function resetUserPassword(adminUserId, targetUserId) {
	const adminUser = await db.users.get(adminUserId);
	if (!adminUser || adminUser.role !== 'admin') {
		throw new Error('Only administrators can reset passwords');
	}

	const targetUser = await db.users.get(targetUserId);
	if (!targetUser) {
		throw new Error('User not found');
	}

	if (adminUserId === targetUserId) {
		throw new Error('Use change password feature to update your own password');
	}

	const tempPassword = generateTemporaryPassword();
	const tempHash = await bcrypt.hash(tempPassword, 10);

	// Try API first for backend sync
	const backendAvailable = await isBackendAvailable();
	if (backendAvailable) {
		try {
			await api.users.update(targetUserId, {
				password: tempPassword,
			});
		} catch (e) {
			console.warn("API password reset failed, updating locally:", e.message);
		}
	}

	// Update local database
	await db.users.update(targetUserId, {
		password_hash: tempHash,
		password_reset_required: true,
		password_reset_at: now(),
		updated_at: now(),
	});

	await logAuditEvent({
		organizationId: targetUser.organization_id,
		branchId: targetUser.branch_id,
		userId: adminUserId,
		entityType: ENTITY_TYPES.USER,
		entityId: targetUserId,
		action: ACTION_TYPES.UPDATE,
		description: `Admin ${adminUser.username} reset password for user ${targetUser.username}`,
		metadata: {
			adminUsername: adminUser.username,
			targetUsername: targetUser.username,
			resetAt: now(),
			temporaryPasswordGenerated: true,
		},
	});

	return {
		success: true,
		temporaryPassword: tempPassword,
		username: targetUser.username,
		message: 'Password reset successfully. User must change password on next login.',
	};
}

function generateTemporaryPassword() {
	const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
	let password = '';
	for (let i = 0; i < 8; i++) {
		password += chars.charAt(Math.floor(Math.random() * chars.length));
	}
	return password;
}

export async function requiresPasswordChange(userId) {
	const user = await db.users.get(userId);
	return user?.password_reset_required === true;
}

export async function completePasswordReset(userId, newPassword) {
	const user = await db.users.get(userId);
	if (!user) {
		throw new Error('User not found');
	}

	if (newPassword.length < 6) {
		throw new Error('Password must be at least 6 characters long');
	}

	const newHash = await bcrypt.hash(newPassword, 10);

	// Try API first
	const backendAvailable = await isBackendAvailable();
	if (backendAvailable) {
		try {
			await api.auth.changePassword(null, newPassword);
		} catch (e) {
			console.warn("API password reset completion failed:", e.message);
		}
	}

	await db.users.update(userId, {
		password_hash: newHash,
		password_reset_required: false,
		password_reset_at: null,
		updated_at: now(),
	});

	await logAuditEvent({
		organizationId: user.organization_id,
		branchId: user.branch_id,
		userId: user.id,
		entityType: ENTITY_TYPES.USER,
		entityId: user.id,
		action: ACTION_TYPES.UPDATE,
		description: `User ${user.username} completed required password change`,
		metadata: {
			username: user.username,
			changedAt: now(),
		},
	});

	return { success: true, message: 'Password changed successfully' };
}
