import { useState, useEffect } from "react";
import { getFeatureConfig } from "@/config/features";
import { useAuth } from "@/hooks/useAuth";

export function useFeature(featureName) {
	const [isEnabled, setIsEnabled] = useState(false);
	const [loading, setLoading] = useState(true);
	const { organizationId } = useAuth();

	useEffect(() => {
		async function checkFeature() {
			if (!organizationId) {
				setIsEnabled(false);
				setLoading(false);
				return;
			}

			try {
				const config = await getFeatureConfig(organizationId);
				setIsEnabled(config[featureName] ?? false);
			} catch (error) {
				console.error("Error checking feature:", error);
				setIsEnabled(false);
			} finally {
				setLoading(false);
			}
		}

		checkFeature();
	}, [organizationId, featureName]);

	return { isEnabled, loading };
}

// Hook to get all enabled features
export function useFeatures() {
	const [features, setFeatures] = useState({});
	const [loading, setLoading] = useState(true);
	const { organizationId } = useAuth();

	useEffect(() => {
		async function loadFeatures() {
			if (!organizationId) {
				setFeatures({});
				setLoading(false);
				return;
			}

			try {
				const config = await getFeatureConfig(organizationId);
				setFeatures(config);
			} catch (error) {
				console.error("Error loading features:", error);
				setFeatures({});
			} finally {
				setLoading(false);
			}
		}

		loadFeatures();
	}, [organizationId]);

	return { features, loading };
}
