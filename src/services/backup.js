import api from "../api/client";
import { createLogger } from "../utils/logger";

const log = createLogger("backup");

/**
 * Backup Service
 * Handles database backup/restore via backend API,
 * Google Drive integration, backup history tracking,
 * and automatic backup scheduling
 */

// Backup scheduler state
let schedulerInterval = null;
let lastSchedulerCheck = null;

// Google Drive API configuration
const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID || "";
const GOOGLE_API_KEY = import.meta.env.VITE_GOOGLE_API_KEY || "";
const SCOPES = "https://www.googleapis.com/auth/drive.file";
const DISCOVERY_DOC =
	"https://www.googleapis.com/discovery/v1/apis/drive/v3/rest";

// Track Google API initialization state
let gapiInited = false;
let gisInited = false;
let tokenClient = null;

/**
 * Load Google API scripts dynamically
 */
export const loadGoogleScripts = () => {
	return new Promise((resolve, reject) => {
		// Check if already loaded
		if (window.gapi && window.google?.accounts) {
			resolve();
			return;
		}

		// Load GAPI script
		const gapiScript = document.createElement("script");
		gapiScript.src = "https://apis.google.com/js/api.js";
		gapiScript.async = true;
		gapiScript.defer = true;

		gapiScript.onload = () => {
			// Load GIS script after GAPI
			const gisScript = document.createElement("script");
			gisScript.src = "https://accounts.google.com/gsi/client";
			gisScript.async = true;
			gisScript.defer = true;

			gisScript.onload = resolve;
			gisScript.onerror = () =>
				reject(new Error("Failed to load Google Identity Services"));

			document.head.appendChild(gisScript);
		};

		gapiScript.onerror = () => reject(new Error("Failed to load Google API"));
		document.head.appendChild(gapiScript);
	});
};

/**
 * Initialize Google API client
 */
export const initializeGoogleApi = async () => {
	if (!GOOGLE_CLIENT_ID || !GOOGLE_API_KEY) {
		throw new Error(
			"Google API credentials not configured. Please set VITE_GOOGLE_CLIENT_ID and VITE_GOOGLE_API_KEY in your environment."
		);
	}

	await loadGoogleScripts();

	// Initialize GAPI client
	await new Promise((resolve, reject) => {
		window.gapi.load("client", async () => {
			try {
				await window.gapi.client.init({
					apiKey: GOOGLE_API_KEY,
					discoveryDocs: [DISCOVERY_DOC],
				});
				gapiInited = true;
				resolve();
			} catch (error) {
				reject(error);
			}
		});
	});

	// Initialize GIS token client
	tokenClient = window.google.accounts.oauth2.initTokenClient({
		client_id: GOOGLE_CLIENT_ID,
		scope: SCOPES,
		callback: "", // Will be set dynamically
	});
	gisInited = true;
};

/**
 * Check if Google API is configured
 */
export const isGoogleConfigured = () => {
	return Boolean(GOOGLE_CLIENT_ID && GOOGLE_API_KEY);
};

/**
 * Request Google Drive access
 */
export const requestGoogleAccess = () => {
	return new Promise((resolve, reject) => {
		if (!gisInited || !tokenClient) {
			reject(new Error("Google API not initialized"));
			return;
		}

		tokenClient.callback = (response) => {
			if (response.error) {
				reject(new Error(response.error));
				return;
			}
			resolve(response);
		};

		// Check if we need user interaction
		if (window.gapi.client.getToken() === null) {
			tokenClient.requestAccessToken({ prompt: "consent" });
		} else {
			tokenClient.requestAccessToken({ prompt: "" });
		}
	});
};

/**
 * Check if user is signed in to Google
 */
export const isGoogleSignedIn = () => {
	return window.gapi?.client?.getToken() !== null;
};

/**
 * Sign out from Google
 */
export const signOutGoogle = () => {
	const token = window.gapi?.client?.getToken();
	if (token) {
		window.google.accounts.oauth2.revoke(token.access_token);
		window.gapi.client.setToken("");
	}
};

