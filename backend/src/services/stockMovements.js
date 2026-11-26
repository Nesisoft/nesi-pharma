/**
 * Stock movements as the Stock History page shows them (1.5.0).
 *
 * Every change to a batch's quantity writes one stock_movements row in the
 * same transaction: sales, customer refunds, goods receipts, Add Stock,
 * adjustments, disposals, returns to a supplier, the CSV import's opening
 * stock and approved stock takes. A row says what happened by movement_type
 * + reference_type; MOVEMENT_KINDS names each pair. quantity is always
 * positive (adjustments too), so the signed change is new - previous.
 */

export const MOVEMENT_KINDS = Object.freeze({
  sale: { movementType: 'out', referenceType: 'sale', label: 'Sale' },
  customer_refund: { movementType: 'return', referenceType: 'return', label: 'Customer refund' },
  goods_receipt: { movementType: 'in', referenceType: 'goods_receipt', label: 'Goods received' },
  stock_added: { movementType: 'in', referenceType: 'purchase', label: 'Stock added' },
  opening_stock: { movementType: 'in', referenceType: 'opening_stock', label: 'Opening stock (import)' },
  adjustment: { movementType: 'adjustment', referenceType: 'adjustment', label: 'Adjustment' },
  stock_take: { movementType: 'adjustment', referenceType: 'stock_take', label: 'Stock take' },
  disposal: { movementType: 'out', referenceType: 'disposal', label: 'Disposed' },
  supplier_return: { movementType: 'out', referenceType: 'return', label: 'Returned to supplier' },
});

const KIND_BY_PAIR = new Map(
  Object.entries(MOVEMENT_KINDS).map(([kind, spec]) => [`${spec.movementType}|${spec.referenceType}`, kind])
);

/** The kind of a movement row, 'other' for a pair not listed */
export function movementKind(row) {
  return KIND_BY_PAIR.get(`${row.movement_type}|${row.reference_type}`) || 'other';
}

const asNumber = (value) => (value === null || value === undefined || value === '' ? null : Number(value));

/** A quantity to 2 decimals (stock quantities are decimal(12,2)) */
export const roundQuantity = (value) => Math.round(Number(value) * 100) / 100;

/**
 * The signed change of a movement: new - previous when both are recorded,
 * else its quantity with the sign its type implies (an adjustment without
 * them can't be told, so it counts as up).
 */
export function movementChange(row) {
  const previous = asNumber(row.previous_quantity);
  const next = asNumber(row.new_quantity);
  if (Number.isFinite(previous) && Number.isFinite(next)) return roundQuantity(next - previous);
  const quantity = Math.abs(asNumber(row.quantity) || 0);
  return row.movement_type === 'out' ? -quantity : quantity;
}

/** A movement as the API sends it */
export function movementToApi(row) {
  const kind = movementKind(row);
  return {
    id: row.id,
    created_at: row.created_at,
    kind,
    kind_label: kind === 'other' ? String(row.movement_type || 'Other') : MOVEMENT_KINDS[kind].label,
    product_id: row.product_id,
    product_name: row.product_name ?? null,
    batch_number: row.batch_number,
    change: movementChange(row),
    previous_quantity: asNumber(row.previous_quantity),
    new_quantity: asNumber(row.new_quantity),
    reference_type: row.reference_type ?? null,
    reference_id: row.reference_id ?? null,
    reference_number: row.reference_number ?? null,
    reason: row.reason ?? null,
    user_name: row.user_full_name || row.user_username || null,
  };
}
