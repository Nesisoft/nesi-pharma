/**
 * The settings every signed-in user's screens need to work (the till and
 * receipts), as opposed to the Settings pages, which need settings.view.
 * GET /settings/runtime serves them to any role, so a cashier's till sees
 * the pharmacy's real rules and prints the pharmacy's real receipt.
 *
 * Never put anything here that only admins may see: no licence key, no
 * feature_config, no other settings.
 *
 * - requireCashSession: Settings > System "Require cash session for POS",
 *   and only while the plan (feature_config) has Cash Reconciliation: without
 *   it a till could be opened but never closed. When it is on, POST /sales
 *   needs the seller's own open till and a refund that pays out cash needs an
 *   open till in the branch (routes/sales.js, routes/returns.js).
 * - receipt: what a receipt prints. The receipt header and footer are the
 *   keys Settings > System saves; the name, address, phone and email come
 *   from the organization (Settings > Pharmacy Info), its TIN from
 *   organizations.tax_number (migration 027). An old receipt_settings JSON
 *   (never written by this app) still overrides them as before.
 *   Currency stays GHS: the currency setting isn't used anywhere in the app
 *   yet, so a receipt in another currency would disagree with every screen.
 * - stock: { defaultReorderLevel, expiryAlertDays } from Settings > System
 *   (services/stockSettings.js), for the Products form and the stock pages.
 * - cashUp ({ blindCount, varianceTolerance }) and approvals ({ discountPercent,
 *   refundAmount }) from Settings > System (services/controlSettings.js), so the
 *   till asks for a supervisor before the server refuses.
 */
import { FEATURE_MODULES } from '../constants/features.js';
import { stockSettingsFrom } from './stockSettings.js';
import { controlSettingsFrom, controlSettingsToApi, CONTROL_KEYS } from './controlSettings.js';

export const DEFAULT_RECEIPT_FOOTER = 'Thank you for your patronage!';

const RUNTIME_KEYS = [
  'require_cash_session',
  'receipt_header',
  'receipt_footer',
  'receipt_settings',
  'feature_config',
  'low_stock_threshold',
  'expiry_alert_days',
  ...CONTROL_KEYS,
];

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * Is a boolean setting on? Settings stores them as the strings 'true' and
 * 'false' (setting_type 'boolean'); older rows may hold 1 or '1'.
 */
export function settingIsOn(value) {
  if (value === true || value === 1) return true;
  if (typeof value !== 'string') return false;
  const text = value.trim().toLowerCase();
  return text === 'true' || text === '1';
}

function parseJson(value) {
  if (isObject(value)) return value;
  if (typeof value !== 'string' || value === '') return null;
  try {
    const parsed = JSON.parse(value);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

const text = (value) => (typeof value === 'string' ? value.trim() : '');

// The organization's settings rows for keys, as { key: setting_value }
async function readSettings(knex, organizationId, keys) {
  const rows = await knex('system_settings')
    .where('organization_id', organizationId)
    .whereIn('setting_key', keys)
    .orderBy('updated_at', 'asc')
    .select('setting_key', 'setting_value');
  // The newest row wins if a key was ever saved twice
  return Object.fromEntries(rows.map((row) => [row.setting_key, row.setting_value]));
}

function cashSessionRule(settings) {
  const features = parseJson(settings.feature_config);
  return settingIsOn(settings.require_cash_session) && features?.[FEATURE_MODULES.CASH_RECONCILIATION] === true;
}

/**
 * Does this pharmacy require an open till (setting on AND Cash
 * Reconciliation in its features)? Call it with the transaction (trx)
 * inside one.
 */
export async function cashSessionRequired(knex, organizationId) {
  if (!organizationId) return false;
  return cashSessionRule(await readSettings(knex, organizationId, ['require_cash_session', 'feature_config']));
}

/**
 * What a receipt prints (pure, for tests): organization row, branch row,
 * number of branches, the settings rows by key and the receipt logo (an
 * attachment row, 1.5.0: Settings > System; logoId, which the app prints)
 */
export function buildReceipt({ organization, branch, branchCount, settings, logo = null }) {
  const legacy = parseJson(settings.receipt_settings) || {};
  const org = organization || {};
  return {
    pharmacyName: legacy.pharmacyName || org.name || 'Pharmacy',
    address: legacy.address || org.address || '',
    phone: legacy.phone || org.phone || '',
    email: legacy.email || org.email || '',
    taxNumber: text(org.tax_number) || legacy.taxNumber || '',
    // A pharmacy with one branch prints no branch name
    branchName: branchCount > 1 && branch?.name ? branch.name : '',
    currency: legacy.currency || 'GHS',
    taxRate: legacy.taxRate || 0,
    receiptHeader: text(settings.receipt_header) || legacy.receiptHeader || '',
    receiptFooter: text(settings.receipt_footer) || legacy.receiptFooter || DEFAULT_RECEIPT_FOOTER,
    // The logo the pharmacy chose (an attachment: GET /attachments/:id/file)
    logoId: logo?.id || null,
    showLogo: Boolean(logo),
  };
}

/** The organization's receipt logo (attachments, kind logo), or null */
export async function receiptLogo(knex, organizationId) {
  try {
    return await knex('attachments')
      .where({ organization_id: organizationId, entity_type: 'organization', entity_id: organizationId, kind: 'logo' })
      .whereNull('removed_at')
      .orderBy('created_at', 'desc')
      .first('id');
  } catch {
    // A database from before migration 045 (being restored): no logo
    return null;
  }
}

/**
 * The runtime settings of a signed-in user: { requireCashSession, receipt, stock }
 */
export async function readRuntimeSettings(knex, { organizationId, branchId }) {
  const [settings, organization, branch, branchCount, logo] = await Promise.all([
    readSettings(knex, organizationId, RUNTIME_KEYS),
    knex('organizations').where('id', organizationId).first(),
    branchId ? knex('branches').where({ id: branchId, organization_id: organizationId }).first('id', 'name') : null,
    knex('branches')
      .where('organization_id', organizationId)
      .where((query) => query.where('is_active', 1).orWhereNull('is_active'))
      .count('* as count')
      .first(),
    receiptLogo(knex, organizationId),
  ]);
  return {
    requireCashSession: cashSessionRule(settings),
    receipt: buildReceipt({ organization, branch, branchCount: Number(branchCount?.count) || 0, settings, logo }),
    stock: stockSettingsFrom(settings),
    ...controlSettingsToApi(controlSettingsFrom(settings)),
  };
}
