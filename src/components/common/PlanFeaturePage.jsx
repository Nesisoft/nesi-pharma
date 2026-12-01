import React from 'react';
import { useFeatures } from '@/hooks/useFeatures';
import { FeatureUpgradePage } from './FeatureUpgradePage';

/**
 * A whole page that belongs to one plan feature (Customers, Prescriptions,
 * Suppliers, Purchase Orders, Goods Receiving, Supplier Invoices): the page
 * when the pharmacy can use the feature, its upgrade page when it can't.
 *
 * The menu hides such pages, but one opened another way (a link, a bookmark,
 * the address) would show an empty page whose requests the server refuses
 * (403 FEATURE_NOT_IN_PLAN). Nothing shows while the features are still being
 * read, so the page never starts loading data it isn't allowed.
 *
 * feature: the feature key (FEATURE_MODULES in backend/src/constants/features.js)
 * featureName / icon: as FeatureUpgradePage (featureName: the plans table's name)
 */
export const PlanFeaturePage = ({ feature, featureName, icon, children }) => {
  const { isFeatureEnabled, loading } = useFeatures();
  if (loading) return null;
  if (!isFeatureEnabled(feature)) {
    return <FeatureUpgradePage feature={feature} featureName={featureName} icon={icon} />;
  }
  return children;
};
