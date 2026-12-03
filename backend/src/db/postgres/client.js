/**
 * knex's PostgreSQL client, made to answer as the SQLite one does, so the same
 * code works on both (src/db/dialect.js has the SQL that differs):
 * - true and false are written as 1 and 0 (the yes/no columns are smallint,
 *   as SQLite keeps them; knex's SQLite client converts them the same way);
 * - bigint and numeric come back as numbers, not strings (counts, sums and
 *   money in pesewas, all well below 2^53);
 * - raw() gives the rows of a query (SQLite's answer), or { changes } for a
 *   statement that returns none.
 */
import pg from 'pg';
import PostgresBase from 'knex/lib/dialects/postgres/index.js';

const INT8 = 20;
const NUMERIC = 1700;

export const postgresTypes = {
  getTypeParser(oid, format) {
    if (oid === INT8 || oid === NUMERIC) return (value) => (value === null ? null : Number(value));
    return pg.types.getTypeParser(oid, format);
  },
};

export class PostgresClient extends PostgresBase {
  _query(connection, obj) {
    if (Array.isArray(obj.bindings)) {
      obj.bindings = obj.bindings.map((value) => (typeof value === 'boolean' ? Number(value) : value));
    }
    return super._query(connection, obj);
  }

  processResponse(obj, runner) {
    if (obj.method === 'raw' && !obj.output) {
      const response = obj.response;
      if (Array.isArray(response)) return response;
      if (response?.command === 'SELECT' || response?.fields?.length) return response.rows;
      return { changes: response?.rowCount ?? 0 };
    }
    return super.processResponse(obj, runner);
  }
}
