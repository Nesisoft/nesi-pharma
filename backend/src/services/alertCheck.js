/**
 * The alert check behind the bell (POST /notifications/check, run by the app
 * about once an hour, migration 036).
 *
 * It works out the signed-in user's current problems:
 * - stock: products out of stock, critical or low (constants/stockLevels.js),
 *   as far as the user chose ("notify at"), for users with inventory.view;
 * - expiry: batches with stock that have expired or expire within the user's
 *   critical or warning days, for users with inventory.view;
 * - tills: cash sessions open longer than the user's hours, the user's own
 *   (pos.access) or the branch's (cash_sessions.view_all);
 * in the user's branch (every branch for a user without one).
 *
 * Each problem has a key. alert_states remembers the keys the user was told
 * about; a key that is new gets into ONE notification per kind of problem
 * ("3 products are out of stock: A, B and C"), and a key no longer current is
 * cleared, so a problem that comes back is new again. Nothing is told twice
 * while it lasts, however often the check runs.
 *
 * The levels come from the request (Settings > Notifications on that PC),
 * checked and clamped here.
 */
import { generateId, now, today as localToday } from '../utils/helpers.js';
import { hasPermission } from '../middleware/permissions.js';
import { addDays, localDateKey } from './reportPeriods.js';
import { whereInScope } from './reportAccess.js';
import { productsToReorder } from './stockLevels.js';
import { STOCK_STATUS } from '../constants/stockLevels.js';

export const ALERT_TYPES = {
  STOCK_OUT: 'stock_out',
  STOCK_CRITICAL: 'stock_critical',
  STOCK_LOW: 'stock_low',
  EXPIRY_CRITICAL: 'expiry_critical',
  EXPIRY_SOON: 'expiry_soon',
  CASH_SESSION_CRITICAL: 'cash_session_critical',
  CASH_SESSION_LONG: 'cash_session_long',
};

// "Notify when a product is ...": the stock statuses each choice includes
export const STOCK_NOTIFY_AT = {
  out_of_stock: [STOCK_STATUS.OUT_OF_STOCK],
  critical: [STOCK_STATUS.OUT_OF_STOCK, STOCK_STATUS.CRITICAL],
  low: [STOCK_STATUS.OUT_OF_STOCK, STOCK_STATUS.CRITICAL, STOCK_STATUS.LOW],
};

export const DEFAULT_ALERT_OPTIONS = Object.freeze({
  stock: { enabled: true, notifyAt: 'critical' },
  expiry: { enabled: true, warningDays: 30, criticalDays: 7 },
  cashSessions: { enabled: true, longHours: 8, criticalHours: 12 },
});

// Notifications and cleared alert states are kept this long
export const KEEP_DAYS = 60;

const INSERT_CHUNK = 100;

function whole(value, { min, max, fallback }) {
  const number = Number(value);
  return value !== null && value !== '' && Number.isInteger(number) && number >= min && number <= max ? number : fallback;
}

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * The check's levels from a request body, clamped: warning days 1-365,
 * critical days 0 to the warning days, hours 1-168 with critical at least
 * the long hours. Anything missing or unusable takes the default.
 */
export function alertOptions(body) {
  const source = isObject(body) ? body : {};
  const stock = isObject(source.stock) ? source.stock : {};
  const expiry = isObject(source.expiry) ? source.expiry : {};
  const tills = isObject(source.cashSessions) ? source.cashSessions : {};
  const defaults = DEFAULT_ALERT_OPTIONS;

  const warningDays = whole(expiry.warningDays, { min: 1, max: 365, fallback: defaults.expiry.warningDays });
  const criticalDays = Math.min(
    whole(expiry.criticalDays, { min: 0, max: 365, fallback: defaults.expiry.criticalDays }),
    warningDays
  );
  const longHours = whole(tills.longHours, { min: 1, max: 168, fallback: defaults.cashSessions.longHours });
  const criticalHours = Math.max(
    whole(tills.criticalHours, { min: 1, max: 168, fallback: defaults.cashSessions.criticalHours }),
    longHours
  );
  return {
    stock: {
      enabled: stock.enabled !== false,
      notifyAt: Object.hasOwn(STOCK_NOTIFY_AT, stock.notifyAt) ? stock.notifyAt : defaults.stock.notifyAt,
    },
    expiry: { enabled: expiry.enabled !== false, warningDays, criticalDays },
    cashSessions: { enabled: tills.enabled !== false, longHours, criticalHours },
  };
}

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const days = (n) => (n === 0 ? 'today' : `within ${count(n, 'day', 'days')}`);

