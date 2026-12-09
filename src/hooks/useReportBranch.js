import { useBranchChoice } from '@/hooks/useBranchChoice';

/**
 * The branch the Dashboard and Reports show (cloud phase 4, owner's decisions
 * 2026-12-09): on the cloud, for a user who may see every branch, one branch
 * or every branch added up (ALL_BRANCHES, the default); elsewhere the user's
 * own (`branch` null). The Dashboard and Reports share the choice. See
 * hooks/useBranchChoice.js.
 */
export function useReportBranch() {
  return useBranchChoice({ storageKey: 'report_branch', allowAll: true });
}

export default useReportBranch;
