/**
 * The shop network (LAN, the multiPc plan feature; roadmap section 8):
 * Settings > Other PCs on the main PC. The backend shares, pairs and checks
 * the other PCs (backend/src/routes/network.js, services/networkPairing.js);
 * this file only calls it. While sharing is on, the desktop app starts with
 * Windows and keeps running in the tray (electron/mainPc.js).
 */
import { api } from "@/api/client";

/**
 * { inPlan, sharing: { enabled, port, running, error }, addresses: [{ address,
 * network }], certificate: { fingerprint }, pcs: { used, limit }, devices,
 * pairing: { active, expiresAt }, version }
 */
export async function getNetworkOverview() {
	const response = await api.get("/network");
	return response.data;
}

/** Share on the shop network or stop; port: keep the current one if left out */
export async function setSharing({ enabled, port }) {
	const response = await api.put("/network/sharing", port === undefined ? { enabled } : { enabled, port });
	return response.data;
}

/** { code, expiresAt, minutes, port, addresses, certificate }: for one PC */
export async function createPairingCode() {
	const response = await api.post("/network/pairing-code", {});
	return response.data;
}

export async function cancelPairingCode() {
	const response = await api.delete("/network/pairing-code");
	return response.data;
}

export async function renamePc(id, name) {
	const response = await api.patch(`/network/devices/${id}`, { name });
	return response.data;
}

/** The PC stops at once; it must pair again to come back */
export async function removePc(id) {
	const response = await api.delete(`/network/devices/${id}`);
	return response.data;
}

/** "2 of 3 PCs" (this PC counts), or "2 PCs" with no limit */
export function pcCountText({ used, limit } = {}) {
	const count = Number(used) || 0;
	if (limit === null || limit === undefined || limit < 0) return `${count} ${count === 1 ? "PC" : "PCs"}`;
	return `${count} of ${limit} ${limit === 1 ? "PC" : "PCs"}`;
}

/** Another PC can be paired within the plan's limit */
export function hasRoomForPc({ used, limit } = {}) {
	return limit === null || limit === undefined || limit < 0 || used < limit;
}

/** Time left as "9:05"; "0:00" once it has run out */
export function countdownText(ms) {
	const seconds = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** What to type on the other PC: "192.168.1.20:47821" */
export function addressText(address, port) {
	return `${address}:${port}`;
}

// Networks that exist only inside this PC (Hyper-V, WSL, virtual machines,
// VPN-style adapters): the other PCs can't reach it there
const VIRTUAL_NETWORK = /^vEthernet|Hyper-V|WSL|VirtualBox|VMware|Loopback|Bluetooth|Npcap|TAP-|Tailscale|ZeroTier/i;

/**
 * The addresses worth showing: never a self-assigned one (169.254.x.x, no
 * network found), and the PC's virtual networks only when there is nothing else
 */
export function addressesToShow(addresses = []) {
	const usable = addresses.filter((entry) => !String(entry.address).startsWith("169.254."));
	const real = usable.filter((entry) => !VIRTUAL_NETWORK.test(String(entry.network)));
	return real.length > 0 ? real : usable;
}

/** The port box as a port, or null if it isn't one (1024-65535) */
export function parsePort(text) {
	const value = String(text ?? "").trim();
	if (!/^\d+$/.test(value)) return null;
	const port = Number(value);
	return port >= 1024 && port <= 65535 ? port : null;
}
