// Restores and recording for the cloud (roadmap section 8, phase 3). A PC
// that joined (or is joining) the cloud never goes back to a backup: the
// cloud has newer data (step 3, owner's decision 2026-12-08), and it keeps
// recording. On a PC that hasn't joined, a restore keeps the backup's own
// state. (The restore when the app can't start remains on a joined PC; sync
// then stops: test/cloudSync.test.js.)
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { startTestServer, TEST_PASSWORD, sqliteOnly } from './harness.js';
import { makeTempDir, removeDir, setBackupLicence } from './backupFixtures.js';
import { captureState, captureTriggers, setCapture } from '../src/sync/changeCapture.js';
import { writeCloudLinkIn, clearCloudLinkIn } from '../src/sync/cloudLinkFile.js';

describe('Recording for the cloud after a restore', { skip: sqliteOnly('backups are copies of the SQLite file') }, () => {
  let t;
  let root;
  let dataDir;

  before(async () => {
    root = makeTempDir('adurofie-cloud-restore-');
    dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);
    t = await startTestServer({ dbFile: path.join(dataDir, 'pharmacy.db'), dataDir, capture: false });
    await setBackupLicence(t.db, t.organization.id, true, { deviceId: t.deviceId });
  });

  after(async () => {
    await t?.close();
    removeDir(root);
  });

  async function backupNow() {
    const { status, body } = await t.request('POST', '/backups');
    assert.equal(status, 201, JSON.stringify(body));
    return body.data.backup.path;
  }

  async function restore(file) {
    const { status, body } = await t.request('POST', '/backups/restore', { body: { path: file, password: TEST_PASSWORD } });
    assert.equal(status, 200, JSON.stringify(body));
    // A restore signs everyone out
    for (const role of Object.keys(t.users)) {
      t.tokens[role] = await t.tokenFor(t.users[role]);
    }
  }

  it('refuses to restore on a PC that joined (or is joining) the cloud, which keeps recording; backups are still made', async () => {
    assert.equal((await captureState(t.db)).capture, false);
    const fromBefore = await backupNow();

    for (const state of ['joined', 'joining']) {
      // It joins: recording on, and the link beside the database
      writeCloudLinkIn(dataDir, {
        state,
        cloudUrl: 'https://cloud.example.test',
        pharmacy: { code: 'TESTPH' },
        device: { id: 'device-1' },
        token: 'not-a-real-token',
        joinedAt: new Date().toISOString(),
      });
      await setCapture(t.db, true);
      try {
        const customer = await t.request('POST', '/customers', { body: { full_name: `Made while ${state}` } });
        assert.equal(customer.status, 201, JSON.stringify(customer.body));
        const status = await t.request('GET', '/backups/status');
        assert.equal(status.body.data.cloudJoined, true);

        const refused = await t.request('POST', '/backups/restore', { body: { path: fromBefore, password: TEST_PASSWORD } });
        assert.equal(refused.status, 409, JSON.stringify(refused.body));
        assert.equal(refused.body.error.code, 'CLOUD_JOINED');
        assert.match(refused.body.error.message, /Backups are still made/);

        // Nothing changed: the customer is there, still recorded, and recording goes on
        assert.equal(await t.count('customers', { full_name: `Made while ${state}` }), 1);
        assert.equal((await captureState(t.db)).capture, true);
        assert.ok((await captureTriggers(t.db)).length > 0);
        assert.equal(await t.count('sync_outbox', { table_name: 'customers' }) >= 1, true);
        await backupNow();
      } finally {
        clearCloudLinkIn(dataDir);
      }
    }
    assert.equal((await t.request('GET', '/backups/status')).body.data.cloudJoined, false);
  });

  it("keeps the backup's own state on a PC that isn't joined", async () => {
    await setCapture(t.db, false);
    const off = await backupNow();
    await setCapture(t.db, true);

    await restore(off);

    assert.equal((await captureState(t.db)).capture, false);
    assert.ok((await captureTriggers(t.db)).length > 0, 'the triggers are made again all the same');
  });
});
