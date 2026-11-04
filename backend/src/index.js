import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { initializeDatabase } from "./config/database.js";
import { requestLogger, createLogger } from "./utils/logger.js";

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
import syncRoutes from "./routes/sync.js";
import systemSettingsRoutes from "./routes/systemSettings.js";
import settingsRoutes from "./routes/settings.js";
import alertsRoutes from "./routes/alerts.js";
import notificationsRoutes from "./routes/notifications.js";
import feedbackRoutes from "./routes/feedback.js";
import backupRoutes from "./routes/backup.js";

const app = express();
const PORT = process.env.PORT || 3001;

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

app.use(
	cors({
		origin: function (origin, callback) {
			// Allow requests with no origin (mobile apps, curl, etc.)
			// Also allow "null" origin string from Electron file:// protocol
			if (!origin || origin === "null") return callback(null, true);

			if (
				allowedOrigins.includes(origin) ||
				process.env.NODE_ENV === "development"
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

// Health check (always accessible)
app.get("/api/v1/health", (req, res) => {
	res.json({
		success: true,
		message: "Adurofie PMS API is running",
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
app.use("/api/v1/customers", customersRoutes);
app.use("/api/v1/suppliers", suppliersRoutes);
app.use("/api/v1/purchase-orders", purchaseOrdersRoutes);
app.use("/api/v1/goods-receipts", goodsReceiptsRoutes);
app.use("/api/v1/supplier-invoices", supplierInvoicesRoutes);
app.use("/api/v1/supplier-payments", supplierPaymentsRoutes);
app.use("/api/v1/sales", salesRoutes);
app.use("/api/v1/returns", returnsRoutes);
app.use("/api/v1/prescriptions", prescriptionsRoutes);
app.use("/api/v1/cash-sessions", cashSessionsRoutes);
app.use("/api/v1/held-carts", heldCartsRoutes);
app.use("/api/v1/audit-logs", auditLogsRoutes);
app.use("/api/v1/reports", reportsRoutes);
app.use("/api/v1/licenses", licensesRoutes);
app.use("/api/v1/sync", syncRoutes);
app.use("/api/v1/system-settings", systemSettingsRoutes);
app.use("/api/v1/settings", settingsRoutes);
app.use("/api/v1/alerts", alertsRoutes);
app.use("/api/v1/notifications", notificationsRoutes);
app.use("/api/v1/feedback", feedbackRoutes);
app.use("/api/v1/backup", backupRoutes);

// Error handling middleware
app.use((err, req, res, next) => {
	const errorLog = req.log || log;
	errorLog.error({ err, path: req.path, method: req.method }, "Request error");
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

// Initialize database and start server
async function start() {
	try {
		await initializeDatabase();
		log.info("Database initialized successfully");

		app.listen(PORT, () => {
			log.info({ port: PORT, url: `http://localhost:${PORT}` }, "Server started");
			log.info({ apiUrl: `http://localhost:${PORT}/api/v1` }, "API available");
		});
	} catch (error) {
		log.fatal({ err: error }, "Failed to start server");
		process.exit(1);
	}
}

start();
