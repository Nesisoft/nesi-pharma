import db, { generateId, now } from './database/db';
import { STOCK_STATUS } from './lowStockAlerts';

/**
 * Notifications Service
 * Handles offline-capable browser notifications for the Basic Tier
 *
 * Features:
 * - Critical Stock Alerts
 * - Expiry Alerts
 * - Cash Session Reminders
 * - User Action Confirmations
 */

// Notification types
export const NOTIFICATION_TYPES = {
  STOCK_CRITICAL: 'stock_critical',
  STOCK_OUT: 'stock_out',
  EXPIRY_SOON: 'expiry_soon',
  EXPIRY_CRITICAL: 'expiry_critical',
  CASH_SESSION_LONG: 'cash_session_long',
  CASH_SESSION_CRITICAL: 'cash_session_critical',
  ACTION_CONFIRM: 'action_confirm',
};

// Notification settings (stored in localStorage)
const STORAGE_KEY = 'pms_notification_settings';
const LAST_CHECK_KEY = 'pms_last_notification_check';

// Default settings
const DEFAULT_SETTINGS = {
  enabled: true,
  stockAlerts: {
    enabled: true,
    criticalThreshold: 25, // 25% of reorder level
  },
  expiryAlerts: {
    enabled: true,
    warningDays: 30,
    criticalDays: 7,
  },
  cashSessionAlerts: {
    enabled: true,
    longSessionHours: 8,
    criticalSessionHours: 12,
  },
  actionConfirmations: {
    enabled: true,
  },
};

/**
 * Request browser notification permission
 */
export const requestNotificationPermission = async () => {
  if (!('Notification' in window)) {
    console.warn('Browser does not support notifications');
    return false;
  }

  if (Notification.permission === 'granted') {
    return true;
  }

  if (Notification.permission !== 'denied') {
    const permission = await Notification.requestPermission();
    return permission === 'granted';
  }

  return false;
};

/**
 * Get notification settings
 */
export const getNotificationSettings = () => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) {
      return { ...DEFAULT_SETTINGS, ...JSON.parse(stored) };
    }
    return DEFAULT_SETTINGS;
  } catch (error) {
    console.error('Error getting notification settings:', error);
    return DEFAULT_SETTINGS;
  }
};

/**
 * Update notification settings
 */
export const updateNotificationSettings = (settings) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    return true;
  } catch (error) {
    console.error('Error updating notification settings:', error);
    return false;
  }
};

/**
 * Save notification to database
 */
export const saveNotification = async (organizationId, userId, type, data) => {
  try {
    const notification = {
      id: generateId(),
      organization_id: organizationId,
      user_id: userId,
      type,
      title: data.title,
      message: data.message,
      data: JSON.stringify(data.metadata || {}),
      read: false,
      read_at: null,
      created_at: now(),
    };

    await db.notifications.add(notification);
    return notification;
  } catch (error) {
    console.error('Error saving notification:', error);
    return null;
  }
};

/**
 * Get user notifications
 */
export const getUserNotifications = async (userId, options = {}) => {
  try {
    const { unreadOnly = false, limit = 50, type = null } = options;

    let query = db.notifications
      .where('user_id')
      .equals(userId);

    let notifications = await query.toArray();

    // Filter by read status
    if (unreadOnly) {
      notifications = notifications.filter(n => !n.read);
    }

    // Filter by type
    if (type) {
      notifications = notifications.filter(n => n.type === type);
    }

    // Sort by created_at descending
    notifications.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    // Limit results
    if (limit) {
      notifications = notifications.slice(0, limit);
    }

    // Parse data JSON
    return notifications.map(n => ({
      ...n,
      data: n.data ? JSON.parse(n.data) : {},
    }));
  } catch (error) {
    console.error('Error getting notifications:', error);
    return [];
  }
};

/**
 * Mark notification as read
 */
export const markNotificationAsRead = async (notificationId) => {
  try {
    await db.notifications.update(notificationId, {
      read: true,
      read_at: now(),
    });
    return true;
  } catch (error) {
    console.error('Error marking notification as read:', error);
    return false;
  }
};

/**
 * Mark all notifications as read for a user
 */
export const markAllAsRead = async (userId) => {
  try {
    const unreadNotifications = await db.notifications
      .where('user_id')
      .equals(userId)
      .filter(n => !n.read)
      .toArray();

    for (const notification of unreadNotifications) {
      await db.notifications.update(notification.id, {
        read: true,
        read_at: now(),
      });
    }

    return true;
  } catch (error) {
    console.error('Error marking all as read:', error);
    return false;
  }
};

/**
 * Get unread count
 */
export const getUnreadCount = async (userId) => {
  try {
    const count = await db.notifications
      .where('user_id')
      .equals(userId)
      .filter(n => !n.read)
      .count();

    return count;
  } catch (error) {
    console.error('Error getting unread count:', error);
    return 0;
  }
};

/**
 * Delete old notifications
 */
