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
 * licence (activation, src/services/license.js), not from this list. The
 * one exception is the free plan (the admin platform's BASIC plan), which a
 * PC without a licence uses: getFreePlan().
 */
import { getLicensePlans } from "./licenseApi";
// Straight from the shared catalogue, not "@/config/features": that file
// uses this one for the free plan, so this one must not import it back
import { APP_FEATURE_KEYS, toAppFeatures } from "../../backend/src/constants/features.js";
import { BUILTIN_PLANS_RESPONSE, BUILTIN_RECORDED_AT, builtinPlan } from "@/config/builtinPlans";
import { FREE_PLAN_CODE } from "@/config/planSnapshotTools";
import { createLogger } from "../utils/logger";

const log = createLogger("plans");

const CACHE_KEY = "pms_plan_comparison";

// The admin platform's plan that a PC without a licence uses
export { FREE_PLAN_CODE };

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
	return value !== null && value !== undefined && Number.isFinite(number) ? number : null;
}

// The server sends prices as text ("500"); null when there is none
function toPrice(value) {
	if (value === null || value === undefined || value === "") return null;
	const number = Number(value);
	return Number.isFinite(number) ? number : null;
}

/**
 * Turn the server's { plans, features } into what the page shows (pure).
 * Only features this app implements are listed: the admin platform's
 * catalogue also has features it doesn't (e.g. API Access).
 * Throws if there is nothing usable, so callers fall back.
 */
export function normalizePlans(response) {
	const serverPlans = Array.isArray(response?.plans) ? response.plans : [];
	const catalogue = Array.isArray(response?.features) ? response.features : [];
	const plans = serverPlans
		.filter((plan) => plan && typeof plan.code === "string" && plan.code)
		.map((plan, index) => ({
			id: plan.code.toLowerCase(),
			code: plan.code,
			name: plan.name || titleCase(plan.code.toLowerCase()),
			description: plan.description || "",
			price: toPrice(plan.price),
			currency: typeof plan.currency === "string" ? plan.currency : "",
			// The admin platform's display order
			order: index,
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

	const appFeatures = new Set(APP_FEATURE_KEYS);
	const known = new Map(CATEGORIES.map((category, index) => [category.id, index]));
	const byCategory = new Map();
	for (const feature of catalogue) {
		if (!feature || typeof feature.key !== "string" || !appFeatures.has(feature.key)) continue;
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
 * The built-in plans, for a PC that has never reached the licence server: the
 * licence server's answer recorded in src/config/plansSnapshot.json, shown
 * the same way. fetchedAt is when it was recorded.
 */
export function builtinComparison() {
	return { ...normalizePlans(BUILTIN_PLANS_RESPONSE), source: "builtin", fetchedAt: BUILTIN_RECORDED_AT };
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
 * answer from the server, else the built-in plans. The PC's own answer always
 * wins, however old: the free plan (getFreePlan) comes from it too.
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

/**
 * A plan from the licence server's last answer (any code, e.g. GOLD_TIER),
 * or null if this PC never reached the server or the plan isn't on offer
 */
export function getCachedPlan(code) {
	const cached = readCache();
	if (!code || !cached?.response) return null;
	try {
		const id = String(code).toLowerCase();
		return normalizePlans(cached.response).plans.find((plan) => plan.id === id) || null;
	} catch {
		return null;
	}
}

/**
 * A plan's name for display: the admin platform's name when known, else the
 * built-in name, else the code itself ("gold_tier" -> "Gold Tier")
 */
export function planDisplayName(code) {
	if (!code) return "";
	const id = String(code).toLowerCase();
	return getCachedPlan(id)?.name || builtinPlan(id)?.name || titleCase(id);
}

/**
 * The free plan, which a PC without a licence uses: the admin platform's
 * BASIC plan as of the licence server's last answer, with this app's
 * features. null if this PC never reached the server (or BASIC isn't on
 * offer), in which case the built-in one applies (currentFreePlan).
 */
export function getFreePlan() {
	const plan = getCachedPlan(FREE_PLAN_CODE);
	if (!plan) return null;
	const builtinLimits = builtinPlan(FREE_PLAN_CODE)?.limits || {};
	return {
		id: plan.id,
		code: plan.code,
		name: plan.name,
		features: toAppFeatures(plan.features),
		limits: {
			users: plan.limits.users ?? builtinLimits.users ?? null,
			branches: plan.limits.branches ?? builtinLimits.branches ?? null,
			products: plan.limits.products ?? builtinLimits.products ?? null,
		},
	};
}

/**
 * The free plan to show, and the features of a pharmacy that has none saved
 * yet: the licence server's last answer (getFreePlan), else the built-in
 * BASIC plan. Never apply it to the pharmacy: applying the free plan needs a
 * real answer from the server (applyFreePlanIfUnlicensed in license.js).
 */
export function currentFreePlan() {
	return getFreePlan() || builtinPlan(FREE_PLAN_CODE);
}
