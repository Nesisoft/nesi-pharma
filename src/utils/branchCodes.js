/**
 * Branch codes in document numbers (SL-ACC-2026-0001): the rules are the
 * backend's (backend/src/constants/branchCodes.js), shared like money.js.
 */
export {
  BRANCH_CODE_MAX_LENGTH,
  branchCodeProblem,
  normalizeBranchCode,
  suggestBranchCode,
} from '../../backend/src/constants/branchCodes.js';
