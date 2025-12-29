import db, { now } from "./database/db";
import bcrypt from "bcryptjs";
import { logAuditEvent, ENTITY_TYPES, ACTION_TYPES } from "./auditTrail";

export async function login(username, password) {
	try {
		// Validate input
		if (!username || !password) {
			throw new Error("Username and password are required");
		}

		// Find user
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
			expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), // 24 hours
			created_at: now(),
		};

		await db.sessions.add(session);

		// Store session token
		localStorage.setItem("auth_token", session.token);

		// Log successful login
		await logAuditEvent({
			organizationId: user.organization_id,
			branchId: user.branch_id,
			userId: user.id,
			entityType: ENTITY_TYPES.USER,
			entityId: user.id,
			action: ACTION_TYPES.LOGIN,
			description: `User ${user.username} logged in successfully`,
			metadata: {
				username: user.username,
				loginTime: now(),
			},
		});

		// Check if password reset is required
		const passwordResetRequired = user.password_reset_required === true;

		// Return user data (without password)
		const { password_hash, ...userData } = user;
		return {
			user: userData,
			token: session.token,
			passwordResetRequired,
		};
	} catch (error) {
		console.error("Login error:", error);
		throw error;
	}
}

export async function logout() {
	const token = localStorage.getItem("auth_token");
	if (token) {
		// Delete session from database
		const session = await db.sessions.where("token").equals(token).first();
		if (session) {
			// Get user info before deleting session for audit log
			const user = await db.users.get(session.user_id);

			await db.sessions.delete(session.id);

			// Log logout event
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
		// Find session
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

		// Get user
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
	const user = await db.users.get(userId);
	if (!user) {
		throw new Error("User not found");
	}

	// Verify old password
	const isValid = await bcrypt.compare(oldPassword, user.password_hash);
	if (!isValid) {
		throw new Error("Current password is incorrect");
	}

	// Hash new password
	const newHash = await bcrypt.hash(newPassword, 10);

	// Update password
	await db.users.update(userId, {
		password_hash: newHash,
		updated_at: now(),
	});

	// Log password change (NEVER log the actual passwords)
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
			// SECURITY: Never log actual passwords!
		},
	});
}

/**
 * Admin-initiated password reset
 * Generates a temporary password and forces user to change it on next login
 */
export async function resetUserPassword(adminUserId, targetUserId) {
	// Verify admin has permission
	const adminUser = await db.users.get(adminUserId);
	if (!adminUser || adminUser.role !== 'admin') {
		throw new Error('Only administrators can reset passwords');
	}

	// Get target user
	const targetUser = await db.users.get(targetUserId);
	if (!targetUser) {
		throw new Error('User not found');
	}

	// Prevent self-reset through this method (admins should use changePassword)
	if (adminUserId === targetUserId) {
		throw new Error('Use change password feature to update your own password');
	}

	// Generate temporary password (8 characters: letters and numbers)
	const tempPassword = generateTemporaryPassword();

	// Hash temporary password
	const tempHash = await bcrypt.hash(tempPassword, 10);

	// Update user with temporary password and require password change
	await db.users.update(targetUserId, {
		password_hash: tempHash,
		password_reset_required: true,
		password_reset_at: now(),
		updated_at: now(),
	});

	// Log password reset (admin action)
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
			// SECURITY: Never log actual passwords!
		},
	});

	return {
		success: true,
		temporaryPassword: tempPassword,
		username: targetUser.username,
		message: 'Password reset successfully. User must change password on next login.',
	};
}

/**
 * Generate a random temporary password
 */
function generateTemporaryPassword() {
	const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
	let password = '';
	for (let i = 0; i < 8; i++) {
		password += chars.charAt(Math.floor(Math.random() * chars.length));
	}
	return password;
}

/**
 * Check if user needs to change password
 */
export async function requiresPasswordChange(userId) {
	const user = await db.users.get(userId);
	return user?.password_reset_required === true;
}

/**
 * Complete forced password change
 */
export async function completePasswordReset(userId, newPassword) {
	const user = await db.users.get(userId);
	if (!user) {
		throw new Error('User not found');
	}

	// Validate password strength
	if (newPassword.length < 6) {
		throw new Error('Password must be at least 6 characters long');
	}

	// Hash new password
	const newHash = await bcrypt.hash(newPassword, 10);

	// Update password and clear reset flag
	await db.users.update(userId, {
		password_hash: newHash,
		password_reset_required: false,
		password_reset_at: null,
		updated_at: now(),
	});

	// Log password change completion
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
