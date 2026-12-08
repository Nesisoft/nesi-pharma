/**
 * Product import (Products > Import CSV): products and their opening stock
 *
 * The screen parses the CSV and sends one object per row; everything is
 * checked here, so the rules can't be bypassed and the screen's "Check file"
 * step (dry run) shows exactly what the import will do.
 *
 * A row is a product, plus an opening stock batch when it has a quantity.
 * Products have no price in Adurofie: price, cost, batch and expiry belong to
 * the stock batch the till sells from.
 *
 * Rules:
 * - All or nothing: if any row has an error, nothing is imported.
 * - A product that already exists (same barcode, or same name, strength and
 *   dosage form) isn't created again; its row can still add a batch.
 * - Several rows for the same product are one product with several batches.
 * - A batch that is already in stock at this branch is skipped, so importing
 *   the same file twice never doubles the stock.
 * - Missing categories are created only for users who may manage categories.
 * - Pack sizes (pack1_name, pack1_size, pack1_price, pack1_barcode, ... up to
 *   pack5_; owner's decision 2026-12-01) are saved for new products, checked
 *   like the product form's (constants/packSizes.js); a pack's barcode can't be
 *   another product's or pack's. Existing products keep their packs.
 */
import { generateId, now, roundMoney, createAuditLog, ApiError } from '../utils/helpers.js';
import { toPesewas } from '../constants/money.js';
import { MAX_PACKS, packsProblem } from '../constants/packSizes.js';
import { toDb } from '../utils/moneyDb.js';
import { hasPermission } from '../middleware/permissions.js';
import { stockSettings } from './stockSettings.js';
import { assertWithinLimit } from './planLimits.js';

export const MAX_IMPORT_ROWS = 5000;

const TEXT_LIMITS = {
  name: 200,
  generic_name: 200,
  brand: 200,
  category: 100,
  dosage_form: 100,
  strength: 100,
  unit_of_measure: 50,
  barcode: 64,
  batch_number: 64,
  description: 2000,
};
const MAX_QUANTITY = 10_000_000;
const MAX_PRICE = 10_000_000;
const MAX_REORDER_LEVEL = 1_000_000;
const INSERT_CHUNK = 200;

// ---------------------------------------------------------------------------
// Reading values

function text(value) {
  // The screen sends strings; anything that isn't a plain value counts as empty
  if (value === undefined || value === null || typeof value === 'object' || typeof value === 'function') return '';
  return String(value).replace(/\s+/g, ' ').trim();
}

// "1,250.50" style thousands grouping. The first group never starts with 0,
// so "0,125" (a decimal comma) is not read as 125.
const THOUSANDS = /^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/;

// Rows from older templates said "manufacturer" for the brand
function field(raw, key) {
  if (key === 'brand') return text(raw.brand ?? raw.manufacturer);
  return text(raw[key]);
}

/**
 * Money as typed in a spreadsheet: 5.5, "5.50", "1,250.00", "GH₵ 12", "GHS12",
 * "GH¢ 12" (and "GH? 12": a cedi sign lost in a Windows-1252 CSV).
 * Returns { value } or { error }.
 */
export function parseMoney(raw) {
  let value = text(raw).replace(/^(GH[₵¢?]|GHS|GHC|[₵¢])\s*/i, '').replace(/\s+/g, '');
  if (value === '') return { value: null };
  if (THOUSANDS.test(value)) {
    value = value.replace(/,/g, '');
  } else if (value.includes(',')) {
    return { error: 'uses a comma: use a dot for decimals, e.g. 5.50' };
  }
  if (!/^\d+(\.\d+)?$/.test(value)) return { error: 'is not a number' };
  const number = Number(value);
  if (!Number.isFinite(number) || number > MAX_PRICE) return { error: 'is too large' };
  return { value: roundMoney(number) };
}

/**
 * A quantity of stock (whole or with up to 2 decimals, e.g. 2.5 litres)
 */
export function parseQuantity(raw) {
  let value = text(raw).replace(/\s+/g, '');
  if (value === '') return { value: null };
  if (THOUSANDS.test(value)) value = value.replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return { error: 'must be a number like 100 or 2.5' };
  const number = Number(value);
  if (number > MAX_QUANTITY) return { error: 'is too large' };
  return { value: number };
}

