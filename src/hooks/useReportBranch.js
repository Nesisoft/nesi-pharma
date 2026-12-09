import { useEffect, useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { isCloud } from '@/api/cloud';
import { listActiveBranches } from '@/services/branches';
import { ALL_BRANCHES } from '@/utils/branchScope';

// The branch chosen last, kept for the next visit (Dashboard and Reports share it)
const STORAGE_KEY = 'report_branch';

function storedBranch() {
  try {
    return localStorage.getItem(STORAGE_KEY) || ALL_BRANCHES;
  } catch {
    return ALL_BRANCHES;
  }
}

/**
 * The branch the Dashboard and Reports show (cloud phase 4, owner's decisions
 * 2026-12-09). On the cloud, a user who may see every branch (admins and
 * reports.view_all_branches) of a pharmacy with more than one picks one
 * branch, or every branch added up (ALL_BRANCHES, the default). Elsewhere,
 * and for everyone else, the user's own branch: `branch` is null, and the
 * server picks it.
 *
 * { branch, setBranch, branches, canPick, ready }: wait for `ready` before
 * loading, so the reports aren't loaded for one branch and then again.
 */
export function useReportBranch() {
  const { hasPermission } = useAuth();
  const allowed = isCloud() && hasPermission('reports.view_all_branches');
  const [branches, setBranches] = useState(null); // null until loaded
  const [picked, setPicked] = useState(storedBranch);

  useEffect(() => {
    if (!allowed) return undefined;
    let current = true;
    listActiveBranches()
      .then((list) => {
        if (current) setBranches(list);
      })
      .catch(() => {
        if (current) setBranches([]);
      });
    return () => {
      current = false;
    };
  }, [allowed]);

  const canPick = Boolean(allowed && branches && branches.length > 1);
  // A branch chosen before that isn't one of the pharmacy's active branches
  // (another pharmacy's, closed since): every branch
  const known = picked === ALL_BRANCHES || Boolean(branches?.some((b) => b.id === picked));

  const setBranch = (value) => {
    try {
      localStorage.setItem(STORAGE_KEY, value);
    } catch {
      // Kept for this visit only
    }
    setPicked(value);
  };

  return {
    branch: canPick ? (known ? picked : ALL_BRANCHES) : null,
    setBranch,
    branches: canPick ? branches : [],
    canPick,
    ready: !allowed || branches !== null,
  };
}

export default useReportBranch;
