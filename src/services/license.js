import {
	LEGACY_BUILTIN_FREE_FEATURES,
	featureLabel,
	isCompletePlan,
	planLimits,
	refreshFeatureConfig,
	toAppFeatures,
} from "@/config/features";
import { builtinPlan } from "@/config/builtinPlans";
import {
	FREE_PLAN_CODE,
	currentFreePlan,
	getCachedPlan,
	getFreePlan,
	getPlanComparison,
	planDisplayName,
} from "./plans";
import * as licenseApi from "./licenseApi";
import api from "../api/client";
import { createLogger } from "../utils/logger";

const log = createLogger("license");

/**
 * License Service
 * Handles license key validation, activation, and tier management
 * Integrates with external license management API
 *
 * A licence has a legacy tier (basic/standard/professional/enterprise) and
 * its real plan, planCode: the admin platform's plan code, lowercased. They
 * differ for custom plans (GOLD_TIER has the tier basic), so show and
 * compare plans by planCode.
 *
 * The local database is the only record of whether this PC is licensed (an
 * active licence row). The backend re-checks that licence with the licence
 * server (backend/src/services/licenceCheck.js); runLicenceCheck() asks it
 * to, and licenceWarnings() turns what it found into warnings.
 */

// Earlier versions kept the full licence key here and treated it as "this PC
// is licensed". Only cleared now.
const LICENSE_KEY_STORAGE = "pms_license_key";

// Storage key for the free plan's features last applied on this PC by
// earlier versions. The backend keeps that record now (plan_features_applied);
// this one is only sent the first time, so the switch-over keeps the
// pharmacy's own switches.
const FREE_PLAN_APPLIED_STORAGE = "pms_free_plan_applied";

// A licence the licence server activated but this PC could not save yet:
// Activate (or the next admin sign-in) saves it without activating again,
// which would use up another activation
const PENDING_STORE_STORAGE = "pms_pending_licence_store";

// Sent on window after a licence check, with { result, licence }
export const LICENCE_CHECKED_EVENT = "adurofie:licence-checked";