/**
 * Get all database tables and their data via API
 */
export const getAllTableData = async () => {
	const response = await api.get("/backup/export");
	if (!response.success) {
		throw new Error(response.error?.message || "Failed to export backup data");
	}
	return response.data;
};

/**
 * Create a local backup file
 */
export const createLocalBackup = async () => {
	const data = await getAllTableData();
	const blob = new Blob([JSON.stringify(data, null, 2)], {
		type: "application/json",
	});
	const filename = `pharmacy-backup-${
		new Date().toISOString().split("T")[0]
	}.json`;

	// Create download link
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	document.body.appendChild(link);
	link.click();
	document.body.removeChild(link);
	URL.revokeObjectURL(url);

	return { filename, size: blob.size };
};

/**
 * Restore from a local backup file
 */
export const restoreFromLocalBackup = async (file) => {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();

		reader.onload = async (event) => {
			try {
				const data = JSON.parse(event.target.result);
				await restoreData(data);
				resolve({
					success: true,
					tables: Object.keys(data.tables || {}).length,
				});
			} catch (error) {
				reject(new Error("Invalid backup file format"));
			}
		};

		reader.onerror = () => reject(new Error("Failed to read backup file"));
		reader.readAsText(file);
	});
};

/**
 * Restore data to database via API
 */
const restoreData = async (data) => {
	if (!data.tables) {
		throw new Error("Invalid backup format: missing tables");
	}

	const response = await api.post("/backup/restore", { data });
	if (!response.success) {
		throw new Error(response.error?.message || "Failed to restore backup");
	}
	return response.data;
};

/**
 * Upload backup to Google Drive
 */
export const uploadToGoogleDrive = async () => {
	if (!isGoogleSignedIn()) {
		await requestGoogleAccess();
	}

	const data = await getAllTableData();
	const content = JSON.stringify(data, null, 2);
	const filename = `pharmacy-backup-${
		new Date().toISOString().split("T")[0]
	}.json`;

	// Check if backup folder exists
	let folderId = await getOrCreateBackupFolder();

	// Create file metadata
	const metadata = {
		name: filename,
		mimeType: "application/json",
		parents: [folderId],
	};

	// Create multipart request body
	const boundary = "-------314159265358979323846";
	const delimiter = "\r\n--" + boundary + "\r\n";
	const closeDelimiter = "\r\n--" + boundary + "--";

	const multipartRequestBody =
		delimiter +
		"Content-Type: application/json\r\n\r\n" +
		JSON.stringify(metadata) +
		delimiter +
		"Content-Type: application/json\r\n\r\n" +
		content +
		closeDelimiter;

	const response = await window.gapi.client.request({
		path: "/upload/drive/v3/files",
		method: "POST",
		params: { uploadType: "multipart" },
		headers: {
			"Content-Type": 'multipart/related; boundary="' + boundary + '"',
		},
		body: multipartRequestBody,
	});

	return {
		fileId: response.result.id,
		filename: response.result.name,
		webViewLink: response.result.webViewLink,
	};
};

/**
 * Get or create backup folder in Google Drive
 */
const getOrCreateBackupFolder = async () => {
	const folderName = "PharmacyPMS Backups";

	// Search for existing folder
	const searchResponse = await window.gapi.client.drive.files.list({
		q: `name='${folderName}' and mimeType='application/vnd.google-apps.folder' and trashed=false`,
		fields: "files(id, name)",
	});

	if (searchResponse.result.files && searchResponse.result.files.length > 0) {
		return searchResponse.result.files[0].id;
	}

	// Create new folder
	const createResponse = await window.gapi.client.drive.files.create({
		resource: {
			name: folderName,
			mimeType: "application/vnd.google-apps.folder",
		},
		fields: "id",
	});

	return createResponse.result.id;
};

/**
 * List backups from Google Drive
 */
