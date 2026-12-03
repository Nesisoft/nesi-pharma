import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { startTestServer, sqliteOnly } from './harness.js';
import { makeTempDir, removeDir, setBackupLicence, queryFile } from './backupFixtures.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The backup made when Adurofie closes (services/backups.js runCloseBackup;
// the desktop app asks for it over IPC, see closeIpc.test.js)
describe('Backup when the app closes', { skip: sqliteOnly('backups are copies of the SQLite file (better-sqlite3 backup())') }, () => {
  let t;
  let root;
  let dataDir;
  let dbFile;
  let backups;
  let initializeDatabase;

  const backupsDir = () => path.join(dataDir, 'backups');
  const autoBackups = () =>
    fs.existsSync(backupsDir()) ? fs.readdirSync(backupsDir()).filter((name) => /-auto-[0-9a-f]{6}(-\d+)?\.db$/.test(name)).sort() : [];
  const status = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'backup-status.json'), 'utf8'));

  async function saveSettings(changes) {
    const { status: code, body } = await t.request('PUT', '/backups/settings', { body: changes });
    assert.equal(code, 200, JSON.stringify(body));
    return body.data;
  }

  before(async () => {
    root = makeTempDir('adurofie-close-');
    dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);
    dbFile = path.join(dataDir, 'pharmacy.db');
    t = await startTestServer({ dbFile, dataDir });
    backups = await import('../src/services/backups.js');
    ({ initializeDatabase } = await import('../src/config/database.js'));
  });

  after(async () => {
    backups?.setFolderProbeForTests(null);
    await t?.close();
    removeDir(root);
  });

  beforeEach(async () => {
    await setBackupLicence(t.db, t.organization.id, true, { deviceId: t.deviceId });
    await saveSettings({ automatic: true, onClose: true, mirrorFolder: null });
  });

  it('backs up what was saved since the last backup, as an automatic backup', async () => {
    await backups.createBackup('auto');
    const before = autoBackups();
    const product = await t.createProduct({ name: 'Sold this evening' });
    const stages = [];

    const result = await backups.runCloseBackup({ onStage: (stage) => stages.push(stage) });

    assert.equal(result.ran, true, JSON.stringify(result));
    assert.equal(result.ok, true);
    assert.deepEqual(stages, ['backup']);
    const added = autoBackups().filter((name) => !before.includes(name));
    assert.deepEqual(added, [result.name]);
    assert.deepEqual(queryFile(path.join(backupsDir(), result.name), 'SELECT name FROM products WHERE id = ?', product.id), [
      { name: 'Sold this evening' },
    ]);
    const { lastClose } = status();
    assert.equal(lastClose.ok, true);
    assert.equal(lastClose.ran, true);
    assert.equal(lastClose.name, result.name);
    assert.ok(lastClose.startedAt && lastClose.at && lastClose.durationMs >= 0);
  });

  it('skips the backup when nothing was saved since the last one', async () => {
    await t.createProduct();
    await backups.createBackup('manual');
    const before = autoBackups();
    const stages = [];

    const result = await backups.runCloseBackup({ onStage: (stage) => stages.push(stage) });

    assert.deepEqual(result, { ran: false, reason: 'no-changes' });
    assert.deepEqual(stages, [], 'no window is shown');
    assert.deepEqual(autoBackups(), before);
    assert.equal(status().lastClose.reason, 'no-changes');
  });

  it('a second close in a row makes no second backup', async () => {
    await t.createProduct();
    const first = await backups.runCloseBackup();
    const second = await backups.runCloseBackup();

    assert.equal(first.ran, true);
    assert.equal(second.reason, 'no-changes');
  });

  it('does nothing, and records nothing, on the free plan', async () => {
    await t.createProduct();
    await backups.runCloseBackup(); // a known lastClose
    const recorded = status().lastClose;
    await setBackupLicence(t.db, t.organization.id, false, { deviceId: t.deviceId });
    await t.createProduct();
    const before = fs.readdirSync(backupsDir());

    const result = await backups.runCloseBackup();

    assert.deepEqual(result, { ran: false, reason: 'not-licensed' });
    assert.deepEqual(fs.readdirSync(backupsDir()), before);
    assert.deepEqual(status().lastClose, recorded);
  });

  it('is off when automatic backups or "back up when Adurofie closes" are off', async () => {
    await t.createProduct();
    await saveSettings({ onClose: false });
    assert.deepEqual(await backups.runCloseBackup(), { ran: false, reason: 'disabled' });

    await saveSettings({ onClose: true, automatic: false });
    assert.deepEqual(await backups.runCloseBackup(), { ran: false, reason: 'disabled' });

    await saveSettings({ automatic: true });
    assert.equal((await backups.runCloseBackup()).ran, true);
  });

  it('waits for a scheduled backup that is running instead of failing, and adds none if it holds everything', async () => {
    await t.createProduct();
    const before = autoBackups();
    const stages = [];

    const scheduled = backups.createBackup('auto');
    assert.equal(backups.getCurrentJob(), 'auto');
    const result = await backups.runCloseBackup({ onStage: (stage, details) => stages.push({ stage, ...details }) });
    await scheduled;

    assert.deepEqual(result, { ran: false, reason: 'no-changes' });
    assert.equal(autoBackups().length, before.length + 1);
    // The app shows its window while it waits
    assert.deepEqual(stages, [{ stage: 'waiting', job: 'auto' }]);
  });

  it('after waiting for a scheduled backup, backs up what was saved after its snapshot', async () => {
    const before = autoBackups();
    // Hold the only connection, so the scheduled backup's snapshot queues
    // first and the new product second
    const connection = await t.db.client.acquireConnection();
    const scheduled = backups.createBackup('auto');
    while (t.db.client.pool.numPendingAcquires() < 1) await sleep(5);
    const saved = t.createProduct({ name: 'Saved during the backup' });
    while (t.db.client.pool.numPendingAcquires() < 2) await sleep(5);
    await t.db.client.releaseConnection(connection);

    const result = await backups.runCloseBackup();
    const product = await saved;
    const first = await scheduled;

    assert.equal(queryFile(first.backup.path, 'SELECT count(*) AS n FROM products WHERE id = ?', product.id)[0].n, 0);
    assert.equal(result.ran, true, JSON.stringify(result));
    assert.equal(queryFile(path.join(backupsDir(), result.name), 'SELECT count(*) AS n FROM products WHERE id = ?', product.id)[0].n, 1);
    assert.equal(autoBackups().length, before.length + 2);
  });

  it('leaves a restore alone and says so', async () => {
    await t.createProduct();
    let release;
    const restore = backups.withJobLock('restore', () => new Promise((resolve) => { release = resolve; }), { phase: 'checking' });
    try {
      const result = await backups.runCloseBackup();
      assert.deepEqual(result, { ran: false, reason: 'restore-running', job: 'restore', phase: 'checking' });
    } finally {
      release();
      await restore;
    }
  });

  describe('the extra copy folder', () => {
    let mirror;
    let installId;

    // A copy made by this PC, as old as hoursAgo
    function copyInMirror(hoursAgo) {
      const date = new Date(Date.now() - hoursAgo * 3600 * 1000);
      const name = `adurofie-${backups.formatStamp(date)}-auto-${installId}.db`;
      fs.writeFileSync(path.join(mirror, name), 'x');
      return name;
    }

    beforeEach(async () => {
      mirror = makeTempDir('adurofie-close-usb-');
      // Copies in the extra folder are encrypted: a backup password first
      if (!fs.existsSync(path.join(dataDir, 'backup-key.json'))) await backups.setBackupPassword('Close-backup-pass-1');
      await saveSettings({ mirrorFolder: mirror });
      installId = JSON.parse(fs.readFileSync(path.join(dataDir, 'backup-settings.json'), 'utf8')).installId;
    });

    it('gets the close backup when its newest copy is over an hour old (not six, as for scheduled ones)', async () => {
      copyInMirror(2);
      await t.createProduct();
      const stages = [];

      const result = await backups.runCloseBackup({ onStage: (stage, details) => stages.push({ stage, ...details }) });

      assert.equal(result.ran, true);
      assert.equal(result.mirror.ok, true, JSON.stringify(result.mirror));
      assert.ok(fs.existsSync(path.join(mirror, result.name + '.enc')));
      assert.deepEqual(stages, [{ stage: 'backup' }, { stage: 'mirror', folder: mirror }]);
      assert.equal(status().lastClose.mirror.ok, true);
    });

    it('records the backup on this PC before copying it, so "Close now" during the copy loses only the copy', async () => {
      copyInMirror(2);
      await t.createProduct();
      backups.setFolderProbeForTests(() => new Promise(() => {}));
      try {
        let atCopy = null;
        const result = await backups.runCloseBackup({
          onStage: (stage) => {
            if (stage === 'mirror') atCopy = status().lastClose;
          },
        });

        assert.equal(atCopy.ok, true);
        assert.equal(atCopy.name, result.name);
        assert.deepEqual(atCopy.mirror, { ok: null, folder: mirror });
        assert.equal(status().lastClose.mirror.ok, false);
      } finally {
        backups.setFolderProbeForTests(null);
      }
    });

    it('doesn\'t get it when its newest copy is under an hour old', async () => {
      copyInMirror(0.5);
      await t.createProduct();

      const result = await backups.runCloseBackup();

      assert.equal(result.ran, true);
      assert.equal(result.mirror, null);
      assert.ok(!fs.existsSync(path.join(mirror, result.name + '.enc')));
    });

    it('a USB drive that was unplugged fails fast, and the backup on this PC is kept', async () => {
      removeDir(mirror);
      await t.createProduct();

      const result = await backups.runCloseBackup();

      assert.equal(result.ran, true);
      assert.equal(result.ok, true);
      assert.ok(fs.existsSync(path.join(backupsDir(), result.name)));
      assert.equal(result.mirror.ok, false);
      assert.match(result.mirror.error, /can't be found/);
      assert.equal(status().lastMirror.ok, false);
    });

    it('a folder that doesn\'t answer (offline network folder) is given up after 3 seconds', async () => {
      backups.setFolderProbeForTests(() => new Promise(() => {}));
      try {
        await t.createProduct();
        const started = Date.now();

        const result = await backups.runCloseBackup();
        const took = Date.now() - started;

        assert.equal(result.ran, true);
        assert.equal(result.ok, true);
        assert.equal(result.mirror.ok, false);
        assert.match(result.mirror.error, /didn't respond/);
        assert.ok(took >= 2900 && took < 10000, `took ${took} ms`);
      } finally {
        backups.setFolderProbeForTests(null);
      }
    });
  });

  describe('settings', () => {
    it('saves "back up when Adurofie closes" and shows it in the status', async () => {
      assert.equal((await saveSettings({ onClose: false })).onClose, false);
      const { body } = await t.request('GET', '/backups/status');
      assert.equal(body.data.settings.onClose, false);

      const bad = await t.request('PUT', '/backups/settings', { body: { onClose: 'no' } });
      assert.equal(bad.status, 400);
      assert.equal(bad.body.error.code, 'VALIDATION_ERROR');
    });

    it('is on for a settings file from 1.2.0, which has no such setting', async () => {
      const file = path.join(dataDir, 'backup-settings.json');
      const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
      delete stored.onClose;
      fs.writeFileSync(file, JSON.stringify(stored));

      assert.equal((await backups.loadSettings()).onClose, true);
    });

    it('the status keeps the last close when other results are recorded', async () => {
      await t.createProduct();
      const result = await backups.runCloseBackup();
      await backups.createBackup('manual');

      const { body } = await t.request('GET', '/backups/status');
      assert.equal(body.data.lastClose.name, result.name);
      assert.equal(status().lastClose.name, result.name);
    });
  });

  describe('work saved before the app last started', () => {
    it('is backed up at closing if no backup was made after it was saved', async () => {
      await backups.createBackup('auto');
      await sleep(1100);
      await t.createProduct({ name: 'Saved before the PC was switched off' });

      await initializeDatabase();

      const result = await backups.runCloseBackup();
      assert.equal(result.ran, true, JSON.stringify(result));
    });

    it('needs no backup at closing if the newest backup was made after it was saved', async () => {
      await t.createProduct();
      // The backup's name is to the second: start it in a later second
      await sleep(1100);
      await backups.createBackup('auto');

      await initializeDatabase();

      assert.deepEqual(await backups.runCloseBackup(), { ran: false, reason: 'no-changes' });
    });
  });

  describe('scheduled backups', () => {
    it('one that finds another backup started during its checks is "busy", not a failure', async () => {
      // Hold the only connection so the scheduler stops at its first query,
      // after it found no job running. Due: three hours from now.
      const connection = await t.db.client.acquireConnection();
      const scheduled = backups.runScheduledBackupIfDue(new Date(Date.now() + 3 * 3600 * 1000));
      while (t.db.client.pool.numPendingAcquires() < 1) await sleep(5);
      let release;
      const other = backups.withJobLock('manual', () => new Promise((resolve) => { release = resolve; }));
      await t.db.client.releaseConnection(connection);

      try {
        assert.deepEqual(await scheduled, { ran: false, reason: 'busy' });
      } finally {
        release();
        await other;
      }
    });

    it('job changes are reported to listeners', async () => {
      const seen = [];
      const stop = backups.onJobChange((state) => seen.push(state));
      try {
        await backups.createBackup('manual');
      } finally {
        stop();
      }
      assert.deepEqual(seen, [{ job: 'manual', phase: null }, { job: null, phase: null }]);
    });
  });
});

