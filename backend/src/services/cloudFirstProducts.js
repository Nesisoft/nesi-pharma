/**
 * Products on a joined PC (services/cloudFirst.js): the product, its packs
 * and categories go to the cloud first, but the pack prices of the user's
 * branch and a CSV import's opening stock are the branch's own records, which
 * the cloud leaves to the branch's PC (the guard in sync/changeCapture.js).
 *
 * - The product form: the packs go without branch_price. Once the product is
 *   back here, this PC saves its branch's prices of those packs (matched by
 *   size: a product's pack sizes differ), recorded and sent up as its own.
 *   Prices are checked here first (their permission, a branch), so a refusal
 *   comes before anything is saved.
 * - Import CSV: the file is checked here first, as on "Check file". Its new
 *   products and categories go to the cloud without the stock columns; once
 *   they are back here, the same file is imported here, where those products
 *   now exist, which adds the opening stock only. A file whose products all
 *   exist adds its stock here at once, online or not; "Check file" is always
 *   answered here.
 */
import db from '../config/database.js';
import { ApiError, createAuditLog, now, successResponse } from '../utils/helpers.js';
import { hasPermission } from '../middleware/permissions.js';
import { toApi } from '../utils/moneyDb.js';
import { readPacks, packsOf, packFromDb, setBranchPackPrice, withPacks } from './productPacks.js';
import { withProductPhotos } from './attachments.js';
import { MAX_IMPORT_ROWS, applyImport, checkImport, importContext, importReport } from './productImport.js';

const STOCK_COLUMNS = ['quantity', 'batch_number', 'expiry_date', 'cost_price', 'selling_price'];

const priceForAudit = (price) => (price === null ? null : toApi(price));

const withoutBranchPrice = (pack) => {
  if (!pack || typeof pack !== 'object') return pack;
  const rest = { ...pack };
  delete rest.branch_price;
  return rest;
};

/**
 * throughCloud's prepare for POST /products and PUT /products/:id: the
 * packs without the branch's prices, which this PC saves once the product is
 * back
 */
export async function prepareProductForm(req) {
  const sent = req.body?.packs;
  if (!Array.isArray(sent) || !sent.some((pack) => pack && typeof pack === 'object' && Object.hasOwn(pack, 'branch_price'))) return {};
  const body = { ...req.body, packs: sent.map(withoutBranchPrice) };

  const existing = req.params.id
    ? await db('products').where({ id: String(req.params.id), organization_id: req.organizationId }).first()
    : null;
  // No such product: the cloud answers
  if (req.params.id && !existing) return { body };
  // Read as the route reads them, so a wrong price is refused before anything is saved
  const packs = readPacks(sent, { unit_of_measure: req.body.unit_of_measure ?? existing?.unit_of_measure });
  const priced = packs.filter((pack) => pack.branch_price !== undefined);
  if (!req.branchId) {
    if (priced.some((pack) => pack.branch_price !== null)) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'A branch\'s price needs a branch: ask an administrator to give your user one.');
    }
    return { body };
  }

  const before = existing ? (await packsOf(db, [existing.id], { branchId: req.branchId })).get(existing.id) || [] : [];
  const oldPrice = (pack) => {
    const old = pack.id ? before.find((row) => row.id === pack.id) : null;
    return old ? packFromDb(old).branch_price : null;
  };
  const changed = priced.filter((pack) => oldPrice(pack) !== pack.branch_price);
  if (!changed.length) return { body };
  if (!hasPermission(req, 'inventory.edit_prices')) {
    throw new ApiError(403, 'FORBIDDEN', 'Setting the price of a pack needs the "Change Selling Prices" permission: leave the pack prices as they are, or ask an administrator.');
  }

  return {
    body,
    after: async (answer, { here }) => {
      if (!here) {
        return {
          ...answer.body,
          notice: "The product was saved on the cloud, but it hasn't reached this PC yet, so this branch's pack prices weren't set. Open the product again in a minute and set them.",
        };
      }
      const productId = existing?.id || answer.body?.data?.id;
      const product = productId ? await db('products').where('id', productId).first() : null;
      if (!product) return undefined;
      const rows = (await packsOf(db, [product.id], { branchId: req.branchId })).get(product.id) || [];
      const bySize = new Map(rows.map((row) => [Number(row.size), row]));
      const at = now();
      await db.transaction(async (trx) => {
        const set = [];
        for (const pack of changed) {
          const row = bySize.get(Number(pack.size));
          if (!row) continue;
          await setBranchPackPrice(trx, { packId: row.id, branchId: req.branchId, price: pack.branch_price, userId: req.user.id, at });
          set.push({ pack: row.name, size: Number(row.size), from: priceForAudit(oldPrice(pack)), to: priceForAudit(pack.branch_price) });
        }
        if (!set.length) return;
        await createAuditLog(trx, {
          organizationId: req.organizationId,
          userId: req.user.id,
          branchId: req.branchId,
          entityType: 'product',
          entityId: product.id,
          action: 'update',
          description: `Changed this branch's pack prices of ${product.name}`,
          oldValues: { branch_prices: set.map(({ pack, size, from }) => ({ pack, size, price: from })) },
          newValues: { branch_prices: set.map(({ pack, size, to }) => ({ pack, size, price: to })) },
          ipAddress: req.ip || req.socket?.remoteAddress,
          userAgent: req.headers['user-agent'],
        });
      });
      // The route's answer, with this branch's prices
      const [read] = await withProductPhotos(db, await withPacks(db, [product], 'id', { branchId: req.branchId }));
      return { ...answer.body, data: req.params.id ? read : { ...answer.body.data, packs: read.packs } };
    },
  };
}

