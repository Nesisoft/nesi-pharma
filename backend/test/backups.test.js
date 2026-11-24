import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { startTestServer, TEST_PASSWORD } from './harness.js';
import {
  makeTempDir,
  removeDir,
  buildPharmacyDatabase,
  buildUnupgradableBackup,
  setBackupLicence,
  queryFile,
  editFile,
  sha256,
  migrationFiles,
} from './backupFixtures.js';

const NAME_PATTERN = /^adurofie-\d{8}-\d{6}-(auto|manual|pre-update|pre-restore)-[0-9a-f]{6}(-\d+)?\.db$/;

describe('Backups', () => {
  let t;
  let root;
  let dataDir;
  let dbFile;

  before(async () => {
    root = makeTempDir('adurofie-backups-');
    dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);
    dbFile = path.join(dataDir, 'pharmacy.db');
    t = await startTestServer({ dbFile, dataDir });
    await setBackupLicence(t.db, t.organization.id, true, { deviceId: t.deviceId });
  });

  after(async () => {
    await t?.close();
    removeDir(root);
  });

  function backupNow(as = 'admin') {
    return t.request('POST', '/backups', { as });
  }

  async function signInAgain() {
    // A restore signs everyone out
    for (const role of Object.keys(t.users)) {
      t.tokens[role] = await t.tokenFor(t.users[role]);
    }
  }

  describe('making a backup', () => {
    it('writes a verified copy of the whole database', async () => {
      const product = await t.createProduct({ name: 'Paracetamol' });

      const { status, body } = await backupNow();

      assert.equal(status, 201, JSON.stringify(body));
      const { backup } = body.data;
      assert.match(backup.name, NAME_PATTERN);
      assert.equal(backup.kind, 'manual');
      assert.equal(path.dirname(backup.path), path.join(dataDir, 'backups'));
      assert.ok(fs.existsSync(backup.path));
      assert.deepEqual(queryFile(backup.path, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);

      // Every table, not a hand-picked list
      const liveTables = (await t.db.raw("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")).map((r) => r.name);
      const copyTables = queryFile(backup.path, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((r) => r.name);
      assert.deepEqual(copyTables, liveTables);
      assert.deepEqual(queryFile(backup.path, 'SELECT name FROM products WHERE id = ?', product.id), [{ name: 'Paracetamol' }]);

      // No temporary files left behind
      assert.deepEqual(fs.readdirSync(path.join(dataDir, 'backups')).filter((n) => n.endsWith('.partial')), []);
    });

    it('lists the backups and the settings in the status', async () => {
      const { status, body } = await t.request('GET', '/backups/status');

      assert.equal(status, 200, JSON.stringify(body));
      assert.equal(body.data.licensed, true);
      assert.deepEqual(body.data.settings, { automatic: true, onClose: true, intervalHours: 2, keepDays: 14, mirrorFolder: null });
      assert.equal(body.data.folders.backups, path.join(dataDir, 'backups'));
      assert.ok(body.data.backups.length >= 1);
      assert.equal(body.data.lastSuccess.manual.name, body.data.backups[0].name);
      assert.equal(body.data.running, null);
    });

    it('gives each backup its own name, even twice in one second', async () => {
      const first = await backupNow();
      const second = await backupNow();

      assert.equal(first.status, 201);
      assert.equal(second.status, 201);
      assert.notEqual(first.body.data.backup.name, second.body.data.backup.name);
    });

    it('takes a consistent snapshot while sales are being made', async () => {
      const product = await t.createProduct();
      const batch = await t.createBatch(product, { quantity: 50, selling_price: 2 });
      const sell = () =>
        t.request('POST', '/sales', {
          body: {
            payment_method: 'Cash',
            items: [{ product_id: product.id, batch_number: batch.batch_number, quantity: 1 }],
            total_amount: 2,
            amount_tendered: 2,
          },
        });

      const results = await Promise.all([sell(), sell(), backupNow(), sell(), sell(), sell()]);

      for (const result of results) {
        assert.ok([200, 201].includes(result.status), JSON.stringify(result.body));
      }
      const file = results[2].body.data.backup.path;
      // Every sale line has its sale, and the stock matches the sales in the copy
      assert.deepEqual(
        queryFile(file, 'SELECT count(*) AS orphans FROM sale_items WHERE sale_id NOT IN (SELECT id FROM sales)'),
        [{ orphans: 0 }]
      );
      const [{ sold }] = queryFile(file, 'SELECT coalesce(sum(quantity), 0) AS sold FROM sale_items WHERE product_id = ?', product.id);
      const [{ stock }] = queryFile(file, 'SELECT quantity_in_stock AS stock FROM inventory WHERE id = ?', batch.id);
      assert.equal(stock + sold, 50);
    });

    it('is a paid-tier feature, but the status still answers', async () => {
      await setBackupLicence(t.db, t.organization.id, false, { deviceId: t.deviceId });
      try {
        const backup = await backupNow();
        const status = await t.request('GET', '/backups/status');

        assert.equal(backup.status, 403);
        assert.equal(backup.body.error.code, 'FEATURE_NOT_LICENSED');
        assert.equal(status.status, 200);
        assert.equal(status.body.data.licensed, false);
        assert.equal(status.body.data.nextDueAt, null);
      } finally {
        await setBackupLicence(t.db, t.organization.id, true, { deviceId: t.deviceId });
      }
    });

    it('needs the settings.manage_backups permission', async () => {
      const status = await t.request('GET', '/backups/status', { as: 'cashier' });
      const backup = await backupNow('cashier');

      assert.equal(status.status, 403);
      assert.equal(backup.status, 403);
    });
  });

  describe('the extra copy folder', () => {
    it('copies each backup there and checks the copy', async () => {
      const mirror = path.join(root, 'usb-drive');
      fs.mkdirSync(mirror);
      const saved = await t.request('PUT', '/backups/settings', { body: { mirrorFolder: mirror } });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));

      const { status, body } = await backupNow();

      assert.equal(status, 201, JSON.stringify(body));
      assert.equal(body.data.mirror.ok, true);
      const copy = path.join(mirror, body.data.backup.name);
      assert.equal(sha256(copy), sha256(body.data.backup.path));
    });

    it('still backs up when the folder is gone (USB drive unplugged)', async () => {
      const mirror = path.join(root, 'unplugged');
      fs.mkdirSync(mirror);
      await t.request('PUT', '/backups/settings', { body: { mirrorFolder: mirror } });
      removeDir(mirror);

      const { status, body } = await backupNow();
      const overview = await t.request('GET', '/backups/status');

      assert.equal(status, 201, JSON.stringify(body));
      assert.ok(fs.existsSync(body.data.backup.path));
      assert.equal(body.data.mirror.ok, false);
      assert.match(body.data.mirror.error, /can't be found/);
      assert.equal(overview.body.data.lastMirror.ok, false);

      await t.request('PUT', '/backups/settings', { body: { mirrorFolder: null } });
    });

    it('rotates only its own files in a shared folder', async () => {
      const mirror = path.join(root, 'shared');
      fs.mkdirSync(mirror);
      // Another PC's backups and a user's own file in the same folder
      const foreign = Array.from({ length: 12 }, (_, i) => `adurofie-2020010${(i % 9) + 1}-10000${i % 10}-manual-ffffff.db`);
      for (const name of [...new Set(foreign), 'my-notes.db']) {
        fs.writeFileSync(path.join(mirror, name), 'x');
      }
      await t.request('PUT', '/backups/settings', { body: { mirrorFolder: mirror } });

      const { status } = await backupNow();

      assert.equal(status, 201);
      for (const name of [...new Set(foreign), 'my-notes.db']) {
        assert.ok(fs.existsSync(path.join(mirror, name)), `${name} was deleted`);
      }
      await t.request('PUT', '/backups/settings', { body: { mirrorFolder: null } });
    });
  });

  describe('settings', () => {
    it('saves valid changes', async () => {
      const { status, body } = await t.request('PUT', '/backups/settings', {
        body: { automatic: false, intervalHours: 8, keepDays: 30 },
      });

      assert.equal(status, 200, JSON.stringify(body));
      assert.deepEqual(body.data, { automatic: false, onClose: true, intervalHours: 8, keepDays: 30, mirrorFolder: null });
      const stored = JSON.parse(fs.readFileSync(path.join(dataDir, 'backup-settings.json'), 'utf8'));
      assert.equal(stored.intervalHours, 8);
      assert.match(stored.installId, /^[0-9a-f]{6}$/);

      await t.request('PUT', '/backups/settings', { body: { automatic: true, intervalHours: 2, keepDays: 14 } });
    });

    it('rejects bad values', async () => {
      const cases = [
        [{ intervalHours: 3 }, 'VALIDATION_ERROR'],
        [{ keepDays: 1 }, 'VALIDATION_ERROR'],
        [{ automatic: 'yes' }, 'VALIDATION_ERROR'],
        [{ mirrorFolder: 'relative\\folder' }, 'VALIDATION_ERROR'],
        [{ mirrorFolder: path.join(dataDir, 'backups') }, 'VALIDATION_ERROR'],
        [{ mirrorFolder: path.join(root, 'does-not-exist') }, 'FOLDER_NOT_WRITABLE'],
      ];
      for (const [settings, code] of cases) {
        const { status, body } = await t.request('PUT', '/backups/settings', { body: settings });
        assert.equal(status, 400, JSON.stringify(settings));
        assert.equal(body.error.code, code, JSON.stringify(settings));
      }
    });
  });

  describe('checking a backup before restoring it', () => {
    let goodBackup;

    before(async () => {
      goodBackup = (await backupNow()).body.data.backup.path;
    });

    function inspect(filePath) {
      return t.request('POST', '/backups/inspect', { body: { path: filePath } });
    }

    function brokenCopy(name, edit) {
      const file = path.join(root, name);
      fs.copyFileSync(goodBackup, file);
      edit?.(file);
      return file;
    }

    it('describes what a backup contains', async () => {
      const { status, body } = await inspect(goodBackup);

      assert.equal(status, 200, JSON.stringify(body));
      assert.equal(body.data.organization.name, 'Test Pharmacy');
      assert.equal(body.data.sameOrganization, true);
      assert.equal(body.data.schema, 'same');
      assert.equal(body.data.file.kind, 'manual');
      assert.ok(body.data.counts.products >= 1);
      assert.ok(body.data.counts.users >= 3);
      // Who can sign in afterwards, and whether that includes the person restoring
      assert.deepEqual(body.data.admins.map((a) => a.username), ['admin']);
      assert.deepEqual(body.data.you, { inBackup: true, isActiveAdmin: true, samePassword: true });
      assert.equal(body.data.plan.backupsIncluded, true);
    });

    it('says what restoring would remove', async () => {
      const product = await t.createProduct();
      const batch = await t.createBatch(product, { quantity: 5, selling_price: 3 });
      const sale = await t.request('POST', '/sales', {
        body: { payment_method: 'Cash', items: [{ product_id: product.id, batch_number: batch.batch_number, quantity: 1 }], total_amount: 3, amount_tendered: 3 },
      });
      assert.equal(sale.status, 201, JSON.stringify(sale.body));

      const { body } = await inspect(goodBackup);

      assert.ok(body.data.current.salesAfterBackup >= 1);
      assert.ok(body.data.current.newestSaleAfterBackup);
    });

    it('explains that old .json backups cannot be restored', async () => {
      const file = path.join(root, 'pharmacy-backup-2026-01-01.json');
      fs.writeFileSync(file, '{"version":"1.0","tables":{}}');

      const { status, body } = await inspect(file);

      assert.equal(status, 400);
      assert.equal(body.error.code, 'LEGACY_JSON_BACKUP');
    });

    it('rejects files that are not backups', async () => {
      const text = path.join(root, 'notes.db');
      fs.writeFileSync(text, 'just some text');
      const otherSqlite = path.join(root, 'other.db');
      editFile(otherSqlite, (connection) => connection.exec('CREATE TABLE things (id TEXT)'));

      const empty = path.join(root, 'empty.db');
      fs.writeFileSync(empty, '');

      for (const file of [text, otherSqlite, empty]) {
        const { status, body } = await inspect(file);
        assert.equal(status, 400, file);
        assert.equal(body.error.code, 'NOT_A_BACKUP', file);
      }
      const missing = await inspect(path.join(root, 'missing.db'));
      assert.equal(missing.status, 404);
      assert.equal(missing.body.error.code, 'BACKUP_NOT_FOUND');
    });

    it('refuses the live database, however its path is written', async () => {
      const hardLink = path.join(root, 'same-file.db');
      fs.linkSync(dbFile, hardLink);
      const variants = [dbFile, `${dataDir}${path.sep}.${path.sep}pharmacy.db`, hardLink];
      if (process.platform === 'win32') variants.push(dbFile.toUpperCase());
      for (const file of variants) {
        const { status, body } = await inspect(file);
        assert.equal(status, 400, file);
        assert.equal(body.error.code, 'IS_LIVE_DATABASE', file);
      }
    });

    it('says when a backup did not finish copying', async () => {
      const file = brokenCopy('half-copied.db', (copy) => fs.truncateSync(copy, Math.floor(fs.statSync(copy).size / 2)));

      const { status, body } = await inspect(file);

      assert.equal(status, 400, JSON.stringify(body));
      assert.equal(body.error.code, 'BACKUP_INCOMPLETE');
    });

    it('rejects a damaged backup without showing SQLite errors', async () => {
      const file = brokenCopy('damaged.db', (copy) => {
        const handle = fs.openSync(copy, 'r+');
        fs.writeSync(handle, Buffer.alloc(4096 * 12, 0xa5), 0, 4096 * 12, 4096 * 4);
        fs.closeSync(handle);
      });

      const { status, body } = await inspect(file);

      assert.equal(status, 400, JSON.stringify(body));
      assert.equal(body.error.code, 'BACKUP_CORRUPT');
      assert.doesNotMatch(body.error.message, /btree|SQLITE|malformed/i);
    });

    it('rejects a backup made by a newer version', async () => {
      const file = brokenCopy('newer.db', (copy) =>
        editFile(copy, (connection) =>
          connection
            .prepare('INSERT INTO knex_migrations (name, batch, migration_time) VALUES (?, 99, ?)')
            .run('999_from_the_future.js', Date.now())
        )
      );

      const { status, body } = await inspect(file);

      assert.equal(status, 409);
      assert.equal(body.error.code, 'BACKUP_TOO_NEW');
    });

    it('rejects a backup nobody could sign in to', async () => {
      const file = brokenCopy('no-admin.db', (copy) =>
        editFile(copy, (connection) => connection.exec("UPDATE users SET is_active = 0 WHERE role = 'admin'"))
      );

      const { status, body } = await inspect(file);

      assert.equal(status, 400);
      assert.equal(body.error.code, 'BACKUP_HAS_NO_ADMIN');
    });
  });

  describe('automatic backups', () => {
    it('after a wrong clock, makes one catch-up backup and then waits for the interval', async () => {
      const backups = await import('../src/services/backups.js');
      const { installId } = JSON.parse(fs.readFileSync(path.join(dataDir, 'backup-settings.json'), 'utf8'));
      const source = (await backupNow()).body.data.backup.path;
      // Made while the clock was years ahead
      const future = path.join(dataDir, 'backups', `adurofie-20991231-100000-auto-${installId}.db`);
      fs.copyFileSync(source, future);
      try {
        const first = await backups.runScheduledBackupIfDue();
        const second = await backups.runScheduledBackupIfDue();

        assert.equal(first.ran, true, JSON.stringify(first));
        assert.deepEqual({ ran: second.ran, reason: second.reason }, { ran: false, reason: 'not-due' });
        const overview = await t.request('GET', '/backups/status');
        assert.ok(overview.body.data.health.reasons.some((r) => r.code === 'CLOCK_WRONG'));
      } finally {
        fs.rmSync(future, { force: true });
      }
    });
  });

  describe('maintenance mode', () => {
    it('turns other requests away while a restore runs, and lets them in afterwards', async () => {
      const { runInMaintenance } = await import('../src/middleware/maintenance.js');
      let release;
      const held = new Promise((resolve) => {
        release = resolve;
      });
      const job = runInMaintenance(() => held);
      try {
        const blocked = await t.request('GET', '/backups/status');
        assert.equal(blocked.status, 503);
        assert.equal(blocked.body.error.code, 'MAINTENANCE');
      } finally {
        release();
        await job;
      }
      assert.equal((await t.request('GET', '/backups/status')).status, 200);
    });
  });

  describe('restoring a backup', () => {
    function restore(filePath, password = TEST_PASSWORD) {
      return t.request('POST', '/backups/restore', { body: { path: filePath, password } });
    }

    it('needs the signed-in user\'s password', async () => {
      const backup = (await backupNow()).body.data.backup.path;
      const product = await t.createProduct({ name: 'Kept' });

      const { status, body } = await restore(backup, 'wrong');

      assert.equal(status, 401);
      assert.equal(body.error.code, 'INVALID_PASSWORD');
      assert.equal(await t.count('products', { id: product.id }), 1);
    });

    it('replaces the data with the backup and keeps a safety copy of what was there', async () => {
      const before = await t.createProduct({ name: 'In the backup' });
      const backup = (await backupNow()).body.data.backup.path;
      const after = await t.createProduct({ name: 'Added later' });
      await t.db('products').where('id', before.id).update({ name: 'Renamed later' });

      const { status, body } = await restore(backup);

      assert.equal(status, 200, JSON.stringify(body));
      assert.deepEqual(await t.db('products').where('id', before.id).pluck('name'), ['In the backup']);
      assert.equal(await t.count('products', { id: after.id }), 0);

      // The safety copy holds the data from just before the restore
      const { safetyCopy } = body.data;
      assert.equal(safetyCopy.kind, 'pre-restore');
      assert.equal(path.dirname(safetyCopy.path), path.join(dataDir, 'safety-copies'));
      assert.deepEqual(queryFile(safetyCopy.path, 'SELECT name FROM products WHERE id = ?', after.id), [{ name: 'Added later' }]);

      // Everyone signs in again
      const old = await t.request('GET', '/backups/status');
      assert.equal(old.status, 401);
      await signInAgain();

      const [audit] = await t.db('audit_logs').where({ entity_type: 'backup', action: 'restore' });
      assert.ok(audit, 'restore is in the audit trail');
      assert.match(audit.description, /restored from backup/);
    });

    it('lets the safety copy undo a restore', async () => {
      const product = await t.createProduct({ name: 'Undo me' });
      const backup = (await backupNow()).body.data.backup.path;
      await t.db('products').where('id', product.id).delete();
      const first = await restore(backup);
      await signInAgain();

      const { status } = await restore(first.body.data.safetyCopy.path);
      await signInAgain();

      assert.equal(status, 200);
      assert.equal(await t.count('products', { id: product.id }), 0);
    });

    it('never rotates away the safety copy that is being restored', async () => {
      const { installId } = JSON.parse(fs.readFileSync(path.join(dataDir, 'backup-settings.json'), 'utf8'));
      const safetyDir = path.join(dataDir, 'safety-copies');
      for (const name of fs.readdirSync(safetyDir)) fs.rmSync(path.join(safetyDir, name));
      const source = (await backupNow()).body.data.backup.path;
      // Seven old safety copies (older than the 14 days kept by age): rotation
      // keeps the newest 5, so without protection the oldest two would go
      const names = [1, 2, 3, 4, 5, 6, 7].map((day) => `adurofie-2020010${day}-100000-pre-restore-${installId}.db`);
      for (const name of names) fs.copyFileSync(source, path.join(safetyDir, name));

      const { status, body } = await restore(path.join(safetyDir, names[0]));
      await signInAgain();

      assert.equal(status, 200, JSON.stringify(body));
      assert.ok(fs.existsSync(path.join(safetyDir, names[0])), 'the restored safety copy is kept, though it is the oldest');
      assert.ok(!fs.existsSync(path.join(safetyDir, names[1])), 'the next oldest goes instead');
      assert.ok(fs.existsSync(body.data.safetyCopy.path), 'a new safety copy was made');
    });

    it('puts the previous data back when the backup can\'t be updated', async () => {
      const product = await t.createProduct({ name: 'Still here' });
      const file = path.join(root, 'cannot-update.db');
      await buildUnupgradableBackup(file, { name: 'Broken Pharmacy' });

      const { status, body } = await restore(file);

      assert.equal(status, 500, JSON.stringify(body));
      assert.equal(body.error.code, 'RESTORE_FAILED');
      assert.match(body.error.message, /couldn't be updated to this version of Adurofie, so nothing was changed/);
      assert.equal(await t.count('products', { id: product.id }), 1);
      assert.deepEqual(await t.db('organizations').pluck('name'), ['Test Pharmacy']);
      assert.deepEqual([...(await t.db('knex_migrations').pluck('name'))].sort(), migrationFiles());
      // Nobody was signed out, and nothing is left half-done
      assert.equal((await t.request('GET', '/backups/status')).status, 200);
      assert.ok(!fs.existsSync(path.join(dataDir, 'restore-pending.json')));
    });

    it('can undo a restore of data that has no backup licence', async () => {
      const keep = await t.createProduct({ name: 'Licensed data' });
      const file = path.join(root, 'unlicensed.db');
      const other = await buildPharmacyDatabase(file, { name: 'Basic Pharmacy', password: TEST_PASSWORD });

      const first = await restore(file);
      assert.equal(first.status, 200, JSON.stringify(first.body));
      assert.equal(first.body.data.restored.plan.backupsIncluded, false);

      // Signed in as the restored pharmacy's owner, on a plan without backups
      const owner = await t.db('users').where('username', other.username).first();
      const token = await t.tokenFor(owner);
      const backup = await t.request('POST', '/backups', { token });
      assert.equal(backup.status, 403);
      assert.equal(backup.body.error.code, 'FEATURE_NOT_LICENSED');

      // ...but the safety copy taken just before is still restorable
      const overview = await t.request('GET', '/backups/status', { token });
      assert.equal(overview.body.data.lastRestore.safetyCopy.path, first.body.data.safetyCopy.path);
      const undo = await t.request('POST', '/backups/restore', {
        token,
        body: { path: first.body.data.safetyCopy.path, password: TEST_PASSWORD },
      });
      assert.equal(undo.status, 200, JSON.stringify(undo.body));
      assert.equal(await t.count('products', { id: keep.id }), 1);
      await signInAgain();
    });

    it('updates a backup made by an older version', async () => {
      const file = path.join(root, 'older-version.db');
      const older = await buildPharmacyDatabase(file, { name: 'Older Pharmacy', skipLastMigrations: 1, password: TEST_PASSWORD });
      assert.equal(queryFile(file, 'SELECT count(*) AS n FROM knex_migrations')[0].n, migrationFiles().length - 1);

      const inspected = await t.request('POST', '/backups/inspect', { body: { path: file } });
      assert.equal(inspected.body.data.schema, 'older');
      assert.equal(inspected.body.data.sameOrganization, false);

      const { status, body } = await restore(file);

      assert.equal(status, 200, JSON.stringify(body));
      const applied = await t.db('knex_migrations').pluck('name');
      assert.deepEqual([...applied].sort(), migrationFiles());
      assert.deepEqual(await t.db('organizations').pluck('name'), ['Older Pharmacy']);
      // The backup's owner can sign in
      const login = await t.request('POST', '/auth/login', { body: { username: older.username, password: TEST_PASSWORD } });
      assert.equal(login.status, 200, JSON.stringify(login.body));
    });
  });
});

describe('Backup retention', () => {
  let selectBackupsToDelete;

  before(async () => {
    ({ selectBackupsToDelete } = await import('../src/services/backups.js'));
  });

  const now = new Date(2026, 10, 30, 18, 0, 0);
  const entry = (kind, date, n = 0) => ({ kind, name: `${kind}-${date.toISOString()}-${n}`, createdAt: date.toISOString() });
  const hoursAgo = (h) => new Date(now.getTime() - h * 3600 * 1000);

  it('keeps every automatic backup from a day and one a day for keepDays', () => {
    // One every 4 hours for 30 days
    const entries = Array.from({ length: 30 * 6 }, (_, i) => entry('auto', hoursAgo(i * 4)));

    const deleted = new Set(selectBackupsToDelete(entries, { keepDays: 14, now }).map((e) => e.name));
    const kept = entries.filter((e) => !deleted.has(e.name));

    for (const e of entries) {
      const age = now - new Date(e.createdAt);
      if (age <= 24 * 3600 * 1000) assert.ok(!deleted.has(e.name), 'recent backups are kept');
    }
    const days = new Set(kept.map((e) => new Date(e.createdAt).toDateString()));
    assert.equal(days.size, 14);
    assert.ok(kept.length < 30, `kept ${kept.length}`);
  });

  it('always keeps the newest automatic backups of a PC that was off for weeks', () => {
    const entries = [entry('auto', hoursAgo(24 * 60)), entry('auto', hoursAgo(24 * 61)), entry('auto', hoursAgo(24 * 62))];

    assert.deepEqual(selectBackupsToDelete(entries, { keepDays: 14, now }), []);
  });

  it('keeps 10 manual backups and 5 safety copies of each kind', () => {
    const manual = Array.from({ length: 12 }, (_, i) => entry('manual', hoursAgo(i)));
    const preUpdate = Array.from({ length: 7 }, (_, i) => entry('pre-update', hoursAgo(i)));
    const preRestore = Array.from({ length: 2 }, (_, i) => entry('pre-restore', hoursAgo(i)));

    const deleted = selectBackupsToDelete([...manual, ...preUpdate, ...preRestore], { keepDays: 14, now });

    assert.deepEqual(deleted.map((e) => e.name).sort(), [...manual.slice(10), ...preUpdate.slice(5)].map((e) => e.name).sort());
  });

  it('keeps every copy from before a restore for two weeks, so trying several backups loses nothing', () => {
    const recent = Array.from({ length: 8 }, (_, i) => entry('pre-restore', hoursAgo(i)));
    const old = Array.from({ length: 3 }, (_, i) => entry('pre-restore', hoursAgo(24 * 20 + i)));

    const deleted = selectBackupsToDelete([...recent, ...old], { keepDays: 14, now });

    assert.deepEqual(deleted.map((e) => e.name).sort(), old.map((e) => e.name).sort());
  });

  it('treats a backup dated in the future (wrong clock) as made now', () => {
    const future = entry('manual', new Date(now.getTime() + 365 * 24 * 3600 * 1000));
    const others = Array.from({ length: 10 }, (_, i) => entry('manual', hoursAgo(i + 1)));

    const deleted = selectBackupsToDelete([future, ...others], { keepDays: 14, now });

    assert.deepEqual(deleted.map((e) => e.name), [others[9].name]);
  });
});

describe('Backup health', () => {
  let computeHealth;

  before(async () => {
    ({ computeHealth } = await import('../src/services/backups.js'));
  });

  const now = new Date('2026-11-05T12:00:00Z');
  const base = {
    licensed: true,
    settings: { automatic: true, intervalHours: 2, keepDays: 14, mirrorFolder: null },
    status: { lastAttempt: {}, lastMirror: null, lastMirrorSuccessAt: null },
    backups: [{ kind: 'auto', createdAt: '2026-11-05T11:00:00Z' }],
    mirrorEntriesNewest: null,
    freeBytesOnDrive: 100 * 1024 ** 3,
    databaseSize: 50 * 1024 ** 2,
    uptimeSeconds: 3600,
    now,
  };
  const health = (changes) => computeHealth({ ...base, ...changes });

  it('is ok when a recent backup worked', () => {
    assert.deepEqual(health({}).state, 'ok');
  });

  it('reports a failed automatic backup, and a damaged database separately', () => {
    const failed = health({ status: { ...base.status, lastAttempt: { auto: { at: '2026-11-05T11:30:00Z', ok: false, code: 'NOT_ENOUGH_SPACE', message: 'Full' } } } });
    const damaged = health({ status: { ...base.status, lastAttempt: { auto: { at: '2026-11-05T11:30:00Z', ok: false, code: 'DATABASE_DAMAGED', message: 'x' } } } });

    assert.equal(failed.state, 'failed');
    assert.equal(failed.reasons[0].code, 'NOT_ENOUGH_SPACE');
    assert.equal(damaged.state, 'damaged');
  });

  it('a later success clears a failure', () => {
    const result = health({
      status: { ...base.status, lastAttempt: { auto: { at: '2026-11-05T10:00:00Z', ok: false, code: 'X' }, manual: { at: '2026-11-05T11:00:00Z', ok: true } } },
    });
    assert.equal(result.state, 'ok');
  });

  it('warns when backups are off, old, behind on the extra copy, short of space or the clock is wrong', () => {
    assert.equal(health({ settings: { ...base.settings, automatic: false } }).state, 'off');
    assert.equal(health({ backups: [{ kind: 'auto', createdAt: '2026-11-03T08:00:00Z' }] }).reasons[0].code, 'STALE');
    // ...but not right after the app opened in the morning
    assert.equal(health({ backups: [{ kind: 'auto', createdAt: '2026-11-03T08:00:00Z' }], uptimeSeconds: 60 }).state, 'ok');
    assert.equal(
      health({ settings: { ...base.settings, mirrorFolder: 'E:\\Backups' }, mirrorEntriesNewest: '2026-11-01T10:00:00Z' }).reasons[0].code,
      'MIRROR_BEHIND'
    );
    assert.equal(health({ freeBytesOnDrive: 500 * 1024 ** 2 }).reasons[0].code, 'LOW_DISK_SPACE');
    const wrongClock = health({ backups: [{ kind: 'auto', createdAt: '2027-11-05T11:00:00Z' }] });
    assert.ok(wrongClock.reasons.some((r) => r.code === 'CLOCK_WRONG'));
    // The future-dated backup isn't "the last backup", but it isn't "no backup yet" either
    assert.equal(wrongClock.reasons.find((r) => r.code === 'STALE').message, 'No backup has been made for a while.');
  });

  it('is "unlicensed" on a plan without backups', () => {
    assert.equal(health({ licensed: false }).state, 'unlicensed');
  });
});

describe('Automatic backup schedule', () => {
  let isBackupDue;

  before(async () => {
    ({ isBackupDue } = await import('../src/services/backups.js'));
  });

  const now = new Date('2026-11-05T12:00:00Z');

  it('is due when there is no backup yet or the last one is older than the interval', () => {
    assert.equal(isBackupDue({ newestAutoAt: null, intervalHours: 4, now }), true);
    assert.equal(isBackupDue({ newestAutoAt: '2026-11-05T07:59:00Z', intervalHours: 4, now }), true);
    assert.equal(isBackupDue({ newestAutoAt: '2026-11-05T08:30:00Z', intervalHours: 4, now }), false);
  });

  it('waits half an hour after a failure before trying again', () => {
    assert.equal(isBackupDue({ newestAutoAt: null, intervalHours: 4, lastFailureAt: '2026-11-05T11:45:00Z', now }), false);
    assert.equal(isBackupDue({ newestAutoAt: null, intervalHours: 4, lastFailureAt: '2026-11-05T11:00:00Z', now }), true);
  });

  it('backs up when the newest backup is dated in the future (the PC clock went back)', () => {
    assert.equal(isBackupDue({ newestAutoAt: '2027-11-05T10:00:00Z', intervalHours: 4, now }), true);
    assert.equal(isBackupDue({ newestAutoAt: '2026-11-05T12:30:00Z', intervalHours: 4, now }), false);
  });
});

