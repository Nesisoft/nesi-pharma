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
 * Still SQLite-only, and to be handled when the backend runs on PostgreSQL:
 * the migrations (datetime() and the money guard triggers), backups and
 * restores (better-sqlite3's backup(), PRAGMA, total_changes(), sqlite_master),
 * the document number index check (sqlite_master), the money storage check
 * (its triggers), and `rowid` as the tie-breaker of the newest-first lists
 * (sales, returns, the audit trail, stock history, store credit) and of a
 * sale's lines in returns.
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
 * `column` matches a LIKE pattern without regard to case, with \ as the
 * escape character (listQuery's escapeLike), to use with one binding:
 * `query.whereRaw(likeSql(db, 'p.name'), [pattern])`. SQLite's LIKE already
 * ignores case for A-Z; PostgreSQL needs ILIKE.
 */
export function likeSql(knexLike, column) {
  return `${column} ${isSqlite(knexLike) ? 'LIKE' : 'ILIKE'} ? ESCAPE '\\'`;
}
