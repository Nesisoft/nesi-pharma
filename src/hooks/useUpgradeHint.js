import { useEffect, useState } from 'react';
import { useAuth } from './useAuth';
import { FEATURES_CHANGED_EVENT } from '@/config/features';
import { getPlanComparisonSync, refreshStalePlans } from '@/services/plans';
import { getPlanEntitlement, upgradeHint } from '@/services/upgradeHints';

/**
 * The message for a feature this user can't use (see upgradeHint in
 * src/services/upgradeHints.js): which plan includes it, or that it is
 * switched off in Settings > Features, with a link only for users who can
 * open it.
 *
 * active: false while the feature is not locked (e.g. a page that always
 *   calls the hook): then nothing is loaded. When active, the pharmacy's plan
 *   is read (once per session) and an old copy of the plans list is
 *   refreshed in the background.
 * subject: what the user is looking at, if it isn't the feature itself
 */
export function useUpgradeHint(featureKey, { active = true, subject } = {}) {
  const auth = useAuth() || {};
  const [comparison, setComparison] = useState(() => getPlanComparisonSync());
  const [entitlement, setEntitlement] = useState(undefined);

  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    const load = () => {
      getPlanEntitlement().then((next) => {
        if (!cancelled) setEntitlement(next);
      });
    };
    load();
    refreshStalePlans().then((next) => {
      if (!cancelled && next) setComparison(next);
    });
    // An activation, a licence check or the free plan may change the plan
    window.addEventListener(FEATURES_CHANGED_EVENT, load);
    return () => {
      cancelled = true;
      window.removeEventListener(FEATURES_CHANGED_EVENT, load);
    };
  }, [active]);

  const can = (permission) =>
    typeof auth.hasPermission === 'function' ? auth.hasPermission(permission) : Boolean(auth.isAdmin);

  return upgradeHint(featureKey, {
    entitlement,
    comparison,
    canSeePlans: can('settings.view'),
    // Saving the features (and applying the free plan) needs edit_general;
    // getting to the Settings page needs settings.view
    canSwitchOn: can('settings.view') && can('settings.edit_general'),
    subject,
  });
}

export default useUpgradeHint;