// Warn admins when the licence could not be verified for this long
export const UNVERIFIED_WARNING_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The licence server could answer about the key but not send its plan (it
// answers valid with features {} when it can't read the plan)
const PLAN_MISSING_MESSAGE = "The licence server could not send your plan. Try again in a few minutes.";

/**
 * The plan in a licence server answer, or null unless it is whole: the
 * server sends the limits with the features (maxUsers, maxBranches,
 * maxProducts; -1 = unlimited), and without them the plan is unknown.
 * Returns { features: this app's features, limits: { users, branches, products } }.
 */
const planFromServer = (serverFeatures) =>
	isCompletePlan(serverFeatures)
		? { features: toAppFeatures(serverFeatures), limits: planLimits(serverFeatures) }
		: null;

// Limits the License tab can show: users, branches and products, each a number
const hasAllLimits = (limits) =>
	Boolean(limits) &&
	typeof limits === "object" &&
	["users", "branches", "products"].every((key) => typeof limits[key] === "number" && Number.isFinite(limits[key]));

// A PC without a licence uses the free plan: the admin platform's BASIC plan
// once this PC has reached the licence server, else the built-in one
// (currentFreePlan in ./plans)
const unlicensedInfo = () => {
	const free = currentFreePlan();
	return {
		active: false,
		licensed: false,
		tier: "basic",
		planCode: free.code.toLowerCase(),
		tierName: `${free.name} (Free)`,
		features: free.features,
		// features are the plan's (see getCurrentLicense)
		featuresKnown: true,
		limits: free.limits,
	};
};

const isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * A plan's features and limits by its code, for a licence row stored without
 * them (or with damaged ones): the licence server's last answer for that
 * plan, else the built-in plans (backend/src/constants/plansSnapshot.json); null when
 * neither has it (e.g. a custom plan this PC has never seen)
 */
const knownPlan = (code) => {
	const cached = getCachedPlan(code);
	if (cached) return { features: toAppFeatures(cached.features), limits: cached.limits };
	return builtinPlan(code);
};

// The free plan's features last applied on this PC by an earlier version:
// undefined if none was applied, null if the record can't be read
const readAppliedFreePlan = () => {
	try {
		const raw = localStorage.getItem(FREE_PLAN_APPLIED_STORAGE);
		if (raw === null || raw === undefined) return undefined;
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
	} catch {
		return null;
	}
};

const readJsonStorage = (key) => {
	try {
		const raw = localStorage.getItem(key);
		const parsed = raw ? JSON.parse(raw) : null;
		return parsed && typeof parsed === "object" ? parsed : null;
	} catch {
		return null;
	}
};

const writeStorage = (key, value) => {
	try {
		if (value === null) localStorage.removeItem(key);
		else localStorage.setItem(key, JSON.stringify(value));
	} catch {
		// Only a convenience
	}
};

/**
 * Remove the full licence key an earlier version kept in browser storage
 * (nothing reads it now). Called at every sign-in, so a licensed PC updated
 * from 1.1.0 loses it too.
 */
export const clearStoredLicenseKey = () => {
	try {
		localStorage.removeItem(LICENSE_KEY_STORAGE);
	} catch {
		// ignore
	}
};

const parseStored = (value) => {
	if (!value) return null;
	try {
		return typeof value === "string" ? JSON.parse(value) : value;
	} catch {
		return null;
	}
};

/**
 * Get current license for an organization via API
 */
export const getCurrentLicense = async () => {
	try {
		const response = await api.get("/licenses/current");
		if (!response.success || !response.data) {
			return unlicensedInfo();
		}

		const license = response.data;
		const planCode = String(license.plan_code || license.tier || "basic").toLowerCase();
		const isExpired = Boolean(license.expires_at) && new Date(license.expires_at) < new Date();

		// The plan's features as stored at activation or by the last licence
		// check. A licence stored without them uses its plan's from the plans
		// list (knownPlan), else, only to show something, the built-in plan of
		// its legacy tier: featuresKnown is false then, since a custom plan
		// (GOLD_TIER has the tier basic) may include more.
		const plan = knownPlan(planCode);
		const tierPlan = builtinPlan(license.tier) || builtinPlan(FREE_PLAN_CODE);
		const storedFeatures = parseStored(license.features);
		let features;
		let featuresKnown = true;
		if (isPlainObject(storedFeatures) && Object.keys(storedFeatures).length > 0) {
			features = storedFeatures;
		} else {
			if (license.features && !isPlainObject(storedFeatures)) {
				log.warn("Could not parse stored features, using the plan's");
			}
			features = plan?.features || tierPlan?.features || {};
			featuresKnown = Boolean(plan);
		}

		// Use stored limits if they are complete (the License tab shows all three)
		const storedLimits = parseStored(license.limits);
		let limits = tierPlan?.limits || {};
		if (hasAllLimits(storedLimits)) {
			limits = storedLimits;
		} else if (hasAllLimits(plan?.limits)) {
			limits = plan.limits;
		}

		// Licence enforcement (backend/src/services/licenceCheck.js): a licence
		// the licence server kept refusing is on the free plan until a valid
		// answer. What the pharmacy may switch on is then the backend's
		// entitlement (the free plan, plus backups if they were on), and the
		// free plan's limits apply to new users, branches and products.
		const enforcement = isPlainObject(license.enforcement) ? license.enforcement : null;
		const entitlement = isPlainObject(license.entitlement) ? license.entitlement : null;
		const downgraded = enforcement?.state === "downgraded";
		// Signed licences (1.4.0, backend/src/services/licenceToken.js): a
		// licence the licence server hasn't confirmed for this PC (no signed
		// copy yet, signed for another PC, or no valid check for 60 days) is
		// on the free plan too, until it is. trust: { state, until }
		const trust = isPlainObject(entitlement?.trust) ? entitlement.trust : null;
		const unconfirmed = !downgraded && entitlement?.source === "unconfirmed";
		if (downgraded || unconfirmed) {
			const free = currentFreePlan();
			features = isPlainObject(entitlement?.features) ? entitlement.features : free.features;
			featuresKnown = true;
			limits = free.limits;
		}

		return {
			id: license.id,
			active: license.status === "active" && !isExpired,
			// A licence row exists (even an expired one)
			licensed: true,
			status: license.status,
			tier: license.tier,
			planCode,
			tierName: planDisplayName(planCode),
			licenseKey: maskLicenseKey(license.license_key),
			activatedAt: license.activated_at,
			expiresAt: license.expires_at,
			validFrom: license.valid_from,
			duration: license.duration,
			isExpired,
			features,
			featuresKnown,
			limits,
			activationId: license.activation_id,
			// What the last check with the licence server found
			lastCheckedAt: license.last_checked_at || null,
			lastVerifiedAt: license.last_verified_at || null,
			checkStatus: license.check_status || null,
			checkError: license.check_error || null,
			// { state: ok | warning | due | downgraded, kind, since, downgradeOn }
			enforcement,
			// On the free plan because of enforcement (features and limits above
			// are the free plan's)
			downgraded,
			// Not confirmed for this PC by the licence server: on the free plan
			unconfirmed,
			// On the free plan for either reason
			onFreePlan: downgraded || unconfirmed,
			// { state: signed | unsigned | other_device | lease_ended | invalid, until }
			trust,
		};
	} catch (error) {
		log.error("Error getting current license:", error);
		// Not known whether this PC has a licence: its plan isn't known either
		return { ...unlicensedInfo(), featuresKnown: false };
	}
};

/**
 * Mask license key for display (show only first and last segments)
 */
const maskLicenseKey = (key) => {
	if (!key) return "";
	const parts = key.split("-");
	if (parts.length < 5) return key;
	return `${parts[0]}-****-****-${parts[3]}-${parts[4]}`;
};

/**
 * Was the licence server unavailable (no network, too many requests, a
 * server error, an answer that isn't the server's), as opposed to answering
 * about the key (e.g. 403 revoked, 404 not found)? Errors from licenseApi
 * carry status, network and unexpected.
 */
const serverUnavailable = (error) =>
	Boolean(error) &&
	(error.network === true ||
		error.unexpected === true ||
		error.status === 429 ||
		(typeof error.status === "number" && error.status >= 500) ||
		// No status at all: not an answer from the server
		(error.status === undefined && error.body == null));

/**
 * Only admins may activate or deactivate the licence. Asked before the
 * licence server is contacted, so a refused change never half happens. If
 * the role can't be read (the local backend is busy or restarting), say so
 * rather than blame the role.
 */
const assertCanManageLicence = async () => {
	let role = null;
	try {
		role = (await api.get("/auth/me"))?.data?.user?.role ?? null;
	} catch (error) {
		log.warn("Could not check who is signed in:", error.message);
	}
	if (!role) {
		throw new Error("Could not check who is signed in. Try again.");
	}
	if (role !== "admin") {
		throw new Error("Only an administrator can activate or deactivate the licence.");
	}
};

/**
 * Verify a license key with the external API
 * Returns license information without activating
 */
export const verifyLicenseKey = async (licenseKey) => {
	try {
		const response = await licenseApi.verifyLicense(licenseKey);

		if (!response.valid) {
			return {
				valid: false,
				error: response.message || "Invalid license key",
			};
		}

		// Tier is already normalized to lowercase by licenseApi
		const tier = response.tier || response.license?.tier?.toLowerCase();

		return {
			valid: true,
			tier: tier,
			tierName: planDisplayName(response.license?.tierCode || tier),
			status: response.status || response.license?.status?.toLowerCase(),
			license: response.license,
			message: response.message,
		};
	} catch (error) {
		// The server answered about this key (revoked, expired, suspended,
		// unknown, malformed): that is the answer
		if (!serverUnavailable(error)) {
			return {
				valid: false,
				error: error.message || "Invalid license key",
			};
		}

		// The server could not be reached or had a problem: only the key's
		// format can be checked here
		log.warn("License server unavailable, checking the key's format only:", error.message);
		return validateLicenseOffline(licenseKey);
	}
};

/**
 * Offline license validation (fallback when API is unreachable)
 * Only validates format, cannot verify with server
 *
 * Server generates keys in format: XXXX-XXXX-XXXX-XXXX-XXXX
 * Example: S2PQ-UACH-4MLL-UZHH-9CPQ
 * First character indicates tier: B=Basic, S=Standard, P=Professional, E=Enterprise
 */
const validateLicenseOffline = (licenseKey) => {
	if (!licenseKey || typeof licenseKey !== "string") {
		return { valid: false, error: "License key is required" };
	}

	const key = licenseKey.trim().toUpperCase();

	// Pattern: 5 segments of 4 alphanumeric characters each
	const pattern =
		/^([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4})$/;
	const match = key.match(pattern);

	if (!match) {
		return {
			valid: false,
			error:
				"Invalid license key format. Expected format: XXXX-XXXX-XXXX-XXXX-XXXX",
		};
	}

	// First character of first segment indicates tier
	const tierCode = match[1][0];
	const CODE_TO_TIER = {
		B: "basic",
		S: "standard",
		P: "professional",
		E: "enterprise",
	};
	const tier = CODE_TO_TIER[tierCode] || "basic";

	return {
		valid: true,
		tier,
		tierName: planDisplayName(tier),
		offlineValidation: true,
		message: "License validated offline. Online verification recommended.",
	};
};

/**
 * Save a licence the licence server activated (POST /licenses/store, which
 * also gives the pharmacy the plan's features). If this PC can't save it,
 * keep it for the next try instead of carrying on without a licence row.
 */
const saveActivatedLicence = async (record) => {
	try {
		await api.post("/licenses/store", record.body);
	} catch (error) {
		writeStorage(PENDING_STORE_STORAGE, record);
		throw new Error(
			`The licence was activated with the licence server, but this PC could not save it (${error.message}). Click Activate again to finish.`
		);
	}
	writeStorage(PENDING_STORE_STORAGE, null);
	clearStoredLicenseKey();
	// The backend saved the plan's features: this session uses them now
	await refreshFeatureConfig();
	return {
		success: true,
		...record.result,
		tierName: planDisplayName(record.result.planCode),
	};
};

/**
 * The device id to activate with: the one an earlier activation on this PC
 * used (pms_device_id), so the licence server gives that PC its seat back;
 * else the backend's id for this PC (GET /licenses/device: kept in the data
 * folder, and sent with every licence check). Null if neither can be read
 * (licenseApi then makes one).
 */
const activationDeviceId = async () => {
	try {
		const deviceId = (await api.get("/licenses/device"))?.data?.deviceId;
		if (deviceId) return deviceId;
	} catch (error) {
		log.warn("Could not read this PC's device id:", error.message);
	}
	throw new Error("Could not read this PC's id from Adurofie's backend. Restart Adurofie and try again.");
};

/**
 * Activate a license key
 * 1. Activates on remote license server via licenseApi
 * 2. Stores license info locally via backend API (with the plan's features)
 */
export const activateLicense = async (licenseKey, pharmacyInfo = null) => {
	await assertCanManageLicence();
	const key = String(licenseKey || "").trim().toUpperCase();

	// Activated with the licence server before, but not saved on this PC
	const pending = readJsonStorage(PENDING_STORE_STORAGE);
	if (pending?.licenseKey === key && pending.body && pending.result) {
		return saveActivatedLicence(pending);
	}

	// First verify the license
	const verification = await verifyLicenseKey(licenseKey);
	if (!verification.valid) {
		throw new Error(verification.error || "Invalid license key");
	}
	// The server answered but without the plan: activating now would use up
	// an activation for a licence without its features
	const verifiedPlan = verification.offlineValidation ? null : planFromServer(verification.license?.features);
	if (!verification.offlineValidation && !verifiedPlan) {
		throw new Error(PLAN_MISSING_MESSAGE);
	}

	// Build pharmacy object for remote API if pharmacyInfo provided
	let pharmacy = null;
	if (pharmacyInfo) {
		if (typeof pharmacyInfo === "string") {
			// Simple pharmacy name string
			pharmacy = { name: pharmacyInfo };
		} else if (typeof pharmacyInfo === "object") {
			// Full pharmacy object
			pharmacy = pharmacyInfo;
		}
	}

	// Activate on REMOTE license server
	const remoteResult = await licenseApi.activateLicense(licenseKey, pharmacy, { deviceId: await activationDeviceId() });

	if (!remoteResult.success) {
		throw new Error(remoteResult.message || "License activation failed on server");
	}
	// The licence the server signed for this PC: the only thing the backend
	// stores (an admin platform without its signing key sends none)
	if (!remoteResult.token) {
		throw new Error(
			"The licence server activated the licence but sent no signed licence for this PC. Try again in a few minutes, or contact Adurofie support."
		);
	}

	// Extract license data from remote response
	const license = remoteResult.license || {};
	const activation = remoteResult.activation || {};

	const tier = license.tier || verification.tier || "basic";
	// The real plan: custom plans (e.g. GOLD_TIER) have the legacy tier basic
	const planCode = String(license.tierCode || verification.license?.tierCode || tier).toLowerCase();
	// The plan's features and limits: from the activation answer, else from
	// the verification a moment ago. Neither (the server was unreachable for
	// the verification and could not read the plan for the activation): the
	// licence is saved without a plan, the features stay as they are, and the
	// licence check brings the plan.
	const plan = planFromServer(license.features) || verifiedPlan;
	const features = plan?.features ?? null;
	const limits = plan?.limits ?? null;

	return saveActivatedLicence({
		licenseKey: key,
		// The plan, tier, expiry and activation are the signed licence's
		body: {
			license_key: key,
			licence_token: remoteResult.token,
			activated_at: activation.activatedAt || new Date().toISOString(),
			valid_from: license.validFrom,
			duration: license.duration,
		},
		result: {
			tier,
			planCode,
			duration: license.duration,
			validFrom: license.validFrom,
			expiresAt: license.expiresAt,
			features,
			limits,
			activationId: activation.id,
			message: remoteResult.message || "License activated successfully",
		},
	});
};

/**
 * Save a licence left unsaved by an earlier activation (at an admin's
 * sign-in). Resolves to true when it was saved.
 */
export const finishPendingActivation = async () => {
	const pending = readJsonStorage(PENDING_STORE_STORAGE);
	if (!pending?.body || !pending.result) return false;
	try {
		await saveActivatedLicence(pending);
		return true;
	} catch (error) {
		log.warn("The activated licence is still not saved:", error.message);
		return false;
	}
};

// Answers from the licence server meaning the licence is no longer active
// there, so this PC can go back to the free plan
const ALREADY_FREE_ON_SERVER = [
	"Active activation not found",
	"License key not found",
	"License has been revoked",
	"License has been suspended",
	"License has expired",
];

/**
 * Deactivate current license
 * 1. Deactivates on remote license server via licenseApi
 * 2. Clears license info from local backend and puts the pharmacy on the
 *    free plan
 */
export const deactivateLicense = async () => {
	await assertCanManageLicence();

	// The licence to deactivate: this PC's database is the record (admins get
	// the full key)
	const current = await api.get("/licenses/current");
	const row = current?.data;
	if (!row?.license_key) {
		throw new Error("No active license found to deactivate");
	}

	// Deactivate on REMOTE license server
	try {
		await licenseApi.deactivateLicense(row.license_key, row.activation_id || null);
	} catch (remoteError) {
		log.error("Remote deactivation failed:", remoteError.message);
		const message = String(remoteError.message || "").trim();
		const alreadyFree = ALREADY_FREE_ON_SERVER.includes(message);
		// licenseApi marks a request that got no answer with network: true
		// (never guess from the message: an answer can mention "fetch" too)
		const noConnection = remoteError.network === true;
		// No connection: clean up here anyway (as before). Any other problem
		// means the licence may still be active on the server.
		if (!alreadyFree && !noConnection) {
			throw remoteError;
		}
	}

	// Clear the licence from this PC and go back to the free plan, in one step
	const free = currentFreePlan();
	try {
		await api.post("/licenses/clear", { free_features: free.features, free_plan_code: free.code });
	} catch (clearError) {
		throw new Error(
			`The licence was deactivated with the licence server, but this PC could not remove it (${clearError.message}). Try again.`
		);
	}

	clearStoredLicenseKey();
	await refreshFeatureConfig();

	return {
		success: true,
		message: "License deactivated successfully",
	};
};

/**
 * Check if organization has reached a limit via API
 */
export const checkLimit = async (limitType) => {
	const license = await getCurrentLicense();
	const limit = license.limits[limitType];

	if (limit === -1) {
		return { withinLimit: true, current: 0, limit: "Unlimited" };
	}

	// Get current counts from API
	const response = await api.get("/licenses/limits");
	if (!response.success) {
		return { withinLimit: true, current: 0, limit };
	}

	const counts = response.data;
	let current = 0;

	switch (limitType) {
		case "users":
			current = counts.users || 0;
			break;
		case "branches":
			current = counts.branches || 0;
			break;
		case "products":
			current = counts.products || 0;
			break;
		default:
			return { withinLimit: true, current: 0, limit };
	}

	return {
		withinLimit: current < limit,
		current,
		limit,
		remaining: Math.max(0, limit - current),
	};
};

/**
 * Get license history via API
 */
export const getLicenseHistory = async () => {
	const response = await api.get("/licenses/history");
	if (!response.success) {
		return [];
	}

	return (response.data || []).map((license) => ({
		id: license.id,
		tier: license.tier,
		tierName: planDisplayName(license.plan_code || license.tier),
		status: license.status,
		licenseKey: maskLicenseKey(license.license_key),
		duration: license.duration,
		validFrom: license.valid_from,
		activatedAt: license.activated_at,
		expiresAt: license.expires_at,
		deactivatedAt: license.deactivated_at,
		createdAt: license.created_at,
	}));
};

/**
 * Check if license server is reachable
 */
export const checkServerConnection = async () => {
	return await licenseApi.checkServerConnection();
};

/**
 * Ask the backend to check this PC's licence with the licence server now
 * (POST /licenses/check; at most once an hour unless an admin forces it),
 * and wait for the answer. When the check changed the pharmacy's features,
 * this session gets them at once (refreshFeatureConfig). Tells listeners
 * with LICENCE_CHECKED_EVENT.
 *
 * Resolves to { result, licence, checking }: result is null while the
 * server still hasn't answered after maxWaitMs (checking: true).
 */
export const runLicenceCheck = async ({ force = false, pollMs = 3000, maxWaitMs = 150000 } = {}) => {
	const started = (await api.post("/licenses/check", force ? { force: true } : {}))?.data || {};
	const runId = started.runId;
	let state = started;
	const finished = (s) => Boolean(s?.result) && (runId === undefined || s.result.id >= runId);
	const deadline = Date.now() + maxWaitMs;
	while (!finished(state) && Date.now() < deadline) {
		await sleep(pollMs);
		state = (await api.get("/licenses/check"))?.data || {};
	}
	const result = finished(state) ? state.result : null;

	if (result?.changed) {
		await refreshFeatureConfig();
	}
	const outcome = { result, licence: state.licence || null, checking: !result };
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent(LICENCE_CHECKED_EVENT, { detail: outcome }));
	}
	return outcome;
};

