/**
 * Pack sizes (1.5.0): the backend's rules, shared like money.js
 * (backend/src/constants/packSizes.js), and how the app shows them. Stock is
 * counted in a product's smallest unit (its unit of measure); a pack holds
 * `size` of them and has its own price, or costs size x the batch's price.
 */
import { packPrice, packBreakdown, unitNameOf } from '../../backend/src/constants/packSizes.js';
import { toPesewas, fromPesewas } from './money';

export {
  MAX_PACKS,
  MAX_PACK_SIZE,
  unitNameOf,
  packProblem,
  packsProblem,
  packPrice,
  packBreakdown,
} from '../../backend/src/constants/packSizes.js';

/** "Pack (100)" */
export const packLabel = (pack) => `${pack.name} (${pack.size})`;

/** The unit a line is counted in: its pack, or the product's smallest unit */
export const lineUnitLabel = (product, pack) => (pack ? packLabel(pack) : unitNameOf(product));

/**
 * The price of one pack in cedis from a batch's price of one unit in cedis
 * (worked out in pesewas, as the server does); no pack: the batch's price.
 */
export function packPriceCedis(batchPrice, pack) {
  if (!pack) return fromPesewas(toPesewas(batchPrice || 0));
  const own = pack.selling_price === null || pack.selling_price === undefined || pack.selling_price === ''
    ? null
    : toPesewas(pack.selling_price);
  return fromPesewas(packPrice(toPesewas(batchPrice || 0), { size: pack.size, selling_price: own }));
}

/**
 * A quantity of the smallest unit in packs ("2 Pack + 5 Strip + 3 Tablet"),
 * or null when the product has no packs
 */
export function stockInPacks(quantity, product) {
  const packs = product?.packs || [];
  if (!packs.length) return null;
  const { packs: whole, rest } = packBreakdown(quantity, packs);
  const parts = whole.map(({ pack, count }) => `${count} ${pack.name}`);
  if (rest > 0 || parts.length === 0) parts.push(`${rest} ${unitNameOf(product)}`);
  return parts.join(' + ');
}

/** What a form row keeps of a chosen product to offer its packs (PackUnitPicker) */
export const packFieldsOf = (product) => ({
  unit_of_measure: product?.unit_of_measure || '',
  packs: product?.packs || [],
});

let nextPackRowKey = 0;
/** A new row of the pack sizes editor ({ key, id, name, size, selling_price, barcode }, text fields) */
export const packRow = (pack = {}) => ({
  key: `pack-${(nextPackRowKey += 1)}`,
  id: pack.id || null,
  name: pack.name || '',
  size: pack.size ? String(pack.size) : '',
  selling_price: pack.selling_price === null || pack.selling_price === undefined ? '' : String(pack.selling_price),
  barcode: pack.barcode || '',
});

/** The editor's rows as the products API takes them (`packs`) */
export const packsForApi = (rows) =>
  rows.map((row) => ({
    ...(row.id ? { id: row.id } : {}),
    name: row.name.trim(),
    size: Number(row.size),
    selling_price: row.selling_price === '' ? null : row.selling_price,
    barcode: row.barcode.trim() || null,
  }));

/** The options of a unit picker: the smallest unit ('') and each pack (its id) */
export const unitOptions = (product) => [
  { value: '', label: unitNameOf(product) },
  ...(product?.packs || []).map((pack) => ({ value: pack.id, label: packLabel(pack) })),
];
