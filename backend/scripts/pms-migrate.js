/**
 * pms-migrate: copy a pharmacy's data from the desktop app into an empty
 * PostgreSQL database (src/db/postgres/pmsMigrate.js says how it checks it).
 *
 *   cd backend
 *   DATABASE_URL=postgres://user:password@host:5432/pharmacy npm run pms-migrate -- --from <backup.db> [--manifest <file.json>]
 *
 * In PowerShell: $env:DATABASE_URL = 'postgres://...'; npm run pms-migrate -- --from C:\path\backup.db
 *
 * --from      a backup (.db, or an encrypted .db.enc from the extra folder) or
 *             a copy of pharmacy.db with Adurofie PMS closed; never changed
 * --manifest  where to write what was copied and checked (default
 *             pms-migrate-<date and time>.json in the current folder)
 *
 * The addresses and secrets come from settings, never the command line (it is
 * kept in the shell's history): DATABASE_URL, the target; PMS_BACKUP_PASSWORD,
 * the backup password or recovery key of an encrypted backup.
 */
import fs from 'fs';
import path from 'path';

// Before the backend's logger is loaded (the migrations log)
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'silent';
const { migrateToPostgres } = await import('../src/db/postgres/pmsMigrate.js');

function option(name) {
  const args = process.argv.slice(2);
  const at = args.indexOf(`--${name}`);
  if (at !== -1) return args[at + 1];
  const joined = args.find((arg) => arg.startsWith(`--${name}=`));
  return joined ? joined.slice(name.length + 3) : null;
}

// npm runs scripts in backend/: paths are read from where the command was typed
const here = process.env.INIT_CWD || process.cwd();
const from = option('from') ? path.resolve(here, option('from')) : null;
const targetUrl = (process.env.DATABASE_URL || '').trim();
if (!from || !targetUrl) {
  console.error('Usage: DATABASE_URL=postgres://user:password@host:5432/database npm run pms-migrate -- --from <backup.db> [--manifest <file.json>]');
  console.error(!from ? 'Missing --from (the backup to copy).' : 'Missing DATABASE_URL (the empty PostgreSQL database to copy into).');
  process.exit(2);
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const manifestPath = path.resolve(here, option('manifest') || `pms-migrate-${stamp}.json`);
if (!fs.existsSync(path.dirname(manifestPath))) {
  console.error(`The folder for the manifest doesn't exist: ${path.dirname(manifestPath)}`);
  process.exit(2);
}

try {
  const manifest = await migrateToPostgres({
    source: from,
    targetUrl,
    secret: process.env.PMS_BACKUP_PASSWORD || null,
    manifestPath,
    log: (line) => console.log(line),
  });
  for (const note of manifest.notes) console.log(`Note: ${note}`);
  console.log(`Done. Manifest: ${manifestPath}`);
} catch (error) {
  console.error(`pms-migrate stopped (${error.code || 'ERROR'}): ${error.message}`);
  console.error(`Nothing was copied. Manifest: ${manifestPath}`);
  process.exit(1);
}
