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
 * changes: { automatic?, onClose?, intervalHours?, keepDays?, mirrorFolder? }
 * (onClose: also back up when Adurofie closes, while automatic is on)
 */
export async function updateBackupSettings(changes) {
	const response = await api.put("/backups/settings", changes);
	return response.data;
}

// backupPassword: the backup password or recovery key of an encrypted copy
// (1.5.0); not needed on the PC that made it
const withBackupPassword = (body, backupPassword) => (backupPassword ? { ...body, backup_password: backupPassword } : body);

/** Is this error an encrypted backup asking for its backup password? */
export const needsBackupPassword = (error) => error?.code === "BACKUP_PASSWORD_NEEDED" || error?.code === "BACKUP_PASSWORD_WRONG";

export async function inspectBackup(path, backupPassword = null) {
	const response = await api.post("/backups/inspect", withBackupPassword({ path }, backupPassword));
	return response.data;
}

/**
 * Replace all data with the backup. The backend signs everyone out.
 */
export async function restoreBackup(path, password, backupPassword = null) {
	const response = await api.post("/backups/restore", withBackupPassword({ path, password }, backupPassword));
	return response.data;
}

// First-run setup on a new PC (no one is signed in yet)
export async function inspectSetupBackup(path, backupPassword = null) {
	const response = await api.post("/setup/restore/inspect", withBackupPassword({ path }, backupPassword));
	return response.data;
}

/**
 * username/password: an administrator account in the backup, so nobody
 * restores data they then can't open
 */
export async function restoreSetupBackup(path, username, password, backupPassword = null) {
	const response = await api.post("/setup/restore", withBackupPassword({ path, username, password }, backupPassword));
	return response.data;
}

/**
 * Bring back the photos and scans the data names that aren't on this PC
 * (1.5.0, attachments): from `folder` (an extra folder or another PC's data
 * folder), else this PC's extra folder and where the last restore came from.
 * backupPassword: of the PC that made the encrypted copies.
 * Answers { restored, missing, code?, message? }.
 */
export async function bringBackAttachments({ folder = null, backupPassword = null } = {}) {
	const response = await api.post(
		"/backups/attachments/bring-back",
		withBackupPassword(folder ? { folder } : {}, backupPassword)
	);
	return response.data;
}

/**
 * What Settings > Backup says about the photos and scans (status.attachments):
 * { stored, copies, missing } lines, each null when there is nothing to say
 */
export function describeAttachments(attachments, mirrorFolder) {
	if (!attachments) return { stored: null, copies: null, missing: null };
	const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
	const stored = attachments.files > 0
		? `${plural(attachments.files, "photo or scan file", "photo and scan files")} on this PC (${formatBytes(attachments.bytes)}), kept beside the data.`
		: null;
	let copies = null;
	if (mirrorFolder && attachments.files > 0) {
		copies = attachments.notInExtraFolder > 0
			? `${plural(attachments.notInExtraFolder, "file isn't", "files aren't")} in ${mirrorFolder} yet: new photos are copied there with the backups.`
			: `All of them are copied, encrypted, to ${mirrorFolder}.`;
	}
	const missing = attachments.missingOnThisPc > 0
		? `${plural(attachments.missingOnThisPc, "photo or scan isn't", "photos and scans aren't")} on this PC. Bring them back from the backup folder (a USB drive, or the old PC's data folder).`
		: null;
	return { stored, copies, missing };
}

/** Set the backup password the first time: { recovery_key }, shown once */
export async function setBackupPassword(password) {
	const response = await api.post("/backups/password", { password });
	return response.data;
}

/** current: the backup password or the recovery key */
export async function changeBackupPassword(current, password) {
	const response = await api.put("/backups/password", { current, password });
	return response.data;
}

/** A new recovery key, given the backup password: { recovery_key } */
export async function newBackupRecoveryKey(password) {
	const response = await api.post("/backups/recovery-key", { password });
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
			{ name: "Adurofie PMS backups", extensions: ["db", "enc", "json"] },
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

/**
 * What happened when Adurofie last closed (status.lastClose; see
 * runCloseBackup in backend/src/services/backups.js), for the line under
 * "Also back up when Adurofie closes". formatWhen formats a date.
 * Returns { tone: 'success' | 'info' | 'warning' | 'error', text } or null.
 */
export function describeLastClose(lastClose, formatWhen = (value) => new Date(value).toLocaleString()) {
	if (!lastClose) return null;
	if (lastClose.ok === null) {
		// Recorded when it started, and never finished
		return {
			tone: "warning",
			text:
				`The backup when Adurofie closed on ${formatWhen(lastClose.startedAt)} didn't finish: Adurofie was closed before it was done. ` +
				"A backup is made a few minutes after Adurofie opens.",
		};
	}
	if (!lastClose.ran) {
		return {
			tone: "info",
			text: `No backup was needed when Adurofie closed on ${formatWhen(lastClose.at)}: nothing had been saved since the last backup.`,
		};
	}
	if (!lastClose.ok) {
		return {
			tone: "error",
			text: `The backup when Adurofie closed on ${formatWhen(lastClose.at)} failed: ${lastClose.message || "unknown error"}`,
		};
	}
	const seconds = Math.max(1, Math.round((lastClose.durationMs || 0) / 1000));
	let text = `Last backup at closing: ${formatWhen(lastClose.at)} (took ${seconds} s).`;
	const mirror = lastClose.mirror;
	if (mirror?.ok === false) {
		text += ` The copy to ${mirror.folder} failed: ${mirror.error}`;
	} else if (mirror && mirror.ok === null) {
		text += ` The copy to ${mirror.folder} didn't finish; the next backup is copied there.`;
	}
	return { tone: mirror && mirror.ok !== true ? "warning" : "success", text };
}

export function formatBytes(bytes) {
	if (!bytes) return "0 B";
	const units = ["B", "KB", "MB", "GB"];
	const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
	const value = bytes / 1024 ** exponent;
	return `${value >= 10 || exponent === 0 ? Math.round(value) : value.toFixed(1)} ${units[exponent]}`;
}
