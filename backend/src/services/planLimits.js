/**
 * The plan's limits (1.4.0): how many active users, active branches and
 * active products a pharmacy may have (entitlement().limits: the signed
 * licence's plan, or the free plan; -1 = unlimited, null = not known, which
 * holds nothing back).
 *
 * Checked when something is added or switched back on: a new user, branch
 * or product, activating a user or branch again, a product switched back on,
 * and the products a CSV import creates. A pharmacy already over a limit
 * (after a downgrade, or a plan made smaller) keeps what it has; it can't
 * add more until it is under the limit.
 *
 * Call the check inside the transaction that adds (the SQLite pool has one
 * connection, so two requests can't both pass it).
 */
import { entitlement } from './entitlement.js';
import { ApiError } from '../utils/helpers.js';

export const LIMITED = Object.freeze({
  users: { table: 'users', one: 'user', many: 'users', free: 'Deactivate a user' },
  branches: { table: 'branches', one: 'branch', many: 'branches', free: 'Deactivate a branch' },
  products: { table: 'products', one: 'product', many: 'products', free: 'Deactivate products you no longer sell' },
});

const count = (value, kind) => `${value.toLocaleString('en-GB')} ${value === 1 ? LIMITED[kind].one : LIMITED[kind].many}`;

/** Active users, branches and products of an organization */
export async function activeCounts(conn, organizationId) {
  const counts = {};
  for (const [kind, { table }] of Object.entries(LIMITED)) {
    const row = await conn(table).where({ organization_id: organizationId, is_active: 1 }).count('* as n').first();
    counts[kind] = Number(row?.n) || 0;
  }
  return counts;
}

/**
 * { users: { used, limit }, branches: {...}, products: {...}, planCode }:
 * limit -1 = unlimited, null = not known
 */
export async function planUsage(conn, organizationId) {
  const [{ limits, planCode }, used] = await Promise.all([
    entitlement(conn, organizationId),
    activeCounts(conn, organizationId),
  ]);
  const usage = { planCode };
  for (const kind of Object.keys(LIMITED)) {
    const limit = limits && Number.isFinite(limits[kind]) ? limits[kind] : null;
    usage[kind] = { used: used[kind], limit };
  }
  return usage;
}

/**
 * The refusal text when adding `adding` more of `kind` goes past the limit
 * (pure), or null when it fits
 */
export function limitRefusal(kind, { used, limit }, adding = 1) {
  if (limit === null || limit === undefined || limit < 0 || adding <= 0) return null;
  if (used + adding <= limit) return null;
  const what = LIMITED[kind];
  const has = `Your plan allows ${count(limit, kind)}, and this pharmacy has ${used.toLocaleString('en-GB')} active.`;
  const lead = adding === 1 ? has : `This adds ${count(adding, kind)}. ${has}`;
  return `${lead} ${what.free}, or move to a bigger plan in Settings > License.`;
}

/**
 * Throws 403 PLAN_LIMIT_REACHED when adding `adding` of `kind` (users,
 * branches, products) would go past the plan's limit
 */
export async function assertWithinLimit(conn, organizationId, kind, adding = 1) {
  if (!LIMITED[kind]) throw new Error(`Unknown plan limit: ${kind}`);
  if (!organizationId || adding <= 0) return;
  const { limits } = await entitlement(conn, organizationId);
  const limit = limits && Number.isFinite(limits[kind]) ? limits[kind] : null;
  if (limit === null || limit < 0) return;
  const row = await conn(LIMITED[kind].table).where({ organization_id: organizationId, is_active: 1 }).count('* as n').first();
  const refusal = limitRefusal(kind, { used: Number(row?.n) || 0, limit }, adding);
  if (refusal) throw new ApiError(403, 'PLAN_LIMIT_REACHED', refusal);
}
