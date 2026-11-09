import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { startTestServer } from './harness.js';
import { makeTempDir, removeDir, buildUnupgradableBackup } from './backupFixtures.js';

// The app closed (or the power went) in the middle of a restore. At the next
// start, initializeDatabase() finds restore-pending.json.
describe('Recovering from a restore that was cut off', () => {
  let t;
  let root;
  let dataDir;
  let dbFile;
  let backups;
  let initializeDatabase;
  const marker = () => path.join(dataDir, 'restore-pending.json');
  const notices = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'backup-status.json'), 'utf8')).notices.map((n) => n.code);

  before(async () => {
    root = makeTempDir('adurofie-recovery-');
    dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);
    dbFile = path.join(dataDir, 'pharmacy.db');
    t = await startTestServer({ dbFile, dataDir });
    backups = await import('../src/services/backups.js');
    ({ initializeDatabase } = await import('../src/config/database.js'));
  });

  after(async () => {
    await t?.close();
    removeDir(root);
  });

  async function replaceLiveFile(source) {
    await t.db.destroy();
    fs.copyFileSync(source, dbFile);
    t.db.initialize();
  }

  it('puts the previous data back when the half-restored data can\'t be updated', async () => {
    const product = await t.createProduct({ name: 'Before the restore' });
    const safetyCopy = (await backups.createBackup('pre-restore')).backup;
    // Cut off after the copy: the live file holds a backup that won't update
    const broken = path.join(root, 'broken.db');
    await buildUnupgradableBackup(broken, { name: 'Broken Pharmacy' });
    await replaceLiveFile(broken);
    fs.writeFileSync(marker(), JSON.stringify({ startedAt: new Date().toISOString(), source: broken, safetyCopy: safetyCopy.path }));

    await initializeDatabase();

    assert.deepEqual(await t.db('organizations').pluck('name'), ['Test Pharmacy']);
    assert.equal(await t.count('products', { id: product.id }), 1);
    assert.equal(await t.count('sessions'), 0, 'everyone signs in again');
    assert.ok(!fs.existsSync(marker()));
    assert.ok(notices().includes('RESTORE_UNDONE'));
  });

  it('signs everyone out when a restore was cut off but the data is fine', async () => {
    await t.tokenFor(t.users.admin);
    const safetyCopy = (await backups.createBackup('pre-restore')).backup;
    fs.writeFileSync(marker(), JSON.stringify({ startedAt: new Date().toISOString(), source: 'x', safetyCopy: safetyCopy.path }));

    await initializeDatabase();

    assert.equal(await t.count('sessions'), 0);
    assert.ok(!fs.existsSync(marker()));
    assert.ok(notices().includes('RESTORE_INTERRUPTED'));
  });

  it('ignores a marker left by a restore that finished', async () => {
    const token = await t.tokenFor(t.users.admin);
    const startedAt = new Date(Date.now() - 60000).toISOString();
    fs.writeFileSync(marker(), JSON.stringify({ startedAt, source: 'x', safetyCopy: 'y' }));
    const statusFile = path.join(dataDir, 'backup-status.json');
    const status = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
    fs.writeFileSync(statusFile, JSON.stringify({ ...status, notices: [], lastRestore: { at: new Date().toISOString() } }));

    await initializeDatabase();

    assert.ok(!fs.existsSync(marker()));
    assert.ok(!notices().includes('RESTORE_INTERRUPTED'), 'not treated as interrupted');
    assert.equal(await t.count('sessions', { token }), 1, 'nobody was signed out');
  });

  it('starts even if a run was killed while migrating (stale migration lock)', async () => {
    await t.db('knex_migrations_lock').update({ is_locked: 1 });

    await initializeDatabase();

    assert.deepEqual(await t.db('knex_migrations_lock').pluck('is_locked'), [0]);
  });
});
