import React from 'react';
import { MEDICINE_CLASSES } from '@/utils/medicineClasses';

const COLOURS = {
  POM: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-200',
  P: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
};

/**
 * A product's class as small badges: POM (red), P (amber), CD for a
 * controlled drug (purple); nothing for an OTC item unless showOtc.
 */
export function MedicineClassBadge({ product, showOtc = false }) {
  const medicineClass = product?.medicine_class || (product?.requires_prescription ? 'POM' : 'OTC');
  const controlled = product?.controlled_drug === true || Number(product?.controlled_drug) === 1;
  const showClass = medicineClass !== 'OTC' || showOtc;
  if (!showClass && !controlled) return null;
  return (
    <span className="inline-flex gap-1 align-middle" data-testid="medicine-class">
      {showClass && (
        <span
          title={MEDICINE_CLASSES[medicineClass]?.label}
          className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${COLOURS[medicineClass] || 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300'}`}
        >
          {MEDICINE_CLASSES[medicineClass]?.short || medicineClass}
        </span>
      )}
      {controlled && (
        <span title="Controlled drug" className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-200">
          CD
        </span>
      )}
    </span>
  );
}

export default MedicineClassBadge;
