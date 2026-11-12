import { useState, useEffect } from "react";
import { getFeatureConfig, FEATURES_CHANGED_EVENT } from "@/config/features";
import { useAuth } from "@/hooks/useAuth";

// Calls onChange with the new features whenever this session's features
// change (a licence check, the free plan, Settings > Features)
function useFeaturesChanged(onChange) {
	useEffect(() => {
		const handler = (event) => {
			if (event.detail && typeof event.detail === "object") {
				onChange(event.detail);
			} else {
				getFeatureConfig().then(onChange).catch(() => {});
			}
		};
		window.addEventListener(FEATURES_CHANGED_EVENT, handler);
		return () => window.removeEventListener(FEATURES_CHANGED_EVENT, handler);
	}, [onChange]);
}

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

	useEffect(() => {
		if (!organizationId) return undefined;
		const handler = (event) => {
			const apply = (config) => setIsEnabled(config?.[featureName] ?? false);
			if (event.detail && typeof event.detail === "object") {
				apply(event.detail);
			} else {
				getFeatureConfig().then(apply).catch(() => {});
			}
		};
		window.addEventListener(FEATURES_CHANGED_EVENT, handler);
		return () => window.removeEventListener(FEATURES_CHANGED_EVENT, handler);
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

	useFeaturesChanged(setFeatures);

	return { features, loading };
}
