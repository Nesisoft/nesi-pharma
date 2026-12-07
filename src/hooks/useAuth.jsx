import { createContext, useContext, useState, useEffect } from "react";
import * as authService from "@/services/auth";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
	const [user, setUser] = useState(null);
	const [loading, setLoading] = useState(true);

	useEffect(() => {
		async function loadUser() {
			try {
				const currentUser = await authService.getCurrentUser();
				setUser(currentUser);
			} catch (error) {
				console.error("Error loading user:", error);
			} finally {
				setLoading(false);
			}
		}

		loadUser();
	}, []);

	// options: { pharmacyCode } on the cloud (services/auth.js)
	const login = async (username, password, options) => {
		const result = await authService.login(username, password, options);
		setUser(result.user);
		return result;
	};

	const logout = async () => {
		await authService.logout();
		setUser(null);
	};

	const refreshUser = async () => {
		try {
			const currentUser = await authService.getCurrentUser();
			setUser(currentUser);
			return currentUser;
		} catch (error) {
			console.error("Error refreshing user:", error);
			throw error;
		}
	};

	const isAdmin = user?.role === "admin";

	// True if the user has at least one of the given permissions
	// (admins have all of them)
	const hasPermission = (...permissions) =>
		isAdmin || permissions.some((permission) => user?.permissions?.includes(permission));

	const value = {
		user,
		loading,
		login,
		logout,
		refreshUser,
		userId: user?.id,
		organizationId: user?.organization_id,
		branchId: user?.branch_id,
		isAdmin,
		hasPermission,
	};

	return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
	const context = useContext(AuthContext);
	if (!context) {
		throw new Error("useAuth must be used within AuthProvider");
	}
	return context;
}
