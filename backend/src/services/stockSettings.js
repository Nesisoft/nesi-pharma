/**
 * The stock levels set in Settings > System (system_settings):
 * - low_stock_threshold, shown as "Default Reorder Level": the reorder level
 *   a new product gets when none is given (the Products form, POST /products,
 *   a CSV import row without one). Each product's own reorder level decides
 *   when it is low (constants/stockLevels.js); this only fills it in.
 * - expiry_alert_days, shown as "Expiring Soon (days)": batches expiring
 *   within this many days count as expiring soon (Inventory, Dashboard,
 *   the Expiry page's Upcoming band, the expiring-products report).
 *
 * The setup wizard writes both; a missing or unreadable value uses the
 * defaults below, the values the wizard offers.
 */

export const DEFAULT_REORDER_LEVEL_SETTING = 10;
export const DEFAULT_EXPIRY_ALERT_DAYS = 90;
export const MAX_REORDER_LEVEL = 1000000;
export const MAX_EXPIRY_ALERT_DAYS = 365;

const KEYS = ['low_stock_threshold', 'expiry_alert_days'];

// A whole number from min to max, else the fallback
function wholeNumber(value, { min, max, fallback }) {
  if (value === null || value === undefined) return fallback;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) return fallback;
  const number = Number(text);
  return number >= min && number <= max ? number : fallback;
}

/**
 * Pure: the stock settings from the settings rows by key
 */
export function stockSettingsFrom(settings = {}) {
  return {
    defaultReorderLevel: wholeNumber(settings.low_stock_threshold, {
      min: 0,
      max: MAX_REORDER_LEVEL,
      fallback: DEFAULT_REORDER_LEVEL_SETTING,
    }),
    expiryAlertDays: wholeNumber(settings.expiry_alert_days, {
      min: 1,
      max: MAX_EXPIRY_ALERT_DAYS,
      fallback: DEFAULT_EXPIRY_ALERT_DAYS,
    }),
  };
}

/**
 * The organization's stock settings: { defaultReorderLevel, expiryAlertDays }.
 * knex or a transaction (use the transaction inside one).
 */
export async function stockSettings(knex, organizationId) {
  if (!organizationId) return stockSettingsFrom();
  const rows = await knex('system_settings')
    .where('organization_id', organizationId)
    .whereIn('setting_key', KEYS)
    .orderBy('updated_at', 'asc')
    .select('setting_key', 'setting_value');
  // The newest row wins if a key was ever saved twice
  return stockSettingsFrom(Object.fromEntries(rows.map((row) => [row.setting_key, row.setting_value])));
}