// Kinds of problem, in the order their notifications are written
const GROUPS = [
  {
    group: STOCK_STATUS.OUT_OF_STOCK,
    type: ALERT_TYPES.STOCK_OUT,
    link: '/low-stock-alerts',
    title: (n) => `${count(n, 'product is', 'products are')} out of stock`,
  },
  {
    group: STOCK_STATUS.CRITICAL,
    type: ALERT_TYPES.STOCK_CRITICAL,
    link: '/low-stock-alerts',
    title: (n) => `${count(n, 'product is', 'products are')} critically low`,
  },
  {
    group: STOCK_STATUS.LOW,
    type: ALERT_TYPES.STOCK_LOW,
    link: '/low-stock-alerts',
    title: (n) => `${count(n, 'product is', 'products are')} low on stock`,
  },
  {
    group: 'expired',
    type: ALERT_TYPES.EXPIRY_CRITICAL,
    link: '/expiry-alerts',
    title: (n) => `${count(n, 'batch has', 'batches have')} expired`,
  },
  {
    group: 'expiry_critical',
    type: ALERT_TYPES.EXPIRY_CRITICAL,
    link: '/expiry-alerts',
    title: (n, options) => `${count(n, 'batch expires', 'batches expire')} ${days(options.expiry.criticalDays)}`,
  },
  {
    group: 'expiry_warning',
    type: ALERT_TYPES.EXPIRY_SOON,
    link: '/expiry-alerts',
    title: (n, options) => `${count(n, 'batch expires', 'batches expire')} ${days(options.expiry.warningDays)}`,
  },
  {
    group: 'till_critical',
    type: ALERT_TYPES.CASH_SESSION_CRITICAL,
    link: '/cash-reconciliation',
    title: (n, options) =>
      `${count(n, 'till has', 'tills have')} been open for ${count(options.cashSessions.criticalHours, 'hour', 'hours')} or more`,
  },
  {
    group: 'till_long',
    type: ALERT_TYPES.CASH_SESSION_LONG,
    link: '/cash-reconciliation',
    title: (n, options) =>
      `${count(n, 'till has', 'tills have')} been open for ${count(options.cashSessions.longHours, 'hour', 'hours')} or more`,
  },
];

