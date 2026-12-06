import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/common';
import { MAX_PACKS, packRow } from '@/utils/packSizes';

const inputClass =
  'w-full px-2 py-1.5 text-sm border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-60';

/**
 * The pack sizes of a product (1.5.0): bigger units it is also sold, received
 * and ordered in, each holding `size` of its unit of measure. A blank price
 * means size x the batch's price; prices need the Change Selling Prices
 * permission (canEditPrices), like a batch's.
 *
 * branchName (pharmacies with several branches, 2026-12-04): a column for
 * the price at the user's own branch, which replaces the pharmacy's price
 * there only; blank, the branch sells at the pharmacy's price.
 */
export const PackSizesEditor = ({ rows, onChange, unitName, canEditPrices, branchName = null }) => {
  const update = (key, field, value) => onChange(rows.map((row) => (row.key === key ? { ...row, [field]: value } : row)));
  const unit = unitName || 'unit';
  const branch = Boolean(branchName);
  // 12 columns: with the branch's price, the price and barcode give up one each
  const priceSpan = branch ? 'col-span-2' : 'col-span-3';
  const barcodeSpan = branch ? 'col-span-2' : 'col-span-3';
  const noPriceTitle = canEditPrices ? undefined : 'Setting a pack price needs the Change Selling Prices permission';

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
            <span className={priceSpan}>{branch ? 'Pharmacy price' : 'Price (blank: worked out)'}</span>
            {branch && <span className="col-span-2">Price at {branchName}</span>}
            <span className={barcodeSpan}>Barcode</span>
          </div>
          {branch && (
            <p className="text-xs text-slate-500">
              A blank pharmacy price is worked out from the batch&apos;s price. A price at {branchName} is used at
              that branch only; blank, it sells at the pharmacy price.
            </p>
          )}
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
                className={`${inputClass} ${priceSpan}`}
                type="number"
                min="0.01"
                step="0.01"
                value={row.selling_price}
                placeholder={row.size ? `${row.size} x batch price` : ''}
                disabled={!canEditPrices}
                title={noPriceTitle}
                onChange={(e) => update(row.key, 'selling_price', e.target.value)}
              />
              {branch && (
                <input
                  aria-label={`Pack ${index + 1} price at ${branchName}`}
                  className={`${inputClass} col-span-2`}
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={row.branch_price ?? ''}
                  placeholder={row.selling_price || 'Pharmacy price'}
                  disabled={!canEditPrices}
                  title={noPriceTitle}
                  onChange={(e) => update(row.key, 'branch_price', e.target.value)}
                />
              )}
              <input
                aria-label={`Pack ${index + 1} barcode`}
                className={`${inputClass} ${barcodeSpan}`}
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
