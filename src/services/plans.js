/**
 * The plans shown in Settings > License
 *
 * Which plans exist, their limits and which features each one includes are
 * set in the admin platform (Tier Configs). This file shows them from the
 * licence server (GET /api/public/license/plans), keeps the last answer for
 * when the PC is offline, and only falls back to the built-in table if the
 * PC has never reached the server.
 *
 * This is what's on offer. What this pharmacy can use comes from its own
 * licence (activation, src/services/license.js), not from this list.
 */
import { getLicensePlans } from "./licenseApi";
import { getAllTiersSync } from "./license";
import { BUILTIN_FEATURE_GROUPS } from "@/config/builtinPlans";
import { createLogger } from "../utils/logger";

const log = createLogger("plans");

const CACHE_KEY = "pms_plan_comparison";

// Admin platform feature categories, in display order
const CATEGORIES = [
	{ id: "pharmacy", name: "Pharmacy" },
	{ id: "sales", name: "Sales & POS" },
	{ id: "inventory", name: "Inventory & purchasing" },
	{ id: "reporting", name: "Reports & analytics" },
	{ id: "system", name: "Security & system" },
	{ id: "enterprise", name: "Multi-branch & integrations" },
	{ id: "support", name: "Support" },
];

function titleCase(text) {
	return String(text || "Other")
		.replace(/[_-]+/g, " ")
		.replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function toLimit(value) {
	const number = Number(value);
	return Number.isFinite(number) ? number : null;
}

/**
 * Turn the server's { plans, features } into what the page shows (pure).
 * Throws if there is nothing usable, so callers fall back.
 */
export function normalizePlans(response) {
	const serverPlans = Array.isArray(response?.plans) ? response.plans : [];
	const catalogue = Array.isArray(response?.features) ? response.features : [];
	const plans = serverPlans
		.filter((plan) => plan && typeof plan.code === "string" && plan.code)
		.map((plan) => ({
			id: plan.code.toLowerCase(),
			code: plan.code,
			name: plan.name || titleCase(plan.code.toLowerCase()),
			description: plan.description || "",
			limits: {
				users: toLimit(plan.limits?.maxUsers),
				branches: toLimit(plan.limits?.maxBranches),
				products: toLimit(plan.limits?.maxProducts),
			},
			features: plan.features && typeof plan.features === "object" ? plan.features : {},
		}));
	if (!plans.length) {
		throw new Error("The licence server sent no plans");
	}

	const known = new Map(CATEGORIES.map((category, index) => [category.id, index]));
	const byCategory = new Map();
	for (const feature of catalogue) {
		if (!feature || typeof feature.key !== "string") continue;
		const category = feature.category || "other";
		if (!byCategory.has(category)) byCategory.set(category, []);
		byCategory.get(category).push({
			key: feature.key,
			name: feature.name || feature.key,
			description: feature.description || "",
			byPlan: Object.fromEntries(plans.map((plan) => [plan.id, plan.features[feature.key] === true])),
		});
	}
	const groups = [...byCategory.entries()]
		.sort(([a], [b]) => (known.get(a) ?? 99) - (known.get(b) ?? 99) || a.localeCompare(b))
		.map(([id, features]) => ({
			id,
			name: CATEGORIES.find((category) => category.id === id)?.name || titleCase(id),
			features,
		}));

	return { plans, groups };
}

/**
 * The built-in table, for a PC that has never reached the licence server
 */
export function builtinComparison() {
	const plans = getAllTiersSync().map((tier) => ({
		id: tier.id,
		code: tier.id.toUpperCase(),
		name: tier.name,
		description: tier.description,
		limits: { ...tier.limits },
	}));
	const groups = BUILTIN_FEATURE_GROUPS.map((group) => ({
		id: group.id,
		name: group.name,
		description: group.description,
		features: group.features.map((feature) => ({
			name: feature.name,
			description: feature.description,
			note: feature.note,
			byPlan: Object.fromEntries(plans.map((plan) => [plan.id, feature[plan.id] === true])),
		})),
	}));
	return { plans, groups, source: "builtin", fetchedAt: null };
}

function readCache() {
	try {
		const raw = localStorage.getItem(CACHE_KEY);
		return raw ? JSON.parse(raw) : null;
	} catch {
		return null;
	}
}

function writeCache(response) {
	try {
		localStorage.setItem(CACHE_KEY, JSON.stringify({ fetchedAt: new Date().toISOString(), response }));
	} catch {
		// Not being able to cache only means no offline copy
	}
}

/**
 * What to show straight away, without waiting for the server: the last
 * answer from the server, else the built-in table
 */
export function getPlanComparisonSync() {
	const cached = readCache();
	if (cached?.response) {
		try {
			return { ...normalizePlans(cached.response), source: "cache", fetchedAt: cached.fetchedAt || null };
		} catch {
			// A damaged cache falls through to the built-in table
		}
	}
	return builtinComparison();
}

/**
 * The plans from the licence server, or the best fallback when it can't be
 * reached. source: "server" | "cache" | "builtin"
 */
export async function getPlanComparison() {
	try {
		const response = await getLicensePlans();
		const comparison = normalizePlans(response);
		writeCache(response);
		return { ...comparison, source: "server", fetchedAt: new Date().toISOString() };
	} catch (error) {
		log.warn("Could not load the plans from the licence server:", error?.message);
		return getPlanComparisonSync();
	}
}
