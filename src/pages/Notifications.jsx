import React, { useState, useEffect } from 'react';
import { Card, Button, Badge } from '@/components/common';
import { Bell, CheckCircle, AlertCircle, Package, Clock, Check, Trash2, RefreshCw } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import {
  getUserNotifications,
  markNotificationAsRead,
  markAllAsRead,
  deleteOldNotifications,
  getUnreadCount,
  NOTIFICATION_TYPES,
} from '@/services/notifications';
import toast from 'react-hot-toast';

export const Notifications = () => {
  const { userId } = useAuth();
  const [notifications, setNotifications] = useState([]);
  const [filteredNotifications, setFilteredNotifications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('all'); // all, unread, stock, expiry, cash
  const [unreadCount, setUnreadCount] = useState(0);

  useEffect(() => {
    if (userId) {
      loadNotifications();
    }
  }, [userId]);

  useEffect(() => {
    applyFilter();
  }, [filter, notifications]);

  const loadNotifications = async () => {
    setLoading(true);
    try {
      const allNotifications = await getUserNotifications(userId, { limit: 100 });
      const count = await getUnreadCount(userId);
      setNotifications(allNotifications);
      setUnreadCount(count);
    } catch (error) {
      console.error('Error loading notifications:', error);
      toast.error('Failed to load notifications');
    } finally {
      setLoading(false);
    }
  };

  const applyFilter = () => {
    let filtered = [...notifications];

    switch (filter) {
      case 'unread':
        filtered = filtered.filter(n => !n.read);
        break;
      case 'stock':
        filtered = filtered.filter(n =>
          n.type === NOTIFICATION_TYPES.STOCK_CRITICAL || n.type === NOTIFICATION_TYPES.STOCK_OUT
        );
        break;
      case 'expiry':
        filtered = filtered.filter(n =>
          n.type === NOTIFICATION_TYPES.EXPIRY_SOON || n.type === NOTIFICATION_TYPES.EXPIRY_CRITICAL
        );
        break;
      case 'cash':
        filtered = filtered.filter(n =>
          n.type === NOTIFICATION_TYPES.CASH_SESSION_LONG || n.type === NOTIFICATION_TYPES.CASH_SESSION_CRITICAL
        );
        break;
      default:
        break;
    }

    setFilteredNotifications(filtered);
  };

  const handleMarkAsRead = async (notificationId) => {
    await markNotificationAsRead(notificationId);
    setNotifications(prev =>
      prev.map(n => n.id === notificationId ? { ...n, read: true } : n)
    );
    const count = await getUnreadCount(userId);
    setUnreadCount(count);
  };

  const handleMarkAllAsRead = async () => {
    await markAllAsRead(userId);
    setNotifications(prev => prev.map(n => ({ ...n, read: true })));
    setUnreadCount(0);
    toast.success('All notifications marked as read');
  };

  const handleDeleteOld = async () => {
    const deletedCount = await deleteOldNotifications(userId, 30);
    toast.success(`Deleted ${deletedCount} old notifications`);
    loadNotifications();
  };

  const getNotificationIcon = (type) => {
    switch (type) {
      case NOTIFICATION_TYPES.STOCK_OUT:
      case NOTIFICATION_TYPES.STOCK_CRITICAL:
        return <Package className="w-6 h-6 text-red-500" />;
      case NOTIFICATION_TYPES.EXPIRY_SOON:
      case NOTIFICATION_TYPES.EXPIRY_CRITICAL:
        return <AlertCircle className="w-6 h-6 text-orange-500" />;
      case NOTIFICATION_TYPES.CASH_SESSION_LONG:
      case NOTIFICATION_TYPES.CASH_SESSION_CRITICAL:
        return <Clock className="w-6 h-6 text-blue-500" />;
      case NOTIFICATION_TYPES.ACTION_CONFIRM:
        return <CheckCircle className="w-6 h-6 text-green-500" />;
      default:
        return <Bell className="w-6 h-6 text-gray-500" />;
    }
  };

  const getNotificationBadge = (type) => {
    switch (type) {
      case NOTIFICATION_TYPES.STOCK_OUT:
        return <Badge variant="danger">Out of Stock</Badge>;
      case NOTIFICATION_TYPES.STOCK_CRITICAL:
        return <Badge variant="warning">Low Stock</Badge>;
      case NOTIFICATION_TYPES.EXPIRY_CRITICAL:
        return <Badge variant="danger">Expiring</Badge>;
      case NOTIFICATION_TYPES.EXPIRY_SOON:
        return <Badge variant="warning">Expiry Alert</Badge>;
      case NOTIFICATION_TYPES.CASH_SESSION_CRITICAL:
        return <Badge variant="danger">Session Alert</Badge>;
      case NOTIFICATION_TYPES.CASH_SESSION_LONG:
        return <Badge variant="warning">Session Reminder</Badge>;
      case NOTIFICATION_TYPES.ACTION_CONFIRM:
        return <Badge variant="success">Confirmed</Badge>;
      default:
        return <Badge variant="default">Info</Badge>;
    }
  };

  const formatDateTime = (dateStr) => {
    const date = new Date(dateStr);
    return date.toLocaleString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  // Group notifications by date
  const groupedNotifications = filteredNotifications.reduce((groups, notification) => {
    const date = new Date(notification.created_at).toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });

    if (!groups[date]) {
      groups[date] = [];
    }
    groups[date].push(notification);
    return groups;
  }, {});

  const filterOptions = [
    { value: 'all', label: `All (${notifications.length})` },
    { value: 'unread', label: `Unread (${unreadCount})` },
    { value: 'stock', label: 'Stock Alerts' },
    { value: 'expiry', label: 'Expiry Alerts' },
    { value: 'cash', label: 'Cash Sessions' },
  ];

  return (
    <div>
      <div className="mb-6 flex justify-between items-start">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Notifications</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">
            Stay updated with important alerts and updates
          </p>
        </div>
        <div className="flex gap-3">
          {unreadCount > 0 && (
            <Button
              variant="outline"
              icon={Check}
              onClick={handleMarkAllAsRead}
            >
              Mark All Read
            </Button>
          )}
          <Button
            variant="outline"
            icon={Trash2}
            onClick={handleDeleteOld}
          >
            Clear Old
          </Button>
          <Button
            variant="outline"
            icon={RefreshCw}
            onClick={loadNotifications}
          >
            Refresh
          </Button>
        </div>
      </div>

      {/* Filters */}
      <Card className="mb-6">
        <div className="flex gap-2 flex-wrap">
          {filterOptions.map((option) => (
            <Button
              key={option.value}
              variant={filter === option.value ? 'primary' : 'outline'}
              size="sm"
              onClick={() => setFilter(option.value)}
            >
              {option.label}
            </Button>
          ))}
        </div>
      </Card>

      {/* Notifications List */}
      {loading ? (
        <div className="text-center py-12">
          <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mx-auto"></div>
          <p className="mt-4 text-slate-600 dark:text-slate-300">Loading notifications...</p>
        </div>
      ) : Object.keys(groupedNotifications).length === 0 ? (
        <Card>
          <div className="text-center py-12">
            <Bell className="w-16 h-16 text-slate-300 dark:text-slate-600 mx-auto mb-4" />
            <p className="text-slate-600 dark:text-slate-300 font-medium">No notifications</p>
            <p className="text-sm text-slate-500 mt-1">
              {filter === 'unread' ? "You're all caught up!" : 'Notifications will appear here'}
            </p>
          </div>
        </Card>
      ) : (
        <div className="space-y-6">
          {Object.entries(groupedNotifications).map(([date, notifs]) => (
            <div key={date}>
              <h2 className="text-sm font-semibold text-slate-600 dark:text-slate-400 mb-3">{date}</h2>
              <Card>
                <div className="divide-y divide-slate-200 dark:divide-slate-700">
                  {notifs.map((notification) => (
                    <div
                      key={notification.id}
                      className={`p-4 ${!notification.read ? 'bg-blue-50 dark:bg-blue-900/10' : ''}`}
                    >
                      <div className="flex items-start space-x-4">
                        <div className="flex-shrink-0 mt-1">
                          {getNotificationIcon(notification.type)}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-start justify-between mb-2">
                            <div className="flex items-center gap-2">
                              <h3 className={`text-sm ${!notification.read ? 'font-semibold' : 'font-medium'} text-slate-900 dark:text-white`}>
                                {notification.title}
                              </h3>
                              {getNotificationBadge(notification.type)}
                            </div>
                            {!notification.read && (
                              <button
                                onClick={() => handleMarkAsRead(notification.id)}
                                className="ml-2 text-xs text-blue-600 dark:text-blue-400 hover:underline"
                              >
                                Mark read
                              </button>
                            )}
                          </div>
                          <p className="text-sm text-slate-600 dark:text-slate-400 mb-2">
                            {notification.message}
                          </p>
                          <div className="flex items-center gap-4 text-xs text-slate-500 dark:text-slate-500">
                            <span>{formatDateTime(notification.created_at)}</span>
                            {notification.read && notification.read_at && (
                              <span className="flex items-center gap-1">
                                <CheckCircle className="w-3 h-3" />
                                Read
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
