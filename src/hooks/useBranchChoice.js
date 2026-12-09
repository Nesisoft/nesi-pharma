import { useEffect, useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { isCloud } from '@/api/cloud';
import { listActiveBranches } from '@/services/branches';
import { ALL_BRANCHES } from '@/utils/branchScope';

function stored(key, fallback) {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

/**
 * The branch a page shows, on the cloud (phase 4, owner's decisions
 * 2026-12-09): a user who may see every branch (admins and
 * reports.view_all_branches) of a pharmacy with more than one active branch
 * picks one. Elsewhere, and for everyone else, the user's own branch: `branch`
 * is null and the server picks it.
 *
 * - allowAll (the Dashboard and Reports): every branch added up
 *   (ALL_BRANCHES) is a choice too, and the default.
 * - Lists (allowAll false) show one branch: the user's own by default. Their
 *   own branch chosen is `branch` null, as if nothing were chosen.
 *
 * The choice is kept in localStorage under `storageKey` for the next visit.
 * Returns { branch, setBranch, branches, canPick, ready, ownBranchId,
 * otherBranch }: otherBranch is the branch row ({ id, name }) while a list
 * shows another branch than the user's own, else null. Wait for `ready`
 * before loading, so a page isn't loaded for one branch and then again.
 */
export function useBranchChoice({ storageKey, allowAll }) {
  const { hasPermission, branchId: ownBranchId } = useAuth();
  const allowed = isCloud() && hasPermission('reports.view_all_branches');
  const [branches, setBranches] = useState(null); // null until loaded
  const [picked, setPicked] = useState(() => stored(storageKey, allowAll ? ALL_BRANCHES : ''));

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
  // (another pharmacy's, closed since): the default
  const pickedRow = branches?.find((b) => b.id === picked) || null;
  let branch = null;
  if (canPick) {
    if (allowAll) branch = picked === ALL_BRANCHES || !pickedRow ? ALL_BRANCHES : picked;
    else branch = pickedRow && picked !== ownBranchId ? picked : null;
  }

  const setBranch = (value) => {
    try {
      localStorage.setItem(storageKey, value || '');
    } catch {
      // Kept for this visit only
    }
    setPicked(value || '');
  };

  return {
    branch,
    setBranch,
    branches: canPick ? branches : [],
    canPick,
    ready: !allowed || branches !== null,
    ownBranchId: ownBranchId || null,
    otherBranch: !allowAll && branch ? pickedRow : null,
  };
}

export default useBranchChoice;
