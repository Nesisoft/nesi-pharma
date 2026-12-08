/**
 * Reading a synced table's rows by their keys (sync/syncTables.js keyColumns),
 * on either database: the PC reads the rows its outbox names to send them,
 * the cloud reads what it has of the rows a PC sent.
 */
import { keyColumns } from './syncTables.js';
import { rowKey } from './changeCapture.js';

const CHUNK = 500;

/** The rows of `table` with these keys (each an array of values): Map rowKey -> row */
export async function readRowsByKey(conn, table, keys) {
  const found = new Map();
  const columns = keyColumns(table);
  const unique = [...new Map(keys.map((key) => [JSON.stringify(key.map(String)), key])).values()];
  if (columns.length === 1) {
    const values = unique.map((key) => key[0]);
    for (let i = 0; i < values.length; i += CHUNK) {
      const rows = await conn(table).whereIn(columns[0], values.slice(i, i + CHUNK));
      for (const row of rows) found.set(rowKey(table, row), row);
    }
  } else {
    for (const key of unique) {
      const row = await conn(table)
        .where(Object.fromEntries(columns.map((column, i) => [column, key[i]])))
        .first();
      if (row) found.set(rowKey(table, row), row);
    }
  }
  return found;
}