function parseReorderLevel(raw) {
  let value = text(raw).replace(/\s+/g, '');
  // None given: readRow uses Settings > System "Default Reorder Level"
  if (value === '') return { value: null };
  if (/^[1-9]\d{0,2}(,\d{3})+$/.test(value)) value = value.replace(/,/g, '');
  if (!/^\d+$/.test(value)) return { error: 'must be a whole number' };
  const number = Number(value);
  if (number > MAX_REORDER_LEVEL) return { error: 'is too large' };
  return { value: number };
}

const YES = new Set(['yes', 'y', 'true', '1', 'rx', 'prescription', 'pom']);
const NO = new Set(['no', 'n', 'false', '0', 'otc', '']);

function parseYesNo(raw) {
  const value = text(raw).toLowerCase();
  if (YES.has(value)) return { value: true };
  if (NO.has(value)) return { value: false };
  return { error: 'must be yes or no' };
}

function isoDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

function lastDayOfMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function fullYear(year) {
  return year.length === 2 ? 2000 + Number(year) : Number(year);
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function monthNumber(name) {
  const index = MONTHS.indexOf(name.slice(0, 3).toLowerCase());
  return index === -1 ? null : index + 1;
}

function endOfMonth(year, month) {
  return month >= 1 && month <= 12 ? isoDate(year, month, lastDayOfMonth(year, month)) : null;
}

// 1/5/2027: a date with the day and month as numbers, either order
const NUMERIC_DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/;

export const DATE_HELP = 'must be a date written day first, like 31/03/2027 or 03/2027';
export const MONTH_FIRST_HELP =
  'This file\'s dates are month first (Excel saves them that way on a PC set to the US region), so a date like ' +
  '1/5/2027 can\'t be read safely. In Excel, format the expiry_date column as Text, type the dates day first ' +
  '(31/03/2027) and save the CSV again';

/**
 * An expiry date as written on packs and in spreadsheets in Ghana, day first:
 * 31/03/2027, 31-03-2027, 31.03.27, 03/2027 (end of that month), and what
 * Excel saves for dates: 31-Mar-27, Mar-27, March 2027, plus 2027-03-31 and
 * 2027-03 from other software. 03/04/2027 is 3 April.
 * monthFirst: the file is known to be month first (see planImport), so
 * numeric dates are refused rather than guessed.
 * Returns { value } (YYYY-MM-DD) or { error }.
 */
export function parseExpiry(raw, { monthFirst = false } = {}) {
  const value = text(raw);
  if (value === '') return { value: null };
  let match;
  let result = null;
  if ((match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value))) {
    result = isoDate(Number(match[1]), Number(match[2]), Number(match[3]));
  } else if ((match = NUMERIC_DATE.exec(value))) {
    if (monthFirst) return { error: MONTH_FIRST_HELP };
    result = isoDate(fullYear(match[3]), Number(match[2]), Number(match[1]));
  } else if ((match = /^(\d{1,2})[/.-](\d{4})$/.exec(value))) {
    result = endOfMonth(Number(match[2]), Number(match[1]));
  } else if ((match = /^(\d{4})-(\d{1,2})$/.exec(value))) {
    result = endOfMonth(Number(match[1]), Number(match[2]));
  } else if ((match = /^(\d{1,2})[-\s/]([A-Za-z]{3,9})\.?[-\s/,]+(\d{4}|\d{2})$/.exec(value))) {
    // 31-Mar-27, 5 March 2027
    const month = monthNumber(match[2]);
    if (month) result = isoDate(fullYear(match[3]), month, Number(match[1]));
  } else if ((match = /^([A-Za-z]{3,9})\.?[-\s/,]+(\d{4}|\d{2})$/.exec(value))) {
    // Mar-27, March 2027: Excel's display of a month typed as 03/2027
    const month = monthNumber(match[1]);
    if (month) result = endOfMonth(fullYear(match[2]), month);
  }
  if (!result) return { error: DATE_HELP };
  return { value: result };
}

/**
 * Is this file's date column month first? It is when some numeric date can
 * only be read month first (6/30/2028: there is no month 30).
 */
export function looksMonthFirst(rawRows) {
  return rawRows.some((raw) => {
    const match = NUMERIC_DATE.exec(text(raw?.expiry_date));
    return Boolean(match) && Number(match[1]) <= 12 && Number(match[2]) > 12;
  });
}

