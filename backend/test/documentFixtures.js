/**
 * Rows for the eight numbered document tables, written straight into a
 * database (as older versions of the app, an import or a hand edit could
 * have left them), for the document number tests
 */
import crypto from 'crypto';
import Database from 'better-sqlite3';

// type -> table, number column and scope column (as in src/utils/helpers.js)
export const DOCUMENTS = {
  sale: { table: 'sales', column: 'sale_number', prefix: 'SL', scope: 'branch_id' },
  return: { table: 'returns', column: 'return_number', prefix: 'RET', scope: 'branch_id' },
  cash_session: { table: 'cash_sessions', column: 'session_number', prefix: 'CS', scope: 'branch_id' },
  prescription: { table: 'prescriptions', column: 'prescription_number', prefix: 'RX', scope: 'organization_id' },
  purchase_order: { table: 'purchase_orders', column: 'po_number', prefix: 'PO', scope: 'organization_id' },
  goods_receipt: { table: 'goods_receipts', column: 'grn_number', prefix: 'GRN', scope: 'organization_id' },
  supplier_invoice: { table: 'supplier_invoices', column: 'invoice_number', prefix: 'SI', scope: 'organization_id' },
  supplier_payment: { table: 'supplier_payments', column: 'payment_reference', prefix: 'PAY', scope: 'organization_id' },
};

export const YEAR = new Date().getFullYear();

// Well before any test database was migrated
export const OLD_DATE = '2020-06-01T09:00:00.000Z';

/**
 * A row for a document table with every required column filled.
 * owner: { organizationId, branchId, userId }
 */
export function documentRow(type, owner, number, { createdAt = OLD_DATE, id = crypto.randomUUID(), ...fields } = {}) {
  const { table, column } = DOCUMENTS[type];
  const common = { id, [column]: number, created_at: createdAt };
  const day = createdAt.slice(0, 10);
  const rows = {
    sales: {
      branch_id: owner.branchId,
      sale_date: createdAt,
      subtotal: 1,
      total_amount: 1,
      payment_method: 'Cash',
      created_by: owner.userId,
      updated_at: createdAt,
    },
    returns: {
      branch_id: owner.branchId,
      sale_id: crypto.randomUUID(),
      return_date: createdAt,
      total_refund_amount: 1,
      refund_reason: 'Test',
      refund_method: 'cash',
      processed_by: owner.userId,
    },
    cash_sessions: {
      branch_id: owner.branchId,
      user_id: owner.userId,
      opening_balance: 0,
      status: 'closed',
      opened_at: createdAt,
      updated_at: createdAt,
    },
    prescriptions: {
      organization_id: owner.organizationId,
      branch_id: owner.branchId,
    },
    purchase_orders: {
      organization_id: owner.organizationId,
      branch_id: owner.branchId,
      supplier_id: crypto.randomUUID(),
      total_estimated_cost: 1,
      created_by: owner.userId,
      updated_at: createdAt,
    },
    goods_receipts: {
      organization_id: owner.organizationId,
      branch_id: owner.branchId,
      supplier_id: crypto.randomUUID(),
      received_date: day,
      total_received_cost: 1,
      received_by: owner.userId,
      updated_at: createdAt,
    },
    supplier_invoices: {
      organization_id: owner.organizationId,
      branch_id: owner.branchId,
      supplier_id: crypto.randomUUID(),
      invoice_date: day,
      subtotal: 1,
      total_amount: 1,
      balance_due: 1,
      created_by: owner.userId,
      updated_at: createdAt,
    },
    supplier_payments: {
      organization_id: owner.organizationId,
      branch_id: owner.branchId,
      supplier_id: crypto.randomUUID(),
      invoice_id: crypto.randomUUID(),
      amount: 1,
      payment_method: 'cash',
      payment_date: day,
      created_by: owner.userId,
    },
  };
  return { ...rows[table], ...common, ...fields };
}

/**
 * Insert rows into a database file in one transaction (fast enough for
 * tens of thousands of rows)
 */
export function insertIntoFile(file, table, rows) {
  if (rows.length === 0) return;
  const connection = new Database(file);
  try {
    const columns = Object.keys(rows[0]);
    const statement = connection.prepare(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((name) => `@${name}`).join(', ')})`
    );
    connection.transaction((all) => {
      for (const row of all) statement.run(row);
    })(rows);
  } finally {
    connection.close();
  }
}

/**
 * The owner (organization, main branch, admin) of a database file built by
 * buildPharmacyDatabase()
 */
export function ownerOf(file) {
  const connection = new Database(file, { readonly: true });
  try {
    const user = connection.prepare("SELECT id, organization_id, branch_id FROM users WHERE role = 'admin'").get();
    return { organizationId: user.organization_id, branchId: user.branch_id, userId: user.id };
  } finally {
    connection.close();
  }
}

export function pad(number) {
  return String(number).padStart(4, '0');
}
