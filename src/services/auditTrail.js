import db, { generateId, now } from './database/db';

/**
 * Audit Trail Service
 * Handles tracking and viewing of system activity logs
 */

// Entity types for audit logging
export const ENTITY_TYPES = {
  USER: 'user',
  PRODUCT: 'product',
  INVENTORY: 'inventory',
  SALE: 'sale',
  RETURN: 'return',
  CUSTOMER: 'customer',
  SUPPLIER: 'supplier',
  PRESCRIPTION: 'prescription',
  SETTINGS: 'settings',
  STOCK_ADJUSTMENT: 'stock_adjustment',
  CASH_SESSION: 'cash_session',
  PURCHASE_ORDER: 'purchase_order',
  GOODS_RECEIPT: 'goods_receipt',
  SUPPLIER_INVOICE: 'supplier_invoice',
  SUPPLIER_PAYMENT: 'supplier_payment',
};

// Action types
export const ACTION_TYPES = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LOGIN: 'login',
  LOGOUT: 'logout',
  VIEW: 'view',
  EXPORT: 'export',
  REFUND: 'refund',
  DISPENSE: 'dispense',
  ADJUST: 'adjust',
  APPROVE: 'approve',
  RECEIVE: 'receive',
  CLOSE: 'close',
  PAY: 'pay',
  POST: 'post',
  VOID: 'void',
};

export const ACTION_LABELS = {
  [ACTION_TYPES.CREATE]: 'Created',
  [ACTION_TYPES.UPDATE]: 'Updated',
  [ACTION_TYPES.DELETE]: 'Deleted',
  [ACTION_TYPES.LOGIN]: 'Logged in',
  [ACTION_TYPES.LOGOUT]: 'Logged out',
  [ACTION_TYPES.VIEW]: 'Viewed',
  [ACTION_TYPES.EXPORT]: 'Exported',
  [ACTION_TYPES.REFUND]: 'Refunded',
  [ACTION_TYPES.DISPENSE]: 'Dispensed',
  [ACTION_TYPES.ADJUST]: 'Adjusted',
  [ACTION_TYPES.APPROVE]: 'Approved',
  [ACTION_TYPES.RECEIVE]: 'Received',
  [ACTION_TYPES.CLOSE]: 'Closed',
  [ACTION_TYPES.PAY]: 'Paid',
  [ACTION_TYPES.POST]: 'Posted',
  [ACTION_TYPES.VOID]: 'Voided',
};

export const ENTITY_LABELS = {
  [ENTITY_TYPES.USER]: 'User',
  [ENTITY_TYPES.PRODUCT]: 'Product',
  [ENTITY_TYPES.INVENTORY]: 'Inventory',
  [ENTITY_TYPES.SALE]: 'Sale',
  [ENTITY_TYPES.RETURN]: 'Return',
  [ENTITY_TYPES.CUSTOMER]: 'Customer',
  [ENTITY_TYPES.SUPPLIER]: 'Supplier',
  [ENTITY_TYPES.PRESCRIPTION]: 'Prescription',
  [ENTITY_TYPES.SETTINGS]: 'Settings',
  [ENTITY_TYPES.STOCK_ADJUSTMENT]: 'Stock Adjustment',
  [ENTITY_TYPES.CASH_SESSION]: 'Cash Session',
  [ENTITY_TYPES.PURCHASE_ORDER]: 'Purchase Order',
  [ENTITY_TYPES.GOODS_RECEIPT]: 'Goods Receipt',
  [ENTITY_TYPES.SUPPLIER_INVOICE]: 'Supplier Invoice',
  [ENTITY_TYPES.SUPPLIER_PAYMENT]: 'Supplier Payment',
};

// Log an audit event
export const logAuditEvent = async (eventData) => {
  try {
    const {
      organizationId,
      branchId,
      userId,
      entityType,
      entityId,
      action,
      description,
      oldValues,
      newValues,
      metadata,
    } = eventData;

    const auditLog = {
      id: generateId(),
      organization_id: organizationId,
      branch_id: branchId,
      user_id: userId,
      entity_type: entityType,
      entity_id: entityId,
      action: action,
      description: description || `${ACTION_LABELS[action] || action} ${ENTITY_LABELS[entityType] || entityType}`,
      old_values: oldValues ? JSON.stringify(oldValues) : null,
      new_values: newValues ? JSON.stringify(newValues) : null,
      metadata: metadata ? JSON.stringify(metadata) : null,
      ip_address: null, // Not available in browser
      user_agent: navigator.userAgent,
      created_at: now(),
    };

    await db.audit_logs.add(auditLog);
    return auditLog;
  } catch (error) {
    console.error('Error logging audit event:', error);
    // Don't throw - audit logging should not break main operations
    return null;
  }
};