export const deleteOldNotifications = async (userId, daysOld = 30) => {
  try {
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - daysOld);

    const oldNotifications = await db.notifications
      .where('user_id')
      .equals(userId)
      .filter(n => new Date(n.created_at) < cutoffDate && n.read)
      .toArray();

    for (const notification of oldNotifications) {
      await db.notifications.delete(notification.id);
    }

    return oldNotifications.length;
  } catch (error) {
    console.error('Error deleting old notifications:', error);
    return 0;
  }
};

/**
 * Show a browser notification and save to database
 */
export const showNotification = async (title, options = {}, organizationId = null, userId = null, type = null) => {
  const settings = getNotificationSettings();

  // Save to database first (even if browser notifications are disabled)
  if (organizationId && userId && type) {
    await saveNotification(organizationId, userId, type, {
      title,
      message: options.body || '',
      metadata: options.metadata || {},
    });
  }

  if (!settings.enabled || Notification.permission !== 'granted') {
    return null;
  }

  try {
    const notification = new Notification(title, {
      icon: '/icon-192.png',
      badge: '/badge-72.png',
      requireInteraction: options.requireInteraction || false,
      ...options,
    });

    // Auto-close after 10 seconds unless requireInteraction is true
    if (!options.requireInteraction) {
      setTimeout(() => notification.close(), 10000);
    }

    return notification;
  } catch (error) {
    console.error('Error showing notification:', error);
    return null;
  }
};

/**
 * Check for critical stock alerts
 */
export const checkStockAlerts = async (branchId) => {
  const settings = getNotificationSettings();

  if (!settings.stockAlerts.enabled) {
    return [];
  }

  try {
    // Get all products with inventory
    const products = await db.products.filter(p => !p.deleted_at).toArray();
    const alerts = [];

    for (const product of products) {
      // Get total stock for this product
      const inventoryItems = await db.inventory
        .where({ branch_id: branchId, product_id: product.id })
        .toArray();

      const totalStock = inventoryItems.reduce((sum, inv) => sum + (inv.quantity_in_stock || 0), 0);
      const reorderLevel = product.reorder_level || 10;
      const criticalLevel = reorderLevel * (settings.stockAlerts.criticalThreshold / 100);

      // Out of stock
      if (totalStock === 0) {
        alerts.push({
          type: NOTIFICATION_TYPES.STOCK_OUT,
          productId: product.id,
          productName: product.name,
          currentStock: 0,
          reorderLevel,
        });

        showNotification('⚠️ Product Out of Stock', {
          body: `${product.name} is out of stock. Reorder immediately!`,
          tag: `stock-out-${product.id}`,
          requireInteraction: true,
        });
      }
      // Critical stock (below 25% of reorder level)
      else if (totalStock <= criticalLevel && totalStock > 0) {
        alerts.push({
          type: NOTIFICATION_TYPES.STOCK_CRITICAL,
          productId: product.id,
          productName: product.name,
          currentStock: totalStock,
          reorderLevel,
        });

        showNotification('⚠️ Critical Stock Level', {
          body: `${product.name} is critically low (${totalStock} units). Reorder soon.`,
          tag: `stock-critical-${product.id}`,
        });
      }
    }

    return alerts;
  } catch (error) {
    console.error('Error checking stock alerts:', error);
    return [];
  }
};

/**
 * Check for expiring products
 */
export const checkExpiryAlerts = async (branchId) => {
  const settings = getNotificationSettings();

  if (!settings.expiryAlerts.enabled) {
    return [];
  }

  try {
    const now = new Date();
    const warningDate = new Date();
    warningDate.setDate(warningDate.getDate() + settings.expiryAlerts.warningDays);

    const criticalDate = new Date();
    criticalDate.setDate(criticalDate.getDate() + settings.expiryAlerts.criticalDays);

    const inventory = await db.inventory
      .where('branch_id')
      .equals(branchId)
      .filter(inv => inv.quantity_in_stock > 0 && inv.expiry_date)
      .toArray();

    const alerts = [];
    const productIds = [...new Set(inventory.map(inv => inv.product_id))];
    const products = await db.products
      .filter(p => productIds.includes(p.id))
      .toArray();

    const productMap = products.reduce((acc, p) => {
      acc[p.id] = p;
      return acc;
    }, {});

    for (const inv of inventory) {
      const expiryDate = new Date(inv.expiry_date);
      const daysUntilExpiry = Math.ceil((expiryDate - now) / (1000 * 60 * 60 * 24));
      const product = productMap[inv.product_id];

      if (!product) continue;

      // Expired
      if (daysUntilExpiry < 0) {
        alerts.push({
          type: NOTIFICATION_TYPES.EXPIRY_CRITICAL,
          productId: inv.product_id,
          productName: product.name,
          batchNumber: inv.batch_number,
          expiryDate: inv.expiry_date,
          daysUntilExpiry,
          quantity: inv.quantity_in_stock,
        });

        showNotification('🚨 Expired Product Detected', {
          body: `${product.name} (Batch ${inv.batch_number}) has expired! Remove from inventory.`,
          tag: `expiry-critical-${inv.id}`,
          requireInteraction: true,
        });
      }
      // Critical (expiring within 7 days)
      else if (expiryDate <= criticalDate) {
        alerts.push({
          type: NOTIFICATION_TYPES.EXPIRY_CRITICAL,
          productId: inv.product_id,
          productName: product.name,
          batchNumber: inv.batch_number,
          expiryDate: inv.expiry_date,
          daysUntilExpiry,
          quantity: inv.quantity_in_stock,
        });

        showNotification('⚠️ Product Expiring Soon', {
          body: `${product.name} (Batch ${inv.batch_number}) expires in ${daysUntilExpiry} days!`,
          tag: `expiry-critical-${inv.id}`,
          requireInteraction: true,
        });
      }
      // Warning (expiring within 30 days)
      else if (expiryDate <= warningDate) {
        alerts.push({
          type: NOTIFICATION_TYPES.EXPIRY_SOON,
          productId: inv.product_id,
          productName: product.name,
          batchNumber: inv.batch_number,
          expiryDate: inv.expiry_date,
          daysUntilExpiry,
          quantity: inv.quantity_in_stock,
        });
      }
    }

    return alerts;
  } catch (error) {
    console.error('Error checking expiry alerts:', error);
    return [];
  }
};

