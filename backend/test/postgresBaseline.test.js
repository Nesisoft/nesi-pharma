/**
 * The PostgreSQL schema (src/db/postgres/baseline.sql) is what the SQLite
 * migrations it covers build. It runs on SQLite alone (no PostgreSQL needed),
 * so a change to one of those migrations fails here on every pull request.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { buildBaselineSql, BASELINE_SQL_PATH, MIGRATIONS_DIR } from '../scripts/postgres-baseline.js';
import { BASELINE_LAST_MIGRATION } from '../src/db/postgres/baselineInfo.js';

// The migrations log through the backend's logger
process.env.LOG_LEVEL = 'silent';

describe('PostgreSQL baseline', () => {
  it('covers migrations that exist', () => {
    assert.ok(fs.existsSync(path.join(MIGRATIONS_DIR, BASELINE_LAST_MIGRATION)), BASELINE_LAST_MIGRATION);
  });

  it('is what the migrations it covers build', async () => {
    // Git may check the file out with Windows line endings
    const committed = fs.readFileSync(BASELINE_SQL_PATH, 'utf8').replace(/\r\n/g, '\n');
    const built = await buildBaselineSql();
    assert.ok(
      committed === built,
      `src/db/postgres/baseline.sql is not what the migrations up to ${BASELINE_LAST_MIGRATION} build. ` +
        'Migrations up to the baseline must not change (write a new migration for both databases); ' +
        'if the file is merely out of date, run npm run db:postgres-baseline'
    );
  });
});