describe('Messages about extra copy folders', () => {
  let describeFsError;

  before(async () => {
    ({ describeFsError } = await import('../src/services/backups.js'));
  });

  it('says a network folder can\'t be reached instead of "UNKNOWN: unknown error"', () => {
    const folder = '\\\\server\\share';
    const expected = `The folder ${folder} can't be reached. Check that the network folder or drive is connected.`;
    assert.equal(describeFsError({ code: 'UNKNOWN', message: "UNKNOWN: unknown error, stat '\\\\server\\share'" }, folder), expected);
    for (const code of ['ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNREFUSED', 'EIO']) {
      assert.equal(describeFsError({ code }, 'E:\\Backups'), expected.replace(folder, 'E:\\Backups'), code);
    }
    // Any other system error on \\server\share
    assert.equal(describeFsError({ code: 'EINVAL', message: 'EINVAL: invalid argument' }, folder), expected);
  });

  it('keeps the specific messages', () => {
    assert.match(describeFsError({ code: 'ENOENT' }, '\\\\server\\share'), /can't be found/);
    assert.match(describeFsError({ code: 'ETIMEDOUT' }, '\\\\server\\share'), /didn't respond/);
    assert.equal(describeFsError(new Error("The copy doesn't match the original"), '\\\\server\\share'), "The copy doesn't match the original");
  });
});
