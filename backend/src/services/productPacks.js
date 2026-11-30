/**
 * Pack sizes of products (1.5.0, migration 044; rules shared with the app in
 * constants/packSizes.js). Stock is counted in the smallest unit; a line
 * sold, received or ordered in a pack counts size units of it per pack.
 */
import db from '../config/database.js';
import { ApiError, generateId, now } from '../utils/helpers.js';
import { parseMoney, divRound } from '../constants/money.js';
import { fromDb, toDb, toApi } from '../utils/moneyDb.js';
import { hasPermission } from '../middleware/permissions.js';
import { packsProblem, unitNameOf } from '../constants/packSizes.js';

/** A pack as the API sends it (its own price in cedis, or null) */
export const packToApi = (row) => ({
  id: row.id,
  name: row.name,
  size: Number(row.size),
  barcode: row.barcode || null,
  selling_price: row.selling_price === null || row.selling_price === undefined ? null : toApi(fromDb(row.selling_price)),
});

/** A pack row with its own price in pesewas (or null), for the pricing rules */
export const packFromDb = (row) => (row
  ? { id: row.id, name: row.name, size: Number(row.size), barcode: row.barcode || null, selling_price: fromDb(row.selling_price) }
  : null);

/**
 * The packs sent for a product (`packs` in a product's body): undefined
 * leaves them as they are, null or [] removes them all. Prices in pesewas.
 */
export function readPacks(input, product) {
  if (input === undefined) return undefined;
  if (input === null) return [];
  if (!Array.isArray(input)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'packs must be a list of pack sizes');
  }
  const packs = input.map((pack) => {
    const name = String(pack?.name ?? '').trim();
    let price = null;
    if (pack?.selling_price !== undefined && pack?.selling_price !== null && pack?.selling_price !== '') {
      const { value, error } = parseMoney(pack.selling_price, { allowZero: false, label: `The price of a ${name || 'pack'}` });
      if (error) throw new ApiError(400, 'VALIDATION_ERROR', error);
      price = value;
    }
    const barcode = typeof pack?.barcode === 'string' ? pack.barcode.trim() : '';
    return {
      id: typeof pack?.id === 'string' && pack.id ? pack.id : null,
      name,
      size: Number(pack?.size),
      barcode: barcode || null,
      selling_price: price,
    };
  });
  const problem = packsProblem(packs, unitNameOf(product));
  if (problem) throw new ApiError(400, 'VALIDATION_ERROR', problem);
  return packs;
}

/** Who else in the organization uses this barcode (a product or a pack), or null */
async function barcodeUser(trx, organizationId, barcode, { productId, packId }) {
  const product = await trx('products')
    .where('organization_id', organizationId)
    .whereNull('deleted_at')
    .where((q) => q.where('barcode', barcode).orWhereIn('id', trx('product_barcodes').select('product_id').where('barcode', barcode)))
    .first('id', 'name');
  if (product) return product.id === productId ? 'this product' : product.name;
  const pack = await trx('product_packs as pk')
    .join('products as p', 'pk.product_id', 'p.id')
    .where('p.organization_id', organizationId)
    .whereNull('p.deleted_at')
    .where('pk.barcode', barcode)
    .modify((q) => { if (packId) q.whereNot('pk.id', packId); })
    .first('pk.name', 'p.name as product_name');
  return pack ? `the ${pack.name} of ${pack.product_name}` : null;
}

/**
 * Replace a product's packs with these (read by readPacks), inside the
 * product's transaction. Giving a pack a price, or changing one, needs
 * inventory.edit_prices like a batch's selling price; a pack's barcode must
 * not belong to another product or pack. Returns { before, after } (API rows).
 */