const formatDate = (value) => {
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString();
};

// What the licence server's answers mean, for the pharmacy
const SERVER_ANSWERS = {
	revoked: "The licence server says this licence has been revoked.",
	suspended: "The licence server says this licence has been suspended.",
	expired: "The licence server says this licence has expired.",
	pharmacy_suspended: "The licence server says your pharmacy's account has been suspended.",
	pharmacy_deactivated: "The licence server says your pharmacy's account has been deactivated.",
	pharmacy_inactive: "The licence server says your pharmacy's account is not active.",
	pharmacy_pending: "The licence server says your pharmacy's account is still waiting for approval.",
	activation_inactive: "The licence server says this licence is no longer activated on this PC.",
	activation_other_device: "The licence server says this licence is activated on another PC.",
	not_found: "The licence server does not recognise this licence key.",
};

// What to do about an answer
const answerAction = (kind) => {
	if (kind === "expired") return "Contact Adurofie to renew it.";
	if (kind === "activation_other_device") return "Activate it on this PC in Settings > License.";
	if (kind === "not_found") return "Contact Adurofie support.";
	return "Contact Adurofie to sort it out.";
};

// Answers that switch features off after the grace period (the backend's
// ENFORCEABLE); the others are warnings only
export const ENFORCED_ANSWERS = ["revoked", "suspended", "expired", "pharmacy_suspended", "pharmacy_deactivated"];

