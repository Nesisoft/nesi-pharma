/**
 * Medicine classes in the catalogue and at the till (1.5.0,
 * constants/medicineClasses.js, migration 041).
 *
 * Owner's decision (to be confirmed by a pharmacist): a sale with
 * prescription-only (POM) or controlled items needs a prescription linked to
 * the sale that lists them, or a pharmacist; one with pharmacy medicines (P)
 * needs a pharmacist. A seller with prescriptions.dispense is a pharmacist
 * (their sale records them); anyone else gets a pharmacist's approval at the
 * till (services/approvals.js, action 'pharmacist', their own password).
 */
import { ApiError } from '../utils/helpers.js';
import { MEDICINE_CLASSES, DEFAULT_MEDICINE_CLASS, STORAGE_CONDITIONS, needsPharmacist, needsPrescriptionOrPharmacist } from '../constants/medicineClasses.js';

const isOn = (value) => value === true || value === 1 || value === '1' || value === 'true';

function text(value, label, max) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string') throw new ApiError(400, 'VALIDATION_ERROR', `${label} must be text`);
  return value.trim().slice(0, max) || null;
}

/**
 * The class and catalogue fields a product create (existing: null) or update
 * sends, checked: { medicine_class, requires_prescription, controlled_drug,
 * manufacturer, fda_registration_number, storage_condition }, leaving out
 * what wasn't sent (on an update). requires_prescription alone (older
 * screens) sets POM, or takes POM away.
 */
export function classFieldsFrom(body, existing = null) {
  const fields = {};
  if (body.medicine_class !== undefined && body.medicine_class !== null && body.medicine_class !== '') {
    const medicineClass = String(body.medicine_class).toUpperCase();
    if (!MEDICINE_CLASSES[medicineClass]) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'The class must be POM, P or OTC');
    }
    fields.medicine_class = medicineClass;
  } else if (body.requires_prescription !== undefined) {
    if (isOn(body.requires_prescription)) fields.medicine_class = 'POM';
    else if (!existing || existing.medicine_class === 'POM') fields.medicine_class = DEFAULT_MEDICINE_CLASS;
  } else if (!existing) {
    fields.medicine_class = DEFAULT_MEDICINE_CLASS;
  }
  if (fields.medicine_class) fields.requires_prescription = fields.medicine_class === 'POM' ? 1 : 0;

  if (body.controlled_drug !== undefined) fields.controlled_drug = isOn(body.controlled_drug) ? 1 : 0;
  else if (!existing) fields.controlled_drug = 0;

  const manufacturer = text(body.manufacturer, 'The manufacturer', 200);
  if (manufacturer !== undefined) fields.manufacturer = manufacturer;
  const registration = text(body.fda_registration_number, 'The FDA registration number', 100);
  if (registration !== undefined) fields.fda_registration_number = registration;
  if (body.storage_condition !== undefined) {
    const storage = body.storage_condition === null || body.storage_condition === '' ? null : String(body.storage_condition);
    if (storage !== null && !STORAGE_CONDITIONS[storage]) {
      throw new ApiError(400, 'VALIDATION_ERROR', `Storage must be one of: ${Object.keys(STORAGE_CONDITIONS).join(', ')}`);
    }
    fields.storage_condition = storage;
  }
  return fields;
}

/** The products a prescription of the organization lists (a Set of ids); 400 if it isn't one */
export async function prescribedProducts(trx, req, prescriptionId) {
  const prescription = await trx('prescriptions').where({ id: String(prescriptionId), organization_id: req.organizationId }).first('id');
  if (!prescription) throw new ApiError(400, 'PRESCRIPTION_NOT_FOUND', 'That prescription is not one of your pharmacy\'s');
  const rows = await trx('prescription_items').where('prescription_id', prescription.id).select('product_id');
  return new Set(rows.map((row) => row.product_id));
}

/**
 * Of a sale's priced lines (each with batch.medicine_class and
 * batch.controlled_drug), the product names that need a pharmacist: POM and
 * controlled ones the linked prescription doesn't list (`covered`), and P
 * ones. Empty when the sale needs none.
 */
export function linesNeedingPharmacist(lines, covered = new Set()) {
  const names = [];
  for (const line of lines) {
    const product = line.batch;
    const restricted = needsPrescriptionOrPharmacist(product) && !covered.has(line.product_id);
    const pharmacyOnly = !needsPrescriptionOrPharmacist(product) && needsPharmacist(product);
    if (restricted || pharmacyOnly) names.push(product.product_name);
  }
  return [...new Set(names)];
}
