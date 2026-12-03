import crypto from "crypto";
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import db, { initializeDatabase, closeConnections } from "./config/database.js";
import { requestLogger, createLogger, flushLogs } from "./utils/logger.js";

// Load environment variables
dotenv.config();

const log = createLogger("server");

// Import setup routes and guard (must be before other routes)
import setupRoutes from "./routes/setup.js";
import { setupGuard } from "./middleware/setupGuard.js";

// Import routes
import authRoutes from "./routes/auth.js";
import organizationsRoutes from "./routes/organizations.js";
import branchesRoutes from "./routes/branches.js";
import usersRoutes from "./routes/users.js";
import productCategoriesRoutes from "./routes/productCategories.js";
import productsRoutes from "./routes/products.js";
import inventoryRoutes from "./routes/inventory.js";
import stockTakesRoutes from "./routes/stockTakes.js";
import approvalsRoutes from "./routes/approvals.js";
import supplierReturnsRoutes from "./routes/supplierReturns.js";
import expensesRoutes from "./routes/expenses.js";
import recallsRoutes from "./routes/recalls.js";
import customersRoutes from "./routes/customers.js";
import suppliersRoutes from "./routes/suppliers.js";
import purchaseOrdersRoutes from "./routes/purchaseOrders.js";
import goodsReceiptsRoutes from "./routes/goodsReceipts.js";
import supplierInvoicesRoutes from "./routes/supplierInvoices.js";
import supplierPaymentsRoutes from "./routes/supplierPayments.js";
import salesRoutes from "./routes/sales.js";
import returnsRoutes from "./routes/returns.js";
import prescriptionsRoutes from "./routes/prescriptions.js";
import cashSessionsRoutes from "./routes/cashSessions.js";
import heldCartsRoutes from "./routes/heldCarts.js";
import auditLogsRoutes from "./routes/auditLogs.js";
import reportsRoutes from "./routes/reports.js";
import licensesRoutes from "./routes/licenses.js";
import systemSettingsRoutes from "./routes/systemSettings.js";
import settingsRoutes from "./routes/settings.js";
import alertsRoutes from "./routes/alerts.js";
import notificationsRoutes from "./routes/notifications.js";
import feedbackRoutes from "./routes/feedback.js";
import backupsRoutes from "./routes/backups.js";
import attachmentsRoutes from "./routes/attachments.js";
import networkRoutes from "./routes/network.js";
import { maintenanceGate } from "./middleware/maintenance.js";
import { networkGate } from "./middleware/network.js";
import {
	setNetworkHandler,
	startSharingIfOn,
	stopNetworkListener,
	onSharingChange,
	readSharingSettings,
	networkListenerState,
} from "./services/networkSharing.js";
import { planIncludes } from "./middleware/features.js";
import { FEATURE_MODULES } from "./constants/features.js";
import {
	startBackupScheduler,
	stopBackupScheduler,
	getJobState,
	onJobChange,
	runCloseBackup,
} from "./services/backups.js";
import { startLicenceCheckScheduler, stopLicenceCheckScheduler } from "./services/licenceCheck.js";

const app = express();

// Network binding. The desktop app passes HOST=127.0.0.1 and a free PORT
// (PORT=0 lets the OS choose), then learns the actual port from the "ready"
// IPC message sent in start(). Set HOST=0.0.0.0 to accept connections from
// other computers (multi-user server mode). The desktop app's own sharing
// with the pharmacy's other PCs (LAN) is a second listener, HTTPS, for
// paired PCs only (services/networkSharing.js, middleware/network.js).
const HOST = process.env.HOST || "127.0.0.1";
const PORT = parsePort(process.env.PORT, 3001);
// Random id chosen by the desktop app so it can tell its own backend apart
// from any other program listening on a port
const INSTANCE_ID = process.env.BACKEND_INSTANCE_ID || null;
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function parsePort(value, fallback) {
	const port = Number.parseInt(value, 10);
	return Number.isInteger(port) && port >= 0 && port <= 65535 ? port : fallback;
}

// When the API is only reachable from this computer, also require a loopback
// Host header. This stops web pages from reaching it via DNS rebinding.
// Requests from the shop network (the main PC sharing: services/
// networkSharing.js) arrive on their own HTTPS listener and need a paired
// PC's device token instead (middleware/network.js).
if (LOOPBACK_HOSTNAMES.has(HOST)) {
	app.use((req, res, next) => {
		if (req.fromNetwork || LOOPBACK_HOSTNAMES.has((req.hostname || "").toLowerCase())) {
			return next();
		}
		res.status(403).json({
			success: false,
			error: {
				code: "FORBIDDEN_HOST",
				message: "This service only accepts requests from this computer",
			},
		});
	});
}