// The countdown can't be hidden for its last days
export const COUNTDOWN_ALWAYS_SHOWN_DAYS = 3;

/**
 * Whole days left until a date (pure): 0 on its day or after, rounded up
 * otherwise ("in 1 day" until the moment it is due)
 */
export const daysUntil = (value, now = new Date()) => {
	const time = new Date(value).getTime();
	if (!Number.isFinite(time)) return null;
	return Math.max(0, Math.ceil((time - now.getTime()) / DAY_MS));
};

const SWITCH_OFF = "features outside the free plan";

// Admins are warned this many days before a signed licence's lease ends
export const LEASE_WARNING_DAYS = 14;

/**
 * The warning about a licence the licence server hasn't confirmed for this
 * PC, or whose confirmation runs out soon (info.trust), or null. Not while
 * enforcement already put the PC on the free plan (that warning says why).
 */
const trustWarning = (info, now) => {
	const { state, until } = info.trust || {};
	if (!state || info.downgraded) return null;
	const off = "Features outside the free plan are switched off on this PC";
	switch (state) {
		case "unsigned":
			return {
				kind: "licence_unconfirmed",
				severity: "error",
				dismissible: false,
				message: `The licence server hasn't confirmed this licence for this PC yet. ${off} until it does: connect this PC to the internet and click Check now in Settings > License.`,
			};
		case "other_device":
			return {
				kind: "licence_other_device",
				severity: "error",
				dismissible: false,
				message: `This licence was activated on another PC (this data may come from a backup made there). ${off}. To use the licence here, activate it on this PC in Settings > License; an administrator may need to free the other PC's seat first.`,
			};
		case "lease_ended":
			return {
				kind: "licence_lease_ended",
				severity: "error",
				dismissible: false,
				message: `This PC hasn't reached the licence server since ${formatDate(new Date(new Date(until).getTime() - LEASE_DAYS_MS))}. ${off} until it does: connect this PC to the internet and click Check now in Settings > License.`,
			};
		case "invalid":
			return {
				kind: "licence_invalid",
				severity: "error",
				dismissible: false,
				message: `This PC's licence could not be checked. ${off}. Activate the licence again in Settings > License.`,
			};
		case "signed": {
			const daysLeft = daysUntil(until, now);
			if (daysLeft === null || daysLeft > LEASE_WARNING_DAYS) return null;
			return {
				kind: "licence_lease_ending",
				severity: "warning",
				daysLeft,
				dismissible: daysLeft > COUNTDOWN_ALWAYS_SHOWN_DAYS,
				message: `This PC hasn't reached the licence server for a while. Connect it to the internet before ${formatDate(until)} (in ${daysLeft} ${daysLeft === 1 ? "day" : "days"}), or features outside the free plan switch off then.`,
			};
		}
		default:
			return null;
	}
};

