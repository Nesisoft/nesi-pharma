import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { startTestServer, sqliteOnly } from './harness.js';
import { makeTempDir, removeDir, buildPharmacyDatabase, queryFile, migrationFiles } from './backupFixtures.js';

// The app was updated: the database on this PC is one migration behind
describe('Safety copy before a database update', { skip: sqliteOnly('the safety copy is a copy of the SQLite file') }, () => {
  let t;
  let root;
  let dataDir;
  let dbFile;
  let initializeDatabase;
  const leftover = 'adurofie-20261101-100000-auto-a1b2c3.db.partial';

  before(async () => {
    root = makeTempDir('adurofie-startup-');
    dataDir = path.join(root, 'data');
    fs.mkdirSync(path.join(dataDir, 'backups'), { recursive: true });
    dbFile = path.join(dataDir, 'pharmacy.db');
    await buildPharmacyDatabase(dbFile, { name: 'Before Update', skipLastMigrations: 1 });
    // A backup that was cut off by a power cut
    fs.writeFileSync(path.join(dataDir, 'backups', leftover), 'half a file');
    fs.writeFileSync(path.join(dataDir, 'backups', 'not-ours.partial'), 'keep me');

    t = await startTestServer({ dbFile, dataDir, seed: false, migrate: false });
    ({ initializeDatabase } = await import('../src/config/database.js'));
  });

  after(async () => {
    await t?.close();
    removeDir(root);
  });

  it('keeps a verified copy of the old database, then updates it', async () => {
    await initializeDatabase();

    const copies = fs.readdirSync(path.join(dataDir, 'safety-copies'));
    assert.equal(copies.length, 1);
    assert.match(copies[0], /^adurofie-\d{8}-\d{6}-pre-update-[0-9a-f]{6}\.db$/);
    const copy = path.join(dataDir, 'safety-copies', copies[0]);
    assert.equal(queryFile(copy, 'SELECT count(*) AS n FROM knex_migrations')[0].n, migrationFiles().length - 1);
    assert.deepEqual(queryFile(copy, 'SELECT name FROM organizations'), [{ name: 'Before Update' }]);

    assert.deepEqual([...(await t.db('knex_migrations').pluck('name'))].sort(), migrationFiles());
    // Cleared only once the migrations finished
    const status = JSON.parse(fs.readFileSync(path.join(dataDir, 'backup-status.json'), 'utf8'));
    assert.equal(status.preUpdate, null);
  });

  it('removes our cut-off temporary files and nothing else', () => {
    const names = fs.readdirSync(path.join(dataDir, 'backups'));

    assert.ok(!names.includes(leftover));
    assert.ok(names.includes('not-ours.partial'));
  });

  it('takes no copy when there is nothing to update', async () => {
    await initializeDatabase();

    assert.equal(fs.readdirSync(path.join(dataDir, 'safety-copies')).length, 1);
  });

  it('skips the copy, and still starts, if the last start was killed while copying', async () => {
    // e.g. a slow PC hit the desktop app's startup timeout during the copy
    await t.db.migrate.down();
    const statusFile = path.join(dataDir, 'backup-status.json');
    const status = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
    fs.writeFileSync(statusFile, JSON.stringify({ ...status, preUpdate: { startedAt: new Date().toISOString() } }));

    await initializeDatabase();

    assert.equal(fs.readdirSync(path.join(dataDir, 'safety-copies')).length, 1, 'no new copy');
    assert.deepEqual([...(await t.db('knex_migrations').pluck('name'))].sort(), migrationFiles());
    const after = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
    assert.equal(after.preUpdate, null);
    assert.equal(after.notices[0].code, 'PRE_UPDATE_SKIPPED');
  });

  it('keeps the copy of a start that finished it but was closed while updating, without skipping', async () => {
    // e.g. the splash screen was closed during the migrations: they run in
    // one transaction, so the copy still holds the data about to be updated
    await t.db.migrate.down({ name: '026_add_report_date_indexes.js' });
    const statusFile = path.join(dataDir, 'backup-status.json');
    const status = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
    const [copyName] = fs.readdirSync(path.join(dataDir, 'safety-copies'));
    const copy = { name: copyName, path: path.join(dataDir, 'safety-copies', copyName) };
    const notices = status.notices.length;
    fs.writeFileSync(statusFile, JSON.stringify({ ...status, preUpdate: { startedAt: new Date().toISOString(), copy } }));

    await initializeDatabase();

    assert.deepEqual(fs.readdirSync(path.join(dataDir, 'safety-copies')), [copyName], 'no new copy, and the copy is kept');
    assert.deepEqual([...(await t.db('knex_migrations').pluck('name'))].sort(), migrationFiles());
    const after = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
    assert.equal(after.preUpdate, null);
    assert.equal(after.notices.length, notices, 'no "copy skipped" notice');
  });

  it('records the copy it took while the update runs, so a start cut off then keeps it', async () => {
    await t.db.migrate.down({ name: '026_add_report_date_indexes.js' });
    const statusFile = path.join(dataDir, 'backup-status.json');
    const backups = await import('../src/services/backups.js');

    const result = await backups.takePreUpdateSafetyCopy();

    const { preUpdate } = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
    assert.deepEqual(preUpdate.copy, { name: result.backup.name, path: result.backup.path });
    await initializeDatabase();
  });

  it('says when the desktop app restored a backup because Adurofie could not start, naming the copy that undoes it', async () => {
    const marker = path.join(dataDir, 'startup-restore.json');
    const statusFile = path.join(dataDir, 'backup-status.json');
    fs.writeFileSync(marker, JSON.stringify({
      backup: 'adurofie-20261120-183000-auto-a1b2c3.db',
      keptAs: 'adurofie-20261125-091507-pre-restore-a1b2c3.db',
      at: '2026-11-25T09:15:07.000Z',
    }));

    await initializeDatabase();

    assert.equal(fs.existsSync(marker), false);
    const [notice] = JSON.parse(fs.readFileSync(statusFile, 'utf8')).notices;
    assert.equal(notice.code, 'STARTUP_RESTORE');
    assert.match(notice.message, /^Adurofie could not start, so the data was replaced with adurofie-20261120-183000-auto-a1b2c3\.db \(/);
    assert.match(notice.message, /The data from before is kept as the safety copy adurofie-20261125-091507-pre-restore-a1b2c3\.db: restore it here to undo\.$/);

    // Once only; and a damaged file is removed without a notice
    const count = JSON.parse(fs.readFileSync(statusFile, 'utf8')).notices.length;
    fs.writeFileSync(marker, '{ half a fi');
    await initializeDatabase();
    assert.equal(fs.existsSync(marker), false);
    assert.equal(JSON.parse(fs.readFileSync(statusFile, 'utf8')).notices.length, count);
  });
});
