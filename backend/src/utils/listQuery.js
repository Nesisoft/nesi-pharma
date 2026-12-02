/**
 * The list contract shared by every list endpoint (GET /<entity>).
 *
 * Request:
 * - page (from 1) and limit (1 to 100, default 50; a larger limit is cut to
 *   100). `offset` is still read while older screens send it: it must be a
 *   multiple of limit and becomes the page.
 * - search: matched with an escaped LIKE (a % or _ typed by the user is a
 *   plain character).
 * - sort and order (asc or desc): sort is one of the endpoint's keys; an
 *   unknown key is a 400. Every sort ends with a unique column, so rows never
 *   swap between pages. sort_by and sort_order are read as old names.
 * - Dates: period (today, yesterday, week, month, quarter, year, or all) or
 *   date_from / date_to, local days of this PC (YYYY-MM-DD, both included),
 *   the same half-open windows as the reports. A full date and time is
 *   still accepted as an exact moment.
 * - The endpoint's own filters.
 *
 * Answer: paginatedResponse(rows, total, page, limit) ->
 * { success, data, total, page, limit }.
 *
 * Exports (?export=1) read the same list in pages of up to EXPORT_PAGE_SIZE
 * rows; the desktop app stops at EXPORT_MAX_ROWS. Sales and audit exports
 * need a date window of at most EXPORT_MAX_DAYS days (assertExportWindow).
 */
import { ApiError } from './helpers.js';
import { likeSql, sortColumnSql } from '../db/dialect.js';
import { addDays, localDateKey, localPeriod, PERIODS } from '../services/reportPeriods.js';

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 100;
export const MAX_SEARCH_LENGTH = 100;
export const EXPORT_PAGE_SIZE = 1000;
export const EXPORT_MAX_ROWS = 100000;
export const EXPORT_MAX_DAYS = 366;

// Sort columns ordered without regard to case: columns: [nocase('p.name'), 'p.id']
export { nocase } from '../db/dialect.js';

const WHOLE_NUMBER = /^\d+$/;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

function badRequest(message) {
  return new ApiError(400, 'VALIDATION_ERROR', message);
}

// A query value as one string ('' when missing; the first of a repeated one)
export function queryText(value) {
  if (Array.isArray(value)) return queryText(value[0]);
  if (value === undefined || value === null) return '';
  return String(value).trim();
}

function wholeNumber(value, name, min) {
  const text = queryText(value);
  if (!WHOLE_NUMBER.test(text) || Number(text) < min) {
    throw badRequest(`${name} must be a whole number from ${min}`);
  }
  return Number(text);
}

/**
 * Read page, limit, search, sort and order.
 *
 * @param {object} query - req.query
 * @param {object} options
 * @param {object} [options.sorts] - { key: { columns: [nocase('p.name'), 'p.id'], order: 'asc' } }
 * @param {string} [options.defaultSort] - key of sorts
 * @param {number} [options.defaultLimit] - page size when none is asked (at most 100)
 * @returns {{ page, limit, offset, search, sort, order }}
 */
export function parseListQuery(query, { sorts = {}, defaultSort = null, defaultLimit = DEFAULT_PAGE_SIZE } = {}) {
  const maxLimit = isExport(query) ? EXPORT_PAGE_SIZE : MAX_PAGE_SIZE;
  const limit = queryText(query.limit) === ''
    ? Math.min(defaultLimit, maxLimit)
    : Math.min(wholeNumber(query.limit, 'limit', 1), maxLimit);

  let page = 1;
  if (queryText(query.page) !== '') {
    page = wholeNumber(query.page, 'page', 1);
  } else if (queryText(query.offset) !== '') {
    const offset = wholeNumber(query.offset, 'offset', 0);
    if (offset % limit !== 0) {
      throw badRequest('offset must be a multiple of limit; ask for a page instead');
    }
    page = offset / limit + 1;
  }

  const search = queryText(query.search).slice(0, MAX_SEARCH_LENGTH);

  const askedSort = queryText(query.sort) || queryText(query.sort_by);
  let sort = defaultSort;
  if (askedSort) {
    if (!Object.prototype.hasOwnProperty.call(sorts, askedSort)) {
      throw badRequest(`Unknown sort "${askedSort}". Use one of: ${Object.keys(sorts).join(', ')}.`);
    }
    sort = askedSort;
  }

  const askedOrder = (queryText(query.order) || queryText(query.sort_order)).toLowerCase();
  if (askedOrder && askedOrder !== 'asc' && askedOrder !== 'desc') {
    throw badRequest('order must be asc or desc');
  }
  const order = askedOrder || sorts[sort]?.order || 'asc';

  return { page, limit, offset: (page - 1) * limit, search, sort, order };
}

/**
 * Order a query by a sort of parseListQuery's `sorts` (every column in the
 * same direction; the last one should be unique). A column is SQL the code
 * wrote, or nocase(column) for names (src/db/dialect.js).
 */
export function applySort(query, sorts, list) {
  const spec = sorts[list.sort];
  if (!spec) return query;
  const direction = list.order === 'desc' ? 'DESC' : 'ASC';
  for (const column of spec.columns) {
    query.orderByRaw(`${sortColumnSql(query, column)} ${direction}`);
  }
  return query;
}

// An export reads the list (?export=1): bigger pages
export function isExport(query) {
  return queryText(query.export) === '1';
}

