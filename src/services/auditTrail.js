/**
 * Audit Trail Service - API-Only Mode
 *
 * All audit operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from '../api/client';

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

/**
 * Log an audit event via API
 */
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

    await api.post('/audit-logs', {
      entity_type: entityType,
      entity_id: entityId,
      action: action,
      description: description || `${ACTION_LABELS[action] || action} ${ENTITY_LABELS[entityType] || entityType}`,
      old_values: oldValues ? JSON.stringify(oldValues) : null,
      new_values: newValues ? JSON.stringify(newValues) : null,
      metadata: metadata ? JSON.stringify(metadata) : null,
      user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
    });

    return true;
  } catch (error) {
    console.error('Error logging audit event:', error);
    // Don't throw - audit logging should not break main operations
    return null;
  }
};

/**
 * Get audit logs with filters
 */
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

    const response = await api.get('/audit-logs', {
      branch_id: branchId,
      user_id: userId,
      entity_type: entityType,
      action,
      start_date: startDate,
      end_date: endDate,
      search: searchTerm,
      limit,
      offset,
    });

    const logs = response.data?.logs || response.data || [];
    const totalCount = response.data?.totalCount || logs.length;

    return {
      logs: logs.map(log => ({
        ...log,
        old_values_parsed: log.old_values ? JSON.parse(log.old_values) : null,
        new_values_parsed: log.new_values ? JSON.parse(log.new_values) : null,
        metadata_parsed: log.metadata ? JSON.parse(log.metadata) : null,
      })),
      totalCount,
      hasMore: offset + limit < totalCount,
    };
  } catch (error) {
    console.error('Error getting audit logs:', error);
    throw error;
  }
};

/**
 * Get audit summary stats
 */
export const getAuditSummary = async (organizationId, period = 'today') => {
  try {
    const response = await api.get('/audit-logs/summary', { period });
    return response.data || {
      totalEvents: 0,
      entityCounts: {},
      actionCounts: {},
      userCounts: {},
    };
  } catch (error) {
    console.error('Error getting audit summary:', error);
    throw error;
  }
};

/**
 * Get audit log for specific entity
 */
export const getEntityAuditHistory = async (entityType, entityId) => {
  try {
    const response = await api.get(`/audit-logs/entity/${entityType}/${entityId}`);
    return response.data || [];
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
