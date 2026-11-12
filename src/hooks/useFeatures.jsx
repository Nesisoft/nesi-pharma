import { useState, useEffect, createContext, useContext } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from './useAuth';
import {
  getFeatureConfig,
  reloadFeatureConfigIfChanged,
  FEATURES,
  FEATURES_CHANGED_EVENT,
} from '@/config/features';
import {
  applyFreePlanIfUnlicensed,
  clearStoredLicenseKey,
  finishPendingActivation,
  runLicenceCheck,
} from '@/services/license';

const FeaturesContext = createContext(null);

// How often an open app looks for features the backend changed (its licence
// check runs every 12 hours)
export const FEATURES_WATCH_MS = 10 * 60 * 1000;

export function FeaturesProvider({ children }) {
  const { organizationId, user } = useAuth();
  const [features, setFeatures] = useState({});
  const [loading, setLoading] = useState(true);
  const isAdmin = user?.role === 'admin';
  // Saving the free plan's features needs the same permission as saving settings
  const canApplyFreePlan = isAdmin || Boolean(user?.permissions?.includes('settings.edit_general'));

  // Features changed in this session (a licence check, the free plan,
  // Settings > Features): the sidebar and every page follow
  useEffect(() => {
    const onChanged = (event) => {
      if (event.detail && typeof event.detail === 'object') setFeatures(event.detail);
    };
    window.addEventListener(FEATURES_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(FEATURES_CHANGED_EVENT, onChanged);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadFeatures() {
      if (!organizationId) {
        setLoading(false);
        return;
      }

      // The full licence key an earlier version kept in browser storage
      // (licensed PCs updated from 1.1.0 still have it; nothing reads it)
      clearStoredLicenseKey();

      try {
        const config = await getFeatureConfig(organizationId);
        if (!cancelled) setFeatures(config);
      } catch (error) {
        console.error('Error loading feature config:', error);
      } finally {
        if (!cancelled) setLoading(false);
      }

      // Then, in the background (nobody waits for these):
      // - a licence an admin activated but this PC could not save yet
      if (isAdmin) {
        try {
          await finishPendingActivation();
        } catch (error) {
          console.warn('Could not save the activated licence:', error);
        }
      }
      // - the licence check with the licence server (at most once an hour);
      //   changed features arrive through FEATURES_CHANGED_EVENT
      try {
        await runLicenceCheck();
      } catch (error) {
        console.warn('Could not check the licence:', error);
      }
      if (cancelled) return;
      // - a PC without a licence follows the admin platform's free plan
      //   (BASIC), so changes to it arrive here
      if (canApplyFreePlan) {
        try {
          await applyFreePlanIfUnlicensed();
        } catch (error) {
          console.warn('Could not apply the free plan:', error);
        }
      }
    }

    loadFeatures();
    const watch = organizationId
      ? setInterval(() => {
          reloadFeatureConfigIfChanged();
        }, FEATURES_WATCH_MS)
      : null;
    return () => {
      cancelled = true;
      if (watch) clearInterval(watch);
    };
  }, [organizationId, isAdmin, canApplyFreePlan]);

  const isFeatureEnabled = (featureName) => {
    return features[featureName] ?? false;
  };

  const refreshFeatures = async () => {
    if (!organizationId) return;

    try {
      const config = await getFeatureConfig(organizationId);
      setFeatures(config);
    } catch (error) {
      console.error('Error refreshing features:', error);
    }
  };

  const value = {
    features,
    loading,
    isFeatureEnabled,
    refreshFeatures,
    // Convenience methods for common feature checks
    hasDashboardAnalytics: features[FEATURES.MODULES.DASHBOARD_ANALYTICS] ?? false,
    hasSalesRefund: features[FEATURES.MODULES.SALES_REFUND] ?? false,
    hasFefoRecommendations: features[FEATURES.MODULES.FEFO_RECOMMENDATIONS] ?? false,
    hasInventoryReports: features[FEATURES.MODULES.INVENTORY_REPORTS] ?? false,
    hasPeriodComparison: features[FEATURES.MODULES.PERIOD_COMPARISON] ?? false,
    hasSalesAnalytics: features[FEATURES.MODULES.SALES_ANALYTICS] ?? false,
    hasBackupRestore: features[FEATURES.MODULES.BACKUP_RESTORE] ?? false,
    hasAuditLog: features[FEATURES.MODULES.AUDIT_LOG] ?? false,
    hasAdvancedReports: features[FEATURES.MODULES.ADVANCED_REPORTS] ?? false,
    hasCustomers: features[FEATURES.MODULES.CUSTOMERS] ?? false,
    hasPrescriptions: features[FEATURES.MODULES.PRESCRIPTIONS] ?? false,
    hasSuppliers: features[FEATURES.MODULES.SUPPLIERS] ?? false,
    hasCashReconciliation: features[FEATURES.MODULES.CASH_RECONCILIATION] ?? false,
    hasNotifications: features[FEATURES.MODULES.NOTIFICATIONS] ?? false,
  };

  return (
    <FeaturesContext.Provider value={value}>
      {children}
    </FeaturesContext.Provider>
  );
}

export function useFeatures() {
  const context = useContext(FeaturesContext);
  if (!context) {
    throw new Error('useFeatures must be used within FeaturesProvider');
  }
  return context;
}

// Component to conditionally render based on feature access
export function FeatureGate({ feature, children, fallback = null }) {
  const { isFeatureEnabled } = useFeatures();

  if (isFeatureEnabled(feature)) {
    return children;
  }

  return fallback;
}

// Upgrade prompt component for restricted features
export function UpgradePrompt({ feature, title, className = '' }) {
  return (
    <div className={`bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-slate-800 dark:to-slate-700 border border-blue-200 dark:border-slate-600 rounded-lg p-6 text-center ${className}`}>
      <div className="w-12 h-12 bg-blue-100 dark:bg-blue-900 rounded-full flex items-center justify-center mx-auto mb-4">
        <svg className="w-6 h-6 text-blue-600 dark:text-blue-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
        </svg>
      </div>
      <h3 className="text-lg font-semibold text-slate-900 dark:text-white mb-2">
        {title || 'Premium Feature'}
      </h3>
      <p className="text-sm text-slate-600 dark:text-slate-300 mb-4">
        This feature is available in Standard, Professional, and Enterprise plans.
      </p>
      <Link
        to="/settings"
        className="inline-flex items-center px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 transition-colors"
      >
        Upgrade Plan
      </Link>
    </div>
  );
}

export default useFeatures;