// Desktop mode: Electron passes a random per-launch token that its renderer
// sends on every request. Web pages in a browser on this PC (which could
// otherwise call the API from a sandboxed "null" origin) don't know it.
const CLIENT_TOKEN = process.env.BACKEND_CLIENT_TOKEN
	? Buffer.from(process.env.BACKEND_CLIENT_TOKEN)
	: null;
if (CLIENT_TOKEN) {
	app.use((req, res, next) => {
		// The other PCs on the shop network: their device token instead
		if (req.fromNetwork || req.method === "OPTIONS" || req.path === "/api/v1/health") {
			return next();
		}
		const sent = Buffer.from(String(req.headers["x-client-token"] || ""));
		if (sent.length === CLIENT_TOKEN.length && crypto.timingSafeEqual(sent, CLIENT_TOKEN)) {
			return next();
		}
		res.status(403).json({
			success: false,
			error: {
				code: "FORBIDDEN_CLIENT",
				message: "Requests must come from the Adurofie PMS app",
			},
		});
	});
}

// CORS Configuration
const allowedOrigins = [
	"http://localhost:5173",
	"http://127.0.0.1:5173",
	"http://localhost:3000",
	"http://127.0.0.1:3000",
	"http://localhost:3001",
	"http://127.0.0.1:3001",
];

// Add custom origin from environment if set (single origin)
if (process.env.CORS_ORIGIN) {
	allowedOrigins.push(process.env.CORS_ORIGIN);
}

// Add multiple custom origins from environment (comma-separated)
if (process.env.CORS_ORIGINS) {
	process.env.CORS_ORIGINS.split(",").forEach((origin) => {
		allowedOrigins.push(origin.trim());
	});
}

// Any port on this computer, e.g. when the Vite dev server falls back to
// another port. Arbitrary websites are no longer accepted in development.
const LOOPBACK_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

app.use(
	cors({
		origin: function (origin, callback) {
			// Allow requests with no origin (mobile apps, curl, etc.)
			// Also allow "null" origin string from Electron file:// protocol
			if (!origin || origin === "null") return callback(null, true);

			if (
				allowedOrigins.includes(origin) ||
				(process.env.NODE_ENV === "development" && LOOPBACK_ORIGIN.test(origin))
			) {
				callback(null, origin);
			} else {
				callback(new Error("Not allowed by CORS"));
			}
		},
		credentials: true,
	})
);
app.use(express.json({ limit: "10mb" }));
app.use(requestLogger);
// The shop network: only paired PCs (and pairing) get past here
app.use(networkGate());
// While a backup is being restored, every other request waits outside
app.use(maintenanceGate);

// Health check (always accessible)
app.get("/api/v1/health", (req, res) => {
	res.json({
		success: true,
		message: "Adurofie PMS API is running",
		instance: INSTANCE_ID,
		timestamp: new Date().toISOString(),
	});
});

// Setup routes (always accessible - handles first-run initialization)
app.use("/api/v1/setup", setupRoutes);

// Setup guard - blocks all other routes when system is uninitialized
app.use(setupGuard);

// API Routes (only accessible after setup is complete)
app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/organizations", organizationsRoutes);
app.use("/api/v1/branches", branchesRoutes);
app.use("/api/v1/users", usersRoutes);
app.use("/api/v1/product-categories", productCategoriesRoutes);
app.use("/api/v1/products", productsRoutes);
app.use("/api/v1/inventory", inventoryRoutes);
app.use("/api/v1/stock-takes", stockTakesRoutes);
app.use("/api/v1/approvals", approvalsRoutes);
app.use("/api/v1/supplier-returns", supplierReturnsRoutes);
app.use("/api/v1/expenses", expensesRoutes);
app.use("/api/v1/recalls", recallsRoutes);
app.use("/api/v1/customers", customersRoutes);
app.use("/api/v1/suppliers", suppliersRoutes);
app.use("/api/v1/purchase-orders", purchaseOrdersRoutes);
app.use("/api/v1/goods-receipts", goodsReceiptsRoutes);
app.use("/api/v1/supplier-invoices", supplierInvoicesRoutes);
app.use("/api/v1/supplier-payments", supplierPaymentsRoutes);
app.use("/api/v1/sales", salesRoutes);
app.use("/api/v1/returns", returnsRoutes);
app.use("/api/v1/prescriptions", prescriptionsRoutes);
app.use("/api/v1/attachments", attachmentsRoutes);
app.use("/api/v1/cash-sessions", cashSessionsRoutes);
app.use("/api/v1/held-carts", heldCartsRoutes);
app.use("/api/v1/audit-logs", auditLogsRoutes);
app.use("/api/v1/reports", reportsRoutes);
app.use("/api/v1/licenses", licensesRoutes);
app.use("/api/v1/system-settings", systemSettingsRoutes);
app.use("/api/v1/settings", settingsRoutes);
app.use("/api/v1/alerts", alertsRoutes);
app.use("/api/v1/notifications", notificationsRoutes);
app.use("/api/v1/feedback", feedbackRoutes);
app.use("/api/v1/backups", backupsRoutes);
app.use("/api/v1/network", networkRoutes);

