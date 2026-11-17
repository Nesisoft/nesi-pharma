import React, { useState } from 'react';
import { Check, ChevronDown, ChevronRight, Crown, Info, Key, RefreshCw, Star, X, Zap } from 'lucide-react';
import { Card, Badge, Button } from '@/components/common';

const PLAN_ICONS = { enterprise: Crown, professional: Zap, standard: Star };
const PLAN_COLORS = {
  enterprise: 'text-purple-600 bg-purple-100',
  professional: 'text-amber-600 bg-amber-100',
  standard: 'text-blue-600 bg-blue-100',
};
// Tailwind needs whole class names
const GRID_COLUMNS = { 1: 'lg:grid-cols-1', 2: 'lg:grid-cols-2', 3: 'lg:grid-cols-3' };

function limitText(value, one, many) {
  if (value === -1) return `Unlimited ${many}`;
  if (value === null || value === undefined) return null;
  return `${value.toLocaleString()} ${value === 1 ? one : many}`;
}

function sourceNotice(comparison, refreshing) {
  if (comparison.source === 'server') return null;
  // Not known yet whether the server can be reached
  if (refreshing) return 'Checking the licence server for the latest plans…';
  if (comparison.source === 'cache') {
    const when = comparison.fetchedAt ? new Date(comparison.fetchedAt).toLocaleDateString() : 'earlier';
    return `The licence server couldn't be reached, so these are the plans as of ${when}.`;
  }
  if (comparison.source === 'builtin') {
    const recorded = comparison.fetchedAt ? new Date(comparison.fetchedAt) : null;
    const when = recorded && !Number.isNaN(recorded.getTime()) ? ` as of ${recorded.toLocaleDateString()}` : '';
    return `The licence server couldn't be reached, so these are the plans built into the app${when}. The plans on offer may have changed since.`;
  }
  return null;
}

/**
 * Settings > License: the plans on offer and what each includes. The data
 * comes from src/services/plans.js (the admin platform's plans).
 * license: this PC's licence, as getCurrentLicense() gives it. Its plan is
 * planCode: custom plans (e.g. GOLD_TIER) have the legacy tier basic.
 */
