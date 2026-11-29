/**
 * Who may supply a medicine (1.5.0; owner's decision, to be confirmed by a
 * pharmacist): Ghana's Pharmacy Act groups medicines by class.
 * Shared with the app (src/pages/Products.jsx, src/pages/POS.jsx): no imports.
 *
 * - POM, class A: prescription-only. Sold with a prescription linked to the
 *   sale, or with a pharmacist's approval.
 * - P, class B: pharmacy medicine, sold under a pharmacist's supervision: a
 *   pharmacist's approval when the seller isn't one.
 * - OTC, class C: over the counter.
 * A controlled drug (narcotics, psychotropics) is treated like POM whatever
 * its class.
 */

export const MEDICINE_CLASSES = Object.freeze({
  POM: { label: 'Prescription-only (POM)', short: 'POM', act: 'Class A' },
  P: { label: 'Pharmacy medicine (P)', short: 'P', act: 'Class B' },
  OTC: { label: 'Over the counter (OTC)', short: 'OTC', act: 'Class C' },
});

export const DEFAULT_MEDICINE_CLASS = 'OTC';

export const STORAGE_CONDITIONS = Object.freeze({
  room: 'Room temperature (below 30°C)',
  cool: 'Cool place (8-15°C)',
  fridge: 'Refrigerated (2-8°C)',
  freezer: 'Frozen',
});

const isOn = (value) => value === true || value === 1 || value === '1';

/** Does selling it need a prescription or a pharmacist? (POM, or a controlled drug) */
export function needsPrescriptionOrPharmacist(product) {
  return product?.medicine_class === 'POM' || isOn(product?.controlled_drug);
}

/** Does selling it need at least a pharmacist? (POM, P, or a controlled drug) */
export function needsPharmacist(product) {
  return needsPrescriptionOrPharmacist(product) || product?.medicine_class === 'P';
}
