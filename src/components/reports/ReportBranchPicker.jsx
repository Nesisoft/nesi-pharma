import React from 'react';
import { Store } from 'lucide-react';
import { ALL_BRANCHES } from '@/utils/branchScope';

/**
 * Which branch a page shows, on the cloud (hooks/useBranchChoice.js): pass
 * what useReportBranch or useListBranch returns. The Dashboard and Reports
 * offer every branch added up; a list offers one branch at a time, the user's
 * own marked. Nothing when the user can't pick.
 */
export default function ReportBranchPicker({ branch, setBranch, branches, canPick, ownBranchId = null, allowAll = true }) {
  if (!canPick) return null;
  const ownListed = branches.some((b) => b.id === ownBranchId);
  const value = allowAll ? branch || ALL_BRANCHES : branch || (ownListed ? ownBranchId : '');
  return (
    <div className="relative flex items-center">
      <Store className="absolute left-3 w-4 h-4 text-slate-500 pointer-events-none" />
      <select
        aria-label="Branch"
        value={value}
        onChange={(e) => setBranch(e.target.value)}
        className="pl-9 pr-4 py-2.5 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
      >
        {allowAll && <option value={ALL_BRANCHES}>All branches</option>}
        {!allowAll && !ownListed && <option value="">Your own</option>}
        {branches.map((b) => (
          <option key={b.id} value={b.id}>
            {!allowAll && b.id === ownBranchId ? `${b.name} (yours)` : b.name}
          </option>
        ))}
      </select>
    </div>
  );
}

/** The picker of a list: one branch at a time (hooks/useListBranch.js) */
export function ListBranchPicker(props) {
  return <ReportBranchPicker {...props} allowAll={false} />;
}

/**
 * Above a list showing another branch than the user's own: it only shows.
 * `what` names the records ("sales", "stock").
 */
export function OtherBranchNotice({ branch, what }) {
  if (!branch) return null;
  return (
    <div
      role="status"
      className="flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 dark:border-blue-800 dark:bg-blue-900/20 p-3 text-sm text-blue-800 dark:text-blue-200"
    >
      <Store className="w-4 h-4 mt-0.5 flex-shrink-0" />
      <span>
        You&apos;re looking at {branch.name}&apos;s {what}. Changes to them are made at {branch.name}; choose your own
        branch to make changes here.
      </span>
    </div>
  );
}