// How long a signed licence's lease is (the admin platform's LEASE_DAYS)
const LEASE_DAYS_MS = 60 * DAY_MS;

// The warning for licence enforcement (info.enforcement), or null
const enforcementWarning = (info, now) => {
	const { state, kind, since, downgradeOn } = info.enforcement || {};
	if (!["warning", "due", "downgraded"].includes(state)) return null;
	const offline = kind === "expired_offline";
	const answer = SERVER_ANSWERS[kind] || SERVER_ANSWERS.revoked;

	if (state === "downgraded") {
		const what = offline
			? `This licence expired on ${formatDate(info.expiresAt)} and this PC could not reach the licence server since, so ${SWITCH_OFF} were switched off on ${formatDate(since)}.`
			: `${answer} ${SWITCH_OFF.charAt(0).toUpperCase()}${SWITCH_OFF.slice(1)} were switched off on ${formatDate(since)}.`;
		const next = offline
			? "Connect this PC to the internet: they come back on as soon as the licence server confirms the licence."
			: `Your data is kept and backups still run. ${answerAction(kind)} The features come back on as soon as the licence server confirms the licence.`;
		return { kind: "downgraded", reason: kind, severity: "error", dismissible: true, message: `${what} ${next}` };
	}

	const daysLeft = state === "due" ? 0 : daysUntil(downgradeOn, now);
	const when =
		state === "due"
			? `${SWITCH_OFF} will be switched off tonight, or the next time Adurofie starts`
			: daysLeft > 0
				? `${SWITCH_OFF} will be switched off on ${formatDate(downgradeOn)} (in ${daysLeft} ${daysLeft === 1 ? "day" : "days"})`
				: `${SWITCH_OFF} will be switched off soon`;
	const message = offline
		? `This licence expired on ${formatDate(info.expiresAt)} and this PC has not reached the licence server since. Connect it to the internet so the licence can be checked: otherwise ${when}.`
		: `${answer} Unless it is sorted out, ${when}. ${answerAction(kind)}`;
	return {
		kind: offline ? "expired_offline" : kind,
		severity: "error",
		state,
		downgradeOn: downgradeOn || null,
		daysLeft,
		// The last days of the countdown stay on screen
		dismissible: state !== "due" && daysLeft > COUNTDOWN_ALWAYS_SHOWN_DAYS,
		message,
	};
};

