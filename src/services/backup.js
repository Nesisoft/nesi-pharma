/**
 * Backups (Settings > Backup & Restore) and restoring in the first-run setup
 *
 * The backend makes, checks, rotates and restores the backups
 * (backend/src/services/backups.js), including the automatic ones, so they
 * run whether or not anyone has this page open. This file only calls it.
 */
import { api } from "@/api/client";

export const BACKUP_KIND_LABELS = {
	auto: "Automatic",
	manual: "Manual",
	"pre-update": "Before an update",
	"pre-restore": "Before a restore",
};

// Sent on window when the Backup tab has fresh status, so the banner above
// every page updates at once (detail: the status's health)
export const BACKUP_HEALTH_EVENT = "adurofie:backup-health";

// What a safety copy holds, in words
export const SAFETY_COPY_DESCRIPTIONS = {
	"pre-update": "Your data just before an update of Adurofie",
	"pre-restore": "Your data just before a restore",
};

export async function getBackupStatus() {
	const response = await api.get("/backups/status");
	return response.data;
}

export async function runBackupNow() {
	const response = await api.post("/backups", {});
	return response.data;
}

/**
 * changes: { automatic?, intervalHours?, keepDays?, mirrorFolder? }
 */
export async function updateBackupSettings(changes) {
	const response = await api.put("/backups/settings", changes);
	return response.data;
}

export async function inspectBackup(path) {
	const response = await api.post("/backups/inspect", { path });
	return response.data;
}

/**
 * Replace all data with the backup. The backend signs everyone out.
 */
export async function restoreBackup(path, password) {
	const response = await api.post("/backups/restore", { path, password });
	return response.data;
}

// First-run setup on a new PC (no one is signed in yet)
export async function inspectSetupBackup(path) {
	const response = await api.post("/setup/restore/inspect", { path });
	return response.data;
}

/**
 * username/password: an administrator account in the backup, so nobody
 * restores data they then can't open
 */
export async function restoreSetupBackup(path, username, password) {
	const response = await api.post("/setup/restore", { path, username, password });
	return response.data;
}

/**
 * File and folder pickers exist in the desktop app only; in a browser the
 * user types the path instead
 */
export function canPickFiles() {
	return typeof window !== "undefined" && typeof window.electronAPI?.showOpenDialog === "function";
}

export async function chooseFolder({ title = "Choose a folder", defaultPath } = {}) {
	if (!canPickFiles()) return null;
	const result = await window.electronAPI.showOpenDialog({
		title,
		defaultPath,
		properties: ["openDirectory", "createDirectory"],
	});
	return result?.canceled || !result?.filePaths?.length ? null : result.filePaths[0];
}

export async function chooseBackupFile({ defaultPath } = {}) {
	if (!canPickFiles()) return null;
	const result = await window.electronAPI.showOpenDialog({
		title: "Choose a backup to restore",
		defaultPath,
		properties: ["openFile"],
		// .json too: old-style backups then get an explanation, not an empty folder
		filters: [
			{ name: "Adurofie PMS backups", extensions: ["db", "json"] },
			{ name: "All files", extensions: ["*"] },
		],
	});
	return result?.canceled || !result?.filePaths?.length ? null : result.filePaths[0];
}

export async function openFolder(folder) {
	if (folder && typeof window !== "undefined" && window.electronAPI?.openPath) {
		await window.electronAPI.openPath(folder);
	}
}

/**
 * A message for the user. The backend's messages are written for people;
 * only failures that never reached it need wording here.
 */
export function describeBackupError(error, fallback = "Something went wrong. Please try again.", { duringRestore = false } = {}) {
	if (!error) return fallback;
	// Only when no answer arrived at all: the backend's own messages can
	// mention a "network folder" (api/client.js sets error.status on answers)
	if (error instanceof TypeError || (!error.status && /failed to fetch|network ?error/i.test(error.message || ""))) {
		return duringRestore
			? "Adurofie lost contact with its data service during the restore. Close Adurofie and open it again: the restore either finished completely or changed nothing."
			: "Adurofie PMS couldn't reach its database service. Close the app, open it again, and try again.";
	}
	return error.message || fallback;
}

export function formatBytes(bytes) {
	if (!bytes) return "0 B";
	const units = ["B", "KB", "MB", "GB"];
	const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
	const value = bytes / 1024 ** exponent;
	return `${value >= 10 || exponent === 0 ? Math.round(value) : value.toFixed(1)} ${units[exponent]}`;
}
