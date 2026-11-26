import React from 'react';
import { DENOMINATIONS, countTotal } from '@/utils/denominations';
import { formatCurrency, fromPesewas } from '@/utils/money';

/**
 * Count a drawer by notes and coins (1.5.0): one box per note or coin, the
 * line totals and the total. counts: { id: text typed }.
 */
export function DenominationCount({ counts, onChange, disabled = false }) {
  const set = (id, value) => onChange({ ...counts, [id]: value.replace(/[^\d]/g, '') });
  const groups = [
    { title: 'Notes', items: DENOMINATIONS.filter((d) => d.kind === 'note') },
    { title: 'Coins', items: DENOMINATIONS.filter((d) => d.kind === 'coin') },
  ];
  return (
    <div className="space-y-3" data-testid="denomination-count">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {groups.map((group) => (
          <div key={group.title}>
            <p className="text-xs font-semibold uppercase text-slate-500 mb-2">{group.title}</p>
            <div className="space-y-1.5">
              {group.items.map((denomination) => {
                const pieces = Number(counts[denomination.id]) || 0;
                return (
                  <div key={denomination.id} className="flex items-center gap-2 text-sm">
                    <span className="w-16 text-slate-700 dark:text-slate-200">{denomination.label}</span>
                    <span className="text-slate-400">x</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={counts[denomination.id] ?? ''}
                      onChange={(e) => set(denomination.id, e.target.value)}
                      disabled={disabled}
                      aria-label={`${denomination.label} ${denomination.kind}s`}
                      data-denomination={denomination.id}
                      className="w-16 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2 py-1 text-right"
                    />
                    <span className="ml-auto text-slate-600 dark:text-slate-300">
                      {pieces > 0 ? formatCurrency(fromPesewas(pieces * denomination.pesewas)) : ''}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="flex justify-between border-t border-slate-200 dark:border-slate-700 pt-2 font-semibold">
        <span>Total counted</span>
        <span data-testid="denomination-total">{formatCurrency(fromPesewas(countTotal(counts)))}</span>
      </div>
    </div>
  );
}

export default DenominationCount;
