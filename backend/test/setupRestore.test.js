import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { startTestServer } from './harness.js';
import { makeTempDir, removeDir, buildPharmacyDatabase } from './backupFixtures.js';

// A new PC: an empty, migrated database and the first-run setup routes
describe('Restoring a backup in the first-run setup', () => {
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

  it('starts uninitialized, with everything else behind the setup guard', async () => {
    const status = await t.request('GET', '/setup/status');
    const guarded = await t.request('POST', '/auth/login', { body: { username: owner.username, password: owner.password } });

    assert.equal(status.body.data.status, 'UNINITIALIZED');
    assert.equal(guarded.status, 503);
    assert.equal(guarded.body.error.code, 'SETUP_REQUIRED');
  });

  it('describes the backup before restoring it', async () => {
    const { status, body } = await t.request('POST', '/setup/restore/inspect', { body: { path: backupFile } });

    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.data.organization.name, 'Old PC Pharmacy');
    assert.equal(body.data.counts.products, 3);
    assert.equal(body.data.file.kind, 'auto');
  });

  it('rejects an old .json backup with an explanation', async () => {
    const file = path.join(root, 'pharmacy-backup-2026-01-01.json');
    fs.writeFileSync(file, '{}');

    const { status, body } = await t.request('POST', '/setup/restore', { body: { path: file } });

    assert.equal(status, 400);
    assert.equal(body.error.code, 'LEGACY_JSON_BACKUP');
    assert.equal((await t.request('GET', '/setup/status')).body.data.status, 'UNINITIALIZED');
  });

  it('restores the backup, and the backup\'s users can sign in', async () => {
    const { status, body } = await t.request('POST', '/setup/restore', { body: { path: backupFile } });

    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.data.safetyCopy, null, 'nothing to keep on a new PC');
    assert.equal((await t.request('GET', '/setup/status')).body.data.status, 'READY');

    const login = await t.request('POST', '/auth/login', { body: { username: owner.username, password: owner.password } });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    assert.deepEqual(await t.db('organizations').pluck('name'), ['Old PC Pharmacy']);
    assert.equal(await t.count('products'), 3);
  });

  it('cannot run again, and setup cannot run on top of the restored data', async () => {
    const again = await t.request('POST', '/setup/restore', { body: { path: backupFile } });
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