/**
 * Check for long-running cash sessions
 */
export const checkCashSessionAlerts = async (branchId, userId) => {
  const settings = getNotificationSettings();

  if (!settings.cashSessionAlerts.enabled) {
    return null;
  }

  try {
    const session = await db.cash_sessions
      .where({ branch_id: branchId, status: 'open' })
      .filter(s => s.user_id === userId)
      .first();

    if (!session) {
      return null;
    }

    const openedAt = new Date(session.opened_at);
    const now = new Date();
    const hoursOpen = (now - openedAt) / (1000 * 60 * 60);

    // Critical: over 12 hours
    if (hoursOpen >= settings.cashSessionAlerts.criticalSessionHours) {
      showNotification('🚨 Close Cash Session', {
        body: `Your cash session has been open for ${Math.floor(hoursOpen)} hours. Please close it now!`,
        tag: 'cash-session-critical',
        requireInteraction: true,
      });

      return {
        type: NOTIFICATION_TYPES.CASH_SESSION_CRITICAL,
        sessionId: session.id,
        sessionNumber: session.session_number,
        hoursOpen: Math.floor(hoursOpen),
      };
    }
    // Warning: over 8 hours
    else if (hoursOpen >= settings.cashSessionAlerts.longSessionHours) {
      showNotification('⏰ Cash Session Reminder', {
        body: `Your cash session has been open for ${Math.floor(hoursOpen)} hours. Consider closing it.`,
        tag: 'cash-session-long',
      });

      return {
        type: NOTIFICATION_TYPES.CASH_SESSION_LONG,
        sessionId: session.id,
        sessionNumber: session.session_number,
        hoursOpen: Math.floor(hoursOpen),
      };
    }

    return null;
  } catch (error) {
    console.error('Error checking cash session alerts:', error);
    return null;
  }
};

/**
 * Run all notification checks
 * Call this periodically (e.g., every hour or on app startup)
 */
export const runNotificationChecks = async (branchId, userId) => {
  const settings = getNotificationSettings();

  if (!settings.enabled) {
    return null;
  }

  // Don't check too frequently (max once per hour)
  const lastCheck = localStorage.getItem(LAST_CHECK_KEY);
  if (lastCheck) {
    const lastCheckTime = new Date(lastCheck);
    const hoursSinceLastCheck = (new Date() - lastCheckTime) / (1000 * 60 * 60);
    if (hoursSinceLastCheck < 1) {
      return null;
    }
  }

  try {
    const [stockAlerts, expiryAlerts, cashSessionAlert] = await Promise.all([
      checkStockAlerts(branchId),
      checkExpiryAlerts(branchId),
      checkCashSessionAlerts(branchId, userId),
    ]);

    // Update last check time
    localStorage.setItem(LAST_CHECK_KEY, new Date().toISOString());

    return {
      stockAlerts,
      expiryAlerts,
      cashSessionAlert,
      timestamp: new Date().toISOString(),
    };
  } catch (error) {
    console.error('Error running notification checks:', error);
    return null;
  }
};

/**
 * Show action confirmation notification
 */
export const showActionConfirmation = (message, options = {}) => {
  const settings = getNotificationSettings();

  if (!settings.actionConfirmations.enabled) {
    return null;
  }

  return showNotification('✅ Action Confirmed', {
    body: message,
    tag: `action-${Date.now()}`,
    requireInteraction: false,
    ...options,
  });
};

export default {
  NOTIFICATION_TYPES,
  requestNotificationPermission,
  getNotificationSettings,
  updateNotificationSettings,
  showNotification,
  checkStockAlerts,
  checkExpiryAlerts,
  checkCashSessionAlerts,
  runNotificationChecks,
  showActionConfirmation,
};