export const listGoogleDriveBackups = async () => {
	if (!isGoogleSignedIn()) {
		await requestGoogleAccess();
	}

	const folderId = await getOrCreateBackupFolder();

	const response = await window.gapi.client.drive.files.list({
		q: `'${folderId}' in parents and mimeType='application/json' and trashed=false`,
		fields: "files(id, name, createdTime, size)",
		orderBy: "createdTime desc",
		pageSize: 20,
	});

	return response.result.files || [];
};

/**
 * Download and restore from Google Drive backup
 */
export const restoreFromGoogleDrive = async (fileId) => {
	if (!isGoogleSignedIn()) {
		await requestGoogleAccess();
	}

	const response = await window.gapi.client.drive.files.get({
		fileId: fileId,
		alt: "media",
	});

	const data =
		typeof response.body === "string"
			? JSON.parse(response.body)
			: response.result;

	await restoreData(data);

	return { success: true, tables: Object.keys(data.tables || {}).length };
};

/**
 * Delete a backup from Google Drive
 */
export const deleteGoogleDriveBackup = async (fileId) => {
	if (!isGoogleSignedIn()) {
		await requestGoogleAccess();
	}

	await window.gapi.client.drive.files.delete({
		fileId: fileId,
	});

	return { success: true };
};

/**
 * Get backup statistics via API
 */
export const getBackupStats = async () => {
	const response = await api.get("/backup/stats");
	if (!response.success) {
		throw new Error(response.error?.message || "Failed to get backup stats");
	}
	return response.data;
};

// ============================================
// BACKUP HISTORY TRACKING
// ============================================

/**
 * Record a backup in history via API
 */
export const recordBackupHistory = async (backupData) => {
	const response = await api.post("/backup/history", backupData);
	if (!response.success) {
		throw new Error(
			response.error?.message || "Failed to record backup history"
		);
	}
	return response.data;
};

/**
 * Get backup history via API
 */
export const getBackupHistory = async (organizationId, options = {}) => {
	// organizationId is ignored - backend gets it from auth token
	const response = await api.get("/backup/history", options);
	if (!response.success) {
		throw new Error(response.error?.message || "Failed to get backup history");
	}
	return response.data || [];
};

/**
 * Delete old backup history records via API
 */
export const cleanupBackupHistory = async (keepLast = 100) => {
	const response = await api.post("/backup/history/cleanup", { keepLast });
	if (!response.success) {
		throw new Error(
			response.error?.message || "Failed to cleanup backup history"
		);
	}
	return response.data?.deleted || 0;
};

// ============================================
// AUTOMATIC BACKUP SCHEDULING
// ============================================

/**
 * Schedule types
 */
export const SCHEDULE_TYPES = {
	DAILY: "daily",
	WEEKLY: "weekly",
	HOURLY: "hourly",
};

/**
 * Get backup schedule settings via API
 */
export const getBackupSchedule = async (organizationId) => {
	// organizationId is ignored - backend gets it from auth token
	const response = await api.get("/backup/schedule");
	if (!response.success) {
		// Return default schedule if not found
		return {
			schedule_type: SCHEDULE_TYPES.DAILY,
			enabled: false,
			backup_destination: "local",
			preferred_time: "02:00",
			preferred_day: 0,
			last_run: null,
			next_run: null,
		};
	}
	return response.data;
};

/**
 * Update backup schedule settings via API
 */
export const updateBackupSchedule = async (organizationId, settings) => {
	// organizationId is ignored - backend gets it from auth token
	const response = await api.put("/backup/schedule", settings);
	if (!response.success) {
		throw new Error(
			response.error?.message || "Failed to update backup schedule"
		);
	}
	return response.data;
};

/**
 * Run scheduled backup via API
 */
export const runScheduledBackup = async () => {
	const response = await api.post("/backup/run-scheduled");
	if (!response.success) {
		throw new Error(
			response.error?.message || "Failed to run scheduled backup"
		);
	}
	return response.data;
};

/**
 * Check if any scheduled backups need to run
 */
