/**
 * Migration 032 (sign-in lockout) on a database from before it:
 * - the lockout columns arrive at 0 / empty;
 * - users who have signed in before aren't suddenly asked for a new
 *   password (the app never asked them before), users who never signed in
 *   still are;
 * - a password hash written into an audit entry by an earlier version is
 *   taken out, the rest of the entry stays.
 */
import './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import crypto from 'crypto';
import knex from 'knex';
import { makeTempDir, removeDir, buildPharmacyDatabase, migrationsFrom, queryFile, editFile, MIGRATIONS_DIR } from './backupFixtures.js';

const MIGRATION = '032_add_sign_in_lockout.js';

describe('Migration 032: sign-in lockout', () => {
  let root;
  let file;
  const ids = { used: crypto.randomUUID(), unused: crypto.randomUUID(), plain: crypto.randomUUID() };
  const audit = { leaked: crypto.randomUUID(), broken: crypto.randomUUID(), other: crypto.randomUUID() };

  before(async () => {
    root = makeTempDir('adurofie-lockout-');
    file = path.join(root, 'old.db');
    await buildPharmacyDatabase(file, { skipLastMigrations: migrationsFrom(MIGRATION) });
    editFile(file, (connection) => {
      const { id: organizationId } = connection.prepare('SELECT id FROM organizations').get();
      const stamp = '2026-06-01T00:00:00.000Z';
      const addUser = connection.prepare(`INSERT INTO users (id, organization_id, username, password_hash, role, is_active, password_reset_required, last_login_at, created_at, updated_at)
        VALUES (?, ?, ?, 'hash', 'cashier', 1, ?, ?, ?, ?)`);
      addUser.run(ids.used, organizationId, 'used', 1, stamp, stamp, stamp);
      addUser.run(ids.unused, organizationId, 'unused', 1, null, stamp, stamp);
      addUser.run(ids.plain, organizationId, 'plain', 0, stamp, stamp, stamp);

      const addAudit = connection.prepare(`INSERT INTO audit_logs (id, organization_id, user_id, entity_type, entity_id, action, description, new_values, created_at)
        VALUES (?, ?, ?, ?, ?, 'update', 'Updated user', ?, ?)`);
      addAudit.run(audit.leaked, organizationId, ids.plain, 'user', ids.used, JSON.stringify({ role: 'cashier', password_hash: '$2a$10$secret', updated_at: stamp }), stamp);
      addAudit.run(audit.broken, organizationId, ids.plain, 'user', ids.used, '{"password_hash": "$2a$10$cut', stamp);
      addAudit.run(audit.other, organizationId, ids.plain, 'product', ids.used, JSON.stringify({ name: 'password_hash notes' }), stamp);
    });

    const db = knex({ client: 'better-sqlite3', connection: { filename: file }, useNullAsDefault: true, migrations: { directory: MIGRATIONS_DIR } });
    try {
      await db.migrate.latest();
    } finally {
      await db.destroy();
    }
  });

  after(() => {
    removeDir(root);
  });

  const user = (id) => queryFile(file, 'SELECT * FROM users WHERE id = ?', [id])[0];
  const entry = (id) => queryFile(file, 'SELECT new_values FROM audit_logs WHERE id = ?', [id])[0].new_values;

  it('adds the lockout columns empty', () => {
    for (const id of Object.values(ids)) {
      assert.equal(user(id).failed_sign_ins, 0);
      assert.equal(user(id).locked_until, null);
    }
  });

  it('asks only users who never signed in to choose their own password', () => {
    assert.equal(user(ids.used).password_reset_required, 0);
    assert.equal(user(ids.unused).password_reset_required, 1);
    assert.equal(user(ids.plain).password_reset_required, 0);
  });

  it('takes password hashes out of the audit trail and leaves the rest', () => {
    assert.deepEqual(JSON.parse(entry(audit.leaked)), { role: 'cashier', updated_at: '2026-06-01T00:00:00.000Z' });
    assert.equal(entry(audit.broken), null);
    assert.deepEqual(JSON.parse(entry(audit.other)), { name: 'password_hash notes' });
  });
});
