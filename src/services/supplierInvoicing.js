/**
 * Supplier Invoicing Service - API-Only Mode
 *
 * All supplier invoice operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from '../api/client';

// Invoice Status constants
export const INVOICE_STATUS = {
  DRAFT: 'draft',
  POSTED: 'posted',
  PARTIAL: 'partial',
  PAID: 'paid',
  CANCELLED: 'cancelled',
  VOIDED: 'voided',
};

export const INVOICE_STATUS_LABELS = {
  [INVOICE_STATUS.DRAFT]: 'Draft',
  [INVOICE_STATUS.POSTED]: 'Posted',
  [INVOICE_STATUS.PARTIAL]: 'Partially Paid',
  [INVOICE_STATUS.PAID]: 'Paid',
  [INVOICE_STATUS.CANCELLED]: 'Cancelled',
  [INVOICE_STATUS.VOIDED]: 'Voided',
};

export const INVOICE_STATUS_COLORS = {
  [INVOICE_STATUS.DRAFT]: 'slate',
  [INVOICE_STATUS.POSTED]: 'blue',
  [INVOICE_STATUS.PARTIAL]: 'amber',
  [INVOICE_STATUS.PAID]: 'green',
  [INVOICE_STATUS.CANCELLED]: 'red',
  [INVOICE_STATUS.VOIDED]: 'red',
};

export const PAYMENT_METHODS = {
  CASH: 'cash',
  BANK_TRANSFER: 'bank_transfer',
  CHEQUE: 'cheque',
  MOBILE_MONEY: 'mobile_money',
  CREDIT_NOTE: 'credit_note',
};

export const PAYMENT_METHOD_LABELS = {
  [PAYMENT_METHODS.CASH]: 'Cash',
  [PAYMENT_METHODS.BANK_TRANSFER]: 'Bank Transfer',
  [PAYMENT_METHODS.CHEQUE]: 'Cheque',
  [PAYMENT_METHODS.MOBILE_MONEY]: 'Mobile Money',
  [PAYMENT_METHODS.CREDIT_NOTE]: 'Credit Note',
};

export const generateInvoiceNumber = async (organizationId, prefix = 'SINV') => {
  try {
    const response = await api.get('/supplier-invoices/next-number');
    return response.data?.invoice_number || `${prefix}-${Date.now()}`;
  } catch (error) {
    return `${prefix}-${Date.now()}`;
  }
};

export const generatePaymentReference = async (organizationId) => {
  try {
    const response = await api.get('/supplier-payments/next-reference');
    return response.data?.payment_reference || `PAY-${Date.now()}`;
  } catch (error) {
    return `PAY-${Date.now()}`;
  }
};

export const createSupplierInvoice = async (invoiceData, items, userId, branchId) => {
  try {
    const response = await api.supplierInvoices.create({
      supplier_id: invoiceData.supplierId,
      grn_id: invoiceData.grnId || null,
      supplier_invoice_number: invoiceData.supplierInvoiceNumber?.trim() || null,
      invoice_date: invoiceData.invoiceDate,
      due_date: invoiceData.dueDate || null,
      notes: invoiceData.notes?.trim() || null,
      tax_amount: invoiceData.taxAmount || 0,
      discount_amount: invoiceData.discountAmount || 0,
      items: items.map(item => ({
        product_id: item.product_id,
        grn_item_id: item.grn_item_id || null,
        description: item.description?.trim() || null,
        quantity: item.quantity,
        unit_cost: item.unit_cost,
      })),
    });
    return { id: response.data.id, invoice_number: response.data.invoice_number };
  } catch (error) {
    console.error('Error creating supplier invoice:', error);
    throw error;
  }
};

export const createInvoiceFromGRN = async (grnId, invoiceData, userId, branchId) => {
  try {
    const response = await api.post(`/goods-receipts/${grnId}/create-invoice`, invoiceData);
    return { id: response.data.id, invoice_number: response.data.invoice_number };
  } catch (error) {
    console.error('Error creating invoice from GRN:', error);
    throw error;
  }
};

export const postSupplierInvoice = async (invoiceId, userId, branchId) => {
  try {
    const response = await api.put(`/supplier-invoices/${invoiceId}/post`);
    return response.data;
  } catch (error) {
    console.error('Error posting supplier invoice:', error);
    throw error;
  }
};

export const recordPayment = async (paymentData, userId, branchId) => {
  try {
    const response = await api.supplierPayments.create({
      invoice_id: paymentData.invoiceId,
      amount: paymentData.amount,
      payment_method: paymentData.paymentMethod,
      payment_date: paymentData.paymentDate,
      reference_number: paymentData.referenceNumber?.trim() || null,
      notes: paymentData.notes?.trim() || null,
    });
    return response.data;
  } catch (error) {
    console.error('Error recording payment:', error);
    throw error;
  }
};

export const getSupplierInvoices = async (organizationId, options = {}) => {
  try {
    const response = await api.supplierInvoices.list({
      branch_id: options.branchId,
      supplier_id: options.supplierId,
      status: options.status,
      start_date: options.startDate,
      end_date: options.endDate,
      search: options.searchTerm,
      overdue_only: options.overdueOnly,
    });
    return response.data || [];
  } catch (error) {
    console.error('Error getting supplier invoices:', error);
    throw error;
  }
};

export const getSupplierInvoice = async (invoiceId) => {
  try {
    const response = await api.supplierInvoices.get(invoiceId);
    return response.data;
  } catch (error) {
    console.error('Error getting supplier invoice:', error);
    throw error;
  }
};

export const updateSupplierInvoice = async (invoiceId, updates, items, userId, branchId) => {
  try {
    const response = await api.supplierInvoices.update(invoiceId, {
      ...updates,
      items: items ? items.map(item => ({
        product_id: item.product_id,
        grn_item_id: item.grn_item_id || null,
        description: item.description?.trim() || null,
        quantity: item.quantity,
        unit_cost: item.unit_cost,
      })) : undefined,
    });
    return response.data;
  } catch (error) {
    console.error('Error updating supplier invoice:', error);
    throw error;
  }
};

export const cancelSupplierInvoice = async (invoiceId, reason, userId, branchId) => {
  try {
    const response = await api.put(`/supplier-invoices/${invoiceId}/cancel`, { reason });
    return response.data;
  } catch (error) {
    console.error('Error cancelling supplier invoice:', error);
    throw error;
  }
};

export const voidSupplierInvoice = async (invoiceId, reason, userId, branchId) => {
  try {
    const response = await api.put(`/supplier-invoices/${invoiceId}/void`, { reason });
    return response.data;
  } catch (error) {
    console.error('Error voiding supplier invoice:', error);
    throw error;
  }
};

export const getSupplierAccount = async (organizationId, supplierId) => {
  try {
    const response = await api.get(`/suppliers/${supplierId}/account`);
    return response.data;
  } catch (error) {
    console.error('Error getting supplier account:', error);
    throw error;
  }
};

export const getAccountsPayable = async (organizationId, options = {}) => {
  try {
    const response = await api.get('/supplier-accounts', {
      with_balance: options.withBalance,
      overdue_only: options.overdueOnly,
    });
    return response.data || [];
  } catch (error) {
    console.error('Error getting accounts payable:', error);
    throw error;
  }
};

export const getSupplierPayments = async (organizationId, options = {}) => {
  try {
    const response = await api.supplierPayments.list({
      supplier_id: options.supplierId,
      invoice_id: options.invoiceId,
      start_date: options.startDate,
      end_date: options.endDate,
      payment_method: options.paymentMethod,
    });
    return response.data || [];
  } catch (error) {
    console.error('Error getting supplier payments:', error);
    throw error;
  }
};

export const getInvoicingStatistics = async (organizationId, branchId, period = 'month') => {
  try {
    const response = await api.get('/supplier-invoices/statistics', { period });
    return response.data || {
      totalInvoices: 0,
      draftInvoices: 0,
      postedInvoices: 0,
      partialInvoices: 0,
      paidInvoices: 0,
      totalInvoiced: 0,
      totalPaid: 0,
      totalOutstanding: 0,
      overdueCount: 0,
      overdueAmount: 0,
    };
  } catch (error) {
    console.error('Error getting invoicing statistics:', error);
    throw error;
  }
};

export default {
  INVOICE_STATUS,
  INVOICE_STATUS_LABELS,
  INVOICE_STATUS_COLORS,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  generateInvoiceNumber,
  generatePaymentReference,
  createSupplierInvoice,
  createInvoiceFromGRN,
  postSupplierInvoice,
  recordPayment,
  getSupplierInvoices,
  getSupplierInvoice,
  updateSupplierInvoice,
  cancelSupplierInvoice,
  voidSupplierInvoice,
  getSupplierAccount,
  getAccountsPayable,
  getSupplierPayments,
  getInvoicingStatistics,
};
