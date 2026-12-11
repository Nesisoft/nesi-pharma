/**
 * Joining the cloud from the main PC (roadmap section 8, phase 3; the
 * cloudSync plan feature): Settings > Cloud. The backend checks the invite
 * code with the cloud, sends the pharmacy's data and keeps this PC's link
 * (backend/src/routes/cloud.js, services/cloudLink.js); this file only calls
 * it.
 */
import { api } from "@/api/client";
import { normalizeInviteCode, formatInviteCode } from "../../backend/src/constants/inviteCodes.js";

/**
 * { available, inPlan, state: 'not_joined' | 'joining' | 'joined',
 * branchesWithoutCode, recording, invite?, pharmacy?, device?, joinedAt?,
 * waitingChanges?, sync?: { lastPushAt, lastError, refusedTotal, stopped,
 * lastFetchAt, fetchError, fetchRefusedTotal } }
 */
export async function getCloudOverview() {
	const response = await api.get("/cloud");
	return response.data;
}

/** { ok, checkedAt, pharmacy?, error? }: the cloud reached with this PC's link */
export async function checkCloudConnection() {
	const response = await api.get("/cloud/connection");
	return response.data;
}

/** { pharmacyCode, name, expiresAt, joined }: what the invite joins */
export async function checkInvite(invite) {
	const response = await api.post("/cloud/invite", { invite });
	return response.data;
}

/** Send the data and join; without an invite, try a join that got no answer again */
export async function joinCloud(invite = null) {
	const response = await api.post("/cloud/join", invite ? { invite } : {});
	return response.data;
}

/** Give up a join that got no answer */
export async function stopJoining() {
	const response = await api.post("/cloud/stop", {});
	return response.data;
}

/**
 * Send the waiting changes and fetch the cloud's now (the backend does both
 * every 15 s anyway): { result: { outcome: sent | nothing | failed | stopped
 * | busy | not_joined, sent?, error?, stopped?, fetch: { outcome: fetched |
 * nothing | failed | stopped | busy, applied?, error? } | null }, overview }
 */
export async function syncNow() {
	const response = await api.post("/cloud/sync", {});
	return response.data;
}

/**
 * A PC that stopped syncing (restored from a backup, or joined again) takes
 * the cloud's copy in place of its data: { rows, safetyCopy, overview }
 */
export async function takeCloudCopy() {
	const response = await api.post("/cloud/take-copy", {});
	return response.data;
}

/** { pharmacy, branch, expiresAt, joined }: which branch a new PC code joins this PC again as */
export async function checkJoinAgain(code) {
	const response = await api.post("/cloud/join-again/check", { code });
	return response.data;
}

/**
 * The cloud no longer knows this PC: join again with a new PC code, then take
 * the cloud's copy: { branch, rows, safetyCopy, overview }
 */
export async function joinAgain(code) {
	const response = await api.post("/cloud/join-again", { code });
	return response.data;
}

/**
 * For every signed-in user: can products, packs, categories, branches,
 * recalls and the pharmacy's settings be changed from here (saved on the
 * cloud first once this PC joined)? { throughCloud, locked, code, message }
 */
export async function getCloudLock() {
	const response = await api.get("/cloud/lock");
	return response.data;
}

/** The code as ABCD-EFGH-JKMN-PQRS once it is whole, else null */
export function inviteCodeOrNull(text) {
	const code = normalizeInviteCode(text);
	return code ? formatInviteCode(code) : null;
}
