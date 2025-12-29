import { createContext, useContext, useState, useEffect } from "react";
import * as authService from "@/services/auth";
import { setUser as setSentryUser } from "@/utils/sentry";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
	const [user, setUser] = useState(null);
	const [loading, setLoading] = useState(true);

	useEffect(() => {
		async function loadUser() {
			try {
				const currentUser = await authService.getCurrentUser();
				setUser(currentUser);
				// Set Sentry user context
				if (currentUser) {
					setSentryUser(currentUser);
				}
			} catch (error) {
				console.error("Error loading user:", error);
			} finally {
				setLoading(false);
			}
		}

		loadUser();
	}, []);

	const login = async (username, password) => {
		const result = await authService.login(username, password);
		setUser(result.user);
		// Set Sentry user context on login
		setSentryUser(result.user);
		return result;
	};

	const logout = async () => {
		await authService.logout();
		setUser(null);
		// Clear Sentry user context on logout
		setSentryUser(null);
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

	const value = {
		user,
		loading,
		login,
		logout,
		refreshUser,
		userId: user?.id,
		organizationId: user?.organization_id,
		branchId: user?.branch_id,
		isAdmin: user?.role === "admin",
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
