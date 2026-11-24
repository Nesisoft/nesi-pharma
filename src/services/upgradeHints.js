/**
 * What to tell a user about a feature they can't use ("upgrade" messages).
 *
 * Plans are data in the admin platform, so no plan name is ever typed into a
 * page: the message names the plan from the plans list (planForFeature in
 * ./plans), and says so when the pharmacy's plan includes the feature but it
 * is switched off. Pages use the useUpgradeHint hook or the
 * FeatureLockedHint / FeatureUpgradePage components.
 */
import { FEATURES_CHANGED_EVENT, SWITCHABLE_FEATURE_KEYS, featureLabel } from "@/config/features";
import { featureLockReason, planForFeature } from "./plans";
import { getCurrentLicense } from "./license";

// Settings tabs the messages point to (Settings reads ?tab=)
export const PLANS_LINK = "/settings?tab=license";
export const FEATURES_LINK = "/settings?tab=features";

// The feature's name as the plans table shows it (the admin platform's
// catalogue), so the user finds it there; else this app's label
function catalogueName(featureKey, comparison) {
	for (const group of comparison?.groups || []) {
		const feature = group.features?.find((entry) => entry.key === featureKey);
		if (feature?.name) return feature.name;
	}
	return featureLabel(featureKey);
}

/**
 * A plan's name as a pharmacist reads it: "Professional" -> "Professional
 * plan"; a name that already says plan ("Premium Plan") is kept as it is
 */
export function planTitle(name) {
	const text = String(name || "").trim();
	return /\bplan$/i.test(text) ? text : `${text} plan`;
}

/**
 * The message for a locked feature (pure).
 *
 * entitlement: { planCode, features, known, downgraded } - what the
 *   pharmacy's plan includes (getPlanEntitlement); undefined while it loads.
 *   downgraded: licence enforcement put the pharmacy on the free plan
 * comparison: the plans on offer (getPlanComparisonSync)
 * canSeePlans: the user may open Settings (settings.view)
 * canSwitchOn: the user may open Settings and save Settings > Features
 *   (settings.view and settings.edit_general; settings.manage_features alone
 *   can't save yet). The same key applies the free plan.
 * subject: what the user is looking at, if it isn't the feature itself
 *   (e.g. "Product Performance", which needs Advanced Reporting)
 *
 * Returns { reason, pending, featureName, planName, message, action, note, text }:
 * - message: what is going on ("Sales Analytics is included in the
 *   Professional plan.")
 * - action: { label, to } for a user who can do something about it here, else null
 * - note: what a user without the action can do ("Ask your administrator...")
 * - text: message and next step in one line, for tooltips and toasts
 * - pending: the pharmacy's plan is still being read (the message is the
 *   cautious one meanwhile; pages may wait before showing it)
 */
