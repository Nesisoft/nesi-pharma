/**
 * The app on the cloud (roadmap section 8, phase 2 step 4): in a browser,
 * served by the cloud server (backend/src/cloud.js), which holds many
 * pharmacies, each in its own database. Every request names its pharmacy by
 * its code (the X-Pharmacy-Code header, sent by api/client.js).
 *
 * - The server says it is the cloud in its answer to /setup/status, the
 *   app's first request (services/setup.js), so there is no first-run wizard
 *   and the sign-in asks for the pharmacy code.
 * - The code is typed at sign-in and kept in this browser, so the next
 *   sign-in starts with it.
 * - The desktop app and the shop network (LAN) never see the cloud.
 */
import { normalizePharmacyCode } from "../../backend/src/constants/pharmacyCodes.js";

export const PHARMACY_CODE_HEADER = "X-Pharmacy-Code";
const CODE_KEY = "pharmacy_code";

let onCloud = false;

/** Is the app on the cloud? (known once /setup/status answered) */
export const isCloud = () => onCloud;

/** What /setup/status said */
export function setCloud(value) {
	onCloud = value === true;
}

/** The pharmacy code this browser signs in with ("" before the first sign-in) */
export function getPharmacyCode() {
	try {
		return localStorage.getItem(CODE_KEY) || "";
	} catch {
		return "";
	}
}

/** Keep the code typed at sign-in (trimmed, lowercase) */
export function setPharmacyCode(code) {
	localStorage.setItem(CODE_KEY, normalizePharmacyCode(code));
}

/** headers with the pharmacy code added, on the cloud once there is one */
export function withPharmacyCode(headers) {
	if (!onCloud) return headers;
	const code = getPharmacyCode();
	return code ? { ...headers, [PHARMACY_CODE_HEADER]: code } : headers;
}
