import { describe, it, before, after } from 'node:test';
import { sqliteOnly } from './postgresTestDatabase.js';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { makeTempDir, removeDir, buildPharmacyDatabase, editFile, queryFile } from './backupFixtures.js';
import { spawnBackend, buildLicensedPharmacy } from './backendProcess.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Closing Adurofie (or the PC) while a backup is being restored, with the
// real backend process. The desktop app waits for a restore that is
// replacing the data (electron/closeFlow.js); these are the cases where the
// backend is stopped anyway, and what the next start makes of it.
describe('Stopping the backend during a restore', { skip: sqliteOnly("it starts the desktop app's backend, which runs on SQLite") }, () => {
  let root;
  let backupFile;
  let backend;

  before(async () => {
    root = makeTempDir('adurofie-restore-stop-');
    // Big enough (about 20 MB) that the steps of the restore take a moment
    backupFile = path.join(root, 'adurofie-20261110-200000-manual-b0b0b0.db');
    const other = await buildPharmacyDatabase(backupFile, { name: 'Other Pharmacy' });
    editFile(backupFile, (connection) => {
      const insert = connection.prepare(
        'INSERT INTO products (id, organization_id, name, description, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)'
      );
      const now = new Date().toISOString();
      connection.transaction(() => {
        for (let i = 0; i < 20000; i += 1) {
          insert.run(crypto.randomUUID(), other.organizationId, `Filler ${i}`, 'x'.repeat(1000), now, now);
        }
      })();
    });
  });

  after(async () => {
    await backend?.kill();
    removeDir(root);
  });

  /**
   * A live pharmacy in a folder of its own, its backend started and an
   * administrator signed in; then the restore of backupFile is asked for
   */
  async function startRestore(label) {
    const dataDir = path.join(root, label);
    fs.mkdirSync(dataDir);
    const owner = await buildLicensedPharmacy(path.join(dataDir, 'pharmacy.db'), {
      name: 'Live Pharmacy',
      username: 'owner',
      password: 'Owner-password-1',
    });
    backend = spawnBackend(dataDir);
    const token = await backend.signIn(owner.username, owner.password);
    const restore = backend
      .request('POST', '/backups/restore', { token, body: { path: backupFile, password: owner.password } })
      .catch((error) => ({ failed: error }));
    return { dataDir, restore };
  }

  const isJob = (phase) => (m) => m.type === 'job' && m.job === 'restore' && m.phase === phase;
  const readStatus = (dataDir) => JSON.parse(fs.readFileSync(path.join(dataDir, 'backup-status.json'), 'utf8'));

  // restore-pending.json once it says phase (it is written just after the
  // restore starts, then rewritten before the live file is touched)
  async function waitForMarker(dataDir, phase) {
    const marker = path.join(dataDir, 'restore-pending.json');
    for (let i = 0; i < 5000; i += 1) {
      try {
        if (JSON.parse(fs.readFileSync(marker, 'utf8')).phase === phase) return;
      } catch {
        // Not there yet, or being rewritten
      }
      await sleep(2);
    }
    throw new Error(`restore-pending.json never said ${phase}`);
  }
  const liveName = (dataDir) => queryFile(path.join(dataDir, 'pharmacy.db'), 'SELECT name FROM organizations')[0].name;

  async function startAgain(dataDir) {
    backend = spawnBackend(dataDir);
    await backend.ready;
    const status = readStatus(dataDir);
    await backend.shutdown();
    return status;
  }

  it('stopped once the copy is in: the next start finishes the restore and records it (Undo banner, audit row)', async () => {
    const { dataDir, restore } = await startRestore('after-copy');
    await backend.waitForMessage(isJob('checking'));
    await backend.waitForMessage(isJob('replacing'));
    await backend.waitForMessage(isJob('finishing'));
    const firstOutput = () => backend.output();

    const { ms } = await backend.shutdown();
    const output = firstOutput();
    await restore;

    // Stopped at once, not after a half-done rollback
    assert.ok(ms < 2000, `took ${ms} ms`);
    assert.doesNotMatch(output, /putting the previous data back/);

    const status = await startAgain(dataDir);

    assert.equal(liveName(dataDir), 'Other Pharmacy');
    assert.ok(status.lastRestore, 'the restore is recorded');
    assert.equal(status.lastRestore.from.name, path.basename(backupFile));
    assert.ok(status.lastRestore.safetyCopy && fs.existsSync(status.lastRestore.safetyCopy.path), 'Undo is offered');
    assert.ok(!fs.existsSync(path.join(dataDir, 'restore-pending.json')));
    const audit = queryFile(path.join(dataDir, 'pharmacy.db'), "SELECT description FROM audit_logs WHERE entity_type = 'backup' AND action = 'restore'");
    assert.equal(audit.length, 1, JSON.stringify(audit));
    assert.equal(queryFile(path.join(dataDir, 'pharmacy.db'), 'PRAGMA user_version')[0].user_version, 0);
    assert.equal(queryFile(path.join(dataDir, 'pharmacy.db'), 'SELECT count(*) AS n FROM sessions')[0].n, 0, 'everyone signs in again');
  });

  it('stopped while the backup is being checked: nothing changes, and the next start says the restore was cancelled', async () => {
    const { dataDir, restore } = await startRestore('while-checking');
    await backend.waitForMessage(isJob('checking'));
    await waitForMarker(dataDir, 'checking');

    const { ms } = await backend.shutdown();
    await restore;

    assert.ok(ms < 2000, `took ${ms} ms`);
    const status = await startAgain(dataDir);

    assert.equal(liveName(dataDir), 'Live Pharmacy');
    assert.equal(status.lastRestore, null);
    assert.equal(status.notices[0].code, 'RESTORE_CANCELLED');
    assert.match(status.notices[0].message, /nothing was changed/);
    assert.ok(!fs.existsSync(path.join(dataDir, 'restore-pending.json')));
    assert.deepEqual(fs.existsSync(path.join(dataDir, 'restore-staging')) ? fs.readdirSync(path.join(dataDir, 'restore-staging')) : [], []);
  });

  it('killed in the middle of replacing the data: the next start says exactly what happened', async () => {
    const { dataDir, restore } = await startRestore('mid-copy');
    await backend.waitForMessage(isJob('replacing'));
    // The marker is rewritten for the copy just before it starts
    const marker = path.join(dataDir, 'restore-pending.json');
    await waitForMarker(dataDir, 'replacing');
    await backend.kill();
    await restore;

    const status = await startAgain(dataDir);

    // Either outcome is safe; what matters is that the records match the data
    if (liveName(dataDir) === 'Other Pharmacy') {
      assert.ok(status.lastRestore, 'a restore that replaced the data is recorded');
      assert.ok(['RESTORE_FINISHED_AT_START'].includes(status.notices[0].code) || status.lastRestore.finishedAtStart === undefined);
    } else {
      assert.equal(liveName(dataDir), 'Live Pharmacy');
      assert.equal(status.lastRestore, null);
      assert.equal(status.notices[0].code, 'RESTORE_CANCELLED');
    }
    assert.ok(!fs.existsSync(marker));
  });
});
