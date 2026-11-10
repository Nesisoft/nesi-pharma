/**
 * Child process for crashSafety.test.js (not a test itself): copies the
 * source database INTO the target with the backup API, in slow steps, and
 * tells the parent when 60% is copied, so the parent can kill it there.
 */
import Database from 'better-sqlite3';

const [sourceFile, targetFile] = process.argv.slice(2);
const pause = new Int32Array(new SharedArrayBuffer(4));
const source = new Database(sourceFile, { readonly: true, fileMustExist: true });

let told = false;
await source.backup(targetFile, {
  progress({ totalPages, remainingPages }) {
    if (!told && remainingPages < totalPages * 0.4) {
      told = true;
      process.send('copying');
    }
    // Slow each step down so the kill lands in the middle of the copy
    Atomics.wait(pause, 0, 0, 20);
    return 200;
  },
});
process.send('done');