// Get audit logs with filters
export const getAuditLogs = async (organizationId, options = {}) => {
  try {
    const {
      branchId,
      userId,
      entityType,
      action,
      startDate,
      endDate,
      searchTerm,
      limit = 100,
      offset = 0,
    } = options;

    let logs = await db.audit_logs
      .where('organization_id')
      .equals(organizationId)
      .toArray();

    // Apply filters
    if (branchId) {
      logs = logs.filter(l => l.branch_id === branchId);
    }
    if (userId) {
      logs = logs.filter(l => l.user_id === userId);
    }
    if (entityType) {
      logs = logs.filter(l => l.entity_type === entityType);
    }
    if (action) {
      logs = logs.filter(l => l.action === action);
    }
    if (startDate) {
      logs = logs.filter(l => new Date(l.created_at) >= new Date(startDate));
    }
    if (endDate) {
      logs = logs.filter(l => new Date(l.created_at) <= new Date(endDate));
    }
    if (searchTerm) {
      const search = searchTerm.toLowerCase();
      logs = logs.filter(l =>
        l.description?.toLowerCase().includes(search) ||
        l.entity_type?.toLowerCase().includes(search) ||
        l.action?.toLowerCase().includes(search)
      );
    }

    // Sort by date descending
    logs.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    // Get total count before pagination
    const totalCount = logs.length;

    // Apply pagination
    logs = logs.slice(offset, offset + limit);

    // Enrich with user info
    const enrichedLogs = await Promise.all(
      logs.map(async (log) => {
        const user = await db.users.get(log.user_id);
        return {
          ...log,
          user_name: user?.full_name || user?.username || 'System',
          user_role: user?.role || 'system',
          old_values_parsed: log.old_values ? JSON.parse(log.old_values) : null,
          new_values_parsed: log.new_values ? JSON.parse(log.new_values) : null,
          metadata_parsed: log.metadata ? JSON.parse(log.metadata) : null,
        };
      })
    );

    return {
      logs: enrichedLogs,
      totalCount,
      hasMore: offset + limit < totalCount,
    };
  } catch (error) {
    console.error('Error getting audit logs:', error);
    throw error;
  }
};

// Get audit summary stats
export const getAuditSummary = async (organizationId, period = 'today') => {
  try {
    let logs = await db.audit_logs
      .where('organization_id')
      .equals(organizationId)
      .toArray();

    // Filter by period
    const now_date = new Date();
    let startDate;

    switch (period) {
      case 'today':
        startDate = new Date(now_date.setHours(0, 0, 0, 0));
        break;
      case 'week':
        startDate = new Date(now_date.setDate(now_date.getDate() - 7));
        break;
      case 'month':
        startDate = new Date(now_date.setMonth(now_date.getMonth() - 1));
        break;
      default:
        startDate = null;
    }

    if (startDate) {
      logs = logs.filter(l => new Date(l.created_at) >= startDate);
    }

    // Count by entity type
    const entityCounts = {};
    for (const log of logs) {
      const entity = log.entity_type || 'other';
      entityCounts[entity] = (entityCounts[entity] || 0) + 1;
    }

    // Count by action
    const actionCounts = {};
    for (const log of logs) {
      const action = log.action || 'other';
      actionCounts[action] = (actionCounts[action] || 0) + 1;
    }

    // Count by user
    const userCounts = {};
    for (const log of logs) {
      const userId = log.user_id || 'system';
      userCounts[userId] = (userCounts[userId] || 0) + 1;
    }

    return {
      totalEvents: logs.length,
      entityCounts,
      actionCounts,
      userCounts,
    };
  } catch (error) {
    console.error('Error getting audit summary:', error);
    throw error;
  }
};

// Get audit log for specific entity
export const getEntityAuditHistory = async (entityType, entityId) => {
  try {
    const logs = await db.audit_logs
      .where('entity_type')
      .equals(entityType)
      .filter(l => l.entity_id === entityId)
      .toArray();

    // Sort by date descending
    logs.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    // Enrich with user info
    const enrichedLogs = await Promise.all(
      logs.map(async (log) => {
        const user = await db.users.get(log.user_id);
        return {
          ...log,
          user_name: user?.full_name || user?.username || 'System',
        };
      })
    );

    return enrichedLogs;
  } catch (error) {
    console.error('Error getting entity audit history:', error);
    throw error;
  }
};

export default {
  ENTITY_TYPES,
  ACTION_TYPES,
  ACTION_LABELS,
  ENTITY_LABELS,
  logAuditEvent,
  getAuditLogs,
  getAuditSummary,
  getEntityAuditHistory,
};
