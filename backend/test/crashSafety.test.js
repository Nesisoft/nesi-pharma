import { describe, it, before, after } from 'node:test';
import { sqliteOnly } from './postgresTestDatabase.js';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fork } from 'child_process';
import { once } from 'events';
import { fileURLToPath } from 'url';
import Database from 'better-sqlite3';
import { makeTempDir, removeDir } from './backupFixtures.js';

const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), 'restoreChild.js');

function fill(file, rows, label) {
  const connection = new Database(file);
  connection.exec('CREATE TABLE things (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)');
  const insert = connection.prepare('INSERT INTO things (payload) VALUES (?)');
  connection.transaction(() => {
    for (let i = 0; i < rows; i += 1) insert.run(`${label}-${i}-${'x'.repeat(400)}`);
  })();
  connection.close();
}

const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// The restore copies a backup INTO the live database. This is the guarantee
// it relies on: if the process dies part-way, the old data is still there.
describe('Restore crash safety', { skip: sqliteOnly("it starts the desktop app's backend, which runs on SQLite") }, () => {
  let root;

  before(() => {
    root = makeTempDir('adurofie-crash-');
  });

  after(() => removeDir(root));

  it('leaves the old data intact when the process is killed in the middle of a restore', async () => {
    const live = path.join(root, 'pharmacy.db');
    const backup = path.join(root, 'backup.db');
    fill(live, 40000, 'old'); // ~18 MB
    // ~36 MB: well past better-sqlite3's 16 MB page cache by the time the
    // child is killed, so SQLite has already written new pages into the file
    fill(backup, 80000, 'new');
    const original = hash(live);

    const child = fork(CHILD, [backup, live], { stdio: 'ignore' });
    const [message] = await once(child, 'message');
    assert.equal(message, 'copying');
    const changedMidCopy = hash(live) !== original;
    child.kill('SIGKILL');
    await once(child, 'exit');

    // Proves the test reached the hard case: new pages were on disk
    assert.ok(changedMidCopy, 'the live file was being overwritten when the process died');
    assert.ok(fs.existsSync(`${live}-journal`), 'SQLite kept the old pages in its journal');

    // Opening the file again rolls the half-finished copy back
    const reopened = new Database(live);
    try {
      assert.equal(reopened.pragma('integrity_check', { simple: true }), 'ok');
      assert.equal(reopened.prepare('SELECT count(*) FROM things').pluck().get(), 40000);
      assert.equal(reopened.prepare("SELECT count(*) FROM things WHERE payload NOT LIKE 'old-%'").pluck().get(), 0);
      // ...and it is fully usable again
      reopened.prepare("INSERT INTO things (payload) VALUES ('old-after')").run();
    } finally {
      reopened.close();
    }
  });
});
