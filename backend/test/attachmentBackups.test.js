/**
 * The attachments' own backup track (1.5.0, services/backups.js; owner's
 * decision): each new photo is copied once, encrypted, to the extra folder
 * (with every backup, the scheduled checks and the backup at closing), and
 * a restore on another PC brings back the photos its database names. A file
 * of its own: encryption and scrypt take time, and --test-timeout limits
 * each file.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { startTestServer, TEST_PASSWORD, sqliteOnly } from './harness.js';
import { makeTempDir, removeDir, setBackupLicence } from './backupFixtures.js';

const jpeg = (size = 400) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(size)]);
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const BACKUP_PASSWORD = 'Backup-pass-2026';

describe('Attachments in backups', { skip: sqliteOnly('backups are copies of the SQLite file (better-sqlite3 backup())') }, () => {
  let t;
  let root;
  let dataDir;
  let mirror;
  let backups;

  before(async () => {
    root = makeTempDir('adurofie-attachment-backups-');
    dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);
    mirror = path.join(root, 'usb-drive');
    fs.mkdirSync(mirror);
    t = await startTestServer({ dbFile: path.join(dataDir, 'pharmacy.db'), dataDir });
    await setBackupLicence(t.db, t.organization.id, true, { deviceId: t.deviceId });
    backups = await import('../src/services/backups.js');
    assert.equal((await t.request('POST', '/backups/password', { body: { password: BACKUP_PASSWORD } })).status, 201);
    assert.equal((await t.request('PUT', '/backups/settings', { body: { mirrorFolder: mirror } })).status, 200);
  });

  after(async () => {
    await t?.close();
    removeDir(root);
  });

  const keyFile = () => path.join(dataDir, 'backup-key.json');
  const store = () => path.join(dataDir, 'attachments');
  const installId = async () => (await backups.loadSettings()).installId;
  const mirrorCopy = async (bytes) => path.join(mirror, 'adurofie-attachments', await installId(), `${sha(bytes)}.jpg.enc`);
  const status = async () => (await t.request('GET', '/backups/status')).body.data;

  async function photo(bytes = jpeg(), thumb = null) {
    const product = await t.createProduct({ name: `Photo ${crypto.randomBytes(3).toString('hex')}` });
    const added = await t.request('POST', '/attachments', {
      body: { entity_type: 'product', entity_id: product.id, data: bytes.toString('base64'), ...(thumb ? { thumbnail: thumb.toString('base64') } : {}) },
    });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    return { product, bytes, attachment: added.body.data };
  }

  async function signInAgain() {
    for (const role of Object.keys(t.users)) t.tokens[role] = await t.tokenFor(t.users[role]);
  }

  // Another PC: none of this PC's photos, nor its key
  async function asAnotherPc(run) {
    fs.renameSync(store(), `${store()}.away`);
    fs.renameSync(keyFile(), `${keyFile()}.away`);
    try {
      return await run();
    } finally {
      fs.renameSync(`${keyFile()}.away`, keyFile());
      fs.rmSync(`${store()}.away`, { recursive: true, force: true });
    }
  }

  it('copies each new photo to the extra folder once, encrypted and checked', async () => {
    const first = await photo(jpeg(), jpeg(50));
    const second = await photo();
    const made = await t.request('POST', '/backups');
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.deepEqual(
      [made.body.data.attachments.ok, made.body.data.attachments.copied, made.body.data.attachments.pending, made.body.data.attachments.total],
      [true, 3, 0, 3],
      'two photos and a preview'
    );
    const copy = await mirrorCopy(first.bytes);
    const encrypted = fs.readFileSync(copy);
    assert.equal(encrypted.subarray(0, 16).toString('latin1'), 'ADUROFIEBACKUP01');
    assert.ok(!encrypted.includes(first.bytes.subarray(4, 40)), 'nothing readable in the copy');
    const { loadBackupKey, decryptedSha256 } = await import('../src/services/backupEncryption.js');
    assert.equal(await decryptedSha256(copy, (await loadBackupKey(keyFile())).dataKey), sha(first.bytes));
    assert.ok(fs.existsSync(await mirrorCopy(second.bytes)));

    // Nothing new: nothing copied
    assert.equal((await t.request('POST', '/backups')).body.data.attachments.copied, 0);
    const shown = (await status()).attachments;
    assert.deepEqual([shown.count, shown.files, shown.notInExtraFolder, shown.missingOnThisPc], [2, 3, 0, 0]);

    // A scheduled check copies a new photo without waiting for the next backup
    // (after the first automatic backup, which it makes now)
    assert.equal((await backups.runScheduledBackupIfDue()).ran, true);
    const third = await photo();
    assert.equal((await status()).attachments.notInExtraFolder, 1);
    const checked = await backups.runScheduledBackupIfDue();
    assert.equal(checked.ran, false);
    assert.equal(checked.attachments.copied, 1);
    assert.ok(fs.existsSync(await mirrorCopy(third.bytes)));
    assert.equal((await status()).attachments.notInExtraFolder, 0);
    // ...and doesn't look at the folder again when nothing is new
    assert.equal((await backups.runScheduledBackupIfDue()).attachments, undefined);
  });

  it('copies new photos with the backup at closing', async () => {
    const added = await photo();
    const closed = await backups.runCloseBackup();
    assert.equal(closed.ran, true, JSON.stringify(closed));
    assert.ok(fs.existsSync(await mirrorCopy(added.bytes)));
    assert.equal((await status()).attachments.lastCopy.pending, 0);
  });

  it('never copies a photo that no longer matches its name, and says so', async () => {
    const added = await photo();
    const file = path.join(store(), sha(added.bytes).slice(0, 2), `${sha(added.bytes)}.jpg`);
    fs.writeFileSync(file, jpeg());
    try {
      const made = (await t.request('POST', '/backups')).body.data;
      assert.deepEqual([made.attachments.ok, made.attachments.damaged], [false, 1]);
      assert.ok(!fs.existsSync(await mirrorCopy(added.bytes)));
      const reasons = (await status()).health.reasons.map((reason) => reason.code);
      assert.ok(reasons.includes('ATTACHMENTS_BEHIND'), reasons.join(', '));
    } finally {
      fs.writeFileSync(file, added.bytes);
    }
    assert.equal((await t.request('POST', '/backups')).body.data.attachments.ok, true);
  });

  it('brings the photos back after a restore on another PC, with the backup password', async () => {
    const added = await photo(jpeg(), jpeg(40));
    const made = (await t.request('POST', '/backups')).body.data;
    const copy = path.join(mirror, made.backup.name + '.enc');
    const { files } = (await status()).attachments;

    await asAnotherPc(async () => {
      const missing = await status();
      assert.equal(missing.attachments.missingOnThisPc, files);
      assert.ok(missing.health.reasons.some((reason) => reason.code === 'ATTACHMENTS_MISSING'));

      const restored = await t.request('POST', '/backups/restore', { body: { path: copy, password: TEST_PASSWORD, backup_password: BACKUP_PASSWORD } });
      assert.equal(restored.status, 200, JSON.stringify(restored.body));
      assert.equal(restored.body.data.attachments.bringingBack, true);
      await backups.waitForAttachmentRestore();
      await signInAgain();
      const after = (await status()).attachments;
      assert.deepEqual([after.missingOnThisPc, after.lastBringBack.restored, after.lastBringBack.missing], [0, files, 0]);
      const file = path.join(store(), sha(added.bytes).slice(0, 2), `${sha(added.bytes)}.jpg`);
      assert.deepEqual(fs.readFileSync(file), added.bytes);
      // The decrypted photos went straight into place: nothing left over
      assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith('.tmp')), []);
    });
  });

  it('asks for the backup password to bring back photos copied by another PC', async () => {
    const added = await photo();
    await t.request('POST', '/backups');
    await asAnotherPc(async () => {
      const bringBack = (body = {}) => t.request('POST', '/backups/attachments/bring-back', { body });
      const needed = (await bringBack()).body.data;
      assert.equal(needed.code, 'BACKUP_PASSWORD_NEEDED');
      assert.ok(needed.missing > 0);
      assert.equal((await bringBack({ backup_password: 'Not-the-password-1' })).body.data.code, 'BACKUP_PASSWORD_WRONG');
      assert.equal((await t.request('POST', '/backups/attachments/bring-back', { body: {}, as: 'cashier' })).status, 403);
      const done = (await bringBack({ backup_password: BACKUP_PASSWORD })).body.data;
      assert.deepEqual([done.missing, done.code], [0, undefined]);
      assert.ok(done.restored > 0);
      assert.ok(fs.existsSync(path.join(store(), sha(added.bytes).slice(0, 2), `${sha(added.bytes)}.jpg`)));
      // Audited without the password
      const entry = await t.db('audit_logs').where({ action: 'attachments_brought_back' }).orderBy('created_at', 'desc').first();
      assert.ok(entry && !JSON.stringify(entry).includes(BACKUP_PASSWORD));
    });
  });

  it('brings photos back from another PC\'s data folder', async () => {
    const added = await photo();
    const otherPc = path.join(root, 'old-pc-data');
    fs.cpSync(store(), path.join(otherPc, 'attachments'), { recursive: true });
    await asAnotherPc(async () => {
      fs.mkdirSync(store(), { recursive: true });
      const done = await t.request('POST', '/backups/attachments/bring-back', { body: { folder: otherPc } });
      assert.equal(done.status, 200, JSON.stringify(done.body));
      assert.equal(done.body.data.missing, 0);
      assert.ok(fs.existsSync(path.join(store(), sha(added.bytes).slice(0, 2), `${sha(added.bytes)}.jpg`)));
    });
    assert.equal((await t.request('POST', '/backups/attachments/bring-back', { body: { folder: 'relative/folder' } })).status, 400);
  });
});
