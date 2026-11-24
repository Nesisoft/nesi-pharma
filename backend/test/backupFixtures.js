/**
 * Helpers for the backup and restore tests: temporary folders, and pharmacy
 * databases built outside the app under test (as if made on another PC, or
 * by an older version of the app).
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import knex from 'knex';
import bcrypt from 'bcryptjs';
import Database from 'better-sqlite3';
import { FULL_PLAN, licenceToken } from './licenceSigning.js';

export const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'db', 'migrations');

export function migrationFiles() {
  return fs.readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.js')).sort();
}

/**
 * How many migrations run from `name` (included) to the newest: pass it as
 * skipLastMigrations to build a database from just before `name`, however
 * many migrations are added after it
 */
export function migrationsFrom(name) {
  const files = migrationFiles();
  const index = files.indexOf(name);
  if (index === -1) throw new Error(`No migration ${name}`);
  return files.length - index;
}

export function makeTempDir(prefix = 'adurofie-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

/**
 * Build a pharmacy database in file: migrations (all of them, or all but the
 * last skipLastMigrations), one organization, branch, admin and products
 */
export async function buildPharmacyDatabase(file, {
  name = 'Other Pharmacy',
  username = 'owner',
  password = 'Owner-password-1',
  skipLastMigrations = 0,
  products = 2,
} = {}) {
  const other = knex({
    client: 'better-sqlite3',
    connection: { filename: file },
    useNullAsDefault: true,
    migrations: { directory: MIGRATIONS_DIR },
  });
  try {
    const steps = migrationFiles().length - skipLastMigrations;
    for (let i = 0; i < steps; i += 1) {
      await other.migrate.up();
    }
    const now = new Date().toISOString();
    const organizationId = crypto.randomUUID();
    const branchId = crypto.randomUUID();
    const userId = crypto.randomUUID();
    await other('organizations').insert({ id: organizationId, name, created_at: now, updated_at: now });
    await other('branches').insert({
      id: branchId,
      organization_id: organizationId,
      name: 'Main',
      is_main: 1,
      created_at: now,
    });
    await other('users').insert({
      id: userId,
      organization_id: organizationId,
      branch_id: branchId,
      username,
      password_hash: await bcrypt.hash(password, 4),
      full_name: 'Owner',
      role: 'admin',
      is_active: 1,
      created_at: now,
      updated_at: now,
    });
    for (let i = 0; i < products; i += 1) {
      await other('products').insert({
        id: crypto.randomUUID(),
        organization_id: organizationId,
        name: `${name} product ${i + 1}`,
        is_active: 1,
        created_at: now,
        updated_at: now,
      });
    }
    return { organizationId, userId, username, password };
  } finally {
    await other.destroy();
  }
}

/**
 * A backup from an older version whose update will fail: migration 021 is
 * recorded as not applied although its column exists, so running it again
 * fails ("duplicate column"), whatever migrations come after it
 */
export async function buildUnupgradableBackup(file, options = {}) {
  const owner = await buildPharmacyDatabase(file, options);
  editFile(file, (connection) =>
    connection.prepare('DELETE FROM knex_migrations WHERE name = ?').run('021_add_sale_idempotency_key.js')
  );
  return owner;
}

export const BACKUP_LICENCE_KEY = 'TEST-BACK-UPS0-0001';

/**
 * The device id a backend with this data folder uses (device-id.json, made
 * here if missing, as services/deviceId.js would)
 */
export function deviceIdOf(dataDir) {
  const file = path.join(dataDir, 'device-id.json');
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof saved?.id === 'string') return saved.id;
  } catch {
    // made below
  }
  const id = crypto.randomUUID();
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ id, createdAt: new Date().toISOString() }));
  return id;
}

/**
 * Turn the paid backupRestore feature on or off: on, a licence signed for
 * this PC (deviceId) whose plan includes everything, and feature_config with
 * backups on; off, no licence and backups off. From 1.4.0 the backend trusts
 * only a signed licence (services/entitlement.js).
 */
export async function setBackupLicence(db, organizationId, enabled, { deviceId } = {}) {
  const now = new Date().toISOString();
  await db('system_settings').where('setting_key', 'feature_config').delete();
  await db('licenses').where('organization_id', organizationId).delete();
  if (enabled) {
    if (!deviceId) throw new Error('setBackupLicence needs the device id of the backend that will read it');
    // A database from before 1.4.0 has no licence_token column yet: its
    // licence is unsigned (backups stay on, as its plan had them)
    const signed = await db.schema.hasColumn('licenses', 'licence_token');
    await db('licenses').insert({
      id: crypto.randomUUID(),
      organization_id: organizationId,
      license_key: BACKUP_LICENCE_KEY,
      tier: 'standard',
      plan_code: 'standard',
      status: 'active',
      activation_id: 'activation-test',
      valid_from: now,
      activated_at: now,
      features: JSON.stringify(FULL_PLAN),
      limits: JSON.stringify({ users: -1, branches: -1, products: -1 }),
      ...(signed ? { licence_token: licenceToken({ licenseKey: BACKUP_LICENCE_KEY, deviceId }) } : {}),
      created_at: now,
      updated_at: now,
    });
  }
  await db('system_settings').insert({
    id: crypto.randomUUID(),
    organization_id: organizationId,
    setting_key: 'feature_config',
    setting_value: JSON.stringify({ backupRestore: enabled }),
    setting_type: 'json',
    created_at: now,
    updated_at: now,
  });
}

/**
 * Run a query against a database file, read-only
 */
export function queryFile(file, sql, ...params) {
  const connection = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return connection.prepare(sql).all(...params);
  } finally {
    connection.close();
  }
}

/**
 * Change (or create) a database file, e.g. to build broken or newer backups
 */
export function editFile(file, edit) {
  const connection = new Database(file);
  try {
    edit(connection);
  } finally {
    connection.close();
  }
}

export function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
