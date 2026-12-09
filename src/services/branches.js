/**
 * Branches (backend/src/routes/branches.js). A branch's code goes into its
 * document numbers (SL-ACC-2026-0001) once it has one; it can change only
 * until a number carries it (src/utils/branchCodes.js).
 */
import { api } from "@/api/client";

/** The pharmacy's active branches (at most 100: { id, name, code, ... }) */
export async function listActiveBranches() {
	const response = await api.get("/branches", { status: "active", limit: 100 });
	return response.data || [];
}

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

/** Every branch of the pharmacy, switched off ones too (at most 100), by name */
export async function listAllBranches() {
	const response = await api.get("/branches", { status: "all", limit: 100 });
	return response.data || [];
}

/** Add a branch: { name, code, address, phone } (the plan's branch limit applies) */
export async function createBranch(fields) {
	const response = await api.post("/branches", fields);
	return response.data;
}

/** Change a branch: { name, code, address, phone, is_active } */
export async function updateBranch(id, fields) {
	const response = await api.put(`/branches/${id}`, fields);
	return response.data;
}

/**
 * On the cloud: each branch's PCs syncing with it and when its code for a new
 * PC runs out: [{ branchId, pcs: [{ id, name, lastSeenAt, branchCount }], codeExpiresAt }]
 */
export async function listBranchPcs() {
	const response = await api.get("/branches/pcs");
	return response.data || [];
}

/**
 * On the cloud: a code the branch's new PC joins with, shown once:
 * { code, expiresAt, pharmacyCode, branch }
 */
export async function makeBranchPcCode(id) {
	const response = await api.post(`/branches/${id}/pc-code`, {});
	return response.data;
}
