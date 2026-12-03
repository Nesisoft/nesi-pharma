/**
 * Another PC on the shop network, using the main PC's data (LAN part 3,
 * roadmap section 8). The desktop app does the work (electron/tillMode.js:
 * pairing, the connection pinned to the main PC's certificate, checking it
 * every few seconds); this file only asks it, through the preload, and holds
 * what the screens say.
 *
 * On such a PC ("a till" here, though it may be any PC) nothing is stored:
 * every request goes to the main PC, and when it can't be reached the window
 * says so and stops (no selling without the main PC).
 */

const desktop = () => (typeof window !== "undefined" ? window.electronAPI : undefined);

/** This PC uses the main PC's data (fixed for the page: the window reloads when it changes) */
export const isTill = () => desktop()?.tillMode === true;

/** The desktop app can pair this PC with a main PC (not in a browser) */
export const canConnectToMainPc = () => typeof desktop()?.pairWithMainPc === "function";

/**
 * { tillMode, computerName, mainPc: { address, fingerprint, device, pharmacy,
 * pairedAt } | null, status }
 */
export async function getTillInfo() {
	return (await desktop()?.getTillInfo?.()) ?? { tillMode: false, computerName: "", mainPc: null, status: null };
}

/** The last status: { state, message, checkedAt, ... } or null */
export async function getTillStatus() {
	return (await desktop()?.getTillStatus?.()) ?? null;
}

/** Each change of the main PC's status; returns a function that stops listening */
export function onTillStatus(callback) {
	return desktop()?.onTillStatus?.(callback) ?? (() => {});
}

/** Ask the main PC now; resolves to the new status */
export async function retryMainPc() {
	return (await desktop()?.retryMainPc?.()) ?? null;
}

/**
 * Pair with the main PC; the window then reloads on its data. Throws with the
 * desktop app's code and message (WRONG_CODE, MAIN_PC_UNREACHABLE ...).
 */
export async function pairWithMainPc({ address, code, name }) {
	const result = await desktop()?.pairWithMainPc?.({ address, code, name });
	if (!result?.ok) {
		const error = new Error(result?.message || "Could not pair with the main PC");
		error.code = result?.code || "PAIRING_FAILED";
		throw error;
	}
	return result.info;
}

/** This PC uses its own data again; the window reloads */
export async function disconnectFromMainPc() {
	const result = await desktop()?.disconnectFromMainPc?.();
	if (!result?.ok) throw new Error("Could not stop using the main PC");
}

/** The code as it is typed: capitals, a dash after the fifth character */
export function codeAsTyped(text) {
	const characters = String(text ?? "")
		.toUpperCase()
		.replace(/[^0-9A-Z]/g, "")
		.slice(0, 10);
	return characters.length > 5 ? `${characters.slice(0, 5)}-${characters.slice(5)}` : characters;
}

/** The form can be sent: an address and all ten characters of the code */
export function canSendPairing({ address, code }) {
	return String(address ?? "").trim().length > 0 && codeAsTyped(code).replace("-", "").length === 10;
}

/**
 * What the window says while the main PC can't be used: { title, message,
 * pairAgain (offer pairing again first), update (offer Check for Updates) }.
 * null while it works.
 */
export function mainPcProblem(status, { address } = {}) {
	if (!status || status.state === "connected") return null;
	const where = address ? ` (${address})` : "";
	switch (status.state) {
		case "removed":
			return {
				title: "This PC isn't paired with the main PC any more",
				message: `${status.message || "The main PC removed this PC."} On the main PC, open Settings > Other PCs (LAN), choose Pair a PC and type the code here.`,
				pairAgain: true,
				update: false,
			};
		case "certificate-changed":
			return {
				title: "The main PC isn't the one this PC was paired with",
				message: `Another certificate answers at the main PC's address${where}. If the main PC was set up again or replaced, pair this PC again with a code from its Settings > Other PCs (LAN). If not, ask whoever looks after your PCs before going on.`,
				pairAgain: true,
				update: false,
			};
		case "not-in-plan":
			return {
				title: "The plan doesn't include Multi-PC (LAN)",
				message:
					status.message ||
					"Only the main PC can be used. An administrator can change the plan in Settings > License on the main PC.",
				pairAgain: false,
				update: false,
			};
		case "version-differs":
			return {
				title: "This PC and the main PC have different versions",
				message: status.message || "Update the older one so both have the same version of Adurofie PMS.",
				pairAgain: false,
				update: true,
			};
		default:
			return {
				title: "Can't reach the main PC",
				message: `This PC uses the data on the main PC${where}. Check that the main PC is on, that Adurofie is running there with sharing on, and that both PCs are on the network. Nothing can be sold on this PC until it's back.`,
				pairAgain: false,
				update: false,
			};
	}
}
