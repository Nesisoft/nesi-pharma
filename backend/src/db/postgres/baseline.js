/**
 * The first PostgreSQL migration: the schema of baseline.sql (the SQLite
 * migrations up to BASELINE_LAST_MIGRATION), and the database_info rows those
 * migrations date when a database is made.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const BASELINE_SQL = path.join(path.dirname(fileURLToPath(import.meta.url)), 'baseline.sql');

export async function up(knex) {
  // No bindings: PostgreSQL runs the file's statements one after the other
  await knex.raw(fs.readFileSync(BASELINE_SQL, 'utf8'));
  const at = new Date().toISOString();
  await knex('database_info').insert([
    { key: 'money_unit', value: 'pesewas', updated_at: at },
    { key: 'licence_enforcement_since', value: at, updated_at: at },
  ]);
}

export async function down() {
  throw new Error('The PostgreSQL baseline can not be undone: drop the database instead');
}