/**
 * An export of a list that grows every day (sales, the audit log) covers a
 * window of at most EXPORT_MAX_DAYS days: a 400 otherwise.
 */
export function assertExportWindow(window, what = 'rows') {
  if (!window || !window.start || !window.end) {
    throw new ApiError(400, 'EXPORT_PERIOD_REQUIRED', `Choose a period of at most ${EXPORT_MAX_DAYS} days to export ${what}.`);
  }
  const days = Math.round((window.end - window.start) / 86400000);
  if (days > EXPORT_MAX_DAYS) {
    throw new ApiError(400, 'EXPORT_PERIOD_TOO_LONG', `Exports of ${what} cover at most ${EXPORT_MAX_DAYS} days. Choose a shorter period.`);
  }
}

// The term with LIKE's wildcards (and the escape character) made literal
export function escapeLike(term) {
  return String(term).replace(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * Rows where any of `columns` contains `term`, without regard to case
 * (likeSql in src/db/dialect.js). Does nothing for an empty term.
 */
export function whereSearch(query, columns, term) {
  if (!term) return query;
  const pattern = `%${escapeLike(term)}%`;
  return query.where(function anyColumn() {
    for (const column of columns) {
      this.orWhereRaw(likeSql(query, column), [pattern]);
    }
  });
}

/**
 * Read a list status filter: `status` as one value or a comma-separated
 * list. Returns null for none (or 'all'); an unknown value is a 400.
 */
export function parseStatusList(value, allowed, name = 'status') {
  const text = queryText(value);
  if (!text || text === 'all') return null;
  const statuses = [...new Set(text.split(',').map((status) => status.trim()).filter(Boolean))];
  for (const status of statuses) {
    if (!allowed.includes(status)) {
      throw badRequest(`Unknown ${name} "${status}". Use one of: ${allowed.join(', ')}.`);
    }
  }
  return statuses.length > 0 ? statuses : null;
}

/**
 * Active / inactive filter: status=active|inactive|all, or the older
 * is_active=1|0. Returns 1, 0 or null (both).
 */
export function parseActiveFilter(query, { defaultStatus = 'all' } = {}) {
  const status = queryText(query.status);
  if (status) {
    if (status === 'active') return 1;
    if (status === 'inactive') return 0;
    if (status === 'all') return null;
    throw badRequest('status must be active, inactive or all');
  }
  const isActive = queryText(query.is_active);
  if (isActive !== '') {
    if (['1', 'true'].includes(isActive)) return 1;
    if (['0', 'false'].includes(isActive)) return 0;
    throw badRequest('is_active must be 1 or 0');
  }
  if (defaultStatus === 'active') return 1;
  if (defaultStatus === 'inactive') return 0;
  return null;
}

// Midnight starting a local day given as YYYY-MM-DD, or null if it isn't one
function localDay(text) {
  const match = DATE_ONLY.exec(text);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
}

function parseDateParam(value, name, { endOfDay }) {
  const text = queryText(value);
  if (!text) return null;
  const day = localDay(text);
  if (day) return endOfDay ? addDays(day, 1) : day;
  // An exact moment (older screens send ISO dates and times). A day that
  // doesn't exist (2026-02-30) is refused, not rolled over into March.
  const moment = new Date(text);
  if (DATE_ONLY.test(text) || Number.isNaN(moment.getTime()) || !/\d{4}/.test(text)) {
    throw badRequest(`${name} must be a date (YYYY-MM-DD)`);
  }
  return endOfDay ? new Date(moment.getTime() + 1) : moment;
}

/**
 * The date window asked for: { start, end, days, period } (start and end
 * are Dates, either may be null; the window is [start, end)), or null for
 * no window ('all' or nothing asked and no default).
 *
 * date_from / date_to win over period. start_date / end_date are read as
 * older names of date_from / date_to.
 */
export function parseDateWindow(query, { defaultPeriod = null, periods = PERIODS } = {}) {
  const fromValue = queryText(query.date_from) || queryText(query.start_date);
  const toValue = queryText(query.date_to) || queryText(query.end_date);
  if (fromValue || toValue) {
    const start = parseDateParam(fromValue, 'date_from', { endOfDay: false });
    const end = parseDateParam(toValue, 'date_to', { endOfDay: true });
    if (start && end && start >= end) {
      throw badRequest('date_from must be on or before date_to');
    }
    const days = start && end ? Math.max(1, Math.round((end - start) / 86400000)) : null;
    return { start, end, days, period: 'custom' };
  }

  const period = queryText(query.period) || defaultPeriod;
  if (!period || period === 'all') return null;
  if (!periods.includes(period)) {
    throw badRequest(`Unknown period "${period}". Use one of: ${[...periods, 'all'].join(', ')}.`);
  }
  return { ...localPeriod(period), period };
}

/**
 * Limit a query to a window. Timestamps (sale_date, created_at, ...) are UTC
 * ISO strings and are compared as such; `dateOnly` columns hold local days
 * (YYYY-MM-DD) and are compared with the window's local day keys.
 */
export function whereInWindow(query, column, window, { dateOnly = false } = {}) {
  if (!window) return query;
  const key = (date) => (dateOnly ? localDateKey(date) : date.toISOString());
  if (window.start) query.where(column, '>=', key(window.start));
  if (window.end) query.where(column, '<', key(window.end));
  return query;
}