/**
 * Warnings about this PC's licence, from getCurrentLicense() (pure):
 * [{ kind, severity: 'error' | 'warning', message, dismissible }], the most
 * important first. Answers in ENFORCED_ANSWERS switch features outside the
 * free plan off after a grace period (licence enforcement: the countdown and
 * the switched-off state come from info.enforcement); the others are
 * warnings only.
 */
export const licenceWarnings = (info, now = new Date()) => {
	if (!info?.licensed) return [];
	const warnings = [];
	const enforced = enforcementWarning(info, now);
	if (enforced) warnings.push(enforced);
	const unconfirmed = trustWarning(info, now);
	if (unconfirmed) warnings.push(unconfirmed);
	const enforcedKind = enforced?.reason || enforced?.kind;
	// A licence not confirmed for this PC has its own warning, which says what
	// is switched off ("Your features still work" would not be true then)
	const answerSaysItAll = Boolean(unconfirmed) && !ENFORCED_ANSWERS.includes(info.checkStatus);
	if (SERVER_ANSWERS[info.checkStatus] && info.checkStatus !== enforcedKind && !answerSaysItAll) {
		// An answer without a countdown: from before licence enforcement, or
		// one that is a warning only
		warnings.push({
			kind: info.checkStatus,
			severity: ["not_found", "pharmacy_pending"].includes(info.checkStatus) ? "warning" : "error",
			dismissible: true,
			message: `${SERVER_ANSWERS[info.checkStatus]} Your features still work. ${answerAction(info.checkStatus)}`,
		});
	}
	if (info.isExpired && info.checkStatus !== "expired" && enforcedKind !== "expired_offline") {
		warnings.push({
			kind: "expired_locally",
			severity: "error",
			dismissible: true,
			message: `This licence expired on ${formatDate(info.expiresAt)}. Contact Adurofie to renew it.`,
		});
	}
	// Not confirmed by the licence server for a long time (never: since the
	// activation), and its last check got no answer (check_error is set then;
	// an answer clears it). Not before a check was tried: a PC updated to this
	// version has none yet (the first runs at sign-in or a minute after the
	// start), and it may well be online. A PC whose last check got the
	// server's answer (revoked, expired...) reached the server, and that
	// answer is its warning.
	const lastCheckGotNoAnswer = Boolean(info.lastCheckedAt) && Boolean(info.checkError);
	const verifiedAt = info.lastVerifiedAt || info.activatedAt;
	const age = verifiedAt ? now.getTime() - new Date(verifiedAt).getTime() : NaN;
	// (A licence past its expiry says so with its countdown)
	const offlineCountdown = enforcedKind === "expired_offline";
	if (lastCheckGotNoAnswer && !offlineCountdown && Number.isFinite(age) && age >= UNVERIFIED_WARNING_DAYS * DAY_MS) {
		const since = info.lastVerifiedAt
			? formatDate(info.lastVerifiedAt)
			: `it was activated on ${formatDate(info.activatedAt)}`;
		warnings.push({
			kind: "unverified",
			severity: "warning",
			dismissible: true,
			message: `The licence server has not confirmed this licence since ${since}: this PC could not reach the licence server at its last check. Connect this PC to the internet so the licence can be checked.`,
		});
	}
	return warnings;
};

