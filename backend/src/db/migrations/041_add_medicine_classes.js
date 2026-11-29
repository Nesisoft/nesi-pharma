/**
 * Migration: medicine classes and catalogue details (1.5.0)
 *
 * products:
 * - medicine_class: POM (prescription-only), P (pharmacy medicine) or OTC
 *   (constants/medicineClasses.js). Products marked requires_prescription
 *   become POM, the others OTC. requires_prescription is kept equal to
 *   "class is POM" for older screens and filters.
 * - controlled_drug: 1 for narcotics and psychotropics (sold like POM).
 * - manufacturer, fda_registration_number (Ghana FDA), storage_condition
 *   (room | cool | fridge | freezer).
 *
 * sales.pharmacist_approved_by: the pharmacist who allowed a sale of
 * prescription-only, controlled or pharmacy medicines (the seller when they
 * are one, else the pharmacist who approved it at the till).
 */
async function addColumn(knex, table, column, build) {
  if (!(await knex.schema.hasColumn(table, column))) {
    await knex.schema.alterTable(table, (t) => build(t));
  }
}

export async function up(knex) {
  await addColumn(knex, 'products', 'medicine_class', (t) => t.string('medicine_class', 10).notNullable().defaultTo('OTC'));
  await addColumn(knex, 'products', 'controlled_drug', (t) => t.integer('controlled_drug').notNullable().defaultTo(0));
  await addColumn(knex, 'products', 'manufacturer', (t) => t.string('manufacturer', 200));
  await addColumn(knex, 'products', 'fda_registration_number', (t) => t.string('fda_registration_number', 100));
  await addColumn(knex, 'products', 'storage_condition', (t) => t.string('storage_condition', 20));
  await knex('products').where('requires_prescription', 1).orWhere('requires_prescription', true).update({ medicine_class: 'POM' });

  await addColumn(knex, 'sales', 'pharmacist_approved_by', (t) => t.string('pharmacist_approved_by', 36));
}

export async function down(knex) {
  for (const [table, columns] of [
    ['sales', ['pharmacist_approved_by']],
    ['products', ['storage_condition', 'fda_registration_number', 'manufacturer', 'controlled_drug', 'medicine_class']],
  ]) {
    for (const column of columns) {
      if (await knex.schema.hasColumn(table, column)) {
        await knex.schema.alterTable(table, (t) => t.dropColumn(column));
      }
    }
  }
}
