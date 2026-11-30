/**
 * Migration: dispensing prescriptions (1.5.0)
 *
 * prescriptions: status (pending | partial | dispensed | cancelled),
 * valid_until (optional local day; after it the till refuses to dispense),
 * cancel_reason, cancelled_by, cancelled_at, updated_at; and what the
 * Prescriptions form already asked for but had nowhere to keep:
 * prescription_date (the day the prescriber wrote it), hospital_clinic,
 * prescriber_phone, and patient_name / patient_phone for a patient who isn't
 * a customer.
 * prescription_items.quantity_dispensed: how much of the item has been
 * dispensed at the till (services/prescriptionDispensing.js); refunds give it
 * back.
 *
 * Existing prescriptions start pending with nothing dispensed (before 1.5.0
 * nothing recorded dispensing).
 */
async function addColumn(knex, table, column, build) {
  if (!(await knex.schema.hasColumn(table, column))) {
    await knex.schema.alterTable(table, (t) => build(t));
  }
}

export async function up(knex) {
  await addColumn(knex, 'prescriptions', 'status', (t) => t.string('status', 20).notNullable().defaultTo('pending'));
  await addColumn(knex, 'prescriptions', 'valid_until', (t) => t.date('valid_until'));
  await addColumn(knex, 'prescriptions', 'cancel_reason', (t) => t.text('cancel_reason'));
  await addColumn(knex, 'prescriptions', 'cancelled_by', (t) => t.string('cancelled_by', 36));
  await addColumn(knex, 'prescriptions', 'cancelled_at', (t) => t.datetime('cancelled_at'));
  await addColumn(knex, 'prescriptions', 'updated_at', (t) => t.datetime('updated_at'));
  await addColumn(knex, 'prescriptions', 'prescription_date', (t) => t.date('prescription_date'));
  await addColumn(knex, 'prescriptions', 'hospital_clinic', (t) => t.string('hospital_clinic', 200));
  await addColumn(knex, 'prescriptions', 'prescriber_phone', (t) => t.string('prescriber_phone', 50));
  await addColumn(knex, 'prescriptions', 'patient_name', (t) => t.string('patient_name', 200));
  await addColumn(knex, 'prescriptions', 'patient_phone', (t) => t.string('patient_phone', 50));
  await addColumn(knex, 'prescription_items', 'quantity_dispensed', (t) => t.decimal('quantity_dispensed', 10, 2).notNullable().defaultTo(0));
  await knex.raw('CREATE INDEX IF NOT EXISTS prescriptions_org_status ON prescriptions (organization_id, status)');
}

export async function down(knex) {
  await knex.raw('DROP INDEX IF EXISTS prescriptions_org_status');
  for (const [table, columns] of [
    ['prescription_items', ['quantity_dispensed']],
    ['prescriptions', ['patient_phone', 'patient_name', 'prescriber_phone', 'hospital_clinic', 'prescription_date', 'updated_at', 'cancelled_at', 'cancelled_by', 'cancel_reason', 'valid_until', 'status']],
  ]) {
    for (const column of columns) {
      if (await knex.schema.hasColumn(table, column)) {
        await knex.schema.alterTable(table, (t) => t.dropColumn(column));
      }
    }
  }
}