// Error handling middleware
app.use((err, req, res, next) => {
	const errorLog = req.log || log;
	errorLog.error({ err, path: req.path, method: req.method }, "Request error");
	// The whole-pesewa triggers (utils/moneyDb.js) refused an amount: a bug,
	// reported as one rather than as a database error
	if (String(err.message).includes("MONEY_NOT_PESEWAS")) {
		return res.status(500).json({
			success: false,
			error: {
				code: "MONEY_NOT_PESEWAS",
				message: "An amount could not be saved because it was not in whole pesewas. Nothing was saved. Please report this to Adurofie support.",
			},
		});
	}
	res.status(err.status || 500).json({
		success: false,
		error: {
			code: err.code || "INTERNAL_ERROR",
			message: err.message || "An unexpected error occurred",
		},
	});
});

// 404 handler
app.use((req, res) => {
	res.status(404).json({
		success: false,
		error: {
			code: "NOT_FOUND",
			message: `Route ${req.method} ${req.path} not found`,
		},
	});
});

let server = null;
let serverReady = false;
let shuttingDown = false;

// The shop network's listener serves this same app (services/networkSharing.js)
setNetworkHandler(app);

// Message the desktop app (no-op when started standalone)
function notifyParent(message) {
	return new Promise((resolve) => {
		if (!process.send || !process.connected) return resolve();
		process.send(message, () => resolve());
	});
}

// The desktop app keeps running in the tray and starts with Windows while
// this PC shares with the other PCs (electron/mainPc.js). It is told this
// PC's setting, the listener's state and whether the plan includes Multi-PC
// at start and after each change. One message at a time, each reading the
// state as it is sent, so the last one is always the current state.
let sharingNotices = Promise.resolve();
function tellSharingState() {
	if (!process.send) return;
	sharingNotices = sharingNotices.then(async () => {
		if (shuttingDown) return;
		const settings = readSharingSettings();
		const listener = networkListenerState();
		let inPlan = false;
		try {
			const organization = await db("organizations").orderBy("created_at").first("id");
			inPlan = organization ? await planIncludes(db, organization.id, [FEATURE_MODULES.MULTI_PC]) : false;
		} catch (error) {
			log.warn({ err: error }, "Could not read whether the plan includes Multi-PC");
		}
		await notifyParent({
			type: "network",
			enabled: settings.enabled,
			running: listener.running,
			port: listener.port ?? settings.port,
			error: listener.error,
			inPlan,
		});
	}).catch((error) => log.warn({ err: error }, "Could not tell the desktop app about sharing"));
}

// Initialize database and start server
async function start() {
	try {
		await initializeDatabase();
		log.info("Database initialized successfully");
	} catch (error) {
		log.fatal({ err: error }, "Failed to start server");
		await notifyParent({
			type: "error",
			code: error.code || "DATABASE_ERROR",
			message: `Database initialization failed: ${error.message}`,
		});
		process.exit(1);
	}

	server = app.listen(PORT, HOST);

	server.once("listening", () => {
		serverReady = true;
		const { port } = server.address();
		log.info({ host: HOST, port, url: `http://${HOST}:${port}` }, "Server started");
		log.info({ apiUrl: `http://${HOST}:${port}/api/v1` }, "API available");
		notifyParent({ type: "ready", port });
		// Automatic backups (paid tiers): first check two minutes after start
		startBackupScheduler();
		// Licence re-check with the licence server (LICENSE_API_URL, passed by
		// the desktop app): first about a minute after start
		startLicenceCheckScheduler();
		// The main PC sharing with the other PCs, if this PC's setting says so
		startSharingIfOn()
			.catch((error) => log.error({ err: error }, "Could not share on the shop network"))
			.finally(() => tellSharingState());
	});

	server.once("error", async (error) => {
		const message =
			error.code === "EADDRINUSE"
				? `Port ${PORT} on ${HOST} is already in use by another program`
				: error.message;
		log.fatal({ err: error, host: HOST, port: PORT }, message);
		await notifyParent({ type: "error", code: error.code, message });
		process.exit(1);
	});
}

