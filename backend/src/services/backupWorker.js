/**
 * Worker thread for backups: reads a database file (a backup just made, or a
 * file someone chose to restore) and reports what it found.
 *
 * better-sqlite3 calls are synchronous, and a full integrity check of a few
 * hundred MB takes many seconds, so running them on the API's own thread
 * would freeze the till while a backup is checked.
 *
 * workerData: { file, check: 'quick' | 'full', details, user: { username, passwordHash } }
 * Posts: { integrity, tables, counts, migrations, details } or { error: { code, message } }
 */
import { parentPort, workerData } from 'node:worker_threads';
import Database from 'better-sqlite3';

function quote(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function read({ file, check = 'quick', details = false, user = null }) {
  let connection;
  try {
    connection = new Database(file, { readonly: true, fileMustExist: true });
    // A bigger page cache makes the check much faster
    connection.pragma('cache_size = -131072');

    const integrity = connection.pragma(check === 'full' ? 'integrity_check' : 'quick_check', { simple: true });
    if (integrity !== 'ok') {
      return { integrity };
    }

    const tables = connection
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .pluck()
      .all();
    const has = new Set(tables);
    const counts = {};
    for (const table of tables) {
      counts[table] = connection.prepare(`SELECT count(*) FROM ${quote(table)}`).pluck().get();
    }
    const migrations = has.has('knex_migrations')
      ? connection.prepare('SELECT name FROM knex_migrations ORDER BY id').pluck().all()
      : [];
    const result = { integrity, tables, counts, migrations };

    if (details && has.has('users') && has.has('organizations')) {
      const value = (sql) => connection.prepare(sql).pluck().get();
      const newest = (table, column = 'created_at') => (has.has(table) ? value(`SELECT max(${column}) FROM ${quote(table)}`) : null);

      let featureConfig = null;
      if (has.has('system_settings')) {
        const raw = value("SELECT setting_value FROM system_settings WHERE setting_key = 'feature_config' ORDER BY updated_at DESC LIMIT 1");
        try {
          featureConfig = raw ? JSON.parse(raw) : null;
        } catch {
          featureConfig = null;
        }
      }

      let you = null;
      if (user?.username) {
        const row = connection
          .prepare('SELECT role, is_active, password_hash FROM users WHERE lower(username) = lower(?) ORDER BY is_active DESC LIMIT 1')
          .get(user.username);
        you = {
          inBackup: Boolean(row),
          isActiveAdmin: Boolean(row && row.role === 'admin' && Number(row.is_active) === 1),
          samePassword: Boolean(row && user.passwordHash && row.password_hash === user.passwordHash),
        };
      }

      const dates = [newest('sales'), newest('audit_logs'), newest('stock_movements')].filter(Boolean).sort();
      result.details = {
        organizations: connection.prepare('SELECT id, name, subscription_tier AS tier FROM organizations ORDER BY created_at').all(),
        admins: connection
          .prepare("SELECT username, full_name AS fullName FROM users WHERE role = 'admin' AND is_active = 1 ORDER BY is_deletable, username")
          .all(),
        activeUsers: value('SELECT count(*) FROM users WHERE is_active = 1'),
        lastSaleAt: newest('sales'),
        dataAsOf: dates.length ? dates[dates.length - 1] : null,
        backupsIncluded: featureConfig?.backupRestore === true,
        migrationsLocked: has.has('knex_migrations_lock')
          ? Number(value('SELECT max(is_locked) FROM knex_migrations_lock') || 0) === 1
          : false,
        you,
      };
    }
    return result;
  } catch (error) {
    return { error: { code: error.code || null, message: error.message } };
  } finally {
    connection?.close();
  }
}

parentPort.postMessage(read(workerData));
