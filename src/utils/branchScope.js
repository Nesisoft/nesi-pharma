/**
 * ?branch_id= for every branch of the pharmacy together: the reports and the
 * Dashboard add them up (backend/src/services/reportAccess.js ALL_BRANCHES;
 * cloud phase 4, owner's decisions 2026-12-09). Lists take one branch.
 */
export const ALL_BRANCHES = 'all';

/**
 * `params` with the branch a list shows (`branch` from useListBranch, or a
 * service's branch argument): ?branch_id= only for another branch; null is the
 * user's own, which the server picks, so nothing is sent.
 */
export const withBranch = (branch, params = {}) => (branch ? { ...params, branch_id: branch } : params);