export function upgradeHint(featureKey, { entitlement, comparison, canSeePlans = false, canSwitchOn = false, subject } = {}) {
	const reason = featureLockReason(featureKey, entitlement);
	const pending = entitlement === undefined;
	const settingsName = featureLabel(featureKey);
	const planTableName = catalogueName(featureKey, comparison);
	const base = { reason, pending, planName: null };

	if (reason === "switched_off") {
		if (SWITCHABLE_FEATURE_KEYS.includes(featureKey)) {
			// The name it has on Settings > Features, where the switch is
			const message =
				subject && subject !== settingsName
					? `${subject} needs ${settingsName}, which is switched off in Settings > Features.`
					: `${settingsName} is switched off in Settings > Features.`;
			const note = canSwitchOn ? null : "Ask your administrator to switch it on.";
			return {
				...base,
				featureName: settingsName,
				message,
				action: canSwitchOn ? { label: "Switch it on", to: FEATURES_LINK } : null,
				note,
				text: `${message} ${note || "You can switch it on there."}`,
			};
		}
		// In the plan, but not one of the switches on Settings > Features. The
		// usual cause: features saved by an earlier version on a PC that hasn't
		// applied the free plan from the licence server yet. Opening
		// Settings > License online does that (applyFreePlanIfUnlicensed);
		// a licensed PC got its plan's features at activation.
		const message = `${subject || planTableName} is included in your plan but is switched off on this PC.`;
		const note = canSwitchOn
			? "Open Settings > License while this PC is connected to the internet to bring your plan's features up to date. If it stays off, contact support."
			: "Ask your administrator to open Settings > License while this PC is connected to the internet.";
		return {
			...base,
			featureName: planTableName,
			message,
			action: canSwitchOn ? { label: "Open Settings > License", to: PLANS_LINK } : null,
			note,
			text: `${message} ${note}`,
		};
	}

	if (reason === "unknown") {
		// The plan isn't known (still loading, the licence can't be read, or a
		// custom plan this PC has never seen): never name a plan that may be
		// wrong, and don't claim the plan lacks it (it may only be switched off)
		const message = `${subject || planTableName} is not switched on for this pharmacy.`;
		const note = canSeePlans ? null : "Ask your administrator about it.";
		return {
			...base,
			featureName: planTableName,
			message,
			action: canSeePlans ? { label: "See plans", to: PLANS_LINK } : null,
			note,
			text: `${message} ${note || "Settings > License shows what your plan includes."}`,
		};
	}

	if (entitlement?.downgraded) {
		// Its licence's plan may well include it: the licence is the problem
		const message = `${subject || planTableName} is switched off while this pharmacy's licence is on the free plan.`;
		const note = canSeePlans ? null : "Ask your administrator about the licence.";
		return {
			...base,
			featureName: planTableName,
			message,
			action: canSeePlans ? { label: "Open licence settings", to: PLANS_LINK } : null,
			note,
			text: `${message} ${note || "Settings > License says why."}`,
		};
	}

	// Plans are data, not nested tiers: name the plan, never "X or higher"
	const plan = planForFeature(featureKey, comparison, { currentPlanCode: entitlement?.planCode });
	const planName = plan?.name || null;
	const where = planName ? `the ${planTitle(planName)}` : "a higher plan";
	const message = `${subject || planTableName} is included in ${where}.`;
	const note = canSeePlans ? null : `Ask your administrator about ${where}.`;
	return {
		...base,
		featureName: planTableName,
		planName,
		message,
		action: canSeePlans ? { label: "See plans", to: PLANS_LINK } : null,
		note,
		text: `${message} ${note || "Compare the plans in Settings > License."}`,
	};
}

let entitlementRequest = null;

/**
 * What the pharmacy's plan includes: { planCode, features, known, downgraded }, read
 * from GET /licenses/current (any signed-in role) once per session and again
 * after the features change (an activation, a licence check, the free plan).
 * Only asked when a locked feature is shown. known is false when the plan's
 * features can't be known (see getCurrentLicense featuresKnown); such an
 * answer isn't kept, so the next locked feature asks again (the backend may
 * just have been busy).
 */
export function getPlanEntitlement() {
	if (!entitlementRequest) {
		const request = getCurrentLicense()
			.then((info) => ({
				planCode: info?.planCode || null,
				features: info?.features || null,
				known: info?.featuresKnown === true,
				// On the free plan (enforcement, or not confirmed for this PC)
				downgraded: info?.onFreePlan === true || info?.downgraded === true,
			}))
			.catch(() => ({ planCode: null, features: null, known: false, downgraded: false }))
			.then((entitlement) => {
				if (!entitlement.known && entitlementRequest === request) entitlementRequest = null;
				return entitlement;
			});
		entitlementRequest = request;
	}
	return entitlementRequest;
}

// Forget the plan read earlier (the features changed, or a test)
export function clearPlanEntitlement() {
	entitlementRequest = null;
}

// Registered once, before any component listens, so components that reload
// on this event read the new plan
if (typeof window !== "undefined") {
	window.addEventListener(FEATURES_CHANGED_EVENT, clearPlanEntitlement);
}