// Stop at once (on Windows: TerminateProcess). process.exit() would wait
// for a backup check running in a worker thread, which can take many
// seconds; SQLite's journal keeps the database whole either way.
function exitNow() {
	process.kill(process.pid, "SIGKILL");
}

// Close the HTTP server and the database cleanly, then exit
async function shutdown(reason) {
	if (shuttingDown) return;
	shuttingDown = true;
	log.info({ reason }, "Shutting down");

	// Never hang on exit, e.g. because of a slow request. The timer can't fire
	// while a big backup step runs on this thread, so the desktop app's own
	// kill after 2 s is what really bounds a stop.
	setTimeout(exitNow, 1500).unref();
	stopBackupScheduler();
	stopLicenceCheckScheduler();

	const { job, phase } = getJobState();
	if (job) {
		// Never close the database under a running job: a restore would fail
		// half-way and try to put the previous data back without a connection.
		// The desktop app waits for a restore that is replacing data before it
		// asks to stop (electron/closeFlow.js); if it stops anyway, the next
		// start finishes or cancels the restore (restore-pending.json), and a
		// backup cut off leaves only .partial files, removed then too.
		log.warn({ job, phase }, "Stopping while a backup or restore is running");
		await flushLogs();
		exitNow();
		return;
	}

	try {
		await stopNetworkListener();
		if (server) {
			await new Promise((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections?.();
			});
		}
		await closeConnections();
	} catch (error) {
		log.error({ err: error }, "Error during shutdown");
	}
	process.exit(0);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

/**
 * {type: 'close-backup', id}: the desktop app is closing. Back up if anything
 * was saved since the last backup (services/backups.js runCloseBackup), and
 * answer {type: 'close-backup-result', id, ran, ok, reason, ...}. Stages
 * ({type: 'close-backup-stage', id, stage: 'waiting' | 'backup' | 'mirror',
 * job?, folder?}) tell it when there is something to wait for, so it shows
 * its window only then. Over IPC, not HTTP: whoever closes the app (a cashier
 * too) needs no permission for this.
 */
async function handleCloseBackup({ id }) {
	const reply = (result) => notifyParent({ type: "close-backup-result", id, ...result });
	if (!serverReady || shuttingDown) {
		// Still starting (migrations, a safety copy): nothing to back up yet
		return reply({ ran: false, reason: "not-ready" });
	}
	// The scheduler mustn't start another backup in the meantime
	stopBackupScheduler();
	let result;
	try {
		result = await runCloseBackup({
			onStage: (stage, details = {}) => notifyParent({ type: "close-backup-stage", id, stage, ...details }),
		});
	} catch (error) {
		log.error({ err: error }, "Backup at closing failed");
		result = { ran: false, ok: false, reason: "failed", message: error.message };
	}
	if (!result.ran && ["restore-running", "busy"].includes(result.reason) && !shuttingDown) {
		// The app may stay open (the user can choose to wait for the restore)
		startBackupScheduler();
	}
	log.info({ ran: result.ran, ok: result.ok ?? null, reason: result.reason || null, durationMs: result.durationMs }, "Backup at closing");
	await reply(result);
}

// Started by the desktop app: stop when asked, and never outlive the app
// (e.g. after a crash or force-quit) - an orphaned backend would keep the
// port and the database file locked.
if (process.send) {
	// Backups and restores starting, changing phase and ending, so closing
	// the app can wait for a restore (electron/closeFlow.js)
	onJobChange((state) => {
		notifyParent({ type: "job", ...state });
	});
	// Sharing switched on or off, or its listener started or stopped
	onSharingChange(tellSharingState);
	process.on("message", (message) => {
		switch (message?.type) {
			case "shutdown":
				shutdown("requested by desktop app");
				break;
			case "close-backup":
				handleCloseBackup(message);
				break;
			default:
				break;
		}
	});
	process.on("disconnect", () => shutdown("desktop app exited"));
}

start();
