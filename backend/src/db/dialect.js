/**
 * The SQL that differs between SQLite (the desktop app) and PostgreSQL (the
 * server and cloud editions, docs/ROADMAP.md section 8), in one place. Routes
 * and services build that SQL here instead of typing it in, so it stays the
 * same on SQLite (and its indexes keep being used) and follows the database
 * the backend was started with (src/config/databaseConfig.js).
 *
 * Each helper takes the knex instance or transaction the query runs on (or a
 * query builder: anything with a knex `client`).
 *
 * SQLite-only, and skipped on PostgreSQL: backups and restores (better-sqlite3's
 * backup(), PRAGMA, total_changes(); the backend has no database file there),
 * the document number index check and the money guard triggers (the baseline
 * has plain unique indexes and bigint money columns instead). The migrations
 * up to the PostgreSQL baseline are SQLite's (src/db/postgres/). `rowid`, the
 * tie-breaker of the newest-first lists, is a real column on PostgreSQL
 * (ROWID_TABLES in src/db/postgres/baselineInfo.js).
 */

const SQLITE_CLIENTS = new Set(['better-sqlite3', 'sqlite3']);
const POSTGRES_CLIENTS = new Set(['pg', 'postgres', 'postgresql']);

/**
 * 'sqlite' or 'postgres' for a knex instance, transaction or query builder
 */
export function dialectOf(knexLike) {
  const client = knexLike?.client?.config?.client;
  const name = typeof client === 'string' ? client : knexLike?.client?.dialect;
  if (SQLITE_CLIENTS.has(name)) return 'sqlite';
  if (POSTGRES_CLIENTS.has(name)) return 'postgres';
  throw new Error(`Unsupported database client "${name}"`);
}

export function isSqlite(knexLike) {
  return dialectOf(knexLike) === 'sqlite';
}

/**
 * A column compared or ordered without regard to case (A-Z), for ORDER BY.
 * SQLite: `name COLLATE NOCASE`, as the list indexes are built (migration
 * 028); PostgreSQL: `lower(name)`. `column` is SQL the code wrote (never
 * user input).
 */
export function nocaseSql(knexLike, column) {
  return isSqlite(knexLike) ? `${column} COLLATE NOCASE` : `lower(${column})`;
}

/**
 * A sort column of parseListQuery's `sorts` ordered without regard to case:
 * `columns: [nocase('p.name'), 'p.id']`. applySort turns it into
 * nocaseSql for the database the query runs on.
 */
export function nocase(column) {
  return Object.freeze({ nocase: column });
}

/**
 * The SQL of one sort column: a column name, or nocase(column)
 */
export function sortColumnSql(knexLike, column) {
  return typeof column === 'object' && column !== null && typeof column.nocase === 'string'
    ? nocaseSql(knexLike, column.nocase)
    : column;
}

/**
 * A column SQLite must not reach through an index (`+column`: its query
 * planner then picks a better index, listIndexes.test.js). PostgreSQL plans
 * by statistics and has no unary plus for text: the plain column.
 */
export function noIndexSql(knexLike, column) {
  return isSqlite(knexLike) ? `+${column}` : column;
}

/**
 * `column` starts with `prefix`, case-sensitively, so the column's index can
 * be read: `{ sql, bindings }` for whereRaw. SQLite: GLOB (its LIKE ignores
 * case); PostgreSQL: LIKE.
 */
export function startsWithSql(knexLike, column, prefix) {
  if (isSqlite(knexLike)) {
    return { sql: `${column} GLOB ?`, bindings: [`${String(prefix).replace(/[*?[\]]/g, '[$&]')}*`] };
  }
  return { sql: `${column} LIKE ? ESCAPE '\\'`, bindings: [`${String(prefix).replace(/[\\%_]/g, '\\$&')}%`] };
}

/**
 * A whole number written with two digits ('05'). SQLite: printf;
 * PostgreSQL: lpad.
 */
export function twoDigitsSql(knexLike, expression) {
  return isSqlite(knexLike) ? `printf('%02d', ${expression})` : `lpad(CAST(${expression} AS text), 2, '0')`;
}

/**
 * The larger of two values. SQLite: MAX(a, b); PostgreSQL: GREATEST(a, b).
 */
export function greatestSql(knexLike, a, b) {
  return `${isSqlite(knexLike) ? 'MAX' : 'GREATEST'}(${a}, ${b})`;
}

/**
 * A join that SQLite must do in the order written: CROSS JOIN (its planner
 * keeps that order). PostgreSQL: a plain JOIN.
 */
export function orderedJoinSql(knexLike) {
  return isSqlite(knexLike) ? 'CROSS JOIN' : 'JOIN';
}

/**
 * Lock the rows a query reads until its transaction ends, so another
 * transaction that locks or changes them waits: a check-then-write (is the
 * balance enough, is a till already open) then sees what the first one wrote.
 * PostgreSQL runs transactions side by side; SQLite runs one at a time on the
 * backend's one connection, so it needs (and has) no lock.
 *
 * FOR NO KEY UPDATE: rows that refer to the locked row (foreign keys) can
 * still be added meanwhile. `tables` (aliases) limits the lock to those
 * tables of a join; without it every joined row is locked.
 */
export function lockForUpdate(query, ...tables) {
  return isSqlite(query) ? query : query.forNoKeyUpdate(...tables);
}

/**
 * Lock the rows a query reads against changes until its transaction ends,
 * while letting other readers that only share the lock go on (FOR SHARE): a
 * change to them waits, and so does this read for a change not yet saved.
 * Nothing on SQLite (one transaction at a time).
 */
export function lockForShare(query, ...tables) {
  return isSqlite(query) ? query : query.forShare(...tables);
}

/**
 * The error is a UNIQUE index or primary key refusing a row. `name` (an
 * index name) narrows it on PostgreSQL, which names the index; SQLite names
 * the columns instead ("UNIQUE constraint failed: sales.idempotency_key"),
 * which `columns` matches.
 */
export function isUniqueViolation(error, { name, columns } = {}) {
  if (!error) return false;
  const message = String(error.message || '');
  const code = typeof error.code === 'string' ? error.code : '';
  const sqlite = (code.startsWith('SQLITE_CONSTRAINT') && /UNIQUE|PRIMARY KEY/.test(message)) || message.includes('UNIQUE constraint failed');
  const postgres = code === '23505';
  if (!sqlite && !postgres) return false;
  if (!name && !columns) return true;
  return (Boolean(name) && (error.constraint === name || message.includes(name))) || (Boolean(columns) && message.includes(columns));
}

/**
 * `column` matches a LIKE pattern without regard to case, with \ as the
 * escape character (listQuery's escapeLike), to use with one binding:
 * `query.whereRaw(likeSql(db, 'p.name'), [pattern])`. SQLite's LIKE already
 * ignores case for A-Z; PostgreSQL needs ILIKE.
 */
export function likeSql(knexLike, column) {
  return `${column} ${isSqlite(knexLike) ? 'LIKE' : 'ILIKE'} ? ESCAPE '\\'`;
}
