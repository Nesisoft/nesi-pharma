/**
 * Migration 031 (licence enforcement) on a database from before it: the
 * columns arrive empty, so a refusal recorded by 1.2.0 is not a strike, and
 * the date enforcement started is written once (offline expiry counts from
 * it, never from an expiry long past).
 */
import './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import crypto from 'crypto';
import knex from 'knex';
import { makeTempDir, removeDir, buildPharmacyDatabase, migrationsFrom, queryFile, editFile, MIGRATIONS_DIR } from './backupFixtures.js';
import { enforcementState } from '../src/services/licenceCheck.js';

const MIGRATION = '031_add_licence_enforcement.js';

describe('Migration 031: licence enforcement', () => {
  let root;
  let file;

  before(async () => {
    root = makeTempDir('adurofie-enforcement-');
    file = path.join(root, 'old.db');
    await buildPharmacyDatabase(file, { skipLastMigrations: migrationsFrom(MIGRATION), products: 1 });
    editFile(file, (connection) => {
      const { id: organizationId } = connection.prepare('SELECT id FROM organizations').get();
      const stamp = '2026-01-10T00:00:00.000Z';
      // 1.2.0 recorded a refusal, and the licence expired long ago
      connection.prepare(`INSERT INTO licenses (id, organization_id, license_key, tier, status, expires_at, check_status, last_checked_at, activated_at, created_at, updated_at)
        VALUES (?, ?, 'OLD-KEY', 'standard', 'active', '2026-01-15T00:00:00.000Z', 'revoked', ?, ?, ?, ?)`).run(crypto.randomUUID(), organizationId, stamp, stamp, stamp, stamp);
    });
    await migrate();
  });

  after(() => {
    removeDir(root);
  });

  async function migrate() {
    const db = knex({ client: 'better-sqlite3', connection: { filename: file }, useNullAsDefault: true, migrations: { directory: MIGRATIONS_DIR } });
    try {
      await db.migrate.latest();
    } finally {
      await db.destroy();
    }
  }

  it('adds the columns empty: an earlier refusal is not a strike', () => {
    const [row] = queryFile(file, 'SELECT * FROM licenses');
    assert.equal(row.rejection_count, 0);
    assert.equal(row.unreachable_count, 0);
    assert.equal(row.rejected_since, null);
    assert.equal(row.enforced_at, null);
    assert.deepEqual(enforcementState(row, { localNow: new Date('2026-12-01T00:00:00Z') }), { state: 'ok', kind: null, since: null, downgradeOn: null });
  });

  it('records when enforcement started, once', async () => {
    const [{ value }] = queryFile(file, "SELECT value FROM database_info WHERE key = 'licence_enforcement_since'");
    assert.ok(!Number.isNaN(new Date(value).getTime()));

    editFile(file, (connection) => connection.prepare('DELETE FROM knex_migrations WHERE name = ?').run(MIGRATION));
    await migrate();
    const [again] = queryFile(file, "SELECT value FROM database_info WHERE key = 'licence_enforcement_since'");
    assert.equal(again.value, value);
  });
});