// "A, B, C and 4 more"
export function listNames(names) {
  const shown = names.slice(0, 3);
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  if (shown.length <= 1) return shown.join('');
  return `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}

/**
 * The user's current problems: [{ key, group, name }]. Reads with db (not
 * inside a transaction).
 */
export async function currentAlerts(db, req, options) {
  const alerts = [];
  const scope = { organizationId: req.organizationId, branchId: req.branchId || null };
  const branchKey = scope.branchId || 'all';
  const seesStock = hasPermission(req, 'inventory.view');

  if (options.stock.enabled && seesStock) {
    const wanted = STOCK_NOTIFY_AT[options.stock.notifyAt];
    for (const level of await productsToReorder(db, scope)) {
      if (!wanted.includes(level.status)) continue;
      alerts.push({ key: `stock:${branchKey}:${level.productId}:${level.status}`, group: level.status, name: level.name });
    }
  }

  if (options.expiry.enabled && seesStock) {
    const todayKey = localToday();
    const criticalUntil = localDateKey(addDays(new Date(), options.expiry.criticalDays));
    const warningUntil = localDateKey(addDays(new Date(), options.expiry.warningDays));
    const batches = await whereInScope(
      db('inventory as i')
        .join('products as p', 'i.product_id', 'p.id')
        .where('p.organization_id', scope.organizationId)
        .where('p.is_active', 1)
        .whereNull('p.deleted_at')
        .where('i.is_active', 1)
        .where('i.quantity_in_stock', '>', 0)
        .whereRaw("i.expiry_date IS NOT NULL AND i.expiry_date != ''")
        .whereRaw('substr(i.expiry_date, 1, 10) <= ?', [warningUntil]),
      scope,
      'i.branch_id'
    )
      .select('i.id', 'i.batch_number', 'p.name', db.raw('substr(i.expiry_date, 1, 10) AS expiry'))
      .orderBy('expiry', 'asc')
      .orderBy('p.name', 'asc');
    for (const batch of batches) {
      const group = batch.expiry < todayKey ? 'expired' : batch.expiry <= criticalUntil ? 'expiry_critical' : 'expiry_warning';
      const name = batch.batch_number ? `${batch.name} (batch ${batch.batch_number})` : batch.name;
      alerts.push({ key: `expiry:${batch.id}:${group}`, group, name });
    }
  }

  const viewAllTills = hasPermission(req, 'cash_sessions.view_all');
  if (options.cashSessions.enabled && (viewAllTills || hasPermission(req, 'pos.access'))) {
    const query = db('cash_sessions as cs')
      .join('branches as b', 'cs.branch_id', 'b.id')
      .leftJoin('users as u', 'cs.user_id', 'u.id')
      .where('b.organization_id', scope.organizationId)
      .where('cs.status', 'open');
    if (scope.branchId) query.where('cs.branch_id', scope.branchId);
    if (!viewAllTills) query.where('cs.user_id', req.user.id);
    const sessions = await query
      .select('cs.id', 'cs.session_number', 'cs.opened_at', 'u.full_name as user_name')
      .orderBy('cs.opened_at', 'asc');
    const nowMs = Date.now();
    for (const session of sessions) {
      const hoursOpen = (nowMs - new Date(session.opened_at).getTime()) / 3600000;
      const severity =
        hoursOpen >= options.cashSessions.criticalHours ? 'critical' : hoursOpen >= options.cashSessions.longHours ? 'long' : null;
      if (!severity) continue;
      const name = viewAllTills && session.user_name ? `${session.session_number} (${session.user_name})` : session.session_number;
      alerts.push({ key: `till:${session.id}:${severity}`, group: `till_${severity}`, name });
    }
  }

  return alerts;
}

export function notificationToApi(row) {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    message: row.message || '',
    link: row.link || null,
    read: Boolean(row.read_at),
    read_at: row.read_at || null,
    created_at: row.created_at,
  };
}

function chunks(list, size = INSERT_CHUNK) {
  const out = [];
  for (let index = 0; index < list.length; index += size) out.push(list.slice(index, index + size));
  return out;
}

/**
 * Run the check for the signed-in user: remember the new problems, clear
 * the ones that are over, and write a notification per kind of new problem.
 * Returns { created: [notification] } (API shape), the newest problems only.
 */
export async function checkAlerts(db, req, body) {
  const options = alertOptions(body);
  const alerts = await currentAlerts(db, req, options);
  const at = now();
  const cutoff = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString();
  const userId = req.user.id;

  const created = await db.transaction(async (trx) => {
    const open = await trx('alert_states').where('user_id', userId).whereNull('cleared_at').select('id', 'alert_key');
    const openKeys = new Set(open.map((row) => row.alert_key));
    const currentKeys = new Set(alerts.map((alert) => alert.key));

    for (const ids of chunks(open.filter((row) => !currentKeys.has(row.alert_key)).map((row) => row.id), 500)) {
      await trx('alert_states').whereIn('id', ids).update({ cleared_at: at });
    }

    const fresh = [];
    const seen = new Set();
    for (const alert of alerts) {
      if (openKeys.has(alert.key) || seen.has(alert.key)) continue;
      seen.add(alert.key);
      fresh.push(alert);
    }
    const states = fresh.map((alert) => ({
      id: generateId(),
      organization_id: req.organizationId,
      user_id: userId,
      alert_key: alert.key,
      first_seen_at: at,
      cleared_at: null,
    }));
    for (const rows of chunks(states)) await trx('alert_states').insert(rows);

    const notifications = [];
    for (const kind of GROUPS) {
      const names = fresh.filter((alert) => alert.group === kind.group).map((alert) => alert.name);
      if (names.length === 0) continue;
      notifications.push({
        id: generateId(),
        organization_id: req.organizationId,
        user_id: userId,
        type: kind.type,
        title: kind.title(names.length, options),
        message: listNames(names),
        link: kind.link,
        read: false,
        read_at: null,
        created_at: at,
      });
    }
    if (notifications.length > 0) await trx('notifications').insert(notifications);

    // Keep the tables small
    await trx('notifications').where('user_id', userId).where('created_at', '<', cutoff).delete();
    await trx('alert_states').where('user_id', userId).whereNotNull('cleared_at').where('cleared_at', '<', cutoff).delete();
    return notifications;
  });

  return { created: created.map(notificationToApi) };
}