/**
 * Features switched off because the plan doesn't include them, not yet seen
 * by an admin: { id, features, featureNames, planCode, at } or null
 */
export const getLicenceNotice = async () => {
	const notice = (await api.get("/licenses/notice"))?.data;
	if (!notice || !Array.isArray(notice.features) || !notice.features.length) return null;
	return { ...notice, featureNames: notice.features.map(featureLabel) };
};

export const dismissLicenceNotice = async (id) => {
	await api.post("/licenses/notice/dismiss", { id });
};

// "A", "A and B", "A, B and C"
const listNames = (names) =>
	names.length <= 1 ? names[0] || "" : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/**
 * The notice's text (pure), e.g. "Backup & Restore is not in your plan
 * (Gold) and was switched off." Licence enforcement's notices (source
 * 'enforced' with the server's answer in reason, or 'restored') say why.
 */
export const switchedOffMessage = (notice) => {
	const keys = notice?.features || [];
	const names = listNames(notice?.featureNames || keys.map(featureLabel));
	const many = keys.length > 1;
	if (notice?.source === "restored") {
		return `The licence server confirmed your licence: ${names} ${many ? "are" : "is"} switched on again.`;
	}
	if (notice?.source === "enforced") {
		const why =
			notice.reason === "expired_offline"
				? "this licence expired and this PC could not reach the licence server to check it"
				: (SERVER_ANSWERS[notice.reason] || SERVER_ANSWERS.revoked)
						.replace(/^The licence server says /, "the licence server said ")
						.replace(/\.$/, "");
		return `${names} ${many ? "were" : "was"} switched off because ${why}. The pharmacy is on the free plan until it is sorted out.`;
	}
	const planName = planDisplayName(notice?.planCode);
	const plan = `${notice?.source === "free" ? "the free plan" : "your plan"}${planName ? ` (${planName})` : ""}`;
	return `${names} ${many ? "are" : "is"} not in ${plan} and ${many ? "were" : "was"} switched off.`;
};

