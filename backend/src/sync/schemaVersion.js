/**
 * Which schema a PC's changes are written in: the name of the last migration
 * its version of Adurofie has (src/db/migrations, the same files on both
 * sides). A PC sends it with its changes; the cloud takes them only if it has
 * that migration too, so a column or table it doesn't know yet never arrives
 * (an older PC is fine: the columns it doesn't have just aren't sent).
 */
import fs from 'fs';
import { fileURLToPath } from 'url';

const MIGRATIONS_DIR = fileURLToPath(new URL('../db/migrations/', import.meta.url));

let names = null;

function migrationNames() {
  if (!names) {
    names = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((name) => /^\d+_.+\.(c|m)?js$/.test(name))
      .sort();
  }
  return names;
}

/** This version's last migration, e.g. '051_add_sync_push.js' */
export function lastMigrationName() {
  const all = migrationNames();
  return all[all.length - 1] || null;
}

/** Does this version have that migration? */
export function knowsMigration(name) {
  return typeof name === 'string' && migrationNames().includes(name);
}
