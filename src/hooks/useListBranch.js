import { useBranchChoice } from '@/hooks/useBranchChoice';

/**
 * The branch a list shows (Sales History, Inventory, Cash Reconciliation and
 * the others; cloud phase 4 step 3, owner's decisions 2026-12-09): one branch
 * at a time. On the cloud a user who may see every branch picks one; the
 * user's own by default (`branch` null: nothing sent, the server picks it).
 * The lists share the choice. While `otherBranch` is set the page only shows:
 * changes to a branch are made by its own people (and on a branch's PC,
 * there only). See hooks/useBranchChoice.js.
 */
export function useListBranch() {
  return useBranchChoice({ storageKey: 'list_branch', allowAll: false });
}

/** `params` with the list's branch (nothing for the user's own) */
export const withBranch = (branch, params = {}) => (branch ? { ...params, branch_id: branch } : params);

export default useListBranch;
