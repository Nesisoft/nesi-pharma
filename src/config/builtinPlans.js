/**
 * The built-in plans, for a PC that has never reached the licence server.
 *
 * The real plans (names, prices, limits and features) are set in the admin
 * platform (Tier Configs) and come from GET /api/public/license/plans at run
 * time (src/services/plans.js keeps the last answer). This is a recorded copy
 * of that answer (backend/src/constants/plansSnapshot.json, which the backend
 * also reads for its free plan), used only while a PC has no answer of
 * its own. Refresh it before every release: `npm run plans:check` says
 * whether the live plans changed, `npm run plans:snapshot` records them
 * (scripts/refresh-plans-snapshot.js). Never edit the JSON by hand.
 */
import snapshot from '../../backend/src/constants/plansSnapshot.json';
import { toAppFeatures } from '../../backend/src/constants/features.js';

// The recorded answer's data: { plans, features } as the licence server sends them
export const BUILTIN_PLANS_RESPONSE = snapshot.data;
// When it was recorded (ISO), shown with the built-in plans
export const BUILTIN_RECORDED_AT = snapshot.recordedAt;

const plansByCode = new Map(
  BUILTIN_PLANS_RESPONSE.plans.map((plan) => [String(plan.code).toLowerCase(), plan])
);

/**
 * A built-in plan by its code (any case), with this app's features and the
 * limits as the app stores them (-1 = unlimited); null if the snapshot
 * doesn't have it (e.g. a custom plan such as GOLD_TIER)
 */
export function builtinPlan(code) {
  if (!code) return null;
  const plan = plansByCode.get(String(code).toLowerCase());
  if (!plan) return null;
  return {
    id: plan.code.toLowerCase(),
    code: plan.code,
    name: plan.name,
    features: toAppFeatures(plan.features),
    limits: {
      users: plan.limits.maxUsers,
      branches: plan.limits.maxBranches,
      products: plan.limits.maxProducts,
    },
  };
}
