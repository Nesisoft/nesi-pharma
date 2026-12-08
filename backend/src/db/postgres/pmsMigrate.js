/**
 * pms-migrate: a pharmacy's data from the desktop app (a backup, or a copy of
 * pharmacy.db) into an empty PostgreSQL database, for the server and cloud
 * editions (docs/ROADMAP.md section 8). backend/scripts/pms-migrate.js is
 * its command line.
 *
 * 1. The source is never changed: it is copied (an encrypted backup is
 *    decrypted, with the backup password or the recovery key) into a
 *    temporary folder, checked (integrity_check) and updated there with the
 *    app's own migrations, as the app would update it at its next start.
 * 2. The target must be empty: it gets the PostgreSQL migrations (the
 *    baseline, then every later one), so both are this version's schema.
 * 3. Every table is copied in ONE transaction, each value turned into the
 *    target column's type (SQLite keeps whatever it is given: 'true' in a
 *    yes/no column, 1250.0 for a whole number), SQLite's rowid into the
 *    newest-first tables' rowid column.
 * 4. Still inside that transaction, every table is read back and compared
 *    with the source: row counts, a checksum of every row, the money totals
 *    and the stock. Anything different rolls the copy back, so the target is
 *    either a complete, checked copy or left empty.
 * 5. A manifest (JSON) says what was copied, from which file (its sha256),
 *    into which database (without its password), and the checks.
 *
 * Not copied: sign-in sessions (they belong to the PC's own session secret:
 * users sign in again), and sync's state and outbox (each database's own). Not in the database at all, so not copied: photos and
 * scans (files beside the desktop database; the manifest counts them), and
 * the PC's device id, session secret and backup key. The desktop licence is
 * bound to its PC: a server of the pharmacy's own needs its own activation,
 * while the cloud server uses the main PC's licence (services/entitlement.js).
 *
 * No import of src/config/database.js: this opens its own two databases.
 */
import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import knex from 'knex';
import Database from 'better-sqlite3';
import { databaseConfig } from '../../config/databaseConfig.js';
import { knexConfig } from '../knexConfig.js';
import { ROWID_TABLES, BASELINE_MIGRATION, BASELINE_LAST_MIGRATION } from './baselineInfo.js';
import { MONEY_COLUMNS, checkMoneyStorage } from '../../utils/moneyDb.js';
import { DOCUMENT_TYPES } from '../../utils/helpers.js';
import {
  ENCRYPTED_MAGIC,
  isEncryptedHeader,
  readEncryptedHeader,
  keyForBackup,
  decryptBackupFile,
} from '../../services/backupEncryption.js';

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const MIGRATIONS_DIR = path.join(BACKEND_DIR, 'src', 'db', 'migrations');
const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1');

// Not copied: a sign-in session works only with the desktop PC's own secret
export const SKIPPED_TABLES = Object.freeze(['sessions']);
// Written by the migrations on each side, never copied; so is sync's state
// and outbox (migrations 050, 051): changes a PC hadn't sent yet are not the new
// database's, and the cloud turns its own recording on
const OWN_TABLES = new Set(['knex_migrations', 'knex_migrations_lock', 'sync_outbox', 'sync_state', 'sync_devices', 'sync_refusals']);
// Each database's own rows, replaced by the source's (the pharmacy's dates)
const REPLACED_TABLES = new Set(['database_info']);

/**
 * An error pms-migrate explains: `code` names it, the message says what to do
 */
export class MigrateError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const quote = (name) => `"${name.replace(/"/g, '""')}"`;