// True only if this PC has no active licence row. Throws if it can't tell.
const hasNoLicence = async () => {
	const current = await api.get("/licenses/current");
	return Boolean(current?.success) && !current.data;
};

// The admin platform's BASIC plan, if this PC has its whole plan (limits
// included) from the licence server
const completeFreePlan = () => {
	const free = getFreePlan();
	const cached = getCachedPlan(FREE_PLAN_CODE);
	if (!free || !cached) return null;
	const { users, branches, products } = cached.limits || {};
	if (![users, branches, products].every((value) => typeof value === "number")) return null;
	return { ...free, limits: { users, branches, products } };
};

/**
 * Keep a PC without a licence on the free plan (the admin platform's BASIC
 * plan), so changes to that plan reach it. The backend applies it
 * (POST /licenses/free-plan): features the plan doesn't include are switched
 * off, features new in it are switched on, and the pharmacy's own switches
 * for the rest stay. It never touches a licensed PC (the backend checks that
 * in the same transaction), and does nothing if this PC never got the whole
 * free plan from the licence server.
 *
 * refresh: ask the licence server for the plans first (else use its last
 * answer). Resolves to true when it changed this session's features.
 */
export const applyFreePlanIfUnlicensed = async ({ refresh = true } = {}) => {
	try {
		if (!(await hasNoLicence())) return false;
		// A key left by an earlier version means nothing without a licence row
		clearStoredLicenseKey();
		if (refresh) {
			await getPlanComparison();
			// A licence may have been activated while the plans were loading
			if (!(await hasNoLicence())) return false;
		}
	} catch (error) {
		log.warn("Could not check the licence, so the free plan was not applied:", error.message);
		return false;
	}

	const free = completeFreePlan();
	if (!free) return false;

	// The first time only (the backend keeps the record afterwards): the free
	// plan an earlier version applied, so the pharmacy's own switches stay.
	// None: the built-in Basic plan of 1.2.0 and earlier (frozen, never the
	// plans snapshot); a damaged record: the plan itself (then only features
	// outside it change).
	const applied = readAppliedFreePlan();
	const previous =
		applied === undefined ? { ...LEGACY_BUILTIN_FREE_FEATURES } : applied === null ? free.features : applied;

	let result;
	try {
		result = (
			await api.post("/licenses/free-plan", {
				features: free.features,
				limits: free.limits,
				plan_code: free.code,
				previous,
			})
		)?.data;
	} catch (error) {
		log.warn("Could not apply the free plan:", error.message);
		return false;
	}
	if (!result?.applied || !result.changed) return false;

	await refreshFeatureConfig();
	return true;
};

export default {
	getCurrentLicense,
	verifyLicenseKey,
	activateLicense,
	finishPendingActivation,
	deactivateLicense,
	clearStoredLicenseKey,
	checkLimit,
	getLicenseHistory,
	checkServerConnection,
	runLicenceCheck,
	licenceWarnings,
	getLicenceNotice,
	dismissLicenceNotice,
	applyFreePlanIfUnlicensed,
};
