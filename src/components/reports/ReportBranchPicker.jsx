import React from 'react';
import { Store } from 'lucide-react';
import { ALL_BRANCHES } from '@/utils/branchScope';

/**
 * Which branch the Dashboard or Reports show, on the cloud
 * (hooks/useReportBranch.js): every branch added up, or one. Nothing when the
 * user can't pick.
 */
export default function ReportBranchPicker({ branch, setBranch, branches, canPick }) {
  if (!canPick) return null;
  return (
    <div className="relative flex items-center">
      <Store className="absolute left-3 w-4 h-4 text-slate-500 pointer-events-none" />
      <select
        aria-label="Branch"
        value={branch || ALL_BRANCHES}
        onChange={(e) => setBranch(e.target.value)}
        className="pl-9 pr-4 py-2.5 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
      >
        <option value={ALL_BRANCHES}>All branches</option>
        {branches.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </select>
    </div>
  );
}
