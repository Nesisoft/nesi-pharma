/**
 * Report periods: half-open local-day windows [start, end).
 *
 * Days are this computer's local days (the backend runs on the pharmacy PC).
 * Sale and return dates are stored as UTC ISO strings, so windows are
 * compared as ISO strings too (start <= date < end). Never use SQLite DATE()
 * or strftime() on them: those give UTC days, and SQLite's 'localtime' follows
 * the OS zone, not process.env.TZ, so it can't be tested.
 */
import { ApiError } from '../utils/helpers.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export const PERIOD_LABELS = {
  today: 'Today',
  yesterday: 'Yesterday',
  week: 'Last 7 Days',
  month: 'Last 30 Days',
  quarter: 'Last 90 Days',
  year: 'Last 12 Months',
};

export const PERIODS = Object.keys(PERIOD_LABELS);

// Midnight at the start of the local day `days` after `date`'s day
export function addDays(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

export function startOfLocalDay(date) {
  return addDays(date, 0);
}

// Midnight at the start of the same local date one year earlier. 29 February
// becomes 28 February (new Date() would roll it over to 1 March).
export function sameDateLastYear(date) {
  const shifted = new Date(date.getFullYear() - 1, date.getMonth(), date.getDate());
  return shifted.getMonth() === date.getMonth() ? shifted : new Date(date.getFullYear() - 1, date.getMonth() + 1, 0);
}

// YYYY-MM-DD of a local day
export function localDateKey(date) {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function windowOf(start, end) {
  // Rounded: a day with a clock change is 23 or 25 hours long
  return { start, end, days: Math.max(1, Math.round((end - start) / DAY_MS)) };
}

// The last `days` local days, today included
export function lastDays(days, now = new Date()) {
  const tomorrow = addDays(now, 1);
  return windowOf(addDays(tomorrow, -days), tomorrow);
}

/**
 * Window of a report period. Throws a 400 ApiError for an unknown period.
 * - today, yesterday: one local day
 * - week, month, quarter: the last 7, 30 or 90 days, today included
 * - year: the last 12 months (from this date last year, the next day on)
 */
export function localPeriod(period, now = new Date()) {
  const today = startOfLocalDay(now);
  const tomorrow = addDays(today, 1);
  switch (period) {
    case 'today':
      return windowOf(today, tomorrow);
    case 'yesterday':
      return windowOf(addDays(today, -1), today);
    case 'week':
      return lastDays(7, now);
    case 'month':
      return lastDays(30, now);
    case 'quarter':
      return lastDays(90, now);
    case 'year':
      return windowOf(addDays(sameDateLastYear(today), 1), tomorrow);
    default:
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        `Unknown report period "${period}". Use one of: ${PERIODS.join(', ')}.`
      );
  }
}

// The window of the same length just before `window`
export function previousWindow(window) {
  return windowOf(addDays(window.start, -window.days), window.start);
}

/**
 * The same dates one year earlier. The window's first and last days are
 * moved (not its end, which is the day after): a window holding only
 * 28 February ends on 29 February in a leap year, and moving that end to
 * 28 February would leave an empty window. 29 February compares with
 * 28 February.
 */
export function sameWindowLastYear(window) {
  const lastDay = sameDateLastYear(addDays(window.end, -1));
  return windowOf(sameDateLastYear(window.start), addDays(lastDay, 1));
}

// First and last local day of a window, for labels (YYYY-MM-DD)
export function windowDates(window) {
  return { from: localDateKey(window.start), to: localDateKey(addDays(window.end, -1)) };
}

/**
 * Read a whole-number query parameter. Missing gives the default; anything
 * else outside [min, max] is a 400.
 */
export function intParam(value, { name, min, max, fallback }) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new ApiError(400, 'VALIDATION_ERROR', `${name} must be a whole number from ${min} to ${max}`);
  }
  return number;
}
