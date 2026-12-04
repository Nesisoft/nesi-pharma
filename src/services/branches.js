/**
 * Branches (backend/src/routes/branches.js). A branch's code goes into its
 * document numbers (SL-ACC-2026-0001) once it has one; it can change only
 * until a number carries it (src/utils/branchCodes.js).
 */
import { api } from "@/api/client";

/** A branch with `code_fixed` and, without a code, `suggested_code` */
export async function getBranch(id) {
	const response = await api.get(`/branches/${id}`);
	return response.data;
}

/** Save a branch's code (null: none); answers the branch as getBranch() does */
export async function setBranchCode(id, code) {
	const response = await api.put(`/branches/${id}`, { code });
	return response.data;
}