async function sha256(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function firstBytes(file, count) {
  const handle = await fsp.open(file, 'r');
  try {
    const buffer = Buffer.alloc(count);
    const { bytesRead } = await handle.read(buffer, 0, count, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * The target's address for the manifest and messages: never its password
 */
export function describeTarget(url) {
  try {
    const parsed = new URL(url);
    return {
      host: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : 5432,
      database: decodeURIComponent(parsed.pathname.replace(/^\//, '')),
      user: decodeURIComponent(parsed.username),
    };
  } catch {
    throw new MigrateError('TARGET_URL_INVALID', 'The PostgreSQL address must look like postgres://user:password@host:5432/database');
  }
}

// ---------------------------------------------------------------------------
// The source

/**
 * A working copy of the source in `workDir`, decrypted if need be:
 * { file, encrypted }
 */
async function workingCopy(source, workDir, secret) {
  if (!fs.existsSync(source) || !fs.statSync(source).isFile()) {
    throw new MigrateError('SOURCE_NOT_FOUND', `There is no file at ${source}`);
  }
  for (const suffix of ['-journal', '-wal']) {
    if (fs.existsSync(`${source}${suffix}`)) {
      throw new MigrateError(
        'SOURCE_IN_USE',
        `${path.basename(source)}${suffix} is beside it: the database may be open or was not closed properly. ` +
          'Close Adurofie PMS (or use a backup) and try again.'
      );
    }
  }
  const file = path.join(workDir, 'source.db');
  const start = await firstBytes(source, Math.max(ENCRYPTED_MAGIC.length + 4, SQLITE_HEADER.length));
  if (isEncryptedHeader(start)) {
    const { header, prefixBytes, size } = await readEncryptedHeader(source);
    let dataKey;
    try {
      dataKey = await keyForBackup(header, { secret });
    } catch (error) {
      if (error.code === 'BACKUP_PASSWORD_NEEDED') {
        throw new MigrateError(error.code, 'This backup is encrypted: set PMS_BACKUP_PASSWORD to its backup password or recovery key.');
      }
      if (error.code === 'BACKUP_PASSWORD_WRONG') {
        throw new MigrateError(error.code, 'PMS_BACKUP_PASSWORD is not the backup password or the recovery key of this backup.');
      }
      throw error;
    }
    await decryptBackupFile(source, file, { dataKey, header, prefixBytes, size });
    return { file, encrypted: true };
  }
  if (!start.subarray(0, SQLITE_HEADER.length).equals(SQLITE_HEADER)) {
    throw new MigrateError('NOT_A_DATABASE', `${path.basename(source)} is not an Adurofie PMS database or backup.`);
  }
  await fsp.copyFile(source, file);
  return { file, encrypted: false };
}

/**
 * Check the working copy and update it to this version's schema with the
 * app's migrations: { lastMigration (before), updatedTo }
 */
async function prepareSource(file) {
  const check = new Database(file, { readonly: true });
  let lastMigration = null;
  try {
    const integrity = check.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') {
      throw new MigrateError('SOURCE_DAMAGED', `The database is damaged (SQLite integrity check: ${integrity}). Use another backup.`);
    }
    const tables = new Set(check.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all());
    if (!tables.has('knex_migrations') || !tables.has('organizations')) {
      throw new MigrateError('NOT_A_DATABASE', 'This SQLite database is not an Adurofie PMS database.');
    }
    lastMigration = check.prepare('SELECT name FROM knex_migrations ORDER BY id DESC LIMIT 1').pluck().get() || null;
  } catch (error) {
    if (error instanceof MigrateError) throw error;
    throw new MigrateError('NOT_A_DATABASE', `This file can't be read as an Adurofie PMS database (${error.message}).`);
  } finally {
    check.close();
  }

  const sqlite = knex({
    client: 'better-sqlite3',
    connection: { filename: file },
    useNullAsDefault: true,
    migrations: { directory: MIGRATIONS_DIR },
  });
  try {
    try {
      await sqlite.migrate.latest();
    } catch (error) {
      if (String(error.message).includes('migration directory is corrupt')) {
        throw new MigrateError(
          'SOURCE_TOO_NEW',
          'This database was last used by a newer version of Adurofie PMS: run pms-migrate from that version (or newer).'
        );
      }
      throw new MigrateError('SOURCE_NOT_UPDATED', `The database could not be updated to this version: ${error.message}`);
    }
    // Money in whole pesewas, as the app checks it at every start
    await checkMoneyStorage(sqlite);
    const updatedTo = await sqlite('knex_migrations').orderBy('id', 'desc').first('name');
    return { lastMigration, updatedTo: updatedTo?.name || null };
  } finally {
    await sqlite.destroy();
  }
}

/**
 * Document numbers used twice before version 1.2.0 (migration 023 kept them):
 * PostgreSQL's unique indexes don't allow them
 */
function documentNumbersUsedTwice(source) {
  const found = [];
  for (const { table, column, scope } of Object.values(DOCUMENT_TYPES)) {
    const rows = source
      .prepare(`SELECT ${quote(column)} AS number, COUNT(*) AS times FROM ${quote(table)} GROUP BY ${quote(scope)}, ${quote(column)} HAVING COUNT(*) > 1`)
      .all();
    for (const row of rows) found.push(`${table}: ${row.number} (${row.times} times)`);
  }
  return found;
}

// ---------------------------------------------------------------------------
// Values

/**
 * The value SQLite holds, in the type of the PostgreSQL column it goes into
 * (bigint, double precision, smallint 0/1, text). Throws on a value that
 * would change its meaning.
 */
export function toColumnType(value, type, where) {
  if (value === null || value === undefined) return null;
  const refuse = (what) => {
    throw new MigrateError('VALUE_NOT_COPYABLE', `${where} holds ${JSON.stringify(value)}, which is not ${what}: fix it in the desktop app first.`);
  };
  if (Buffer.isBuffer(value)) refuse('text or a number');
  switch (type) {
    case 'bigint': {
      const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
      if (typeof number !== 'number' || !Number.isSafeInteger(number)) refuse('a whole number');
      return number;
    }
    case 'double precision': {
      const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
      if (typeof number !== 'number' || !Number.isFinite(number)) refuse('a number');
      return number;
    }
    case 'smallint': {
      if (value === 1 || value === true || value === '1' || String(value).toLowerCase() === 'true') return 1;
      if (value === 0 || value === false || value === '0' || String(value).toLowerCase() === 'false') return 0;
      return refuse('yes or no (1 or 0)');
    }
    case 'text':
      if (typeof value === 'string') return value;
      if (typeof value === 'number' || typeof value === 'bigint') return String(value);
      return refuse('text');
    default:
      throw new MigrateError('TARGET_TYPE_UNKNOWN', `${where}: pms-migrate doesn't know the PostgreSQL type ${type}`);
  }
}

// Order-independent checksum of rows: the sum of each row's sha256, mod 2^256
const MOD = 1n << 256n;
function rowHash(values) {
  return BigInt(`0x${crypto.createHash('sha256').update(JSON.stringify(values)).digest('hex')}`);
}
const hex = (sum) => sum.toString(16).padStart(64, '0');

// ---------------------------------------------------------------------------
// The target

async function targetTables(target) {
  const rows = await target.raw(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' ORDER BY table_name"
  );
  return rows.map((row) => row.table_name);
}

async function targetColumns(target, table) {
  const rows = await target.raw(
    'SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ? ORDER BY ordinal_position',
    [table]
  );
  return new Map(rows.map((row) => [row.column_name, row.data_type]));
}

/**
 * The target is empty, or this app's PostgreSQL schema with no pharmacy in
 * it; then it gets the migrations
 */
async function prepareTarget(target) {
  const tables = await targetTables(target);
  if (tables.length) {
    if (!tables.includes('knex_migrations')) {
      throw new MigrateError('TARGET_NOT_EMPTY', 'The PostgreSQL database already has tables that are not Adurofie PMS\'s: use an empty database.');
    }
    const first = await target('knex_migrations').orderBy('id').first('name');
    if (first?.name !== BASELINE_MIGRATION) {
      throw new MigrateError('TARGET_NOT_EMPTY', 'The PostgreSQL database holds another schema: use an empty database.');
    }
    for (const table of tables) {
      if (OWN_TABLES.has(table) || REPLACED_TABLES.has(table)) continue;
      const { count } = await target(table).count('* as count').first();
      if (Number(count) > 0) {
        throw new MigrateError('TARGET_NOT_EMPTY', `The PostgreSQL database already holds data (${table}): pms-migrate copies only into an empty database.`);
      }
    }
  }
  await target.migrate.latest();
  const last = await target('knex_migrations').orderBy('id', 'desc').first('name');
  return { lastMigration: last?.name || null };
}

// ---------------------------------------------------------------------------
// Copying

function sourceTables(source) {
  return source
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .pluck()
    .all()
    .filter((name) => !OWN_TABLES.has(name));
}

function primaryKey(source, table) {
  return source
    .prepare(`PRAGMA table_info(${quote(table)})`)
    .all()
    .filter((column) => column.pk)
    .sort((a, b) => a.pk - b.pk)
    .map((column) => column.name);
}

/**
 * Copy one table inside the transaction: { rows, checksum } of what was sent
 */
async function copyTable(source, trx, table, columns, types) {
  const withRowid = ROWID_TABLES.includes(table);
  const names = withRowid ? ['rowid', ...columns] : columns;
  const select = `SELECT ${withRowid ? 'rowid AS "rowid", ' : ''}${columns.map(quote).join(', ')} FROM ${quote(table)}${withRowid ? ' ORDER BY rowid' : ''}`;
  // PostgreSQL takes at most 65535 values in one statement
  const batchSize = Math.max(1, Math.floor(30000 / names.length));
  let batch = [];
  let rows = 0;
  let checksum = 0n;
  const flush = async () => {
    if (batch.length) await trx(table).insert(batch);
    batch = [];
  };
  for (const row of source.prepare(select).iterate()) {
    const values = names.map((name) => toColumnType(row[name], types.get(name), `${table}.${name} (${row.id ?? `row ${rows + 1}`})`));
    checksum = (checksum + rowHash(values)) % MOD;
    batch.push(Object.fromEntries(names.map((name, i) => [name, values[i]])));
    rows += 1;
    if (batch.length >= batchSize) await flush();
  }
  await flush();
  if (withRowid) {
    // New rows carry on after the copied ones
    await trx.raw(`SELECT setval(pg_get_serial_sequence(?, 'rowid'), COALESCE((SELECT MAX("rowid") FROM ${quote(table)}), 0) + 1, false)`, [
      quote(table),
    ]);
  }
  return { rows, checksum };
}

/**
 * Read one table back from the target, in pages along its primary key:
 * { rows, checksum } of what it holds
 */
async function readBack(trx, table, columns, key) {
  const withRowid = ROWID_TABLES.includes(table);
  const names = withRowid ? ['rowid', ...columns] : columns;
  const order = withRowid ? ['rowid'] : key;
  const pageSize = 2000;
  let rows = 0;
  let checksum = 0n;
  let after = null;
  for (;;) {
    const query = trx(table).select(names).orderBy(order).limit(pageSize);
    if (after) {
      query.whereRaw(`(${order.map(quote).join(', ')}) > (${order.map(() => '?').join(', ')})`, after);
    }
    const page = await query;
    for (const row of page) {
      checksum = (checksum + rowHash(names.map((name) => row[name]))) % MOD;
    }
    rows += page.length;
    if (page.length < pageSize) break;
    after = order.map((name) => page[page.length - 1][name]);
  }
  return { rows, checksum };
}

const sumSql = (column) => `COALESCE(SUM(${quote(column)}), 0)`;

/**
 * Money totals (whole pesewas) and the stock, from either database
 */
async function totals(read, tables) {
  const money = {};
  for (const [table, columns] of Object.entries(MONEY_COLUMNS)) {
    if (!tables.includes(table) || SKIPPED_TABLES.includes(table)) continue;
    const row = await read(`SELECT ${columns.map((column) => `${sumSql(column)} AS ${quote(column)}`).join(', ')} FROM ${quote(table)}`);
    money[table] = Object.fromEntries(columns.map((column) => [column, Number(row[column])]));
  }
  const stock = await read(`SELECT ${sumSql('quantity_in_stock')} AS total FROM inventory`);
  return { money, stock: Math.round(Number(stock.total) * 1e6) / 1e6 };
}

/**
 * Copy `source` (a .db, or an encrypted .db.enc with `secret`) into the
 * PostgreSQL database at `targetUrl`, check it, and write the manifest to
 * `manifestPath` (also when it fails). Returns the manifest; throws a
 * MigrateError (or the database's own error) when nothing was copied.
 * `log` gets a line per step. cloud: the target is a pharmacy's database on
 * the cloud server, where the main PC's licence counts (its note says so).
 */
export async function migrateToPostgres({ source, targetUrl, secret = null, manifestPath = null, cloud = false, log = () => {} }) {
  const manifest = {
    tool: 'pms-migrate',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    ok: false,
    source: { file: path.resolve(source) },
    target: describeTarget(targetUrl),
    tables: {},
    skipped: {},
    totals: null,
    notes: [],
  };
  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'pms-migrate-'));
  let target = null;
  let sourceDb = null;
  try {
    // 1. The source, on a working copy
    log(`Reading ${source}`);
    const { file, encrypted } = await workingCopy(source, workDir, secret);
    Object.assign(manifest.source, { bytes: fs.statSync(source).size, sha256: await sha256(source), encrypted });
    const updated = await prepareSource(file);
    Object.assign(manifest.source, updated);
    log(`Source checked${updated.lastMigration === updated.updatedTo ? '' : `, updated from ${updated.lastMigration} to ${updated.updatedTo}`}`);
    sourceDb = new Database(file, { readonly: true });
    const twice = documentNumbersUsedTwice(sourceDb);
    if (twice.length) {
      throw new MigrateError(
        'DOCUMENT_NUMBERS_USED_TWICE',
        `These document numbers were used twice before version 1.2.0, which PostgreSQL can't hold yet: ${twice.slice(0, 10).join('; ')}` +
          (twice.length > 10 ? ` and ${twice.length - 10} more` : '')
      );
    }

    // 2. The target, empty, at this version
    target = knex(knexConfig(databaseConfig({ DB_CLIENT: 'postgres', DATABASE_URL: targetUrl })));
    log(`Preparing ${manifest.target.database} on ${manifest.target.host}`);
    Object.assign(manifest.target, await prepareTarget(target));
    // The migrations after the baseline: the same on both sides
    const targetLater = (await target('knex_migrations').orderBy('id').pluck('name')).slice(1);
    const sourceLater = sourceDb
      .prepare('SELECT name FROM knex_migrations WHERE name > ? ORDER BY id')
      .pluck()
      .all(BASELINE_LAST_MIGRATION);
    if (JSON.stringify(targetLater) !== JSON.stringify(sourceLater)) {
      throw new MigrateError('VERSIONS_DIFFER', 'The source and the PostgreSQL database are not at the same version after updating: use the same pms-migrate for both.');
    }

    // 3 and 4. Copy and check, in one transaction
    const tables = sourceTables(sourceDb);
    const onTarget = new Set(await targetTables(target));
    const missing = tables.filter((table) => !onTarget.has(table));
    if (missing.length) {
      throw new MigrateError('SCHEMAS_DIFFER', `The PostgreSQL database has no table ${missing.join(', ')}.`);
    }
    await target.transaction(async (trx) => {
      for (const table of REPLACED_TABLES) await trx(table).delete();
      for (const table of tables) {
        if (SKIPPED_TABLES.includes(table)) {
          manifest.skipped[table] = sourceDb.prepare(`SELECT COUNT(*) FROM ${quote(table)}`).pluck().get();
          continue;
        }
        const columns = sourceDb.prepare(`PRAGMA table_info(${quote(table)})`).all().map((column) => column.name);
        const types = await targetColumns(trx, table);
        const extra = columns.filter((column) => !types.has(column));
        const absent = [...types.keys()].filter((column) => column !== 'rowid' && !columns.includes(column));
        if (extra.length || absent.length) {
          throw new MigrateError('SCHEMAS_DIFFER', `${table}: the columns differ (${[...extra, ...absent].join(', ')}).`);
        }
        const sent = await copyTable(sourceDb, trx, table, columns, types);
        const held = await readBack(trx, table, columns, primaryKey(sourceDb, table));
        if (sent.rows !== held.rows || sent.checksum !== held.checksum) {
          throw new MigrateError('COPY_DIFFERS', `${table}: ${held.rows} of ${sent.rows} rows read back${sent.rows === held.rows ? ', with different values' : ''}.`);
        }
        manifest.tables[table] = { rows: sent.rows, checksum: hex(sent.checksum) };
        log(`  ${table}: ${sent.rows} ${sent.rows === 1 ? 'row' : 'rows'}`);
      }
      const copied = Object.keys(manifest.tables);
      const fromSource = await totals(async (sql) => sourceDb.prepare(sql).get(), copied);
      const fromTarget = await totals(async (sql) => (await trx.raw(sql))[0], copied);
      if (JSON.stringify(fromSource) !== JSON.stringify(fromTarget)) {
        throw new MigrateError('TOTALS_DIFFER', `The money or stock totals differ after copying: ${JSON.stringify({ source: fromSource, target: fromTarget })}`);
      }
      manifest.totals = fromSource;
    });

    const attachments = manifest.tables.attachments?.rows || 0;
    if (attachments) {
      manifest.notes.push(
        `${attachments} photo or scan record(s) were copied; their files are beside the desktop database (attachments folder) and were not copied.`
      );
    }
    if (manifest.tables.licenses?.rows) {
      manifest.notes.push(
        cloud
          ? "The main PC's licence was copied: the cloud uses its plan until its lease ends (60 days after the main PC's last licence check)."
          : 'The desktop licence is bound to its PC: activate the licence again for the server.'
      );
    }
    manifest.ok = true;
    log(`Copied and checked ${Object.keys(manifest.tables).length} tables`);
    return manifest;
  } catch (error) {
    manifest.error = { code: error.code || 'ERROR', message: error.message };
    throw error;
  } finally {
    sourceDb?.close();
    await target?.destroy();
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
    manifest.finishedAt = new Date().toISOString();
    if (manifestPath) {
      try {
        await fsp.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      } catch (error) {
        log(`Could not write the manifest to ${manifestPath}: ${error.message}`);
      }
    }
  }
}
