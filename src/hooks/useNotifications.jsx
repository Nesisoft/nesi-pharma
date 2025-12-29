import { useEffect, useRef } from 'react';
import { useAuth } from './useAuth';
import {
  requestNotificationPermission,
  runNotificationChecks,
  getNotificationSettings,
} from '@/services/notifications';

/**
 * Hook to manage periodic notification checks
 * Runs checks on app startup and every hour thereafter
 */
export const useNotifications = () => {
  const { branchId, userId, user } = useAuth();
  const intervalRef = useRef(null);
  const permissionRequestedRef = useRef(false);

  // Don't auto-request permission - let user click a button to avoid the error:
  // "The Notification permission may only be requested from inside a short running user-generated event handler."
  // Permission request is now handled via NotificationBanner component or Settings page

  useEffect(() => {
    if (!branchId || !userId) {
      return;
    }

    const settings = getNotificationSettings();
    if (!settings.enabled) {
      return;
    }

    // Run checks on mount
    const runChecks = async () => {
      try {
        await runNotificationChecks(branchId, userId);
      } catch (error) {
        console.error('Error running notification checks:', error);
      }
    };

    // Initial check after 5 seconds
    const initialTimeout = setTimeout(runChecks, 5000);

    // Periodic checks every hour (3600000ms)
    intervalRef.current = setInterval(runChecks, 3600000);

    return () => {
      clearTimeout(initialTimeout);
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
      }
    };
  }, [branchId, userId]);

  return null;
};

/**
 * Hook to manually trigger notification checks
 * Useful after specific actions like creating a sale or adjusting inventory
 */
export const useManualNotificationCheck = () => {
  const { branchId, userId } = useAuth();

  const checkNow = async () => {
    if (!branchId || !userId) {
      return null;
    }

    try {
      // Force check by clearing last check time temporarily
      const lastCheckKey = 'pms_last_notification_check';
      const previousCheck = localStorage.getItem(lastCheckKey);
      localStorage.removeItem(lastCheckKey);

      const result = await runNotificationChecks(branchId, userId);

      // Restore previous check time if checks didn't run
      if (!result && previousCheck) {
        localStorage.setItem(lastCheckKey, previousCheck);
      }

      return result;
    } catch (error) {
      console.error('Error in manual notification check:', error);
      return null;
    }
  };

  return { checkNow };
};

export default useNotifications;
