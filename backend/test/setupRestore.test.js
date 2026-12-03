import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { startTestServer, sqliteOnly } from './harness.js';
import { makeTempDir, removeDir, buildPharmacyDatabase, buildUnupgradableBackup } from './backupFixtures.js';

// A new PC: an empty, migrated database and the first-run setup routes
describe('Restoring a backup in the first-run setup', { skip: sqliteOnly('a restore copies an SQLite backup into the SQLite file') }, () => {
  let t;
  let root;
  let dataDir;
  let backupFile;
  let owner;

  before(async () => {
    root = makeTempDir('adurofie-setup-restore-');
    dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);
    // The backup, made on the old PC
    backupFile = path.join(root, 'usb', 'adurofie-20261101-180000-auto-a1b2c3.db');
    fs.mkdirSync(path.dirname(backupFile));
    owner = await buildPharmacyDatabase(backupFile, { name: 'Old PC Pharmacy', products: 3 });

    t = await startTestServer({ dbFile: path.join(dataDir, 'pharmacy.db'), dataDir, seed: false, setupFlow: true });
  });

  after(async () => {
    await t?.close();
    removeDir(root);
  });

  function restore(file, credentials = { username: owner.username, password: owner.password }) {
    return t.request('POST', '/setup/restore', { body: { path: file, ...credentials } });
  }

  async function setupStatus() {
    return (await t.request('GET', '/setup/status')).body.data.status;
  }

  it('starts uninitialized, with everything else behind the setup guard', async () => {
    const guarded = await t.request('POST', '/auth/login', { body: { username: owner.username, password: owner.password } });

    assert.equal(await setupStatus(), 'UNINITIALIZED');
    assert.equal(guarded.status, 503);
    assert.equal(guarded.body.error.code, 'SETUP_REQUIRED');
  });

  it('describes the backup before restoring it', async () => {
    const { status, body } = await t.request('POST', '/setup/restore/inspect', { body: { path: backupFile } });

    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.data.organization.name, 'Old PC Pharmacy');
    assert.equal(body.data.counts.products, 3);
    assert.equal(body.data.file.kind, 'auto');
    assert.deepEqual(body.data.admins.map((a) => a.username), [owner.username]);
  });

  it('rejects an old .json backup with an explanation', async () => {
    const file = path.join(root, 'pharmacy-backup-2026-01-01.json');
    fs.writeFileSync(file, '{}');

    const { status, body } = await restore(file);

    assert.equal(status, 400);
    assert.equal(body.error.code, 'LEGACY_JSON_BACKUP');
    assert.equal(await setupStatus(), 'UNINITIALIZED');
  });

  it('needs an administrator\'s sign-in from the backup, so nobody restores data they can\'t open', async () => {
    const wrong = await restore(backupFile, { username: owner.username, password: 'not-the-password' });
    const missing = await restore(backupFile, {});

    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.error.code, 'BACKUP_LOGIN_FAILED');
    assert.equal(missing.status, 401);
    assert.equal(await setupStatus(), 'UNINITIALIZED');
  });

  it('leaves the PC ready for setup when a restore fails', async () => {
    const file = path.join(root, 'cannot-update.db');
    const broken = await buildUnupgradableBackup(file, { name: 'Broken Pharmacy' });

    const { status, body } = await restore(file, { username: broken.username, password: broken.password });

    assert.equal(status, 500, JSON.stringify(body));
    assert.equal(body.error.code, 'RESTORE_FAILED');
    assert.match(body.error.message, /couldn't be updated to this version/);
    assert.equal(await setupStatus(), 'UNINITIALIZED');
    assert.equal(await t.count('organizations'), 0);
  });

  it('restores the backup, and the backup\'s users can sign in', async () => {
    const { status, body } = await restore(backupFile);

    assert.equal(status, 200, JSON.stringify(body));
    // The copy of the empty database was only there to roll a failure back:
    // there is nothing to undo on a new PC, so it isn't kept or offered
    assert.equal(body.data.safetyCopy, null);
    assert.deepEqual(fs.readdirSync(path.join(dataDir, 'safety-copies')), []);
    const recorded = JSON.parse(fs.readFileSync(path.join(dataDir, 'backup-status.json'), 'utf8'));
    assert.equal(recorded.lastRestore.firstRun, true);
    assert.equal(recorded.lastRestore.safetyCopy, null);
    assert.equal(await setupStatus(), 'READY');

    const login = await t.request('POST', '/auth/login', { body: { username: owner.username, password: owner.password } });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    assert.deepEqual(await t.db('organizations').pluck('name'), ['Old PC Pharmacy']);
    assert.equal(await t.count('products'), 3);

    const [audit] = await t.db('audit_logs').where({ entity_type: 'backup', action: 'restore' });
    assert.match(audit.description, /during first-run setup/);
    assert.equal(audit.user_id, owner.userId);
  });

  it('cannot run again, and setup cannot run on top of the restored data', async () => {
    const again = await restore(backupFile);
    const initialize = await t.request('POST', '/setup/initialize', {
      body: {
        organization: { name: 'Second' },
        branch: { name: 'Main' },
        admin: { username: 'intruder', password: 'Password-123', full_name: 'X' },
      },
    });

    assert.equal(again.status, 403);
    assert.equal(again.body.error.code, 'ALREADY_INITIALIZED');
    assert.equal(initialize.status, 403);
    assert.deepEqual(await t.db('organizations').pluck('name'), ['Old PC Pharmacy']);
  });
});
