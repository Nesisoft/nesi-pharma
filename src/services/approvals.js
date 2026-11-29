/**
 * Supervisor approvals (1.5.0, backend/src/services/approvals.js)
 *
 * A discount or refund above Settings' limit is refused with
 * APPROVAL_REQUIRED for a user who can't approve it. A supervisor then types
 * their own username and password on this screen; the approval they give is
 * sent with the sale or refund (approval_id), once, within a few minutes.
 */
import { api } from "../api/client";

export const APPROVAL_LABELS = {
	discount: "discount",
	refund: "refund",
	pharmacist: "sale of medicines needing a pharmacist",
};

// Who gives each approval
export const APPROVER_TITLES = {
	discount: "supervisor",
	refund: "supervisor",
	pharmacist: "pharmacist",
};

/** A sale of POM, controlled or P items refused for want of a pharmacist (1.5.0) */
export const needsPharmacist = (error) => error?.code === "PHARMACIST_REQUIRED" || error?.code === "PHARMACIST_APPROVAL_INVALID";

/** Is this error a refusal that a supervisor's approval can lift? */
export const needsApproval = (error) => error?.code === "APPROVAL_REQUIRED" || error?.code === "APPROVAL_INVALID";

/**
 * Ask the server for an approval: { approval_id, approved_by_name, amount, expires_at }.
 * amount is the most it allows, in cedis.
 */
export async function requestApproval({ action, username, password, amount, note }) {
	const response = await api.post("/approvals", {
		action,
		username: String(username || "").trim(),
		password: password || "",
		amount,
		note: note || undefined,
	});
	return response.data;
}

export default { requestApproval, needsApproval, APPROVAL_LABELS };
