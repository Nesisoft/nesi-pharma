import React from 'react';
import { Monitor, Cloud, AlertTriangle } from 'lucide-react';
import { Card, Badge } from '@/components/common';
import { formatCurrency } from '@/utils/money';

/**
 * The Branches report on the cloud's Reports page (cloud phase 4 step 2;
 * backend/src/services/branchesReport.js): every active branch side by side
 * for the period, with the totals. Profit and stock at cost come only when
 * the server sends them. Each branch says who keeps its figures: its PC, and
 * when the cloud last heard from it (a PC quiet for longer than the report's
 * quietAfterMinutes is marked), or the cloud itself. Choosing a branch's name
 * shows that branch's own reports (onShow). "Ago" is counted from the
 * server's time of the answer (asOf), the clock that wrote when each PC was
 * heard from.
 */

function heardText(lastSeenAt, now) {
  if (!lastSeenAt) return 'not heard from yet';
  const minutes = Math.floor((now - new Date(lastSeenAt).getTime()) / 60000);
  if (minutes < 1) return 'heard from just now';
  if (minutes < 60) return `heard from ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `heard from ${hours} h ago`;
  return `heard from ${new Date(lastSeenAt).toLocaleDateString()}`;
}

function quiet(lastSeenAt, quietAfterMinutes, now) {
  return !lastSeenAt || now - new Date(lastSeenAt).getTime() > quietAfterMinutes * 60000;
}

function KeptBy({ pcs, quietAfterMinutes, now }) {
  if (!pcs) return <span className="text-slate-400">-</span>;
  if (pcs.length === 0) {
    return (
      <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
        <Cloud className="w-4 h-4" />
        Works on the cloud
      </span>
    );
  }
  return (
    <div className="space-y-1">
      {pcs.map((pc, index) => {
        const late = quiet(pc.lastSeenAt, quietAfterMinutes, now);
        return (
          <div key={`${pc.name}-${index}`} className="flex items-center gap-1.5">
            {late ? <AlertTriangle className="w-4 h-4 text-amber-500" /> : <Monitor className="w-4 h-4 text-slate-500" />}
            <span>{pc.name || 'PC'}</span>
            <span className={`text-xs ${late ? 'text-amber-600 dark:text-amber-400' : 'text-slate-500'}`}>
              {heardText(pc.lastSeenAt, now)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Count({ value, variant }) {
  return value > 0 ? <Badge variant={variant}>{value}</Badge> : <span className="text-slate-400">0</span>;
}

export default function BranchesReport({ report, onShow }) {
  if (!report) return null;
  const { branches, totals, quietAfterMinutes = 60, asOf } = report;
  const now = Date.parse(asOf) || 0;
  const showProfit = 'profit' in (totals?.sales || {});
  const showCost = 'costValue' in (totals?.stock || {});
  const late = branches.filter((branch) => branch.pcs?.some((pc) => quiet(pc.lastSeenAt, quietAfterMinutes, now)));

  const cell = 'px-4 py-3 text-sm text-right whitespace-nowrap';
  const head = 'px-4 py-3 text-xs font-medium text-slate-600 dark:text-slate-300 uppercase tracking-wider text-right';
  const figures = (row) => (
    <>
      <td className={cell}>{row.sales.transactions}</td>
      <td className={cell}>{formatCurrency(row.sales.grossSales)}</td>
      <td className={cell}>{formatCurrency(row.sales.refunds)}</td>
      <td className={`${cell} font-semibold`}>{formatCurrency(row.sales.netSales)}</td>
      {showProfit && (
        <td className={cell}>
          {formatCurrency(row.sales.profit)}
          {row.sales.profitMargin !== null && row.sales.profitMargin !== undefined && (
            <span className="ml-1 text-xs text-slate-500">({row.sales.profitMargin}%)</span>
          )}
        </td>
      )}
      <td className={cell}>{formatCurrency(row.stock.retailValue)}</td>
      {showCost && <td className={cell}>{formatCurrency(row.stock.costValue)}</td>}
      <td className={cell}>
        <Count value={row.stock.lowStock} variant="warning" />
      </td>
      <td className={cell}>
        <Count value={row.stock.outOfStock} variant="danger" />
      </td>
      <td className={cell}>{row.openTills}</td>
    </>
  );

  return (
    <Card>
      <div className="mb-4">
        <h3 className="text-lg font-semibold text-slate-900 dark:text-white">Branches side by side</h3>
        <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
          Each branch&apos;s sales for the period and its stock now. A branch with its own PC is up to date as of when the
          cloud last heard from that PC.
        </p>
      </div>
      {late.length > 0 && (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20 p-3 text-sm text-amber-800 dark:text-amber-200">
          <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
          <span>
            Not heard from for over {quietAfterMinutes} minutes: {late.map((branch) => branch.name).join(', ')}. Their latest
            sales may not be here yet (no internet, Adurofie closed there, or its licence not activated).
          </span>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead className="bg-slate-50 dark:bg-slate-700 border-b border-slate-200 dark:border-slate-600">
            <tr>
              <th className={`${head} text-left`}>Branch</th>
              <th className={head}>Sales</th>
              <th className={head}>Gross</th>
              <th className={head}>Refunds</th>
              <th className={head}>Net</th>
              {showProfit && <th className={head}>Profit</th>}
              <th className={head}>Stock value</th>
              {showCost && <th className={head}>Stock at cost</th>}
              <th className={head}>Low stock</th>
              <th className={head}>Out of stock</th>
              <th className={head}>Open tills</th>
              <th className={`${head} text-left`}>Kept by</th>
            </tr>
          </thead>
          <tbody className="bg-white dark:bg-slate-800 divide-y divide-slate-200 dark:divide-slate-700 text-slate-900 dark:text-slate-100">
            {branches.map((branch) => (
              <tr key={branch.id}>
                <td className="px-4 py-3 text-sm">
                  <button
                    type="button"
                    className="font-medium text-blue-600 dark:text-blue-400 hover:underline"
                    title={`Show ${branch.name}'s reports`}
                    onClick={() => onShow?.(branch.id)}
                  >
                    {branch.name}
                  </button>
                  {branch.code && <span className="ml-1 text-xs text-slate-500">{branch.code}</span>}
                </td>
                {figures(branch)}
                <td className="px-4 py-3 text-sm">
                  <KeptBy pcs={branch.pcs} quietAfterMinutes={quietAfterMinutes} now={now} />
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="bg-slate-50 dark:bg-slate-700 border-t-2 border-slate-300 dark:border-slate-600 font-semibold text-slate-900 dark:text-slate-100">
            <tr>
              <td className="px-4 py-3 text-sm">All branches</td>
              {figures(totals)}
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
    </Card>
  );
}