// A numeric date that reads differently day first and month first (1/5/2027)
function isAmbiguousDate(raw) {
  const match = NUMERIC_DATE.exec(text(raw));
  return Boolean(match) && Number(match[1]) <= 12 && Number(match[2]) <= 12 && Number(match[1]) !== Number(match[2]);
}

// "6.00123E+12": Excel turned a long barcode into a number and rounded it
function looksLikeExcelNumber(barcode) {
  return /^\d+(\.\d+)?e\+\d+$/i.test(barcode);
}

// "600 1234 567890" as printed under the bars: the scanner reads it without spaces
function readBarcode(raw) {
  const barcode = text(raw);
  return /^\d[\d ]*\d$/.test(barcode) ? barcode.replace(/ /g, '') : barcode;
}

/**
 * The pack sizes of a row (pack1_name ... pack5_barcode), with what is wrong
 * with them: { packs: [{ name, size, selling_price (pesewas or null),
 * barcode }], errors }
 */
export function readImportPacks(source, unitName) {
  const packs = [];
  const errors = [];
  for (let n = 1; n <= MAX_PACKS; n += 1) {
    const name = text(source[`pack${n}_name`]);
    const sizeText = text(source[`pack${n}_size`]).replace(/\s+/g, '');
    const priceText = text(source[`pack${n}_price`]);
    const barcode = readBarcode(source[`pack${n}_barcode`]);
    if (!name && !sizeText && !priceText && !barcode) continue;
    const before = errors.length;
    if (!name) errors.push(`Pack ${n} needs a name, such as Strip (pack${n}_name)`);
    if (!sizeText) errors.push(`Pack ${n} needs a size: how many of the unit one holds, such as 10 (pack${n}_size)`);
    else if (!/^\d+$/.test(sizeText)) errors.push(`Pack ${n} size "${sizeText}" must be a whole number, such as 10`);
    const price = parseMoney(priceText);
    if (price.error) errors.push(`Pack ${n} price "${priceText}" ${price.error}`);
    else if (price.value === 0) errors.push(`Pack ${n} price must be above 0, or empty for size x the batch's price`);
    if (barcode.length > TEXT_LIMITS.barcode) errors.push(`Pack ${n} barcode is longer than ${TEXT_LIMITS.barcode} characters`);
    else if (looksLikeExcelNumber(barcode)) {
      errors.push(`Pack ${n} barcode ${barcode} was changed by Excel. Format the pack barcode columns as Text in Excel, type the barcodes again and save the CSV`);
    }
    if (errors.length > before) continue;
    packs.push({ name, size: Number(sizeText), selling_price: price.value === null ? null : toPesewas(price.value), barcode: barcode || null });
  }
  if (!errors.length && packs.length) {
    const problem = packsProblem(packs, unitName || '');
    if (problem) errors.push(problem);
  }
  return { packs, errors };
}

const packsKey = (packs) => JSON.stringify((packs || []).map((pack) => [pack.name.toLowerCase(), pack.size, pack.selling_price, pack.barcode]));

function nameKey(product) {
  return [product.name, product.strength, product.dosage_form].map((part) => text(part).toLowerCase()).join('|');
}

