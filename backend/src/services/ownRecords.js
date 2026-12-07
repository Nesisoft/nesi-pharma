/**
 * The records a request names beside the one it saves (a purchase order's
 * supplier and products, a prescription's customer, a product's category)
 * must be the pharmacy's own. A request sends only ids, and one database can
 * hold several pharmacies (the cloud edition, roadmap section 8), so every
 * route that saves an id it was sent checks it here first. Another
 * pharmacy's record is answered as one that doesn't exist: 400
 * VALIDATION_ERROR "<What> not found".
 */
import { ApiError } from '../utils/helpers.js';

const KINDS = {
  supplier: { table: 'suppliers', label: 'Supplier' },
  product: { table: 'products', label: 'Product' },
  customer: { table: 'customers', label: 'Customer' },
  category: { table: 'product_categories', label: 'Category' },
  purchaseOrder: { table: 'purchase_orders', label: 'Purchase order' },
  goodsReceipt: { table: 'goods_receipts', label: 'Goods receipt' },
};

const given = (value) => value !== null && value !== undefined && value !== '';

/** The different ids given (null, undefined and '' left out), as text */
const idsOf = (ids) => [...new Set((Array.isArray(ids) ? ids : [ids]).filter(given).map(String))];

/**
 * Throws 400 unless every id given is one of the organization's records of
 * that kind (kind: a key of KINDS). No id given: nothing to check.
 */
export async function assertOwnRecords(conn, kind, ids, organizationId) {
  const spec = KINDS[kind];
  if (!spec) throw new Error(`Unknown kind of record: ${kind}`);
  const wanted = idsOf(ids);
  if (wanted.length === 0) return;
  const found = await conn(spec.table).whereIn('id', wanted).where('organization_id', organizationId).pluck('id');
  if (new Set(found.map(String)).size !== wanted.length) {
    throw new ApiError(400, 'VALIDATION_ERROR', `${spec.label} not found`);
  }
}

/**
 * Throws 400 unless every line id given is a line of that document (an order
 * line of the purchase order, a receipt line of the goods receipt): a line is
 * reached only through its document, which the caller has checked is the
 * pharmacy's. Lines given without their document: 400 too.
 */
export async function assertLinesOf(conn, { table, documentColumn, documentId, ids, label }) {
  const wanted = idsOf(ids);
  if (wanted.length === 0) return;
  if (!given(documentId)) throw new ApiError(400, 'VALIDATION_ERROR', `${label} not found`);
  const found = await conn(table).whereIn('id', wanted).where(documentColumn, documentId).pluck('id');
  if (new Set(found.map(String)).size !== wanted.length) {
    throw new ApiError(400, 'VALIDATION_ERROR', `${label} not found`);
  }
}
