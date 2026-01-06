import db, { generateId, now } from './database/db';
import { logAuditEvent, ENTITY_TYPES, ACTION_TYPES } from './auditTrail';

/**
 * Supplier Invoicing Service
 * Handles supplier invoice management and accounts payable
 *
 * CRITICAL SAFETY RULES:
 * - Invoices NEVER affect inventory - ONLY financial records
 * - Only GRN can update stock (handled by goodsReceiving.js)
 * - Invoices represent financial claims, not physical goods
 * - Payment records track what we owe and have paid
 */

// Ensure database is ready before operations
const ensureDbReady = async () => {
  if (!db.isOpen()) {
    await db.open();
  }
};

// Invoice Status constants
export const INVOICE_STATUS = {
  DRAFT: 'draft',
  POSTED: 'posted',
  PARTIAL: 'partial',     // Partially paid
  PAID: 'paid',           // Fully paid
  CANCELLED: 'cancelled',
  VOIDED: 'voided',       // Voided after posting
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

// Payment methods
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

// Generate Invoice Number
export const generateInvoiceNumber = async (organizationId, prefix = 'SINV') => {
  try {
    const year = new Date().getFullYear();
    const month = String(new Date().getMonth() + 1).padStart(2, '0');

    // Count existing invoices for this month
    const existingInvoices = await db.supplier_invoices
      .where('organization_id')
      .equals(organizationId)
      .filter(inv => inv.invoice_number?.startsWith(`${prefix}-${year}${month}`))
      .count();

    const sequence = String(existingInvoices + 1).padStart(4, '0');
    return `${prefix}-${year}${month}-${sequence}`;
  } catch (error) {
    console.error('Error generating invoice number:', error);
    return `${prefix}-${Date.now()}`;
  }
};

// Generate Payment Reference
export const generatePaymentReference = async (organizationId) => {
  try {
    const year = new Date().getFullYear();
    const month = String(new Date().getMonth() + 1).padStart(2, '0');

    const existingPayments = await db.supplier_payments
      .where('organization_id')
      .equals(organizationId)
      .filter(p => p.payment_reference?.startsWith(`PAY-${year}${month}`))
      .count();

    const sequence = String(existingPayments + 1).padStart(4, '0');
    return `PAY-${year}${month}-${sequence}`;
  } catch (error) {
    console.error('Error generating payment reference:', error);
    return `PAY-${Date.now()}`;
  }
};

// Create a supplier invoice (draft)
export const createSupplierInvoice = async (invoiceData, items, userId, branchId) => {
  try {
    await ensureDbReady();
    const {
      organizationId,
      supplierId,
      grnId,
      supplierInvoiceNumber, // Supplier's own invoice number
      invoiceDate,
      dueDate,
      notes,
    } = invoiceData;

    // Validation
    if (!supplierId) throw new Error('Supplier is required');
    if (!items || items.length === 0) throw new Error('At least one item is required');
    if (!invoiceDate) throw new Error('Invoice date is required');

    // Generate our internal invoice number
    const invoiceNumber = await generateInvoiceNumber(organizationId);

    // Calculate totals
    const subtotal = items.reduce((sum, item) => {
      return sum + (item.quantity * item.unit_cost);
    }, 0);

    // Allow for tax and adjustments
    const taxAmount = invoiceData.taxAmount || 0;
    const discountAmount = invoiceData.discountAmount || 0;
    const totalAmount = subtotal + taxAmount - discountAmount;

    return await db.transaction('rw', db.supplier_invoices, db.supplier_invoice_items, db.audit_logs, async () => {
      const invoiceId = generateId();

      // Create invoice header
      await db.supplier_invoices.add({
        id: invoiceId,
        organization_id: organizationId,
        branch_id: branchId,
        invoice_number: invoiceNumber,
        supplier_invoice_number: supplierInvoiceNumber?.trim() || null,
        supplier_id: supplierId,
        grn_id: grnId || null,
        status: INVOICE_STATUS.DRAFT,
        invoice_date: invoiceDate,
        due_date: dueDate || null,
        subtotal: subtotal,
        tax_amount: taxAmount,
        discount_amount: discountAmount,
        total_amount: totalAmount,
        amount_paid: 0,
        balance_due: totalAmount,
        notes: notes?.trim() || null,
        created_by: userId,
        created_at: now(),
        updated_at: now(),
      });

      // Create invoice items
      for (const item of items) {
        await db.supplier_invoice_items.add({
          id: generateId(),
          invoice_id: invoiceId,
          product_id: item.product_id,
          grn_item_id: item.grn_item_id || null,
          description: item.description?.trim() || null,
          quantity: item.quantity,
          unit_cost: item.unit_cost,
          line_total: item.quantity * item.unit_cost,
          created_at: now(),
        });
      }

      // Log audit event
      await logAuditEvent({
        organizationId,
        branchId,
        userId,
        entityType: ENTITY_TYPES.SUPPLIER_INVOICE,
        entityId: invoiceId,
        action: ACTION_TYPES.CREATE,
        description: `Created Supplier Invoice (Draft): ${invoiceNumber}`,
        newValues: {
          invoice_number: invoiceNumber,
          supplier_id: supplierId,
          grn_id: grnId,
          total_amount: totalAmount,
          items_count: items.length,
        },
      });

      return { id: invoiceId, invoice_number: invoiceNumber };
    });
  } catch (error) {
    console.error('Error creating supplier invoice:', error);
    throw error;
  }
};

// Create invoice directly from GRN
export const createInvoiceFromGRN = async (grnId, invoiceData, userId, branchId) => {
  try {
    // Get GRN and its items
    const grn = await db.goods_receipts.get(grnId);
    if (!grn) throw new Error('Goods receipt not found');

    // Check if invoice already exists for this GRN
    const existingInvoice = await db.supplier_invoices
      .where('grn_id')
      .equals(grnId)
      .filter(inv => inv.status !== INVOICE_STATUS.CANCELLED && inv.status !== INVOICE_STATUS.VOIDED)
      .first();

    if (existingInvoice) {
      throw new Error(`Invoice ${existingInvoice.invoice_number} already exists for this GRN`);
    }

    // Get GRN items
    const grnItems = await db.goods_receipt_items
      .where('grn_id')
      .equals(grnId)
      .toArray();

    // Convert GRN items to invoice items
    const invoiceItems = await Promise.all(
      grnItems.map(async (item) => {
        const product = await db.products.get(item.product_id);
        return {
          product_id: item.product_id,
          grn_item_id: item.id,
          description: product?.name || 'Unknown Product',
          quantity: item.received_quantity,
          unit_cost: item.unit_cost,
        };
      })
    );

    // Create invoice with GRN data
    return await createSupplierInvoice(
      {
        organizationId: grn.organization_id,
        supplierId: grn.supplier_id,
        grnId: grnId,
        supplierInvoiceNumber: invoiceData.supplierInvoiceNumber || grn.invoice_number,
        invoiceDate: invoiceData.invoiceDate || grn.received_date,
        dueDate: invoiceData.dueDate,
        notes: invoiceData.notes,
        taxAmount: invoiceData.taxAmount || 0,
        discountAmount: invoiceData.discountAmount || 0,
      },
      invoiceItems,
      userId,
      branchId
    );
  } catch (error) {
    console.error('Error creating invoice from GRN:', error);
    throw error;
  }
};

// Post invoice (make it official and update supplier account)
export const postSupplierInvoice = async (invoiceId, userId, branchId) => {
  try {
    await ensureDbReady();
    const invoice = await db.supplier_invoices.get(invoiceId);
    if (!invoice) throw new Error('Invoice not found');
    if (invoice.status !== INVOICE_STATUS.DRAFT) {
      throw new Error('Only draft invoices can be posted');
    }

    return await db.transaction('rw', db.supplier_invoices, db.supplier_accounts, db.audit_logs, async () => {
      // Update invoice status
      await db.supplier_invoices.update(invoiceId, {
        status: INVOICE_STATUS.POSTED,
        posted_at: now(),
        posted_by: userId,
        updated_at: now(),
      });

      // Update or create supplier account
      let account = await db.supplier_accounts
        .where({
          organization_id: invoice.organization_id,
          supplier_id: invoice.supplier_id,
        })
        .first();

      if (account) {
        // Update existing account
        await db.supplier_accounts.update(account.id, {
          total_invoiced: (account.total_invoiced || 0) + invoice.total_amount,
          balance_due: (account.balance_due || 0) + invoice.total_amount,
          last_invoice_date: invoice.invoice_date,
          updated_at: now(),
        });
      } else {
        // Create new account
        await db.supplier_accounts.add({
          id: generateId(),
          organization_id: invoice.organization_id,
          supplier_id: invoice.supplier_id,
          total_invoiced: invoice.total_amount,
          total_paid: 0,
          balance_due: invoice.total_amount,
          last_invoice_date: invoice.invoice_date,
          last_payment_date: null,
          created_at: now(),
          updated_at: now(),
        });
      }

      // Log audit event
      await logAuditEvent({
        organizationId: invoice.organization_id,
        branchId,
        userId,
        entityType: ENTITY_TYPES.SUPPLIER_INVOICE,
        entityId: invoiceId,
        action: ACTION_TYPES.POST,
        description: `Posted Supplier Invoice: ${invoice.invoice_number}`,
        newValues: {
          total_amount: invoice.total_amount,
          status: INVOICE_STATUS.POSTED,
        },
      });

      return await getSupplierInvoice(invoiceId);
    });
  } catch (error) {
    console.error('Error posting supplier invoice:', error);
    throw error;
  }
};

// Record payment against invoice
export const recordPayment = async (paymentData, userId, branchId) => {
  try {
    const {
      organizationId,
      invoiceId,
      amount,
      paymentMethod,
      paymentDate,
      referenceNumber,
      notes,
    } = paymentData;

    if (!invoiceId) throw new Error('Invoice is required');
    if (!amount || amount <= 0) throw new Error('Payment amount must be greater than 0');
    if (!paymentMethod) throw new Error('Payment method is required');

    const invoice = await db.supplier_invoices.get(invoiceId);
    if (!invoice) throw new Error('Invoice not found');

    if (invoice.status === INVOICE_STATUS.DRAFT) {
      throw new Error('Cannot record payment for draft invoice. Post the invoice first.');
    }

    if (invoice.status === INVOICE_STATUS.PAID) {
      throw new Error('Invoice is already fully paid');
    }

    if (invoice.status === INVOICE_STATUS.CANCELLED || invoice.status === INVOICE_STATUS.VOIDED) {
      throw new Error('Cannot record payment for cancelled/voided invoice');
    }

    if (amount > invoice.balance_due) {
      throw new Error(`Payment amount (${amount}) exceeds balance due (${invoice.balance_due})`);
    }

    const paymentReference = await generatePaymentReference(organizationId);

    return await db.transaction('rw', db.supplier_payments, db.supplier_invoices, db.supplier_accounts, db.audit_logs, async () => {
      const paymentId = generateId();

      // Create payment record
      await db.supplier_payments.add({
        id: paymentId,
        organization_id: organizationId,
        branch_id: branchId,
        supplier_id: invoice.supplier_id,
        invoice_id: invoiceId,
        payment_reference: paymentReference,
        amount: amount,
        payment_method: paymentMethod,
        payment_date: paymentDate || now().split('T')[0],
        reference_number: referenceNumber?.trim() || null,
        notes: notes?.trim() || null,
        created_by: userId,
        created_at: now(),
      });

      // Update invoice
      const newAmountPaid = (invoice.amount_paid || 0) + amount;
      const newBalanceDue = invoice.total_amount - newAmountPaid;
      const newStatus = newBalanceDue <= 0 ? INVOICE_STATUS.PAID : INVOICE_STATUS.PARTIAL;

      await db.supplier_invoices.update(invoiceId, {
        amount_paid: newAmountPaid,
        balance_due: newBalanceDue,
        status: newStatus,
        updated_at: now(),
      });

      // Update supplier account
      const account = await db.supplier_accounts
        .where({
          organization_id: organizationId,
          supplier_id: invoice.supplier_id,
        })
        .first();

      if (account) {
        await db.supplier_accounts.update(account.id, {
          total_paid: (account.total_paid || 0) + amount,
          balance_due: (account.balance_due || 0) - amount,
          last_payment_date: paymentDate || now().split('T')[0],
          updated_at: now(),
        });
      }

      // Log audit event
      await logAuditEvent({
        organizationId,
        branchId,
        userId,
        entityType: ENTITY_TYPES.SUPPLIER_PAYMENT,
        entityId: paymentId,
        action: ACTION_TYPES.PAY,
        description: `Recorded payment ${paymentReference} for Invoice ${invoice.invoice_number}`,
        newValues: {
          payment_reference: paymentReference,
          amount,
          payment_method: paymentMethod,
          invoice_number: invoice.invoice_number,
          remaining_balance: newBalanceDue,
        },
      });

      return {
        id: paymentId,
        payment_reference: paymentReference,
        invoice_new_status: newStatus,
        remaining_balance: newBalanceDue,
      };
    });
  } catch (error) {
    console.error('Error recording payment:', error);
    throw error;
  }
};

// Get all supplier invoices
export const getSupplierInvoices = async (organizationId, options = {}) => {
  try {
    await ensureDbReady();
    if (!organizationId) {
      console.warn('getSupplierInvoices: organizationId is required');
      return [];
    }

    const { branchId, supplierId, status, startDate, endDate, searchTerm, overdueOnly } = options;

    let invoices = await db.supplier_invoices
      .where('organization_id')
      .equals(organizationId)
      .toArray();

    // Apply filters
    if (branchId) {
      invoices = invoices.filter(inv => inv.branch_id === branchId);
    }
    if (supplierId) {
      invoices = invoices.filter(inv => inv.supplier_id === supplierId);
    }
    if (status) {
      invoices = invoices.filter(inv => inv.status === status);
    }
    if (startDate) {
      invoices = invoices.filter(inv => new Date(inv.invoice_date) >= new Date(startDate));
    }
    if (endDate) {
      invoices = invoices.filter(inv => new Date(inv.invoice_date) <= new Date(endDate));
    }
    if (overdueOnly) {
      const today = new Date().toISOString().split('T')[0];
      invoices = invoices.filter(inv =>
        inv.due_date &&
        inv.due_date < today &&
        inv.balance_due > 0 &&
        ![INVOICE_STATUS.PAID, INVOICE_STATUS.CANCELLED, INVOICE_STATUS.VOIDED].includes(inv.status)
      );
    }
    if (searchTerm) {
      const search = searchTerm.toLowerCase();
      invoices = invoices.filter(inv =>
        inv.invoice_number?.toLowerCase().includes(search) ||
        inv.supplier_invoice_number?.toLowerCase().includes(search) ||
        inv.notes?.toLowerCase().includes(search)
      );
    }

    // Sort by invoice date, newest first
    invoices.sort((a, b) => new Date(b.invoice_date) - new Date(a.invoice_date));

    // Enrich with supplier details
    const enrichedInvoices = await Promise.all(
      invoices.map(async (invoice) => {
        const supplier = await db.suppliers.get(invoice.supplier_id);
        const items = await db.supplier_invoice_items
          .where('invoice_id')
          .equals(invoice.id)
          .toArray();

        let grnNumber = null;
        if (invoice.grn_id) {
          const grn = await db.goods_receipts.get(invoice.grn_id);
          grnNumber = grn?.grn_number;
        }

        // Check if overdue
        const isOverdue = invoice.due_date &&
          invoice.due_date < new Date().toISOString().split('T')[0] &&
          invoice.balance_due > 0;

        return {
          ...invoice,
          supplier_name: supplier?.name || 'Unknown Supplier',
          grn_number: grnNumber,
          items_count: items.length,
          is_overdue: isOverdue,
        };
      })
    );

    return enrichedInvoices;
  } catch (error) {
    console.error('Error getting supplier invoices:', error);
    throw error;
  }
};

// Get single supplier invoice with full details
export const getSupplierInvoice = async (invoiceId) => {
  try {
    await ensureDbReady();
    const invoice = await db.supplier_invoices.get(invoiceId);
    if (!invoice) throw new Error('Invoice not found');

    // Get supplier
    const supplier = await db.suppliers.get(invoice.supplier_id);

    // Get GRN if linked
    let grn = null;
    if (invoice.grn_id) {
      grn = await db.goods_receipts.get(invoice.grn_id);
    }

    // Get items with product details
    const items = await db.supplier_invoice_items
      .where('invoice_id')
      .equals(invoiceId)
      .toArray();

    const enrichedItems = await Promise.all(
      items.map(async (item) => {
        const product = await db.products.get(item.product_id);
        return {
          ...item,
          product_name: product?.name || 'Unknown Product',
          product_generic: product?.generic_name || '',
        };
      })
    );

    // Get payments
    const payments = await db.supplier_payments
      .where('invoice_id')
      .equals(invoiceId)
      .toArray();

    const enrichedPayments = await Promise.all(
      payments.map(async (payment) => {
        const user = await db.users.get(payment.created_by);
        return {
          ...payment,
          created_by_name: user?.full_name || user?.username || 'Unknown',
        };
      })
    );

    // Get created by user
    const createdBy = await db.users.get(invoice.created_by);
    const postedBy = invoice.posted_by ? await db.users.get(invoice.posted_by) : null;

    // Check if overdue
    const isOverdue = invoice.due_date &&
      invoice.due_date < new Date().toISOString().split('T')[0] &&
      invoice.balance_due > 0;

    return {
      ...invoice,
      supplier_name: supplier?.name || 'Unknown Supplier',
      supplier_contact: supplier?.contact_person || '',
      supplier_phone: supplier?.phone || '',
      grn_number: grn?.grn_number || null,
      items: enrichedItems,
      payments: enrichedPayments.sort((a, b) => new Date(b.payment_date) - new Date(a.payment_date)),
      created_by_name: createdBy?.full_name || createdBy?.username || 'Unknown',
      posted_by_name: postedBy?.full_name || postedBy?.username || null,
      is_overdue: isOverdue,
    };
  } catch (error) {
    console.error('Error getting supplier invoice:', error);
    throw error;
  }
};

// Update draft invoice
export const updateSupplierInvoice = async (invoiceId, updates, items, userId, branchId) => {
  try {
    const existing = await db.supplier_invoices.get(invoiceId);
    if (!existing) throw new Error('Invoice not found');
    if (existing.status !== INVOICE_STATUS.DRAFT) {
      throw new Error('Only draft invoices can be edited');
    }

    return await db.transaction('rw', db.supplier_invoices, db.supplier_invoice_items, db.audit_logs, async () => {
      let subtotal = existing.subtotal;

      if (items) {
        subtotal = items.reduce((sum, item) => sum + (item.quantity * item.unit_cost), 0);

        // Delete existing items
        await db.supplier_invoice_items.where('invoice_id').equals(invoiceId).delete();

        // Add new items
        for (const item of items) {
          await db.supplier_invoice_items.add({
            id: generateId(),
            invoice_id: invoiceId,
            product_id: item.product_id,
            grn_item_id: item.grn_item_id || null,
            description: item.description?.trim() || null,
            quantity: item.quantity,
            unit_cost: item.unit_cost,
            line_total: item.quantity * item.unit_cost,
            created_at: now(),
          });
        }
      }

      const taxAmount = updates.taxAmount ?? existing.tax_amount ?? 0;
      const discountAmount = updates.discountAmount ?? existing.discount_amount ?? 0;
      const totalAmount = subtotal + taxAmount - discountAmount;

      const invoiceUpdates = {
        updated_at: now(),
        subtotal: subtotal,
        tax_amount: taxAmount,
        discount_amount: discountAmount,
        total_amount: totalAmount,
        balance_due: totalAmount, // Reset balance for draft
      };

      if (updates.supplierId !== undefined) invoiceUpdates.supplier_id = updates.supplierId;
      if (updates.supplierInvoiceNumber !== undefined) invoiceUpdates.supplier_invoice_number = updates.supplierInvoiceNumber?.trim() || null;
      if (updates.invoiceDate !== undefined) invoiceUpdates.invoice_date = updates.invoiceDate;
      if (updates.dueDate !== undefined) invoiceUpdates.due_date = updates.dueDate;
      if (updates.notes !== undefined) invoiceUpdates.notes = updates.notes?.trim() || null;

      await db.supplier_invoices.update(invoiceId, invoiceUpdates);

      // Log audit event
      await logAuditEvent({
        organizationId: existing.organization_id,
        branchId,
        userId,
        entityType: ENTITY_TYPES.SUPPLIER_INVOICE,
        entityId: invoiceId,
        action: ACTION_TYPES.UPDATE,
        description: `Updated Supplier Invoice: ${existing.invoice_number}`,
        newValues: { total_amount: totalAmount },
      });

      return await getSupplierInvoice(invoiceId);
    });
  } catch (error) {
    console.error('Error updating supplier invoice:', error);
    throw error;
  }
};

// Cancel draft invoice
export const cancelSupplierInvoice = async (invoiceId, reason, userId, branchId) => {
  try {
    const existing = await db.supplier_invoices.get(invoiceId);
    if (!existing) throw new Error('Invoice not found');
    if (existing.status !== INVOICE_STATUS.DRAFT) {
      throw new Error('Only draft invoices can be cancelled. Use void for posted invoices.');
    }

    await db.supplier_invoices.update(invoiceId, {
      status: INVOICE_STATUS.CANCELLED,
      cancellation_reason: reason?.trim() || null,
      cancelled_at: now(),
      cancelled_by: userId,
      updated_at: now(),
    });

    // Log audit event
    await logAuditEvent({
      organizationId: existing.organization_id,
      branchId,
      userId,
      entityType: ENTITY_TYPES.SUPPLIER_INVOICE,
      entityId: invoiceId,
      action: ACTION_TYPES.DELETE,
      description: `Cancelled Supplier Invoice: ${existing.invoice_number}`,
      newValues: { status: INVOICE_STATUS.CANCELLED, reason },
    });

    return await getSupplierInvoice(invoiceId);
  } catch (error) {
    console.error('Error cancelling supplier invoice:', error);
    throw error;
  }
};

// Void posted invoice (reverse from accounts)
export const voidSupplierInvoice = async (invoiceId, reason, userId, branchId) => {
  try {
    const existing = await db.supplier_invoices.get(invoiceId);
    if (!existing) throw new Error('Invoice not found');
    if (existing.status !== INVOICE_STATUS.POSTED) {
      throw new Error('Only posted invoices can be voided');
    }
    if (existing.amount_paid > 0) {
      throw new Error('Cannot void invoice with payments. Reverse payments first.');
    }

    return await db.transaction('rw', db.supplier_invoices, db.supplier_accounts, db.audit_logs, async () => {
      // Update invoice
      await db.supplier_invoices.update(invoiceId, {
        status: INVOICE_STATUS.VOIDED,
        void_reason: reason?.trim() || null,
        voided_at: now(),
        voided_by: userId,
        updated_at: now(),
      });

      // Reverse from supplier account
      const account = await db.supplier_accounts
        .where({
          organization_id: existing.organization_id,
          supplier_id: existing.supplier_id,
        })
        .first();

      if (account) {
        await db.supplier_accounts.update(account.id, {
          total_invoiced: Math.max(0, (account.total_invoiced || 0) - existing.total_amount),
          balance_due: Math.max(0, (account.balance_due || 0) - existing.total_amount),
          updated_at: now(),
        });
      }

      // Log audit event
      await logAuditEvent({
        organizationId: existing.organization_id,
        branchId,
        userId,
        entityType: ENTITY_TYPES.SUPPLIER_INVOICE,
        entityId: invoiceId,
        action: ACTION_TYPES.VOID,
        description: `Voided Supplier Invoice: ${existing.invoice_number}`,
        newValues: { status: INVOICE_STATUS.VOIDED, reason, amount_reversed: existing.total_amount },
      });

      return await getSupplierInvoice(invoiceId);
    });
  } catch (error) {
    console.error('Error voiding supplier invoice:', error);
    throw error;
  }
};

// Get supplier account summary
export const getSupplierAccount = async (organizationId, supplierId) => {
  try {
    const account = await db.supplier_accounts
      .where({
        organization_id: organizationId,
        supplier_id: supplierId,
      })
      .first();

    const supplier = await db.suppliers.get(supplierId);

    // Get recent invoices
    const invoices = await db.supplier_invoices
      .where('organization_id')
      .equals(organizationId)
      .filter(inv =>
        inv.supplier_id === supplierId &&
        ![INVOICE_STATUS.CANCELLED, INVOICE_STATUS.VOIDED].includes(inv.status)
      )
      .toArray();

    // Get recent payments
    const payments = await db.supplier_payments
      .where('organization_id')
      .equals(organizationId)
      .filter(p => p.supplier_id === supplierId)
      .toArray();

    // Calculate overdue amount
    const today = new Date().toISOString().split('T')[0];
    const overdueInvoices = invoices.filter(inv =>
      inv.due_date &&
      inv.due_date < today &&
      inv.balance_due > 0
    );
    const overdueAmount = overdueInvoices.reduce((sum, inv) => sum + inv.balance_due, 0);

    return {
      supplier_id: supplierId,
      supplier_name: supplier?.name || 'Unknown Supplier',
      total_invoiced: account?.total_invoiced || 0,
      total_paid: account?.total_paid || 0,
      balance_due: account?.balance_due || 0,
      overdue_amount: overdueAmount,
      overdue_invoices_count: overdueInvoices.length,
      total_invoices: invoices.length,
      total_payments: payments.length,
      last_invoice_date: account?.last_invoice_date || null,
      last_payment_date: account?.last_payment_date || null,
    };
  } catch (error) {
    console.error('Error getting supplier account:', error);
    throw error;
  }
};

// Get all supplier accounts (accounts payable summary)
export const getAccountsPayable = async (organizationId, options = {}) => {
  try {
    const { withBalance, overdueOnly } = options;

    let accounts = await db.supplier_accounts
      .where('organization_id')
      .equals(organizationId)
      .toArray();

    if (withBalance) {
      accounts = accounts.filter(acc => acc.balance_due > 0);
    }

    // Enrich with supplier info and overdue amounts
    const enrichedAccounts = await Promise.all(
      accounts.map(async (account) => {
        const supplier = await db.suppliers.get(account.supplier_id);

        // Calculate overdue
        const today = new Date().toISOString().split('T')[0];
        const overdueInvoices = await db.supplier_invoices
          .where('organization_id')
          .equals(organizationId)
          .filter(inv =>
            inv.supplier_id === account.supplier_id &&
            inv.due_date &&
            inv.due_date < today &&
            inv.balance_due > 0 &&
            ![INVOICE_STATUS.CANCELLED, INVOICE_STATUS.VOIDED, INVOICE_STATUS.PAID].includes(inv.status)
          )
          .toArray();

        const overdueAmount = overdueInvoices.reduce((sum, inv) => sum + inv.balance_due, 0);

        return {
          ...account,
          supplier_name: supplier?.name || 'Unknown Supplier',
          supplier_phone: supplier?.phone || '',
          overdue_amount: overdueAmount,
          overdue_count: overdueInvoices.length,
        };
      })
    );

    if (overdueOnly) {
      return enrichedAccounts.filter(acc => acc.overdue_amount > 0);
    }

    // Sort by balance due, highest first
    return enrichedAccounts.sort((a, b) => (b.balance_due || 0) - (a.balance_due || 0));
  } catch (error) {
    console.error('Error getting accounts payable:', error);
    throw error;
  }
};

// Get payment history for a supplier
export const getSupplierPayments = async (organizationId, options = {}) => {
  try {
    const { supplierId, invoiceId, startDate, endDate, paymentMethod } = options;

    let payments = await db.supplier_payments
      .where('organization_id')
      .equals(organizationId)
      .toArray();

    if (supplierId) {
      payments = payments.filter(p => p.supplier_id === supplierId);
    }
    if (invoiceId) {
      payments = payments.filter(p => p.invoice_id === invoiceId);
    }
    if (startDate) {
      payments = payments.filter(p => new Date(p.payment_date) >= new Date(startDate));
    }
    if (endDate) {
      payments = payments.filter(p => new Date(p.payment_date) <= new Date(endDate));
    }
    if (paymentMethod) {
      payments = payments.filter(p => p.payment_method === paymentMethod);
    }

    // Sort by payment date, newest first
    payments.sort((a, b) => new Date(b.payment_date) - new Date(a.payment_date));

    // Enrich with details
    const enrichedPayments = await Promise.all(
      payments.map(async (payment) => {
        const supplier = await db.suppliers.get(payment.supplier_id);
        const invoice = await db.supplier_invoices.get(payment.invoice_id);
        const user = await db.users.get(payment.created_by);

        return {
          ...payment,
          supplier_name: supplier?.name || 'Unknown',
          invoice_number: invoice?.invoice_number || 'Unknown',
          created_by_name: user?.full_name || user?.username || 'Unknown',
        };
      })
    );

    return enrichedPayments;
  } catch (error) {
    console.error('Error getting supplier payments:', error);
    throw error;
  }
};

// Get invoicing statistics
export const getInvoicingStatistics = async (organizationId, branchId, period = 'month') => {
  try {
    let invoices = await db.supplier_invoices
      .where('organization_id')
      .equals(organizationId)
      .toArray();

    if (branchId) {
      invoices = invoices.filter(inv => inv.branch_id === branchId);
    }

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
      invoices = invoices.filter(inv => new Date(inv.invoice_date) >= startDate);
    }

    // Calculate statistics
    const totalInvoices = invoices.length;
    const draftInvoices = invoices.filter(inv => inv.status === INVOICE_STATUS.DRAFT).length;
    const postedInvoices = invoices.filter(inv => inv.status === INVOICE_STATUS.POSTED).length;
    const partialInvoices = invoices.filter(inv => inv.status === INVOICE_STATUS.PARTIAL).length;
    const paidInvoices = invoices.filter(inv => inv.status === INVOICE_STATUS.PAID).length;

    const activeInvoices = invoices.filter(inv =>
      ![INVOICE_STATUS.CANCELLED, INVOICE_STATUS.VOIDED, INVOICE_STATUS.DRAFT].includes(inv.status)
    );

    const totalInvoiced = activeInvoices.reduce((sum, inv) => sum + (inv.total_amount || 0), 0);
    const totalPaid = activeInvoices.reduce((sum, inv) => sum + (inv.amount_paid || 0), 0);
    const totalOutstanding = activeInvoices.reduce((sum, inv) => sum + (inv.balance_due || 0), 0);

    // Overdue calculations
    const today = new Date().toISOString().split('T')[0];
    const overdueInvoices = activeInvoices.filter(inv =>
      inv.due_date && inv.due_date < today && inv.balance_due > 0
    );
    const overdueAmount = overdueInvoices.reduce((sum, inv) => sum + inv.balance_due, 0);

    return {
      totalInvoices,
      draftInvoices,
      postedInvoices,
      partialInvoices,
      paidInvoices,
      totalInvoiced,
      totalPaid,
      totalOutstanding,
      overdueCount: overdueInvoices.length,
      overdueAmount,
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
