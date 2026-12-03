import { describe, it, before, after } from 'node:test';
import { sqliteOnly } from './postgresTestDatabase.js';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { makeTempDir, removeDir, editFile, queryFile } from './backupFixtures.js';
import { spawnBackend, buildLicensedPharmacy } from './backendProcess.js';

// "Close now" (or the 90 s limit) while the backup at closing runs: the
// desktop app (electron/closeFlow.js) then stops the backend, which must go
// at once - it never waits for the backup - and the next start must clean up
// and say the backup didn't finish.
describe('Stopping the backend during the backup at closing', { skip: sqliteOnly("it starts the desktop app's backend, which runs on SQLite") }, () => {
  let root;
  let dataDir;
  let backend;

  before(async () => {
    root = makeTempDir('adurofie-close-stop-');
    dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);
    const file = path.join(dataDir, 'pharmacy.db');
    const owner = await buildLicensedPharmacy(file, { name: 'Busy Pharmacy' });
    // About 20 MB, so the backup takes a moment
    editFile(file, (connection) => {
      const insert = connection.prepare(
        'INSERT INTO products (id, organization_id, name, description, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)'
      );
      const now = new Date().toISOString();
      connection.transaction(() => {
        for (let i = 0; i < 20000; i += 1) {
          insert.run(crypto.randomUUID(), owner.organizationId, `Filler ${i}`, 'x'.repeat(1000), now, now);
        }
      })();
    });
  });

  after(async () => {
    await backend?.kill();
    removeDir(root);
  });

  const backupsDir = () => path.join(dataDir, 'backups');
  const files = () => (fs.existsSync(backupsDir()) ? fs.readdirSync(backupsDir()) : []);
  const readStatus = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'backup-status.json'), 'utf8'));

  it('stops at once, and the next start removes the unfinished file and backs up at its own closing', async () => {
    // One page per step: the backup is still running when the backend is
    // stopped, however fast the PC (a CI runner finished it first otherwise)
    backend = spawnBackend(dataDir, { env: { ADUROFIE_TEST_BACKUP_PAGES_PER_STEP: '1' } });
    await backend.ready;
    const from = backend.messages.length;

    const answer = backend.ask({ type: 'close-backup' }).catch((error) => ({ failed: error.message }));
    await backend.waitForMessage((m) => m.type === 'close-backup-stage' && m.stage === 'backup', { fromIndex: from });
    const { ms } = await backend.shutdown();

    assert.ok(ms < 2000, `took ${ms} ms`);
    assert.ok((await answer).failed, 'no answer: the backend was stopped');
    assert.match(backend.output(), /Stopping while a backup or restore is running/);

    // The next start
    backend = spawnBackend(dataDir);
    await backend.ready;

    assert.deepEqual(files().filter((name) => name.includes('.partial')), [], 'unfinished files are removed');
    const { lastClose } = readStatus();
    assert.equal(lastClose.ok, null, 'Settings says the backup at closing didn\'t finish');
    assert.ok(lastClose.startedAt);

    // Nothing was backed up since the data was last saved: this closing backs up
    const second = await backend.ask({ type: 'close-backup' });
    assert.equal(second.ran, true, JSON.stringify(second));
    assert.equal(second.ok, true);
    assert.equal(queryFile(second.path, 'SELECT count(*) AS n FROM products')[0].n, 20002);
    await backend.shutdown();
  });
});
