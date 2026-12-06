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

const pesewasOrNull = (cedis) => (cedis === null || cedis === undefined || cedis === '' ? null : toPesewas(cedis));

/**
 * The price of one pack in cedis from a batch's price of one unit in cedis
 * (worked out in pesewas, as the server does): this branch's price of the
 * pack, else the pharmacy's, else size x the batch's price; no pack: the
 * batch's price.
 */
export function packPriceCedis(batchPrice, pack) {
  if (!pack) return fromPesewas(toPesewas(batchPrice || 0));
  return fromPesewas(
    packPrice(toPesewas(batchPrice || 0), {
      size: pack.size,
      selling_price: pesewasOrNull(pack.selling_price),
      branch_price: pesewasOrNull(pack.branch_price),
    })
  );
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

/** A change of stock in packs ("-1 Strip + 2 Tablet"), or null when the product has no packs */
export function changeInPacks(change, product) {
  const amount = Number(change);
  if (!Number.isFinite(amount) || amount === 0) return null;
  const text = stockInPacks(Math.abs(amount), product);
  return text === null ? null : `${amount < 0 ? '-' : '+'}${text}`;
}

/** A product's packs, biggest first: the boxes of a count in packs */
export const packsBiggestFirst = (product) => [...(product?.packs || [])].sort((a, b) => b.size - a.size);

/**
 * The boxes of a count in packs plus loose units for a quantity of the
 * smallest unit (null: not counted, all empty): { [packId]: text, rest: text },
 * biggest packs first as packBreakdown splits it.
 */
export function packCountTexts(quantity, product) {
  const texts = { rest: '' };
  for (const pack of packsBiggestFirst(product)) texts[pack.id] = '';
  if (quantity === null || quantity === undefined || quantity === '') return texts;
  const { packs, rest } = packBreakdown(Number(quantity), product?.packs || []);
  for (const { pack, count } of packs) texts[pack.id] = String(count);
  texts.rest = String(Math.round(rest * 100) / 100);
  return texts;
}

/**
 * A count in packs plus loose units in the smallest unit: null when every box
 * is empty (not counted), undefined when a box isn't a count (a pack count is
 * a whole number, loose units have at most 2 decimals), else the total.
 */
export function quantityFromPackCounts(texts, product) {
  const values = [...packsBiggestFirst(product).map((pack) => ({ pack, text: texts?.[pack.id] })), { pack: null, text: texts?.rest }];
  const filled = values.filter(({ text }) => String(text ?? '').trim() !== '');
  if (filled.length === 0) return null;
  let total = 0;
  for (const { pack, text } of filled) {
    const raw = String(text).trim();
    if (!/^\d+(\.\d{1,2})?$/.test(raw)) return undefined;
    const value = Number(raw);
    if (pack && !Number.isInteger(value)) return undefined;
    total += pack ? value * pack.size : value;
  }
  return Math.round(total * 100) / 100;
}

/** What a form row keeps of a chosen product to offer its packs (PackUnitPicker) */
export const packFieldsOf = (product) => ({
  unit_of_measure: product?.unit_of_measure || '',
  packs: product?.packs || [],
});

const priceText = (price) => (price === null || price === undefined ? '' : String(price));

let nextPackRowKey = 0;
/**
 * A new row of the pack sizes editor ({ key, id, name, size, selling_price,
 * branch_price, barcode }, text fields; branch_price: this branch's own)
 */
export const packRow = (pack = {}) => ({
  key: `pack-${(nextPackRowKey += 1)}`,
  id: pack.id || null,
  name: pack.name || '',
  size: pack.size ? String(pack.size) : '',
  selling_price: priceText(pack.selling_price),
  branch_price: priceText(pack.branch_price),
  barcode: pack.barcode || '',
});

/**
 * The editor's rows as the products API takes them (`packs`). This branch's
 * prices go only when the form shows them (withBranchPrices); left out, the
 * server keeps them as they are.
 */
export const packsForApi = (rows, { withBranchPrices = false } = {}) =>
  rows.map((row) => ({
    ...(row.id ? { id: row.id } : {}),
    name: row.name.trim(),
    size: Number(row.size),
    selling_price: row.selling_price === '' ? null : row.selling_price,
    ...(withBranchPrices ? { branch_price: row.branch_price === '' ? null : row.branch_price } : {}),
    barcode: row.barcode.trim() || null,
  }));

/**
 * Whether the product form shows this branch's pack prices: with more than
 * one active branch, or when a pack already has one (so it can be cleared)
 */
export const showsBranchPackPrices = (activeBranches, packs = []) =>
  activeBranches > 1 || packs.some((pack) => pack.branch_price !== null && pack.branch_price !== undefined);

/** The options of a unit picker: the smallest unit ('') and each pack (its id) */
export const unitOptions = (product) => [
  { value: '', label: unitNameOf(product) },
  ...(product?.packs || []).map((pack) => ({ value: pack.id, label: packLabel(pack) })),
];
