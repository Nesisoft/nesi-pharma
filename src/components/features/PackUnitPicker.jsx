import React from 'react';
import { unitNameOf, unitOptions } from '@/utils/packSizes';

/** What a form row keeps of a chosen product to offer its packs */
export const packFieldsOf = (product) => ({
  unit_of_measure: product?.unit_of_measure || '',
  packs: product?.packs || [],
});

/**
 * Which unit a receiving or ordering line counts (pack sizes, 1.5.0): the
 * product's smallest unit, or one of its packs, with what that puts into stock.
 * product: { unit_of_measure, packs }; packId: '' for the smallest unit.
 * withSellingPrice: the line also has a selling price (always per unit).
 */
export const PackUnitPicker = ({ label = 'Received in', product, packId, quantity, onChange, withSellingPrice = true, className = 'col-span-12' }) => {
  const pack = (product?.packs || []).find((row) => row.id === packId) || null;
  const unit = unitNameOf(product);
  const count = Number(quantity);
  return (
    <div className={`${className} flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-300`} data-testid="pack-unit">
      <span>{label}</span>
      <select
        aria-label={label}
        value={packId || ''}
        onChange={(e) => onChange(e.target.value)}
        className="rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100 px-1.5 py-0.5"
      >
        {unitOptions(product).map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
      {pack && (
        <span>
          {count > 0 ? `${count} x ${pack.size} = ${count * pack.size} ${unit}. ` : ''}
          The quantity and cost are per {pack.name}{withSellingPrice ? `; the selling price is per ${unit}` : ''}.
        </span>
      )}
    </div>
  );
};
