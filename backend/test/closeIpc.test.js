import { describe, it, before, after } from 'node:test';
import { sqliteOnly } from './postgresTestDatabase.js';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { makeTempDir, removeDir, queryFile, migrationsFrom } from './backupFixtures.js';
import { spawnBackend, buildLicensedPharmacy } from './backendProcess.js';

const AUTO_BACKUP = /^adurofie-\d{8}-\d{6}-auto-[0-9a-f]{6}(-\d+)?\.db$/;

// What the desktop app does when it closes (electron/closeFlow.js), against
// the real backend process: {type: 'close-backup'} over IPC, then shutdown
describe('Backup when the app closes, over IPC', { skip: sqliteOnly("it starts the desktop app's backend, which runs on SQLite") }, () => {
  let root;
  let dataDir;
  let backend;
  let token;

  before(async () => {
    root = makeTempDir('adurofie-close-ipc-');
    dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);
    const owner = await buildLicensedPharmacy(path.join(dataDir, 'pharmacy.db'), { name: 'Evening Pharmacy' });
    backend = spawnBackend(dataDir);
    await backend.ready;
    token = await backend.signIn(owner.username, owner.password);
  });

  after(async () => {
    await backend?.kill();
    removeDir(root);
  });

  it('backs up what was saved, telling the app when the backup starts', async () => {
    const saved = await backend.request('POST', '/products', { token, body: { name: 'Sold at 19:40' } });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    const from = backend.messages.length;

    const answer = await backend.ask({ type: 'close-backup' });

    assert.equal(answer.type, 'close-backup-result');
    assert.equal(answer.ran, true, JSON.stringify(answer));
    assert.equal(answer.ok, true);
    assert.match(answer.name, AUTO_BACKUP);
    assert.equal(answer.path, path.join(dataDir, 'backups', answer.name));
    assert.deepEqual(queryFile(answer.path, 'SELECT name FROM products WHERE id = ?', saved.body.data.id), [{ name: 'Sold at 19:40' }]);
    const stages = backend.messages.slice(from).filter((m) => m.type === 'close-backup-stage' && m.id === answer.id).map((m) => m.stage);
    assert.deepEqual(stages, ['backup']);
    // The backup is a job like any other: the app hears it start and end
    const jobs = backend.messages.slice(from).filter((m) => m.type === 'job').map((m) => m.job);
    assert.deepEqual(jobs, ['auto', null]);
  });

  it('answers "nothing changed" to a second close, without starting a backup', async () => {
    const from = backend.messages.length;

    const answer = await backend.ask({ type: 'close-backup' });

    assert.equal(answer.ran, false);
    assert.equal(answer.reason, 'no-changes');
    assert.deepEqual(backend.messages.slice(from).filter((m) => m.type === 'close-backup-stage'), []);
  });

  it('then stops when asked, well within the app\'s 2 s', async () => {
    const { ms, code } = await backend.shutdown();

    assert.equal(code, 0);
    assert.ok(ms < 2000, `took ${ms} ms`);
  });
});

describe('Closing while the backend is still starting', { skip: sqliteOnly("it starts the desktop app's backend, which runs on SQLite") }, () => {
  let root;
  let backend;

  before(() => {
    root = makeTempDir('adurofie-close-early-');
  });

  after(async () => {
    await backend?.kill();
    removeDir(root);
  });

  it('reports the safety copy before an update as a job, and answers "not ready" to a close', async () => {
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);
    // One migration behind: the start takes a safety copy first
    await buildLicensedPharmacy(path.join(dataDir, 'pharmacy.db'), {
      skipLastMigrations: migrationsFrom('026_add_report_date_indexes.js'),
      products: 500,
    });
    // One page per step: the safety copy is still running when the close
    // arrives, however fast the PC (otherwise the start may finish first)
    backend = spawnBackend(dataDir, { env: { ADUROFIE_TEST_BACKUP_PAGES_PER_STEP: '1' } });

    // The app hears about the copy before the backend is ready, so closing
    // during the splash screen can wait for it
    await backend.waitForMessage((m) => m.type === 'job' && m.job === 'pre-update');
    const answer = await backend.ask({ type: 'close-backup' });
    await backend.ready;

    assert.equal(answer.reason, 'not-ready');
    assert.equal(answer.ran, false);
    assert.ok(!fs.existsSync(path.join(dataDir, 'backups')) || fs.readdirSync(path.join(dataDir, 'backups')).every((name) => !AUTO_BACKUP.test(name)));
  });
});