function localToday() {
  const date = new Date();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * Check one row on its own (no database). Returns
 * { row, errors, warnings, product, stock } with stock null for a row
 * without a quantity.
 */
export function readRow(raw, index, { today = localToday(), monthFirst = false, defaultReorderLevel = 10 } = {}) {
  const row = Number.isInteger(raw?.row) && raw.row > 1 ? raw.row : index + 2;
  const errors = [];
  const warnings = [];
  const source = raw && typeof raw === 'object' ? raw : {};

  const product = {};
  for (const key of ['name', 'generic_name', 'brand', 'category', 'dosage_form', 'strength', 'unit_of_measure', 'barcode', 'description']) {
    const value = field(source, key);
    if (value.length > TEXT_LIMITS[key]) {
      errors.push(`${label(key)} is longer than ${TEXT_LIMITS[key]} characters`);
    }
    product[key] = value || null;
  }
  if (!product.name) errors.push('Product name is required');
  if (product.barcode) product.barcode = readBarcode(product.barcode);
  if (product.barcode && looksLikeExcelNumber(product.barcode)) {
    errors.push(
      `Barcode ${product.barcode} was changed by Excel. Format the barcode column as Text in Excel, type the barcodes again and save the CSV`
    );
  } else if (product.barcode && /^(\d{7}|\d{11})$/.test(product.barcode)) {
    // EAN-8 and UPC-A barcodes are 8 and 12 digits; Excel drops a leading 0
    warnings.push(
      `Barcode ${product.barcode} has ${product.barcode.length} digits: Excel may have removed a leading 0. Format the barcode column as Text in Excel if so`
    );
  }

  const reorder = parseReorderLevel(source.reorder_level);
  if (reorder.error) errors.push(`Reorder level ${reorder.error}`);
  // Settings > System "Default Reorder Level" for a row without one
  product.reorder_level = reorder.value ?? defaultReorderLevel;

  const prescription = parseYesNo(source.requires_prescription);
  if (prescription.error) errors.push(`Prescription only ${prescription.error}`);
  product.requires_prescription = prescription.value ?? false;

  // Pack sizes (Strip of 10, Pack of 100)
  const packs = readImportPacks(source, product.unit_of_measure);
  errors.push(...packs.errors);
  product.packs = packs.packs;

  // Opening stock: only when there is a quantity
  const quantity = parseQuantity(source.quantity);
  const batchNumber = text(source.batch_number);
  const expiry = parseExpiry(source.expiry_date, { monthFirst });
  const cost = parseMoney(source.cost_price);
  const selling = parseMoney(source.selling_price);
  let stock = null;

  if (quantity.error) errors.push(`Quantity "${text(source.quantity)}" ${quantity.error}`);
  const hasQuantity = !quantity.error && quantity.value !== null && quantity.value > 0;

  if (hasQuantity) {
    if (!batchNumber) errors.push('Batch number is required when there is a quantity');
    if (batchNumber.length > TEXT_LIMITS.batch_number) errors.push(`Batch number is longer than ${TEXT_LIMITS.batch_number} characters`);
    if (expiry.error) errors.push(expiry.error === MONTH_FIRST_HELP ? MONTH_FIRST_HELP : `Expiry date "${text(source.expiry_date)}" ${expiry.error}`);
    else if (!expiry.value) errors.push('Expiry date is required when there is a quantity');
    if (selling.error) errors.push(`Selling price "${text(source.selling_price)}" ${selling.error}`);
    else if (selling.value === null || selling.value <= 0) errors.push('Selling price is required when there is a quantity');
    if (cost.error) errors.push(`Cost price "${text(source.cost_price)}" ${cost.error}`);
    else if (cost.value === null) errors.push('Cost price is required when there is a quantity (0 is allowed)');
    if (!errors.length) {
      if (cost.value > selling.value) warnings.push('Cost price is higher than the selling price');
      stock = {
        quantity: quantity.value,
        batch_number: batchNumber,
        expiry_date: expiry.value,
        cost_price: cost.value,
        selling_price: selling.value,
        // An error only if the batch would be added: an expired batch that is
        // already in stock is skipped, so re-importing a file still works
        expired: expiry.value < today,
        ambiguousDate: isAmbiguousDate(source.expiry_date),
      };
    }
  } else if (!quantity.error) {
    const stockFields = [batchNumber, text(source.expiry_date), text(source.cost_price), text(source.selling_price)].filter(Boolean);
    if (stockFields.length) {
      warnings.push('No quantity, so no stock is added and the prices and batch in this row are not saved');
    }
  }

  return { row, errors, warnings, product, stock };
}

function label(key) {
  return {
    name: 'Product name',
    generic_name: 'Generic name',
    brand: 'Brand',
    category: 'Category',
    dosage_form: 'Dosage form',
    strength: 'Strength',
    unit_of_measure: 'Unit',
    barcode: 'Barcode',
    description: 'Description',
  }[key];
}

// ---------------------------------------------------------------------------
// Planning against the database

/**
 * Work out what importing rows would do, without changing anything.
 * db: knex or a transaction. Returns { rows, errors, warnings, summary, ... }
 * where errors and warnings are { row, message } lists.
 */
export async function planImport(db, rawRows, { organizationId, branchId, canCreateCategories, today, pcMonthFirst = false } = {}) {
  const monthFirst = looksMonthFirst(rawRows);
  const { defaultReorderLevel } = await stockSettings(db, organizationId);
  const rows = rawRows.map((raw, index) => readRow(raw, index, { today, monthFirst, defaultReorderLevel }));

  const existingProducts = await db('products')
    .where('organization_id', organizationId)
    .whereNull('deleted_at')
    .where('is_active', 1)
    .select('id', 'name', 'strength', 'dosage_form', 'barcode');
  const extraBarcodes = await db('product_barcodes as pb')
    .join('products as p', 'p.id', 'pb.product_id')
    .where('p.organization_id', organizationId)
    .whereNull('p.deleted_at')
    .where('p.is_active', 1)
    .select('pb.barcode', 'p.id');

  const existingByBarcode = new Map();
  for (const product of existingProducts) {
    if (product.barcode) existingByBarcode.set(text(product.barcode), product);
  }
  const productsById = new Map(existingProducts.map((product) => [product.id, product]));
  for (const { barcode, id } of extraBarcodes) {
    if (barcode && !existingByBarcode.has(text(barcode))) existingByBarcode.set(text(barcode), productsById.get(id));
  }
  const existingByName = new Map();
  for (const product of existingProducts) {
    const key = nameKey(product);
    if (!existingByName.has(key)) existingByName.set(key, product);
  }

  // Deleted categories are only marked inactive: they don't count
  const categories = await db('product_categories')
    .where('organization_id', organizationId)
    .where('is_active', 1)
    .select('id', 'name');
  const categoryByName = new Map(categories.map((category) => [text(category.name).toLowerCase(), category]));

  // Products in this file, grouped: rows for the same product share one entry
  const groups = [];
  const groupByBarcode = new Map();
  const groupByName = new Map();
  // Rows can reach one existing product by different routes (its barcode, an
  // extra barcode, its name): they are still one product with one set of batches
  const groupByExisting = new Map();
  const newCategories = new Map();

  const barcodeNotSaved = (barcode, name) =>
    `Barcode ${barcode} is not saved for "${name}" (existing products aren't changed by an import). Add it under Products if the till should scan it`;
  const packsNotSaved = (name) =>
    `The pack sizes in this row are not saved for "${name}" (existing products aren't changed by an import). Add them under Products`;

  for (const row of rows) {
    if (row.errors.length) continue;
    const { product } = row;
    const key = nameKey(product);

    // Same product as an earlier row?
    let group = product.barcode ? groupByBarcode.get(product.barcode) : null;
    if (group && nameKey(group.product) !== key && !group.existing) {
      row.errors.push(`Barcode ${product.barcode} is already used by "${group.product.name}" in row ${group.rows[0].row}`);
      continue;
    }
    if (!group) {
      const sameName = groupByName.get(key);
      if (sameName && (!product.barcode || !sameName.product.barcode)) group = sameName;
    }

    let existing = null;
    if (!group) {
      // A barcode identifies a product, however its name is written
      existing = product.barcode ? existingByBarcode.get(product.barcode) || null : null;
      if (existing && nameKey(existing) !== key) {
        row.warnings.push(`Barcode ${product.barcode} belongs to "${existing.name}" in Products, so this row is treated as that product`);
      }
      if (!existing) {
        const named = existingByName.get(key);
        if (named && (!product.barcode || !named.barcode)) existing = named;
      }
      if (existing && groupByExisting.has(existing.id)) group = groupByExisting.get(existing.id);
    }

    if (!group) {
      if (existing && product.barcode && existingByBarcode.get(product.barcode) !== existing) {
        row.warnings.push(barcodeNotSaved(product.barcode, existing.name));
      }
      if (existing && product.packs.length) row.warnings.push(packsNotSaved(existing.name));

      // Category
      let category = null;
      if (product.category) {
        const lower = product.category.toLowerCase();
        category = categoryByName.get(lower) || newCategories.get(lower) || null;
        if (!category && !existing) {
          if (!canCreateCategories) {
            row.errors.push(
              `Category "${product.category}" doesn't exist, and your account can't create categories. Create it under Products > Categories first, or leave the category empty`
            );
            continue;
          }
          category = { id: generateId(), name: product.category, isNew: true };
          newCategories.set(lower, category);
        }
      }

      group = { product, existing, category, rows: [], batches: new Map() };
      groups.push(group);
      if (product.barcode) groupByBarcode.set(product.barcode, group);
      if (!groupByName.has(key)) groupByName.set(key, group);
      if (existing) groupByExisting.set(existing.id, group);
    } else {
      if (group.existing && nameKey(group.existing) !== key && nameKey(group.product) !== key) {
        row.warnings.push(`This row is treated as "${group.existing.name}" from Products`);
      }
      if (rowDiffers(group.product, product)) {
        row.warnings.push(`Same product as row ${group.rows[0].row}; the product details from row ${group.rows[0].row} are used`);
      }
      if (product.packs.length && packsKey(product.packs) !== packsKey(group.product.packs)) {
        row.warnings.push(
          group.existing
            ? packsNotSaved(group.existing.name)
            : `Same product as row ${group.rows[0].row}; the pack sizes from row ${group.rows[0].row} are used`
        );
      }
      // A barcode first given on a later row of the product
      if (product.barcode && product.barcode !== group.product.barcode) {
        if (group.existing) {
          if (existingByBarcode.get(product.barcode) !== group.existing) {
            row.warnings.push(barcodeNotSaved(product.barcode, group.existing.name));
          }
        } else if (!group.product.barcode && !existingByBarcode.has(product.barcode) && !groupByBarcode.has(product.barcode)) {
          group.product.barcode = product.barcode;
          groupByBarcode.set(product.barcode, group);
        } else {
          row.warnings.push(`Barcode ${product.barcode} is not saved: "${group.product.name}" already has barcode ${group.product.barcode || 'from another row'}`);
        }
      }
    }
    group.rows.push(row);

    if (row.stock) {
      const batchKey = row.stock.batch_number.toLowerCase();
      const earlier = group.batches.get(batchKey);
      if (earlier) {
        row.errors.push(
          `Batch ${row.stock.batch_number} of "${product.name}" is also in row ${earlier.row}. Put the whole quantity of a batch in one row`
        );
        continue;
      }
      group.batches.set(batchKey, row);
    }
  }

  // Pack barcodes of new products: not another product's or pack's, in
  // Products or in this file; nor may a new product take a pack's barcode
  const newGroups = groups.filter((group) => !group.existing);
  if (newGroups.some((group) => group.product.packs.length || group.product.barcode)) {
    const existingPacks = await db('product_packs as pk')
      .join('products as p', 'pk.product_id', 'p.id')
      .where('p.organization_id', organizationId)
      .whereNull('p.deleted_at')
      .whereNotNull('pk.barcode')
      .select('pk.barcode', 'pk.name', 'p.name as product_name');
    const users = new Map();
    for (const [barcode, product] of existingByBarcode) users.set(barcode, `"${product.name}" in Products`);
    for (const pack of existingPacks) users.set(text(pack.barcode), `the ${pack.name} of "${pack.product_name}" in Products`);
    for (const group of newGroups) {
      if (group.product.barcode && !users.has(group.product.barcode)) users.set(group.product.barcode, `"${group.product.name}" in row ${group.rows[0].row}`);
    }
    for (const group of newGroups) {
      const first = group.rows[0];
      const packUser = group.product.barcode && existingPacks.find((pack) => text(pack.barcode) === group.product.barcode);
      if (packUser) first.errors.push(`Barcode ${group.product.barcode} is already used by the ${packUser.name} of "${packUser.product_name}" in Products`);
      for (const pack of group.product.packs) {
        if (!pack.barcode) continue;
        const user = users.get(pack.barcode);
        if (user) first.errors.push(`The barcode ${pack.barcode} of the ${pack.name} is already used by ${user}`);
        else users.set(pack.barcode, `the ${pack.name} of "${group.product.name}" in row ${first.row}`);
      }
    }
  }

  // Batches already in stock at this branch are skipped, so a second import
  // of the same file doesn't double the stock
  const matched = groups.filter((group) => group.existing && group.batches.size);
  if (matched.length && branchId) {
    const inStock = await db('inventory')
      .where('branch_id', branchId)
      .whereIn('product_id', matched.map((group) => group.existing.id))
      .select('product_id', 'batch_number');
    const taken = new Set(inStock.map((batch) => `${batch.product_id}|${text(batch.batch_number).toLowerCase()}`));
    for (const group of matched) {
      for (const [batchKey, row] of group.batches) {
        if (taken.has(`${group.existing.id}|${batchKey}`)) {
          row.warnings.push(`Batch ${row.stock.batch_number} of "${group.existing.name}" is already in stock, so it is not added again`);
          row.stock.skip = true;
        }
      }
    }
  }

  // Expired batches can't be sold, so adding one is an error (one already in
  // stock is skipped above, so re-importing an older file still works)
  for (const row of rows) {
    if (row.stock?.expired && !row.stock.skip) {
      row.errors.push(`This batch expired on ${row.stock.expiry_date}, so it can't be sold`);
    }
  }

  // A file saved by Excel on a PC set to month-first dates writes 5 January as
  // 1/5/2027. Unless a date like 6/30/2028 gives it away (monthFirst), it can't
  // be told apart from a day-first file, so warn when this PC is month first.
  if (pcMonthFirst && !monthFirst) {
    const ambiguous = rows.filter((row) => row.stock?.ambiguousDate && !row.stock.skip && !row.errors.length);
    if (ambiguous.length) {
      ambiguous[0].warnings.push(
        `${ambiguous.length} row(s) have expiry dates like 01/05/2027, which are read day first (1 May). ` +
          'If Excel saved this file on a PC with US date settings, they mean 5 January: check them, or type the dates day first in Text cells'
      );
    }
  }

  const errors = [];
  const warnings = [];
  for (const row of rows) {
    for (const message of row.errors) errors.push({ row: row.row, message });
    for (const message of row.warnings) warnings.push({ row: row.row, message });
  }

  const batches = groups.flatMap((group) => [...group.batches.values()].filter((row) => !row.stock.skip).map((row) => ({ group, row })));
  const summary = {
    rows: rows.length,
    productsToCreate: groups.filter((group) => !group.existing).length,
    productsExisting: groups.filter((group) => group.existing).length,
    packsToCreate: newGroups.reduce((total, group) => total + group.product.packs.length, 0),
    packPricesToSet: newGroups.reduce((total, group) => total + group.product.packs.filter((pack) => pack.selling_price !== null).length, 0),
    batchesToAdd: batches.length,
    batchesSkipped: groups.reduce((total, group) => total + [...group.batches.values()].filter((row) => row.stock.skip).length, 0),
    categoriesToCreate: [...newCategories.values()].map((category) => category.name),
    unitsToAdd: roundMoney(batches.reduce((total, { row }) => total + row.stock.quantity, 0)),
    stockValueAtCost: roundMoney(batches.reduce((total, { row }) => total + row.stock.quantity * row.stock.cost_price, 0)),
    errorRows: new Set(errors.map((error) => error.row)).size,
  };

  return { rows, groups, batches, newCategories: [...newCategories.values()], errors, warnings, summary };
}

/** What planning an import needs from the request (after its permission check) */
export function importContext(req) {
  return {
    organizationId: req.organizationId,
    branchId: req.branchId,
    canCreateCategories: hasPermission(req, 'products.manage_categories'),
    // The screen's PC shows dates month first (US region): see planImport
    pcMonthFirst: req.body?.pcMonthFirst === true,
  };
}

/**
 * Plan the import of these rows and check this user may do it, also on
 * "Check file": the new products within the plan's product limit, the pack
 * prices and stock permissions, a branch for the stock. The plan, or throws.
 */
export async function checkImport(database, req, rows, context = importContext(req)) {
  const plan = await planImport(database, rows, context);
  await assertWithinLimit(database, req.organizationId, 'products', plan.summary.productsToCreate);
  // A pack's own price, like on the product form (services/productPacks.js savePacks)
  if (plan.summary.packPricesToSet && !hasPermission(req, 'inventory.edit_prices')) {
    throw new ApiError(
      403,
      'FORBIDDEN',
      'Setting the price of a pack needs the "Change Selling Prices" permission. Leave the pack price columns empty, or ask an administrator to import the file.'
    );
  }
  if (plan.batches.length && !hasPermission(req, 'inventory.add_stock')) {
    throw new ApiError(
      403,
      'FORBIDDEN',
      'Your account can import products but not stock. Remove the quantities from the file, or ask an administrator to import it.'
    );
  }
  if (plan.batches.length && !req.branchId) {
    throw new ApiError(400, 'NO_BRANCH', 'Your account has no branch, so stock can\'t be added. Ask an administrator to set your branch.');
  }
  return plan;
}

/** The import's answer */
export const importReport = (plan, imported) => ({
  imported,
  summary: plan.summary,
  errors: plan.errors,
  warnings: plan.warnings,
});

function rowDiffers(first, later) {
  return ['generic_name', 'brand', 'category', 'unit_of_measure', 'description'].some(
    (key) => later[key] && first[key] && later[key].toLowerCase() !== first[key].toLowerCase()
  );
}

async function insertChunked(trx, table, records) {
  for (let i = 0; i < records.length; i += INSERT_CHUNK) {
    await trx(table).insert(records.slice(i, i + INSERT_CHUNK));
  }
}

/**
 * Write a plan with no errors. Must run inside a transaction (trx), right
 * after planImport() on the same transaction.
 */
export async function applyImport(trx, plan, { organizationId, branchId, userId, ipAddress, userAgent, fileName }) {
  const timestamp = now();
  const today = timestamp.slice(0, 10);

  await insertChunked(
    trx,
    'product_categories',
    plan.newCategories.map((category) => ({
      id: category.id,
      organization_id: organizationId,
      name: category.name,
      is_active: 1,
      created_at: timestamp,
      updated_at: timestamp,
    }))
  );

  const products = [];
  const barcodes = [];
  const packs = [];
  for (const group of plan.groups) {
    if (group.existing) {
      group.productId = group.existing.id;
      continue;
    }
    group.productId = generateId();
    const { product } = group;
    products.push({
      id: group.productId,
      organization_id: organizationId,
      category_id: group.category?.id || null,
      name: product.name,
      generic_name: product.generic_name,
      brand: product.brand,
      barcode: product.barcode,
      description: product.description,
      dosage_form: product.dosage_form,
      strength: product.strength,
      unit_of_measure: product.unit_of_measure,
      reorder_level: product.reorder_level,
      requires_prescription: product.requires_prescription ? 1 : 0,
      // Medicine class (1.5.0): the prescription-only column decides POM or OTC
      medicine_class: product.requires_prescription ? 'POM' : 'OTC',
      is_active: 1,
      created_at: timestamp,
      updated_at: timestamp,
    });
    if (product.barcode) {
      barcodes.push({ id: generateId(), product_id: group.productId, barcode: product.barcode, is_primary: 1, created_at: timestamp });
    }
    for (const pack of product.packs) {
      packs.push({
        id: generateId(),
        product_id: group.productId,
        name: pack.name,
        size: pack.size,
        barcode: pack.barcode,
        // Whole pesewas (readImportPacks); null: size x the batch's price
        selling_price: pack.selling_price === null ? null : toDb(pack.selling_price),
        created_at: timestamp,
        updated_at: timestamp,
      });
    }
  }
  await insertChunked(trx, 'products', products);
  await insertChunked(trx, 'product_barcodes', barcodes);
  await insertChunked(trx, 'product_packs', packs);

  const batches = [];
  const movements = [];
  for (const { group, row } of plan.batches) {
    const { stock } = row;
    batches.push({
      id: generateId(),
      branch_id: branchId,
      product_id: group.productId,
      batch_number: stock.batch_number,
      expiry_date: stock.expiry_date,
      quantity_in_stock: stock.quantity,
      // The file's prices are read in cedis (parseMoney above); stored as money
      cost_price: toDb(toPesewas(stock.cost_price ?? 0)),
      selling_price: toDb(toPesewas(stock.selling_price ?? 0)),
      date_received: today,
      is_active: 1,
      created_at: timestamp,
      updated_at: timestamp,
    });
    movements.push({
      id: generateId(),
      branch_id: branchId,
      product_id: group.productId,
      batch_number: stock.batch_number,
      movement_type: 'in',
      quantity: stock.quantity,
      previous_quantity: 0,
      new_quantity: stock.quantity,
      reference_type: 'opening_stock',
      reason: 'Opening stock (CSV import)',
      created_by: userId,
      created_at: timestamp,
    });
  }
  await insertChunked(trx, 'inventory', batches);
  await insertChunked(trx, 'stock_movements', movements);

  const { summary } = plan;
  await createAuditLog(trx, {
    organizationId,
    userId,
    branchId,
    entityType: 'product',
    action: 'import',
    description:
      `Imported products from ${fileName || 'a CSV file'}: ${summary.productsToCreate} new, ` +
      `${summary.batchesToAdd} stock batches (${summary.unitsToAdd} units)`,
    newValues: {
      fileName: fileName || null,
      productsCreated: summary.productsToCreate,
      productsExisting: summary.productsExisting,
      packsCreated: summary.packsToCreate,
      batchesAdded: summary.batchesToAdd,
      batchesSkipped: summary.batchesSkipped,
      categoriesCreated: summary.categoriesToCreate,
      unitsAdded: summary.unitsToAdd,
    },
    ipAddress,
    userAgent,
  });
}
