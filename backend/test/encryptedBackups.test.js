/**
 * Encrypted copies in the extra folder (1.5.0, services/backupEncryption.js):
 * the backup password, the recovery key, opening a copy on this PC and on
 * another one. A file of its own: scrypt and encryption take time, and
 * --test-timeout limits each file.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { startTestServer, TEST_PASSWORD, sqliteOnly } from './harness.js';
import { makeTempDir, removeDir, setBackupLicence, sha256 } from './backupFixtures.js';

describe('Encrypted backup copies', { skip: sqliteOnly('backups are copies of the SQLite file (better-sqlite3 backup())') }, () => {
  let t;
  let root;
  let dataDir;
  let dbFile;

  before(async () => {
    root = makeTempDir('adurofie-encrypted-');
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

  describe('the extra copy folder', () => {
    const BACKUP_PASSWORD = 'Backup-pass-2026';
    let recoveryKey;
    const keyFile = () => path.join(dataDir, 'backup-key.json');

    it('needs a backup password before anything is copied there', async () => {
      const mirror = path.join(root, 'usb-first');
      fs.mkdirSync(mirror);
      const refused = await t.request('PUT', '/backups/settings', { body: { mirrorFolder: mirror } });
      assert.equal(refused.status, 409);
      assert.equal(refused.body.error.code, 'BACKUP_PASSWORD_REQUIRED');
      assert.equal((await t.request('GET', '/backups/status')).body.data.encryption.passwordSet, false);

      assert.equal((await t.request('POST', '/backups/password', { body: { password: 'short' } })).body.error.code, 'WEAK_PASSWORD');
      assert.equal((await t.request('POST', '/backups/password', { body: { password: BACKUP_PASSWORD }, as: 'cashier' })).status, 403);
      const set = await t.request('POST', '/backups/password', { body: { password: BACKUP_PASSWORD } });
      assert.equal(set.status, 201, JSON.stringify(set.body));
      recoveryKey = set.body.data.recovery_key;
      assert.match(recoveryKey, /^[A-Z2-7]{4}(-[A-Z2-7]{4}){7}$/);
      assert.equal((await t.request('POST', '/backups/password', { body: { password: BACKUP_PASSWORD } })).body.error.code, 'BACKUP_PASSWORD_SET');
      const status = (await t.request('GET', '/backups/status')).body.data;
      assert.equal(status.encryption.passwordSet, true);
      // Never in the audit trail or the key file in the clear
      const audits = JSON.stringify(await t.db('audit_logs').where({ entity_type: 'backup' }));
      assert.ok(!audits.includes(BACKUP_PASSWORD) && !audits.includes(recoveryKey));
      const stored = fs.readFileSync(keyFile(), 'utf8');
      assert.ok(!stored.includes(BACKUP_PASSWORD) && !stored.includes(recoveryKey));
    });

    it('copies each backup there encrypted and checks the copy', async () => {
      const mirror = path.join(root, 'usb-drive');
      fs.mkdirSync(mirror);
      const saved = await t.request('PUT', '/backups/settings', { body: { mirrorFolder: mirror } });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));

      const { status, body } = await backupNow();

      assert.equal(status, 201, JSON.stringify(body));
      assert.equal(body.data.mirror.ok, true);
      const copy = path.join(mirror, body.data.backup.name + '.enc');
      assert.equal(fs.readFileSync(copy).subarray(0, 16).toString('latin1'), 'ADUROFIEBACKUP01');
      assert.ok(!fs.readFileSync(copy).includes(Buffer.from('SQLite format 3')), 'nothing readable in the copy');
      const { loadBackupKey, decryptedSha256 } = await import('../src/services/backupEncryption.js');
      assert.equal(await decryptedSha256(copy, (await loadBackupKey(keyFile())).dataKey), sha256(body.data.backup.path));
      // Backups on this PC stay plain
      assert.equal(fs.readFileSync(body.data.backup.path).subarray(0, 15).toString('latin1'), 'SQLite format 3');
    });

    it('opens an encrypted copy on this PC without asking, and on another PC with the password or the recovery key', async () => {
      const product = await t.createProduct({ name: 'Encrypted copy product' });
      const made = (await backupNow()).body.data;
      const copy = path.join(made.mirror.folder, made.backup.name + '.enc');

      const here = await t.request('POST', '/backups/inspect', { body: { path: copy } });
      assert.equal(here.status, 200, JSON.stringify(here.body));
      assert.equal(here.body.data.file.encrypted, true);

      // Another PC: no key of its own for this copy
      fs.renameSync(keyFile(), keyFile() + '.away');
      try {
        const needed = await t.request('POST', '/backups/inspect', { body: { path: copy } });
        assert.equal(needed.status, 409);
        assert.equal(needed.body.error.code, 'BACKUP_PASSWORD_NEEDED');
        const wrong = await t.request('POST', '/backups/inspect', { body: { path: copy, backup_password: 'Not-the-password-1' } });
        assert.equal(wrong.status, 401);
        assert.equal(wrong.body.error.code, 'BACKUP_PASSWORD_WRONG');
        const withPassword = await t.request('POST', '/backups/inspect', { body: { path: copy, backup_password: BACKUP_PASSWORD } });
        assert.equal(withPassword.status, 200, JSON.stringify(withPassword.body));
        const withRecovery = await t.request('POST', '/backups/inspect', { body: { path: copy, backup_password: recoveryKey.toLowerCase().replace(/-/g, ' ') } });
        assert.equal(withRecovery.status, 200, JSON.stringify(withRecovery.body));

        await t.db('products').where({ id: product.id }).delete();
        const restored = await t.request('POST', '/backups/restore', { body: { path: copy, password: TEST_PASSWORD, backup_password: BACKUP_PASSWORD } });
        assert.equal(restored.status, 200, JSON.stringify(restored.body));
        await signInAgain();
        assert.equal(await t.count('products', { id: product.id }), 1, 'the product is back');
        assert.deepEqual(fs.readdirSync(path.join(dataDir, 'restore-staging')).filter((n) => n.endsWith('.db')), [], 'no decrypted copy left');
      } finally {
        fs.renameSync(keyFile() + '.away', keyFile());
      }
    });

    it('refuses a changed or cut-off encrypted copy', async () => {
      const made = (await backupNow()).body.data;
      const copy = path.join(made.mirror.folder, made.backup.name + '.enc');
      const bytes = fs.readFileSync(copy);
      const changed = path.join(root, 'changed.db.enc');
      const flipped = Buffer.from(bytes);
      flipped[flipped.length - 100] ^= 1;
      fs.writeFileSync(changed, flipped);
      const cut = path.join(root, 'cut.db.enc');
      fs.writeFileSync(cut, bytes.subarray(0, Math.floor(bytes.length / 2)));

      const changedAnswer = await t.request('POST', '/backups/inspect', { body: { path: changed } });
      assert.equal(changedAnswer.body.error.code, 'BACKUP_CORRUPT');
      const cutAnswer = await t.request('POST', '/backups/inspect', { body: { path: cut } });
      assert.equal(cutAnswer.body.error.code, 'BACKUP_CORRUPT');
    });

    it('changes the password with the old one or the recovery key, and makes a new recovery key', async () => {
      const made = (await backupNow()).body.data;
      const olderCopy = path.join(made.mirror.folder, made.backup.name + '.enc');

      assert.equal((await t.request('PUT', '/backups/password', { body: { current: 'Wrong-password-1', password: 'New-backup-pass-1' } })).body.error.code, 'BACKUP_PASSWORD_WRONG');
      assert.equal((await t.request('PUT', '/backups/password', { body: { current: recoveryKey, password: 'New-backup-pass-1' } })).status, 200);
      assert.equal((await t.request('PUT', '/backups/password', { body: { current: 'New-backup-pass-1', password: 'Newer-backup-pass-2' } })).status, 200);
      const renewed = await t.request('POST', '/backups/recovery-key', { body: { password: 'Newer-backup-pass-2' } });
      assert.equal(renewed.status, 201);
      assert.notEqual(renewed.body.data.recovery_key, recoveryKey);
      assert.equal((await t.request('POST', '/backups/recovery-key', { body: { password: BACKUP_PASSWORD } })).body.error.code, 'BACKUP_PASSWORD_WRONG');

      // Copies made before still open with what they were made with
      fs.renameSync(keyFile(), keyFile() + '.away');
      try {
        assert.equal((await t.request('POST', '/backups/inspect', { body: { path: olderCopy, backup_password: BACKUP_PASSWORD } })).status, 200);
        assert.equal((await t.request('POST', '/backups/inspect', { body: { path: olderCopy, backup_password: 'Newer-backup-pass-2' } })).status, 401);
      } finally {
        fs.renameSync(keyFile() + '.away', keyFile());
      }
      const newer = (await backupNow()).body.data;
      fs.renameSync(keyFile(), keyFile() + '.away');
      try {
        const newerCopy = path.join(newer.mirror.folder, newer.backup.name + '.enc');
        assert.equal((await t.request('POST', '/backups/inspect', { body: { path: newerCopy, backup_password: 'Newer-backup-pass-2' } })).status, 200);
        assert.equal((await t.request('POST', '/backups/inspect', { body: { path: newerCopy, backup_password: renewed.body.data.recovery_key } })).status, 200);
      } finally {
        fs.renameSync(keyFile() + '.away', keyFile());
      }
      await t.request('PUT', '/backups/settings', { body: { mirrorFolder: null } });
    });
  });
});
