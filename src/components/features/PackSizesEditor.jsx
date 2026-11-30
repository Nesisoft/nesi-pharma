import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/common';
import { MAX_PACKS } from '@/utils/packSizes';

const inputClass =
  'w-full px-2 py-1.5 text-sm border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-60';

let nextKey = 0;
/** A new row of the editor ({ key, id, name, size, selling_price, barcode }, text fields) */
export const packRow = (pack = {}) => ({
  key: `pack-${(nextKey += 1)}`,
  id: pack.id || null,
  name: pack.name || '',
  size: pack.size ? String(pack.size) : '',
  selling_price: pack.selling_price === null || pack.selling_price === undefined ? '' : String(pack.selling_price),
  barcode: pack.barcode || '',
});

/** The rows as the products API takes them (`packs`) */
export const packsForApi = (rows) =>
  rows.map((row) => ({
    ...(row.id ? { id: row.id } : {}),
    name: row.name.trim(),
    size: Number(row.size),
    selling_price: row.selling_price === '' ? null : row.selling_price,
    barcode: row.barcode.trim() || null,
  }));

/**
 * The pack sizes of a product (1.5.0): bigger units it is also sold, received
 * and ordered in, each holding `size` of its unit of measure. A blank price
 * means size x the batch's price; prices need the Change Selling Prices
 * permission (canEditPrices), like a batch's.
 */
export const PackSizesEditor = ({ rows, onChange, unitName, canEditPrices }) => {
  const update = (key, field, value) => onChange(rows.map((row) => (row.key === key ? { ...row, [field]: value } : row)));
  const unit = unitName || 'unit';

  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-3" data-testid="pack-sizes">
      <div className="flex items-center justify-between mb-2">
        <div>
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">Pack sizes</p>
          <p className="text-xs text-slate-500">
            Stock is counted in {unit}. Add the packs it is also sold, received and ordered in, such as a Strip of 10.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          icon={Plus}
          disabled={rows.length >= MAX_PACKS}
          onClick={() => onChange([...rows, packRow()])}
        >
          Add Pack
        </Button>
      </div>
      {rows.length > 0 && (
        <div className="space-y-2">
          <div className="grid grid-cols-12 gap-2 text-xs font-medium text-slate-500">
            <span className="col-span-3">Name</span>
            <span className="col-span-2">Holds ({unit})</span>
            <span className="col-span-3">Price (blank: worked out)</span>
            <span className="col-span-3">Barcode</span>
          </div>
          {rows.map((row, index) => (
            <div key={row.key} className="grid grid-cols-12 gap-2 items-center">
              <input
                aria-label={`Pack ${index + 1} name`}
                className={`${inputClass} col-span-3`}
                value={row.name}
                placeholder="Strip"
                maxLength={50}
                onChange={(e) => update(row.key, 'name', e.target.value)}
              />
              <input
                aria-label={`Pack ${index + 1} holds`}
                className={`${inputClass} col-span-2`}
                type="number"
                min="2"
                step="1"
                value={row.size}
                placeholder="10"
                onChange={(e) => update(row.key, 'size', e.target.value)}
              />
              <input
                aria-label={`Pack ${index + 1} price`}
                className={`${inputClass} col-span-3`}
                type="number"
                min="0.01"
                step="0.01"
                value={row.selling_price}
                placeholder={row.size ? `${row.size} x batch price` : ''}
                disabled={!canEditPrices}
                title={canEditPrices ? undefined : 'Setting a pack price needs the Change Selling Prices permission'}
                onChange={(e) => update(row.key, 'selling_price', e.target.value)}
              />
              <input
                aria-label={`Pack ${index + 1} barcode`}
                className={`${inputClass} col-span-3`}
                value={row.barcode}
                onChange={(e) => update(row.key, 'barcode', e.target.value)}
              />
              <button
                type="button"
                title={`Remove ${row.name || `pack ${index + 1}`}`}
                className="col-span-1 p-1.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30 rounded justify-self-center"
                onClick={() => onChange(rows.filter((other) => other.key !== row.key))}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
