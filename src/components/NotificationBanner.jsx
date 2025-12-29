import React, { useState, useEffect } from 'react';
import { Bell, X } from 'lucide-react';
import { requestNotificationPermission } from '@/services/notifications';

/**
 * Banner to request notification permission from user
 * Only shows if permission is default (not granted or denied)
 */
export const NotificationBanner = () => {
  const [show, setShow] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    // Check if we should show the banner
    const checkPermission = () => {
      if (!('Notification' in window)) {
        return;
      }

      // Check if user previously dismissed
      const wasDismissed = localStorage.getItem('pms_notification_banner_dismissed');
      if (wasDismissed) {
        return;
      }

      // Only show if permission is default (not asked yet)
      if (Notification.permission === 'default') {
        setShow(true);
      }
    };

    checkPermission();
  }, []);

  const handleEnable = async () => {
    const granted = await requestNotificationPermission();
    if (granted) {
      setShow(false);
    }
  };

  const handleDismiss = () => {
    localStorage.setItem('pms_notification_banner_dismissed', 'true');
    setShow(false);
    setDismissed(true);
  };

  if (!show || dismissed) {
    return null;
  }

  return (
    <div className="bg-blue-50 dark:bg-blue-900/20 border-b border-blue-200 dark:border-blue-800">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="py-3 flex items-center justify-between">
          <div className="flex items-center">
            <Bell className="w-5 h-5 text-blue-600 dark:text-blue-400 mr-3" />
            <div>
              <p className="text-sm font-medium text-blue-900 dark:text-blue-100">
                Enable Notifications
              </p>
              <p className="text-xs text-blue-700 dark:text-blue-300">
                Get alerts for low stock, expiring products, and important updates
              </p>
            </div>
          </div>
          <div className="flex items-center space-x-3">
            <button
              onClick={handleEnable}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-lg transition-colors"
            >
              Enable
            </button>
            <button
              onClick={handleDismiss}
              className="p-2 text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-800 rounded-lg transition-colors"
              title="Dismiss"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