export function PlanComparison({ comparison, license, onRefresh, refreshing = false }) {
  const [expanded, setExpanded] = useState({});
  const { plans, groups } = comparison;
  const current = String(license?.planCode || license?.tier || '').toLowerCase();
  const notice = sourceNotice(comparison, refreshing);
  const firstPlan = plans[0];

  return (
    <>
      {notice && refreshing && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-4 py-3 text-sm text-slate-600 dark:text-slate-300"
        >
          <RefreshCw className="w-4 h-4 flex-shrink-0 animate-spin" />
          {notice}
        </div>
      )}
      {notice && !refreshing && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 px-4 py-3 text-sm text-amber-900 dark:text-amber-100">
          <span className="flex items-center gap-2">
            <Info className="w-4 h-4 flex-shrink-0" />
            {notice}
          </span>
          {onRefresh && (
            <Button variant="secondary" size="sm" icon={RefreshCw} onClick={onRefresh}>
              Try again
            </Button>
          )}
        </div>
      )}

      <Card title="Available Plans" subtitle="Compare what each plan includes">
        <div className={`grid grid-cols-1 md:grid-cols-2 ${GRID_COLUMNS[plans.length] || 'lg:grid-cols-4'} gap-4`}>
          {plans.map((plan) => {
            const PlanIcon = PLAN_ICONS[plan.id] || Key;
            const isCurrent = current === plan.id;
            const limits = [
              limitText(plan.limits.users, 'user', 'users'),
              limitText(plan.limits.branches, 'branch', 'branches'),
              limitText(plan.limits.products, 'product', 'products'),
            ].filter(Boolean);
            return (
              <div
                key={plan.id}
                data-testid={`plan-${plan.id}`}
                className={`bg-slate-50 dark:bg-slate-800 p-4 rounded-lg border-2 ${
                  isCurrent ? 'border-blue-500' : 'border-slate-200 dark:border-slate-700'
                }`}
              >
                <div className="flex items-center space-x-2 mb-3">
                  <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${PLAN_COLORS[plan.id] || 'text-slate-600 bg-slate-100'}`}>
                    <PlanIcon className="w-4 h-4" />
                  </div>
                  <h4 className="font-semibold text-slate-900 dark:text-white">{plan.name}</h4>
                </div>
                {plan.description && <p className="text-sm text-slate-600 dark:text-slate-300 mb-3">{plan.description}</p>}
                <ul className="space-y-2">
                  {limits.map((text) => (
                    <li key={text} className="flex items-center text-sm text-slate-700 dark:text-slate-200">
                      <Check className="w-4 h-4 text-green-500 mr-2" />
                      {text}
                    </li>
                  ))}
                </ul>
                {isCurrent && (
                  <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-700">
                    <Badge variant="primary" size="sm">Current Plan</Badge>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </Card>

      <Card title="Feature Comparison" subtitle="Which features each plan includes. Click a group to see its features.">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-slate-100 dark:bg-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300">
                <th scope="col" className="text-left px-4 py-2 rounded-l-lg">Feature</th>
                {plans.map((plan, index) => (
                  <th key={plan.id} scope="col" className={`px-2 py-2 text-center ${index === plans.length - 1 ? 'rounded-r-lg' : ''}`}>
                    {plan.name}
                  </th>
                ))}
              </tr>
            </thead>
            {groups.map((group) => {
              const isOpen = Boolean(expanded[group.id]);
              const inFirst = firstPlan ? group.features.filter((f) => f.byPlan[firstPlan.id]).length : 0;
              const total = group.features.length;
              return (
                <tbody key={group.id} className="border-b border-slate-200 dark:border-slate-700">
                  <tr>
                    <th scope="rowgroup" colSpan={plans.length + 1} className="p-0 font-normal">
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={() => setExpanded((prev) => ({ ...prev, [group.id]: !prev[group.id] }))}
                        className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        <span>
                          <span className="block font-medium text-slate-900 dark:text-white">{group.name}</span>
                          <span className="block text-xs text-slate-500 dark:text-slate-400">
                            {group.description ? `${group.description} · ` : ''}
                            {total} feature{total === 1 ? '' : 's'}
                          </span>
                        </span>
                        <span className="flex items-center gap-3">
                          {firstPlan && (
                            <Badge variant={inFirst === total ? 'success' : inFirst > 0 ? 'warning' : 'gray'} size="sm">
                              {inFirst === total
                                ? `All in ${firstPlan.name}`
                                : inFirst > 0
                                  ? `${inFirst}/${total} in ${firstPlan.name}`
                                  : `Not in ${firstPlan.name}`}
                            </Badge>
                          )}
                          {isOpen ? <ChevronDown className="w-5 h-5 text-slate-400" /> : <ChevronRight className="w-5 h-5 text-slate-400" />}
                        </span>
                      </button>
                    </th>
                  </tr>
                  {isOpen &&
                    group.features.map((feature) => (
                      <tr key={feature.key || feature.name} className="border-t border-slate-100 dark:border-slate-700">
                        <td className="px-4 py-3">
                          <p className="font-medium text-slate-900 dark:text-white">{feature.name}</p>
                          {feature.description && <p className="text-xs text-slate-500 dark:text-slate-400">{feature.description}</p>}
                          {feature.note && <p className="text-xs text-blue-600 dark:text-blue-400 mt-1">{feature.note}</p>}
                        </td>
                        {plans.map((plan) => (
                          <td key={plan.id} className="px-2 py-3 text-center">
                            {feature.byPlan[plan.id] ? (
                              <Check className="w-5 h-5 text-green-500 inline" aria-label={`Included in ${plan.name}`} />
                            ) : (
                              <X className="w-5 h-5 text-slate-300 dark:text-slate-600 inline" aria-label={`Not in ${plan.name}`} />
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                </tbody>
              );
            })}
          </table>
        </div>
      </Card>
    </>
  );
}

export default PlanComparison;
