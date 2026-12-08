/**
 * Pack sizes of products (1.5.0, migration 044; rules shared with the app in
 * constants/packSizes.js). Stock is counted in the smallest unit; a line
 * sold, received or ordered in a pack counts size units of it per pack.
 *
 * A pack's price: one for the whole pharmacy (product_packs.selling_price,
 * or none: size x the batch's price), and a branch can set its own, which
 * replaces it at that branch only (migration 049, branch_pack_prices; owner's
 * decisions of 2026-12-04). Rows read for a branch carry `branch_price`.
 */
import db from '../config/database.js';
import { branchesWithPc } from '../sync/branchPcs.js';
import { ApiError, generateId, now } from '../utils/helpers.js';
import { parseMoney, divRound } from '../constants/money.js';
import { fromDb, toDb, toApi } from '../utils/moneyDb.js';
import { hasPermission } from '../middleware/permissions.js';
import { packsProblem, unitNameOf } from '../constants/packSizes.js';

const priceToApi = (value) => (value === null || value === undefined ? null : toApi(fromDb(value)));
const priceFromDb = (value) => (value === null || value === undefined ? null : fromDb(value));

/**
 * A pack as the API sends it: the pharmacy's price and the branch's own
 * price (`branch_price`, when read for a branch) in cedis, or null
 */
export const packToApi = (row) => ({
  id: row.id,
  name: row.name,
  size: Number(row.size),
  barcode: row.barcode || null,
  selling_price: priceToApi(row.selling_price),
  branch_price: priceToApi(row.branch_price),
});

/** A pack row with its prices in pesewas (or null), for the pricing rules (packPrice) */
export const packFromDb = (row) => (row
  ? {
    id: row.id,
    name: row.name,
    size: Number(row.size),
    barcode: row.barcode || null,
    selling_price: priceFromDb(row.selling_price),
    branch_price: priceFromDb(row.branch_price),
  }
  : null);

/**
 * product_packs rows (alias pk), with the branch's own price as
 * `branch_price` when a branch is given
 */
function packQuery(database, branchId) {
  const query = database('product_packs as pk');
  if (!branchId) return query.select('pk.*');
  return query
    .leftJoin('branch_pack_prices as bp', function branchPrice() {
      this.on('bp.pack_id', 'pk.id').andOnVal('bp.branch_id', branchId);
    })
    .select('pk.*', 'bp.selling_price as branch_price');
}

function readPrice(value, label) {
  if (value === undefined || value === null || value === '') return null;
  const { value: price, error } = parseMoney(value, { allowZero: false, label });
  if (error) throw new ApiError(400, 'VALIDATION_ERROR', error);
  return price;
}

/**
 * The packs sent for a product (`packs` in a product's body): undefined
 * leaves them as they are, null or [] removes them all. Prices in pesewas.
 * A pack's `branch_price` is the price at the user's own branch: left out,
 * it stays as it is; null or blank, the branch sells at the pharmacy's price.
 */
