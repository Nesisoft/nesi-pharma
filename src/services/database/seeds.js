import db, { generateId, now } from "./db";
import bcrypt from "bcryptjs";
import { createLogger } from "../../utils/logger";

const log = createLogger("seeds");

const ORG_ID = "default-org-id";
const BRANCH_ID = "default-branch-id";
const ADMIN_ID = "default-admin-id";

export async function seedDatabase() {
	// Check if already seeded
	const existing = await db.organizations.get(ORG_ID);
	if (existing) {
		log.info("Database already seeded");
		return;
	}

	log.info("Seeding database...");

	// Seed organization
	await db.organizations.add({
		id: ORG_ID,
		name: "My Pharmacy",
		address: "",
		phone: "",
		email: "",
		subscription_tier: "basic",
		is_active: 1,
		created_at: now(),
		updated_at: now(),
	});

	// Seed branch
	await db.branches.add({
		id: BRANCH_ID,
		organization_id: ORG_ID,
		name: "Main Branch",
		is_main_branch: 1,
		is_active: 1,
		created_at: now(),
		updated_at: now(),
	});

	// Seed admin user
	const passwordHash = await bcrypt.hash("admin123", 10);
	await db.users.add({
		id: ADMIN_ID,
		organization_id: ORG_ID,
		branch_id: BRANCH_ID,
		username: "admin",
		email: "admin@pharmacy.local",
		password_hash: passwordHash,
		full_name: "System Administrator",
		role: "admin",
		is_active: 1,
		created_at: now(),
		updated_at: now(),
	});

	// Seed product categories
	const categories = [
		"Antibiotics",
		"Analgesics",
		"Antipyretics",
		"Antacids",
		"Antihypertensives",
		"Antidiabetics",
		"Antihistamines",
		"Vitamins & Supplements",
		"Topical Medications",
		"Over-the-Counter",
	];

	for (const name of categories) {
		await db.product_categories.add({
			id: generateId(),
			organization_id: ORG_ID,
			name,
			created_at: now(),
			updated_at: now(),
		});
	}

	// Seed default system settings
	const settings = [
		{ key: "currency", value: "GHS", type: "string" },
		{ key: "tax_rate", value: "0.00", type: "number" },
		{ key: "low_stock_threshold", value: "10", type: "number" },
		{ key: "expiry_alert_days", value: "90", type: "number" },
		{
			key: "receipt_header",
			value: "Thank you for your patronage",
			type: "string",
		},
		{ key: "receipt_footer", value: "Health is Wealth", type: "string" },
		{ key: "auto_backup_enabled", value: "false", type: "boolean" },
	];

	for (const setting of settings) {
		await db.system_settings.add({
			id: generateId(),
			organization_id: ORG_ID,
			setting_key: setting.key,
			setting_value: setting.value,
			setting_type: setting.type,
			updated_at: now(),
		});
	}

	log.info("Database seeded successfully!");
}
