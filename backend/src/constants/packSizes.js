/**
 * Pack sizes (1.5.0; owner's decisions): stock is counted in a product's
 * smallest unit (its unit of measure, such as a tablet), and a product can
 * also be sold, received and ordered in packs of it (a Strip of 10, a Pack
 * of 100). A pack has a price of its own for every batch, or costs size x
 * the batch's price of one unit. A branch can set its own price for a pack
 * (2026-12-04, branch_pack_prices), which replaces the pharmacy's there.
 * Shared with the app (src/utils/packSizes.js): no imports.
 */

/** At most this many packs per product */
export const MAX_PACKS = 5;
/** A pack holds 2 to this many of the smallest unit */
export const MAX_PACK_SIZE = 100000;
export const MAX_PACK_NAME = 50;

/** The name of a product's smallest unit ("Unit" when it has none) */
export const unitNameOf = (product) => String(product?.unit_of_measure || '').trim() || 'Unit';

/** What is wrong with one pack ({ name, size }), or null */
export function packProblem(pack) {
  const name = String(pack?.name ?? '').trim();
  if (!name) return 'Each pack needs a name, such as Strip or Pack.';
  if (name.length > MAX_PACK_NAME) return `A pack name can have at most ${MAX_PACK_NAME} characters.`;
  const size = Number(pack?.size);
  if (!Number.isInteger(size) || size < 2 || size > MAX_PACK_SIZE) {
    return `A ${name} must hold a whole number of units, from 2 to ${MAX_PACK_SIZE.toLocaleString('en-US')}.`;
  }
  return null;
}

/**
 * What is wrong with a product's list of packs (each already read), or
 * null: at most MAX_PACKS, names unlike each other and the smallest unit's,
 * sizes and barcodes different from each other.
 */
export function packsProblem(packs, unitName = '') {
  if (packs.length > MAX_PACKS) return `A product can have at most ${MAX_PACKS} pack sizes.`;
  for (const pack of packs) {
    const problem = packProblem(pack);
    if (problem) return problem;
  }
  const lower = (text) => String(text ?? '').trim().toLowerCase();
  const names = new Set([lower(unitName)]);
  const sizes = new Set();
  const barcodes = new Set();
  for (const pack of packs) {
    const name = lower(pack.name);
    if (names.has(name)) {
      return lower(unitName) === name
        ? `A pack can't have the same name as the product's unit (${String(pack.name).trim()}).`
        : `Two packs are called ${String(pack.name).trim()}: give each pack its own name.`;
    }
    names.add(name);
    if (sizes.has(Number(pack.size))) return `Two packs hold ${pack.size}: each pack size must be different.`;
    sizes.add(Number(pack.size));
    const barcode = String(pack.barcode ?? '').trim();
    if (barcode) {
      if (barcodes.has(barcode)) return `Two packs have the barcode ${barcode}.`;
      barcodes.add(barcode);
    }
  }
  return null;
}

const isPrice = (value) => value !== null && value !== undefined;

/**
 * The price of one pack in pesewas at a branch: the branch's own price
 * (`branch_price`), else the pharmacy's (`selling_price`), else size x the
 * batch's price of one unit (pesewas). No pack: the batch's price.
 */
export function packPrice(batchPrice, pack) {
  if (!pack) return batchPrice;
  if (isPrice(pack.branch_price)) return pack.branch_price;
  if (isPrice(pack.selling_price)) return pack.selling_price;
  return batchPrice * Number(pack.size);
}

/**
 * A quantity of the smallest unit in whole packs, biggest first, and what is
 * left: 1,250 with packs of 100 and 10 is 12 x 100, 5 x 10 and 0.
 *
 * @returns {{ packs: Array<{ pack, count }>, rest: number }}
 */
export function packBreakdown(quantity, packs = []) {
  let rest = Math.max(0, Number(quantity) || 0);
  const result = [];
  for (const pack of [...packs].sort((a, b) => Number(b.size) - Number(a.size))) {
    const size = Number(pack.size);
    if (!(size > 1)) continue;
    const count = Math.floor(rest / size);
    if (count > 0) {
      result.push({ pack, count });
      rest -= count * size;
    }
  }
  return { packs: result, rest };
}