const withoutStock = (row) => {
  if (!row || typeof row !== 'object') return row;
  const rest = { ...row };
  for (const column of STOCK_COLUMNS) delete rest[column];
  return rest;
};

const STOCK_WAITING =
  "The new products were saved on the cloud but haven't reached this PC yet, so their opening stock wasn't added. Import the same file again in a minute: products already here aren't created twice, and batches already in stock are skipped.";

/** throughCloud's prepare for POST /products/bulk (Import CSV) */
export async function prepareProductImport(req) {
  const { products: rows, dryRun = false, fileName } = req.body || {};
  // "Check file", and a file the route refuses as it is, are answered here
  if (dryRun || !Array.isArray(rows) || rows.length === 0 || rows.length > MAX_IMPORT_ROWS) return { here: true };
  const context = importContext(req);
  const plan = await checkImport(db, req, rows, context);
  if (plan.errors.length) return { here: true };
  // Only stock for products this PC has: nothing for the cloud
  if (!plan.summary.productsToCreate && !plan.summary.categoriesToCreate.length) return { here: true };

  return {
    body: { ...req.body, products: rows.map(withoutStock) },
    after: async (answer, { here }) => {
      if (!here) throw new ApiError(409, 'IMPORT_STOCK_WAITING', STOCK_WAITING);
      if (plan.batches.length) {
        // The same file here: its products exist now, so only the stock is added
        await db.transaction(async (trx) => {
          const local = await checkImport(trx, req, rows, context);
          if (local.errors.length || local.summary.productsToCreate || local.summary.categoriesToCreate.length) {
            throw new ApiError(409, 'IMPORT_STOCK_WAITING', STOCK_WAITING);
          }
          await applyImport(trx, local, {
            organizationId: req.organizationId,
            branchId: req.branchId,
            userId: req.user.id,
            ipAddress: req.ip || req.socket?.remoteAddress,
            userAgent: req.headers['user-agent'],
            fileName: typeof fileName === 'string' ? fileName.slice(0, 200) : null,
          });
        });
      }
      return successResponse(importReport(plan, true));
    },
  };
}
