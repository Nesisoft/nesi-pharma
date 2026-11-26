/**
 * Cash-up and approval rules set in Settings > System (system_settings), 1.5.0:
 *
 * - blind_cash_count ("Blind cash count at closing", on unless saved off):
 *   a till's own user doesn't see the cash the drawer should hold until it
 *   is closed. Users with cash_sessions.view_all (supervisors) still do.
 * - cash_variance_tolerance (cedis, default 5.00): a till closed further
 *   off than this needs a reason (when its user could see the expected
 *   cash) and goes to Cash Reconciliation for review.
 * - discount_approval_percent (default 10): a sale whose discounts are more
 *   than this % of its subtotal needs a supervisor's approval, unless the
 *   seller has pos.approve_discounts. Blank: never.
 * - refund_approval_amount (cedis, default 100.00): a refund of more than
 *   this needs a supervisor's approval, unless the user has
 *   sales.approve_refunds. Blank: never.
 *
 * A key never saved uses the default; a value that can't be read too.
 */
import { toPesewas, fromPesewas } from '../constants/money.js';

// A boolean setting ('true' / 'false'; older rows 1 / '1'), as runtimeSettings.settingIsOn
// (not imported: runtimeSettings.js imports this file)
const settingIsOn = (value) => value === true || value === 1 || ['true', '1'].includes(String(value).trim().toLowerCase());

export const DEFAULT_VARIANCE_TOLERANCE = 500;
export const DEFAULT_DISCOUNT_APPROVAL_PERCENT = 10;
export const DEFAULT_REFUND_APPROVAL_AMOUNT = 10000;
const MAX_CEDIS = 1_000_000;

export const CONTROL_KEYS = ['blind_cash_count', 'cash_variance_tolerance', 'discount_approval_percent', 'refund_approval_amount'];

const saved = (value) => value !== undefined && value !== null;
const blank = (value) => String(value).trim() === '';

// Cedis text (at most 2 decimals, 0 or more) in pesewas, else null
function cedis(value) {
  const text = String(value).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(text) || Number(text) > MAX_CEDIS) return null;
  return toPesewas(Number(text));
}

function percent(value) {
  const text = String(value).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(text) || Number(text) > 100) return null;
  return Number(text);
}

/** Pure: the rules from the settings rows by key (pesewas for money) */
export function controlSettingsFrom(settings = {}) {
  const tolerance = saved(settings.cash_variance_tolerance) ? cedis(settings.cash_variance_tolerance) : null;
  const discount = settings.discount_approval_percent;
  const refund = settings.refund_approval_amount;
  return {
    blindCashCount: saved(settings.blind_cash_count) ? settingIsOn(settings.blind_cash_count) : true,
    varianceTolerance: tolerance ?? DEFAULT_VARIANCE_TOLERANCE,
    discountApprovalPercent: !saved(discount)
      ? DEFAULT_DISCOUNT_APPROVAL_PERCENT
      : blank(discount)
        ? null
        : (percent(discount) ?? DEFAULT_DISCOUNT_APPROVAL_PERCENT),
    refundApprovalAmount: !saved(refund) ? DEFAULT_REFUND_APPROVAL_AMOUNT : blank(refund) ? null : (cedis(refund) ?? DEFAULT_REFUND_APPROVAL_AMOUNT),
  };
}

/** The organization's rules (knex or the transaction inside one) */
export async function controlSettings(knex, organizationId) {
  if (!organizationId) return controlSettingsFrom();
  const rows = await knex('system_settings')
    .where('organization_id', organizationId)
    .whereIn('setting_key', CONTROL_KEYS)
    .orderBy('updated_at', 'asc')
    .select('setting_key', 'setting_value');
  return controlSettingsFrom(Object.fromEntries(rows.map((row) => [row.setting_key, row.setting_value])));
}

/** The rules as the app reads them (cedis): GET /settings/runtime */
export function controlSettingsToApi(rules) {
  return {
    cashUp: { blindCount: rules.blindCashCount, varianceTolerance: fromPesewas(rules.varianceTolerance) },
    approvals: {
      discountPercent: rules.discountApprovalPercent,
      refundAmount: rules.refundApprovalAmount === null ? null : fromPesewas(rules.refundApprovalAmount),
    },
  };
}

/** Do discounts of `discount` on a `subtotal` (pesewas) need an approval? */
export function discountNeedsApproval(rules, { discount, subtotal }) {
  if (rules.discountApprovalPercent === null || !(discount > 0)) return false;
  // discount / subtotal > percent / 100, in whole numbers
  return discount * 100 > subtotal * rules.discountApprovalPercent;
}

/** Does a refund of `amount` pesewas need an approval? */
export function refundNeedsApproval(rules, amount) {
  return rules.refundApprovalAmount !== null && amount > rules.refundApprovalAmount;
}

/** Is the variance (pesewas) beyond the tolerance? */
export function varianceNeedsReview(rules, variance) {
  return Math.abs(variance) > rules.varianceTolerance;
}