export async function savePacks(trx, req, product, packs) {
  const existing = await trx('product_packs').where('product_id', product.id).orderBy('size');
  const byId = new Map(existing.map((row) => [row.id, row]));

  const priceChanged = packs.some((pack) => {
    const old = pack.id ? byId.get(pack.id) : null;
    return old ? fromDb(old.selling_price) !== pack.selling_price : pack.selling_price !== null;
  });
  if (priceChanged && !hasPermission(req, 'inventory.edit_prices')) {
    throw new ApiError(403, 'FORBIDDEN', 'Setting the price of a pack needs the "Change Selling Prices" permission: leave the pack prices as they are, or ask an administrator.');
  }

  for (const pack of packs) {
    if (!pack.barcode) continue;
    const user = await barcodeUser(trx, req.organizationId, pack.barcode, { productId: product.id, packId: pack.id && byId.has(pack.id) ? pack.id : null });
    if (user) {
      throw new ApiError(400, 'BARCODE_IN_USE', `The barcode ${pack.barcode} of the ${pack.name} is already used by ${user}.`);
    }
  }

  const kept = new Set(packs.filter((pack) => pack.id && byId.has(pack.id)).map((pack) => pack.id));
  const removed = existing.filter((row) => !kept.has(row.id)).map((row) => row.id);
  if (removed.length) await trx('product_packs').whereIn('id', removed).del();
  const stamp = now();
  for (const pack of packs) {
    const values = { name: pack.name, size: pack.size, barcode: pack.barcode, selling_price: pack.selling_price === null ? null : toDb(pack.selling_price), updated_at: stamp };
    if (pack.id && byId.has(pack.id)) {
      await trx('product_packs').where('id', pack.id).update(values);
    } else {
      await trx('product_packs').insert({ id: generateId(), product_id: product.id, ...values, created_at: stamp });
    }
  }
  const after = await trx('product_packs').where('product_id', product.id).orderBy('size');
  return { before: existing.map(packToApi), after: after.map(packToApi) };
}

/** The packs of these products, smallest first: Map productId -> [rows] */
export async function packsOf(database, productIds) {
  const map = new Map();
  const ids = [...new Set(productIds)].filter(Boolean);
  for (let start = 0; start < ids.length; start += 500) {
    const rows = await database('product_packs').whereIn('product_id', ids.slice(start, start + 500)).orderBy('size');
    for (const row of rows) {
      if (!map.has(row.product_id)) map.set(row.product_id, []);
      map.get(row.product_id).push(row);
    }
  }
  return map;
}

/** Each row with its product's packs (API form) as `packs` */
export async function withPacks(database, rows, idKey = 'id') {
  const packs = await packsOf(database || db, rows.map((row) => row[idKey]));
  return rows.map((row) => ({ ...row, packs: (packs.get(row[idKey]) || []).map(packToApi) }));
}

/**
 * The pack a line names (pack_id) for this product, or null for the
 * smallest unit; 400 PACK_NOT_FOUND when it isn't one of the product's.
 */
export async function linePack(trx, productId, packId) {
  if (packId === undefined || packId === null || packId === '') return null;
  const row = await trx('product_packs').where('id', String(packId)).where('product_id', productId).first();
  if (!row) {
    throw new ApiError(400, 'PACK_NOT_FOUND', 'That pack size is not one of the product\'s: reload the page and choose it again.');
  }
  return packFromDb(row);
}

/** A line's pack columns (pack_id, pack_name, pack_size) */
export const packColumns = (pack) => ({
  pack_id: pack ? pack.id : null,
  pack_name: pack ? pack.name : null,
  pack_size: pack ? pack.size : 1,
});

/** The cost of one unit when a pack of size units costs packCost (pesewas), to the pesewa */
export const unitCostOfPack = (packCost, size) => (Number(size) > 1 ? divRound(packCost, Number(size)) : packCost);

/** A quantity of packs must be whole: 400 otherwise */
export function assertWholePacks(quantity, pack, what) {
  if (pack && !Number.isInteger(Number(quantity))) {
    throw new ApiError(400, 'VALIDATION_ERROR', `${what} is in ${pack.name}s, so it must be a whole number.`);
  }
}
