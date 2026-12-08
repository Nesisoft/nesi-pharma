import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { startTestServer, sqliteOnly } from './harness.js';
import { makeTempDir, removeDir, buildUnupgradableBackup, editFile, setBackupLicence } from './backupFixtures.js';

// The app closed (or the power went) in the middle of a restore. At the next
// start, initializeDatabase() finds restore-pending.json.
describe('Recovering from a restore that was cut off', { skip: sqliteOnly('a restore copies an SQLite backup into the SQLite file') }, () => {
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

  // Restores since this version leave a token in restore-pending.json and
  // the same number in the live file's header once the copy committed
  describe('telling a finished copy from one that never happened', () => {
    const status = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'backup-status.json'), 'utf8'));
    const userVersion = async () => Number((await t.db.raw('PRAGMA user_version'))[0].user_version);
    const safetyCopies = () => fs.readdirSync(path.join(dataDir, 'safety-copies'));

    function writeMarker(fields) {
      fs.writeFileSync(
        marker(),
        JSON.stringify({
          phase: 'replacing',
          startedAt: new Date().toISOString(),
          source: 'E:\\Backups\\adurofie-20261110-200000-auto-a1b2c3.db',
          sourceName: 'adurofie-20261110-200000-auto-a1b2c3.db',
          dataAsOf: '2026-11-10T19:58:00.000Z',
          firstRun: false,
          actor: { id: t.users.admin.id, username: 'admin' },
          ...fields,
        })
      );
    }

    it('finishes a restore whose copy had replaced the data, and offers to undo it', async () => {
      await t.tokenFor(t.users.admin);
      const safetyCopy = (await backups.createBackup('pre-restore')).backup;
      await t.db.raw('PRAGMA user_version = 4242');
      writeMarker({ token: 4242, safetyCopy: safetyCopy.path, safetyCopyName: safetyCopy.name });

      await initializeDatabase();

      assert.equal(await t.count('sessions'), 0, 'everyone signs in again');
      assert.ok(!fs.existsSync(marker()));
      assert.equal(notices()[0], 'RESTORE_FINISHED_AT_START');
      assert.match(status().notices[0].message, /adurofie-20261110-200000-auto-a1b2c3\.db/);
      const { lastRestore } = status();
      assert.deepEqual(lastRestore.safetyCopy, { name: safetyCopy.name, path: safetyCopy.path }, 'the Undo banner shows');
      assert.equal(lastRestore.from.name, 'adurofie-20261110-200000-auto-a1b2c3.db');
      assert.equal(lastRestore.by, 'admin');
      const [audit] = await t.db('audit_logs').where({ entity_type: 'backup', action: 'restore' }).orderBy('created_at', 'desc');
      assert.match(audit.description, /by admin \(finished when Adurofie started again\)/);
      assert.equal(await userVersion(), 0, 'the mark is removed');
    });

    // The restore's last steps, in order: its audit entry, lastRestore in
    // backup-status.json, the mark cleared from the file, the marker removed.
    // Stopped between any two, the next start records it exactly once and
    // leaves no mark (restoreShutdown.test.js hits these at random).
    const restoreEntriesSince = (startedAt) =>
      t.db('audit_logs').where({ entity_type: 'backup', action: 'restore' }).where('created_at', '>=', startedAt).pluck('description');

    it('stopped after its audit entry, before lastRestore: recorded once, not twice', async () => {
      await t.tokenFor(t.users.admin);
      const safetyCopy = (await backups.createBackup('pre-restore')).backup;
      await t.db.raw('PRAGMA user_version = 4343');
      const startedAt = new Date().toISOString();
      writeMarker({ startedAt, token: 4343, safetyCopy: safetyCopy.path, safetyCopyName: safetyCopy.name });
      await new Promise((resolve) => setTimeout(resolve, 5));
      // What the restore wrote before it was stopped
      await t.db('audit_logs').insert({
        id: crypto.randomUUID(),
        organization_id: t.organization.id,
        user_id: t.users.admin.id,
        entity_type: 'backup',
        action: 'restore',
        description: 'Data restored from backup adurofie-20261110-200000-auto-a1b2c3.db by admin',
        created_at: new Date().toISOString(),
      });

      await initializeDatabase();

      assert.deepEqual(await restoreEntriesSince(startedAt), ['Data restored from backup adurofie-20261110-200000-auto-a1b2c3.db by admin']);
      assert.ok(status().lastRestore.at >= startedAt, 'the Undo banner shows');
      assert.deepEqual(status().lastRestore.safetyCopy, { name: safetyCopy.name, path: safetyCopy.path });
      assert.ok(!fs.existsSync(marker()));
      assert.equal(await userVersion(), 0, 'the mark is removed');
      assert.equal(await t.count('sessions'), 0, 'everyone signs in again');
    });

    it('stopped after lastRestore, before the mark and the marker went: both go, nothing recorded again', async () => {
      const token = await t.tokenFor(t.users.admin);
      await t.db.raw('PRAGMA user_version = 4444');
      const startedAt = new Date().toISOString();
      writeMarker({ startedAt, token: 4444 });
      await new Promise((resolve) => setTimeout(resolve, 5));
      const statusFile = path.join(dataDir, 'backup-status.json');
      const before = status();
      fs.writeFileSync(statusFile, JSON.stringify({ ...before, notices: [], lastRestore: { ...before.lastRestore, at: new Date().toISOString() } }));

      await initializeDatabase();

      assert.ok(!fs.existsSync(marker()));
      assert.equal(await userVersion(), 0, 'the mark is removed');
      assert.deepEqual(await restoreEntriesSince(startedAt), [], 'the restore recorded itself already');
      assert.deepEqual(notices(), [], 'nothing to say: it had finished');
      assert.equal(await t.count('sessions', { token }), 1, 'nobody was signed out again');
      // The next test signs in again within the same second (the same token)
      await t.db('sessions').where({ token }).delete();
    });

    it('says nothing was changed when the copy never reached the live file', async () => {
      const token = await t.tokenFor(t.users.admin);
      const safetyCopy = (await backups.createBackup('pre-restore')).backup;
      const restoreBefore = status().lastRestore;
      writeMarker({ token: 777, safetyCopy: safetyCopy.path, safetyCopyName: safetyCopy.name });

      await initializeDatabase();

      assert.equal(notices()[0], 'RESTORE_CANCELLED');
      assert.match(status().notices[0].message, /nothing was changed/);
      assert.deepEqual(status().lastRestore, restoreBefore, 'no Undo banner for a restore that didn\'t happen');
      assert.equal(await t.count('sessions', { token }), 1, 'nobody was signed out');
      assert.ok(!fs.existsSync(marker()));
    });

    it('a first-run restore finished at start offers no undo: its safety copy is of an empty database', async () => {
      const safetyCopy = (await backups.createBackup('pre-restore')).backup;
      await t.db.raw('PRAGMA user_version = 31337');
      writeMarker({ token: 31337, firstRun: true, actor: null, safetyCopy: safetyCopy.path, safetyCopyName: safetyCopy.name });

      await initializeDatabase();

      assert.equal(notices()[0], 'RESTORE_FINISHED_AT_START');
      assert.equal(status().lastRestore.safetyCopy, null);
      assert.ok(!safetyCopies().includes(safetyCopy.name));
      assert.equal(await userVersion(), 0);
    });

    it('puts the previous data back when restored data can\'t be updated, and says only that', async () => {
      const product = await t.createProduct({ name: 'Before the second restore' });
      const safetyCopy = (await backups.createBackup('pre-restore')).backup;
      const restoreBefore = status().lastRestore;
      const broken = path.join(root, 'broken-with-token.db');
      await buildUnupgradableBackup(broken, { name: 'Broken Pharmacy' });
      editFile(broken, (connection) => connection.pragma('user_version = 99'));
      await replaceLiveFile(broken);
      writeMarker({ token: 99, safetyCopy: safetyCopy.path, safetyCopyName: safetyCopy.name });
      const since = new Date().toISOString();

      await initializeDatabase();

      assert.deepEqual(await t.db('organizations').pluck('name'), ['Test Pharmacy']);
      assert.equal(await t.count('products', { id: product.id }), 1);
      assert.deepEqual(status().notices.filter((n) => n.at >= since).map((n) => n.code), ['RESTORE_UNDONE']);
      assert.deepEqual(status().lastRestore, restoreBefore);
      assert.ok(!fs.existsSync(marker()));
    });

    it('reports a restore cut off while its backup was being checked as cancelled, and still takes the safety copy before an update', async () => {
      await t.db.migrate.down({ name: '026_add_report_date_indexes.js' });
      const preUpdateBefore = safetyCopies().filter((name) => name.includes('-pre-update-')).length;
      fs.writeFileSync(
        marker(),
        JSON.stringify({ phase: 'checking', startedAt: new Date().toISOString(), source: 'E:\\b.db', sourceName: 'b.db' })
      );

      await initializeDatabase();

      assert.equal(notices()[0], 'RESTORE_CANCELLED');
      assert.match(status().notices[0].message, /restore of b\.db replaced your data, so nothing was changed/);
      assert.ok(!fs.existsSync(marker()));
      assert.equal(safetyCopies().filter((name) => name.includes('-pre-update-')).length, preUpdateBefore + 1);
      assert.equal(await t.count('knex_migrations', { name: '026_add_report_date_indexes.js' }), 1);
    });

    it('a restore reports its phases, marks the copy while it runs, and leaves no mark or marker', async () => {
      await setBackupLicence(t.db, t.organization.id, true, { deviceId: t.deviceId });
      const backup = (await backups.createBackup('manual')).backup;
      // Read-only, like a file copied from a CD: the staged copy must still take the mark
      fs.chmodSync(backup.path, 0o444);
      const seen = [];
      let markerWhileFinishing = null;
      const stop = backups.onJobChange((state) => {
        seen.push(`${state.job}/${state.phase}`);
        if (state.phase === 'finishing') markerWhileFinishing = JSON.parse(fs.readFileSync(marker(), 'utf8'));
      });
      try {
        await backups.restoreBackup(backup.path);
      } finally {
        stop();
        fs.chmodSync(backup.path, 0o666);
      }

      assert.deepEqual(seen, ['restore/checking', 'restore/replacing', 'restore/finishing', 'null/null']);
      assert.equal(markerWhileFinishing.phase, 'replacing');
      assert.ok(Number.isInteger(markerWhileFinishing.token) && markerWhileFinishing.token > 0);
      assert.equal(markerWhileFinishing.sourceName, backup.name);
      assert.equal(await userVersion(), 0);
      assert.ok(!fs.existsSync(marker()));
      assert.equal(status().lastRestore.from.name, backup.name);
    });

    it('a restore that fails while its backup is checked leaves no marker', async () => {
      const notABackup = path.join(root, 'some-other-database.db');
      editFile(notABackup, (connection) => connection.exec('CREATE TABLE things (id INTEGER)'));

      await assert.rejects(backups.restoreBackup(notABackup), { code: 'NOT_A_BACKUP' });

      assert.ok(!fs.existsSync(marker()));
    });
  });
});
