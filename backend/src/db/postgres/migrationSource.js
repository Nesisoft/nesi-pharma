/**
 * PostgreSQL's migrations: the baseline (baseline.js, the SQLite migrations up
 * to BASELINE_LAST_MIGRATION in one schema), then every migration after it in
 * src/db/migrations, which are written for both databases.
 */
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { BASELINE_LAST_MIGRATION, BASELINE_MIGRATION } from './baselineInfo.js';

export class PostgresMigrationSource {
  constructor(directory) {
    this.directory = directory;
  }

  async getMigrations() {
    const later = fs
      .readdirSync(this.directory)
      .filter((name) => /\.(c|m)?js$/.test(name) && name > BASELINE_LAST_MIGRATION)
      .sort();
    return [BASELINE_MIGRATION, ...later];
  }

  getMigrationName(migration) {
    return migration;
  }

  getMigration(migration) {
    if (migration === BASELINE_MIGRATION) return import('./baseline.js');
    return import(pathToFileURL(path.join(this.directory, migration)).href);
  }
}
