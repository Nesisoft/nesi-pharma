// A PC that joined the cloud keeps recording its changes for the cloud
// after a restore, even from a backup made before it joined (roadmap
// section 8, phase 3 step 2): the link lives in cloud-link.json, outside
// pharmacy.db, and the restore turns recording back on from it.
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

  it('turns recording back on for a joined PC restoring a backup from before it joined', async () => {
    assert.equal((await captureState(t.db)).capture, false);
    const fromBefore = await backupNow();

    // It joins: recording on, and the link beside the database
    writeCloudLinkIn(dataDir, {
      state: 'joined',
      cloudUrl: 'https://cloud.example.test',
      pharmacy: { code: 'TESTPH' },
      device: { id: 'device-1' },
      token: 'not-a-real-token',
      joinedAt: new Date().toISOString(),
    });
    await setCapture(t.db, true);

    try {
      await restore(fromBefore);

      assert.equal((await captureState(t.db)).capture, true, 'still recording for the cloud');
      assert.ok((await captureTriggers(t.db)).length > 0, 'the triggers are there');
      const customer = await t.request('POST', '/customers', { body: { full_name: 'After the restore' } });
      assert.equal(customer.status, 201, JSON.stringify(customer.body));
      assert.equal(await t.count('sync_outbox', { table_name: 'customers' }), 1, 'the new customer is recorded');
    } finally {
      clearCloudLinkIn(dataDir);
    }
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