export const checkScheduledBackups = async () => {
	const schedule = await getBackupSchedule();

	if (!schedule.enabled || !schedule.next_run) {
		return null;
	}

	const nextRun = new Date(schedule.next_run);
	const currentTime = new Date();

	if (currentTime >= nextRun) {
		return await runScheduledBackup();
	}

	return null;
};

/**
 * Start the backup scheduler (call on app init)
 */
export const startBackupScheduler = (organizationId, checkIntervalMinutes = 5) => {
	// organizationId is ignored - kept for API compatibility with caller
	if (schedulerInterval) {
		clearInterval(schedulerInterval);
	}

	// Ensure we have a valid number for the interval
	const interval = typeof checkIntervalMinutes === 'number' ? checkIntervalMinutes : 5;

	// Check every N minutes
	schedulerInterval = setInterval(async () => {
		try {
			await checkScheduledBackups();
			lastSchedulerCheck = new Date().toISOString();
		} catch (error) {
			log.error("Scheduler check failed:", error);
		}
	}, interval * 60 * 1000);

	// Also run immediately
	checkScheduledBackups().catch(log.error);

	return true;
};

/**
 * Stop the backup scheduler
 */
export const stopBackupScheduler = () => {
	if (schedulerInterval) {
		clearInterval(schedulerInterval);
		schedulerInterval = null;
	}
};

/**
 * Get scheduler status
 */
export const getSchedulerStatus = async (organizationId) => {
	// organizationId is ignored - kept for API compatibility with caller
	const schedule = await getBackupSchedule();

	return {
		isRunning: schedulerInterval !== null,
		lastCheck: lastSchedulerCheck,
		schedule: {
			enabled: schedule.enabled,
			type: schedule.schedule_type,
			destination: schedule.backup_destination,
			preferredTime: schedule.preferred_time,
			lastRun: schedule.last_run,
			nextRun: schedule.next_run,
		},
	};
};

/**
 * Enhanced createLocalBackup that also records history
 */
export const createLocalBackupWithHistory = async () => {
	try {
		const result = await createLocalBackup();
		const stats = await getBackupStats();

		await recordBackupHistory({
			type: "local",
			status: "success",
			filename: result.filename,
			size: result.size,
			recordCount: stats.totalRecords,
		});

		return result;
	} catch (error) {
		await recordBackupHistory({
			type: "local",
			status: "failed",
			errorMessage: error.message,
		});
		throw error;
	}
};

/**
 * Enhanced uploadToGoogleDrive that also records history
 */
export const uploadToGoogleDriveWithHistory = async () => {
	try {
		const result = await uploadToGoogleDrive();
		const stats = await getBackupStats();

		await recordBackupHistory({
			type: "google_drive",
			status: "success",
			filename: result.filename,
			fileId: result.fileId,
			size: stats.estimatedSize,
			recordCount: stats.totalRecords,
		});

		return result;
	} catch (error) {
		await recordBackupHistory({
			type: "google_drive",
			status: "failed",
			errorMessage: error.message,
		});
		throw error;
	}
};

export default {
	loadGoogleScripts,
	initializeGoogleApi,
	isGoogleConfigured,
	requestGoogleAccess,
	isGoogleSignedIn,
	signOutGoogle,
	getAllTableData,
	createLocalBackup,
	createLocalBackupWithHistory,
	restoreFromLocalBackup,
	uploadToGoogleDrive,
	uploadToGoogleDriveWithHistory,
	listGoogleDriveBackups,
	restoreFromGoogleDrive,
	deleteGoogleDriveBackup,
	getBackupStats,
	// Backup history
	recordBackupHistory,
	getBackupHistory,
	cleanupBackupHistory,
	// Backup scheduling
	SCHEDULE_TYPES,
	getBackupSchedule,
	updateBackupSchedule,
	runScheduledBackup,
	checkScheduledBackups,
	startBackupScheduler,
	stopBackupScheduler,
	getSchedulerStatus,
};
