/**
 * Migration: pack sizes (1.5.0; owner's decisions)
 *
 * Stock stays counted in each product's smallest unit, its unit of measure
 * (a tablet). product_packs are the bigger units it is also sold, received
 * and ordered in: a Strip of 10, a Pack of 100 (size = how many of the
 * smallest unit one holds). A pack can have a barcode of its own (scanning
 * it sells one pack) and a price of its own for every batch (selling_price,
 * whole pesewas); without one it costs size x the batch's price.
 *
 * The lines that can be in packs keep which pack (pack_id, null for the
 * smallest unit) and, as it was then, its name and size (pack_name,
 * pack_size; 1 for the smallest unit):
 * - sale_items: quantity stays in the smallest unit (stock, reports,
 *   prescriptions and refunds count it); unit_price is the price of one of
 *   the line's units (one pack), so quantity / pack_size packs x unit_price
 *   is the line's gross.
 * - purchase_order_items, goods_receipt_items, supplier_invoice_items: the
 *   quantities and unit costs are per pack, as the supplier invoices them;
 *   a posted receipt puts quantity x pack_size into stock.
 *
 * Money in whole pesewas (migration 029): product_packs.selling_price gets
 * the guard triggers.
 */
const MONEY = { product_packs: ['selling_price'] };

const LINE_TABLES = ['sale_items', 'purchase_order_items', 'goods_receipt_items', 'supplier_invoice_items'];

function guardStatements(table, columns) {
  const notWhole = columns
    .map((column) => `(NEW.${column} IS NOT NULL AND (typeof(NEW.${column}) NOT IN ('integer', 'real') OR NEW.${column} <> ROUND(NEW.${column})))`)
    .join(' OR ');
  const body = `WHEN ${notWhole} BEGIN SELECT RAISE(ABORT, 'MONEY_NOT_PESEWAS'); END`;
  return [
    `DROP TRIGGER IF EXISTS money_whole_pesewas_${table}_insert`,
    `DROP TRIGGER IF EXISTS money_whole_pesewas_${table}_update`,
    `CREATE TRIGGER money_whole_pesewas_${table}_insert BEFORE INSERT ON ${table} ${body}`,
    `CREATE TRIGGER money_whole_pesewas_${table}_update BEFORE UPDATE OF ${columns.join(', ')} ON ${table} ${body}`,
  ];
}

async function addColumn(knex, table, column, build) {
  if (!(await knex.schema.hasColumn(table, column))) {
    await knex.schema.alterTable(table, (t) => build(t));
  }
}

export async function up(knex) {
  if (!(await knex.schema.hasTable('product_packs'))) {
    await knex.schema.createTable('product_packs', (table) => {
      table.string('id', 36).primary();
      table.string('product_id', 36).notNullable();
      table.string('name', 50).notNullable();
      // How many of the product's smallest unit one pack holds (2 or more)
      table.integer('size').notNullable();
      table.string('barcode', 100);
      // Whole pesewas; null: size x the batch's price
      table.decimal('selling_price', 12, 2);
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index('product_id');
      table.index('barcode');
    });
  }

  for (const table of LINE_TABLES) {
    await addColumn(knex, table, 'pack_id', (t) => t.string('pack_id', 36));
    await addColumn(knex, table, 'pack_name', (t) => t.string('pack_name', 50));
    await addColumn(knex, table, 'pack_size', (t) => t.integer('pack_size').notNullable().defaultTo(1));
  }

  for (const [table, columns] of Object.entries(MONEY)) {
    for (const statement of guardStatements(table, columns)) await knex.raw(statement);
  }
}

export async function down(knex) {
  for (const table of Object.keys(MONEY)) {
    await knex.raw(`DROP TRIGGER IF EXISTS money_whole_pesewas_${table}_insert`);
    await knex.raw(`DROP TRIGGER IF EXISTS money_whole_pesewas_${table}_update`);
  }
  for (const table of LINE_TABLES) {
    for (const column of ['pack_size', 'pack_name', 'pack_id']) {
      if (await knex.schema.hasColumn(table, column)) {
        await knex.schema.alterTable(table, (t) => t.dropColumn(column));
      }
    }
  }
  await knex.schema.dropTableIfExists('product_packs');
}