export function readPacks(input, product) {
  if (input === undefined) return undefined;
  if (input === null) return [];
  if (!Array.isArray(input)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'packs must be a list of pack sizes');
  }
  const packs = input.map((pack) => {
    const name = String(pack?.name ?? '').trim();
    const barcode = typeof pack?.barcode === 'string' ? pack.barcode.trim() : '';
    return {
      id: typeof pack?.id === 'string' && pack.id ? pack.id : null,
      name,
      size: Number(pack?.size),
      barcode: barcode || null,
      selling_price: readPrice(pack?.selling_price, `The price of a ${name || 'pack'}`),
      branch_price:
        pack && Object.hasOwn(pack, 'branch_price')
          ? readPrice(pack.branch_price, `This branch's price of a ${name || 'pack'}`)
          : undefined,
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
 * inventory.edit_prices like a batch's selling price; so does the price at
 * the user's own branch (`branch_price`, saved only when sent). A pack's
 * barcode must not belong to another product or pack. Returns
 * { before, after } (API rows, with the user's branch's prices).
 */
export async function savePacks(trx, req, product, sentPacks) {
  const branchId = req.branchId || null;
  let packs = sentPacks;
  if (!branchId) {
    // A user without a branch has no branch prices: none can be set, and the
    // packs the API gave them back (branch_price null) change nothing
    if (packs.some((pack) => pack.branch_price !== undefined && pack.branch_price !== null)) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'A branch\'s price needs a branch: ask an administrator to give your user one.');
    }
    packs = packs.map((pack) => ({ ...pack, branch_price: undefined }));
  }
  const existing = await packQuery(trx, branchId).where('pk.product_id', product.id).orderBy('pk.size');
  const byId = new Map(existing.map((row) => [row.id, row]));

  const priceChanged = packs.some((pack) => {
    const old = pack.id ? byId.get(pack.id) : null;
    const pharmacyChanged = old ? priceFromDb(old.selling_price) !== pack.selling_price : pack.selling_price !== null;
    const branchChanged = pack.branch_price !== undefined && (old ? priceFromDb(old.branch_price) : null) !== pack.branch_price;
    return pharmacyChanged || branchChanged;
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
  if (removed.length) {
    // A pack removed takes every branch's price of it along; on the cloud a
    // branch with its own PC removes its own when the change reaches it
    // (services/cloudFetch.js)
    await trx('branch_pack_prices').whereIn('pack_id', removed).whereNotIn('branch_id', await branchesWithPc(trx)).del();
    await trx('product_packs').whereIn('id', removed).del();
  }
  const stamp = now();
  for (const pack of packs) {
    const values = { name: pack.name, size: pack.size, barcode: pack.barcode, selling_price: pack.selling_price === null ? null : toDb(pack.selling_price), updated_at: stamp };
    let packId = pack.id;
    if (packId && byId.has(packId)) {
      await trx('product_packs').where('id', packId).update(values);
    } else {
      packId = generateId();
      await trx('product_packs').insert({ id: packId, product_id: product.id, ...values, created_at: stamp });
    }
    if (pack.branch_price === undefined) continue;
    await setBranchPackPrice(trx, { packId, branchId, price: pack.branch_price, userId: req.user?.id || null, at: stamp });
  }
  const after = await packQuery(trx, branchId).where('pk.product_id', product.id).orderBy('pk.size');
  return { before: existing.map(packToApi), after: after.map(packToApi) };
}

/**
 * A branch's own price of a pack (pesewas), or none (null): it sells at the
 * pharmacy's price
 */
export async function setBranchPackPrice(trx, { packId, branchId, price, userId = null, at = now() }) {
  if (price === null) {
    await trx('branch_pack_prices').where({ pack_id: packId, branch_id: branchId }).del();
    return;
  }
  await trx('branch_pack_prices')
    .insert({ pack_id: packId, branch_id: branchId, selling_price: toDb(price), updated_by: userId, created_at: at, updated_at: at })
    .onConflict(['pack_id', 'branch_id'])
    .merge(['selling_price', 'updated_by', 'updated_at']);
}

/**
 * The packs of these products, smallest first: Map productId -> [rows],
 * with `branch_price` when a branch is given
 */
export async function packsOf(database, productIds, { branchId = null } = {}) {
  const map = new Map();
  const ids = [...new Set(productIds)].filter(Boolean);
  for (let start = 0; start < ids.length; start += 500) {
    const rows = await packQuery(database, branchId).whereIn('pk.product_id', ids.slice(start, start + 500)).orderBy('pk.size');
    for (const row of rows) {
      if (!map.has(row.product_id)) map.set(row.product_id, []);
      map.get(row.product_id).push(row);
    }
  }
  return map;
}

/** Each row with its product's packs (API form) as `packs`, priced for a branch when given */
export async function withPacks(database, rows, idKey = 'id', { branchId = null } = {}) {
  const packs = await packsOf(database || db, rows.map((row) => row[idKey]), { branchId });
  return rows.map((row) => ({ ...row, packs: (packs.get(row[idKey]) || []).map(packToApi) }));
}

/**
 * The pack a line names (pack_id) for this product, or null for the
 * smallest unit; 400 PACK_NOT_FOUND when it isn't one of the product's.
 * With a branch, it carries the branch's own price (a sale's line).
 */
export async function linePack(trx, productId, packId, { branchId = null } = {}) {
  if (packId === undefined || packId === null || packId === '') return null;
  const row = await packQuery(trx, branchId).where('pk.id', String(packId)).where('pk.product_id', productId).first();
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
