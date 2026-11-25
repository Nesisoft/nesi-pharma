import { useEffect, useRef } from 'react';
import { useAuth } from './useAuth';
import { useFeatures } from './useFeatures';
import { runNotificationChecks } from '@/services/notifications';

const FIRST_CHECK_MS = 5000;
const CHECK_EVERY_MS = 60 * 60 * 1000;

/**
 * The alert check (services/notifications.js runNotificationChecks): a few
 * seconds after signing in, then every hour, while the plan has the
 * Notifications feature. The check itself skips when it ran less than an
 * hour ago on this PC, so a restart doesn't repeat it.
 */
export const useNotifications = () => {
  const { branchId, userId } = useAuth();
  const { hasNotifications } = useFeatures();
  const intervalRef = useRef(null);

  useEffect(() => {
    if (!userId || !hasNotifications) return undefined;

    const runChecks = () => {
      runNotificationChecks().catch((error) => console.error('Error running notification checks:', error));
    };
    const initialTimeout = setTimeout(runChecks, FIRST_CHECK_MS);
    intervalRef.current = setInterval(runChecks, CHECK_EVERY_MS);

    return () => {
      clearTimeout(initialTimeout);
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [branchId, userId, hasNotifications]);

  return null;
};

export default useNotifications;
