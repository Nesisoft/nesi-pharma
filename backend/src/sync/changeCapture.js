/**
 * Recording every change to a synced table (cloud phase 3 step 1; roadmap
 * section 8): the transactional outbox. Triggers on each synced table
 * (sync/syncTables.js) add a row to sync_outbox (migration 050) in the same
 * transaction as the change, so whatever route, job or migration writes,
 * the change and its record are saved together or not at all.
 *
 * - A row's insert and update record an upsert, its delete a delete; the row
 *   itself is read when it is sent. An update records only when it sets a
 *   column that syncs (not a PC's own sign-in counters).
 * - Nothing is recorded while sync_state.capture is 0 (a PC that hasn't
 *   joined the cloud: the desktop app as before), nor while applying is 1:
 *   changes that came from elsewhere being saved (withoutCapture).
 * - The migrations run without the triggers (pauseCapture, then
 *   ensureChangeCapture): each side runs them itself.
 * - On PostgreSQL the cloud names the PC whose changes it is saving
 *   (withOrigin), so that PC isn't sent them back.
 *
 * The triggers are made again at each start (ensureChangeCapture), from the
 * columns each table has then: a migration that rebuilds a table drops its
 * triggers, and a new column must be in the update trigger's list.
 *
 * On PostgreSQL (the cloud) each outbox row also gets the id of the
 * transaction that recorded it (sync_outbox.tx, step 4): the cloud hands a
 * PC only changes of transactions that have all ended (services/syncPull.js).
 * And guard triggers (step 4) refuse a change to a branch's sales, stock and
 * cash made on the cloud itself (no origin) once that branch has a PC
 * (sync_devices.branch_ids): 409 BRANCH_HAS_PC (utils/helpers.js).
 */
import { isSqlite } from '../db/dialect.js';
import { SYNC_TABLES, SYNC_WRITERS, syncedTables, keyColumns, isLocalColumn } from './syncTables.js';

export const TRIGGER_PREFIX = 'sync_capture_';
export const GUARD_PREFIX = 'sync_guard_';
const PG_FUNCTION = 'sync_capture_change';
const PG_GUARD_FUNCTION = 'sync_guard_branch';
// The guard's message, which the API turns into 409 BRANCH_HAS_PC
export const BRANCH_HAS_PC = 'BRANCH_HAS_PC';
// The setting that names, for one transaction, the PC whose changes the cloud saves
const ORIGIN_SETTING = 'adurofie.sync_origin';
// And when the change being saved was made on that PC (step 3: the later
// change wins), recorded instead of the time it reached the cloud
const CHANGED_AT_SETTING = 'adurofie.sync_changed_at';

const quote = (name) => `"${String(name).replace(/"/g, '""')}"`;
const literal = (text) => `'${String(text).replace(/'/g, "''")}'`;

// ---------------------------------------------------------------------------
// SQLite

const SQLITE_NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
const SQLITE_RECORDING = '(SELECT capture = 1 AND applying = 0 FROM sync_state WHERE id = 1)';

function sqliteKey(ref, key) {
  return `json_array(${key.map((column) => `${ref}.${quote(column)}`).join(', ')})`;
}

function sqliteRecord(table, ref, key, op) {
  return `INSERT INTO sync_outbox (table_name, row_key, op, changed_at) VALUES (${literal(table)}, ${sqliteKey(ref, key)}, '${op}', ${SQLITE_NOW});`;
}

function sqliteTriggers(table, key, columns) {
  const on = quote(table);
  const name = (event) => quote(`${TRIGGER_PREFIX}${table}_${event}`);
  // A key that changed: the row under the old key is gone
  const keyChanged = key.map((column) => `OLD.${quote(column)} IS NOT NEW.${quote(column)}`).join(' OR ');
  return [
    `CREATE TRIGGER ${name('insert')} AFTER INSERT ON ${on} WHEN ${SQLITE_RECORDING} BEGIN ${sqliteRecord(table, 'NEW', key, 'upsert')} END`,
    `CREATE TRIGGER ${name('update')} AFTER UPDATE OF ${columns.map(quote).join(', ')} ON ${on} WHEN ${SQLITE_RECORDING} BEGIN ` +
      `INSERT INTO sync_outbox (table_name, row_key, op, changed_at) SELECT ${literal(table)}, ${sqliteKey('OLD', key)}, 'delete', ${SQLITE_NOW} WHERE ${keyChanged}; ` +
      `${sqliteRecord(table, 'NEW', key, 'upsert')} END`,
    `CREATE TRIGGER ${name('delete')} AFTER DELETE ON ${on} WHEN ${SQLITE_RECORDING} BEGIN ${sqliteRecord(table, 'OLD', key, 'delete')} END`,
  ];
}

// ---------------------------------------------------------------------------
// PostgreSQL: one function for every table, given the key columns

// The key as SQLite's json_array() and JSON.stringify() write it: ["a","b"].
// withTx: the outbox has the tx column (migration 052)
const pgFunctionSql = (withTx) => `
CREATE OR REPLACE FUNCTION ${PG_FUNCTION}() RETURNS trigger LANGUAGE plpgsql AS $sync$
DECLARE
  state record;
  v_stamp text := COALESCE(
    NULLIF(current_setting('${CHANGED_AT_SETTING}', true), ''),
    to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );
  v_origin text := NULLIF(current_setting('${ORIGIN_SETTING}', true), '');
  old_key text;
  new_key text;
BEGIN
  SELECT capture, applying INTO state FROM sync_state WHERE id = 1;
  IF NOT FOUND OR state.capture <> 1 OR state.applying <> 0 THEN
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    SELECT '[' || string_agg(to_json(to_jsonb(OLD) ->> k)::text, ',' ORDER BY n) || ']' INTO old_key
      FROM unnest(TG_ARGV) WITH ORDINALITY AS a(k, n);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT '[' || string_agg(to_json(to_jsonb(NEW) ->> k)::text, ',' ORDER BY n) || ']' INTO new_key
      FROM unnest(TG_ARGV) WITH ORDINALITY AS a(k, n);
  END IF;
  IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND old_key IS DISTINCT FROM new_key) THEN
    INSERT INTO sync_outbox (table_name, row_key, op, origin, changed_at${withTx ? ', tx' : ''})
      VALUES (TG_TABLE_NAME, old_key, 'delete', v_origin, v_stamp${withTx ? ', pg_current_xact_id()::text::bigint' : ''});
  END IF;
  IF TG_OP <> 'DELETE' THEN
    INSERT INTO sync_outbox (table_name, row_key, op, origin, changed_at${withTx ? ', tx' : ''})
      VALUES (TG_TABLE_NAME, new_key, 'upsert', v_origin, v_stamp${withTx ? ', pg_current_xact_id()::text::bigint' : ''});
  END IF;
  RETURN NULL;
END
$sync$`;

// The guard: TG_ARGV is the column that names the row's branch, then (for a
// line) the parent table it names a row of. A change saved for a PC
// (withOrigin) passes; on the cloud itself, a row of a branch some PC writes
// for is refused, as it was and as it becomes.
const PG_GUARD_SQL = `
CREATE OR REPLACE FUNCTION ${PG_GUARD_FUNCTION}() RETURNS trigger LANGUAGE plpgsql AS $guard$
DECLARE
  v_column text := TG_ARGV[0];
  v_parent text := TG_ARGV[1];
  v_values text[] := ARRAY[]::text[];
  v_value text;
  v_branch text;
BEGIN
  IF NULLIF(current_setting('${ORIGIN_SETTING}', true), '') IS NOT NULL THEN
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' THEN v_values := v_values || (to_jsonb(OLD) ->> v_column); END IF;
  IF TG_OP <> 'DELETE' THEN v_values := v_values || (to_jsonb(NEW) ->> v_column); END IF;
  FOREACH v_value IN ARRAY v_values LOOP
    CONTINUE WHEN v_value IS NULL;
    IF v_parent IS NULL THEN
      v_branch := v_value;
    ELSE
      EXECUTE format('SELECT branch_id::text FROM %I WHERE id = $1', v_parent) INTO v_branch USING v_value;
    END IF;
    IF v_branch IS NOT NULL AND EXISTS (SELECT 1 FROM sync_devices WHERE branch_ids::jsonb @> jsonb_build_array(v_branch)) THEN
      RAISE EXCEPTION '${BRANCH_HAS_PC}' USING DETAIL = TG_TABLE_NAME || ' ' || v_branch;
    END IF;
  END LOOP;
  RETURN NULL;
END
$guard$`;

/** The branch tables the cloud may not change itself once the branch has a PC */
export function guardedTables() {
  return Object.keys(SYNC_TABLES).filter((table) => SYNC_TABLES[table].writer === SYNC_WRITERS.BRANCH && !SYNC_TABLES[table].alsoOnCloud);
}

function guardTriggerSql(table) {
  const { branchOf } = SYNC_TABLES[table];
  const args = branchOf.parent ? [branchOf.column, branchOf.parent] : [branchOf.column];
  return (
    `CREATE TRIGGER ${quote(`${GUARD_PREFIX}${table}`)} AFTER INSERT OR UPDATE OR DELETE ON ${quote(table)} ` +
    `FOR EACH ROW EXECUTE FUNCTION ${PG_GUARD_FUNCTION}(${args.map(literal).join(', ')})`
  );
}

function postgresTriggers(table, key, columns) {
  const name = quote(`${TRIGGER_PREFIX}${table}`);
  return [
    `CREATE TRIGGER ${name} AFTER INSERT OR UPDATE OF ${columns.map(quote).join(', ')} OR DELETE ON ${quote(table)} ` +
      `FOR EACH ROW EXECUTE FUNCTION ${PG_FUNCTION}(${key.map(literal).join(', ')})`,
  ];
}

// ---------------------------------------------------------------------------

/** A table's column names, on either database */
export async function tableColumns(knex, table) {
  if (isSqlite(knex)) {
    return (await knex.raw(`PRAGMA table_info(${quote(table)})`)).map((column) => column.name);
  }
  return (
    await knex.raw('SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ? ORDER BY ordinal_position', [table])
  ).map((row) => row.column_name);
}

async function existingTables(knex) {
  const rows = isSqlite(knex)
    ? await knex.raw("SELECT name FROM sqlite_master WHERE type = 'table'")
    : await knex.raw("SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'");
  return new Set(rows.map((row) => row.name));
}

async function triggersNamed(knex, prefix) {
  if (isSqlite(knex)) {
    return (await knex.raw("SELECT name, tbl_name AS \"table\" FROM sqlite_master WHERE type = 'trigger' AND substr(name, 1, ?) = ?", [prefix.length, prefix]));
  }
  return knex.raw(
    `SELECT t.tgname AS name, c.relname AS "table" FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
     WHERE NOT t.tgisinternal AND substr(t.tgname, 1, ?) = ? AND c.relnamespace = current_schema()::regnamespace`,
    [prefix.length, prefix]
  );
}

/** The capture triggers there are now: [{ name, table }] */
export function captureTriggers(knex) {
  return triggersNamed(knex, TRIGGER_PREFIX);
}

/** The cloud's guard triggers there are now (none on SQLite): [{ name, table }] */
export function guardTriggers(knex) {
  return triggersNamed(knex, GUARD_PREFIX);
}

function dropStatements(knex, triggers) {
  return triggers.map(({ name, table }) =>
    isSqlite(knex) ? `DROP TRIGGER IF EXISTS ${quote(name)}` : `DROP TRIGGER IF EXISTS ${quote(name)} ON ${quote(table)}`
  );
}

/**
 * The SQL that makes the triggers of every synced table there is, from its
 * columns now
 */
export async function captureStatements(knex) {
  const tables = await existingTables(knex);
  const statements = isSqlite(knex) ? [] : [pgFunctionSql(await knex.schema.hasColumn('sync_outbox', 'tx'))];
  for (const table of syncedTables()) {
    if (!tables.has(table)) continue;
    const key = keyColumns(table);
    const columns = (await tableColumns(knex, table)).filter((column) => !isLocalColumn(table, column));
    statements.push(...(isSqlite(knex) ? sqliteTriggers(table, key, columns) : postgresTriggers(table, key, columns)));
  }
  // The cloud's guards, once sync_devices knows each PC's branches (migration 052)
  if (!isSqlite(knex) && (await knex.schema.hasColumn('sync_devices', 'branch_ids'))) {
    statements.push(PG_GUARD_SQL);
    for (const table of guardedTables()) {
      if (tables.has(table)) statements.push(guardTriggerSql(table));
    }
  }
  return statements;
}

/**
 * Make the triggers again, from each table's columns now. capture: true
 * turns recording on (every pharmacy's database on the cloud); otherwise it
 * stays as it is (a PC records once it has joined the cloud). At each start,
 * after the migrations; a database without sync_state (before migration
 * 050) is left as it is.
 */
export async function ensureChangeCapture(knex, { capture } = {}) {
  if (!(await knex.schema.hasTable('sync_state'))) return { triggers: 0 };
  const drop = dropStatements(knex, [...(await captureTriggers(knex)), ...(await guardTriggers(knex))]);
  const create = await captureStatements(knex);
  const state = await knex('sync_state').where('id', 1).first('capture', 'applying');
  await knex.transaction(async (trx) => {
    for (const statement of [...drop, ...create]) await trx.raw(statement);
    // Written only when it changes: the backup at closing counts every row
    // written after the start (services/backups.js)
    const changes = {};
    if (Number(state?.applying) !== 0) changes.applying = 0;
    if (capture !== undefined && Number(state?.capture) !== (capture ? 1 : 0)) changes.capture = capture ? 1 : 0;
    if (Object.keys(changes).length) await trx('sync_state').where('id', 1).update({ ...changes, updated_at: new Date().toISOString() });
  });
  return { triggers: (await captureTriggers(knex)).length };
}

/**
 * Before the migrations: take the triggers away while they run (the cloud's
 * guards too). Each side runs the migrations itself, so their changes aren't
 * sync's; and a trigger that lists a column would stop a migration dropping
 * it (PostgreSQL refuses to drop a column a trigger depends on).
 * ensureChangeCapture makes them again.
 */
export async function pauseCapture(knex) {
  const triggers = [...(await captureTriggers(knex)), ...(await guardTriggers(knex))];
  if (!triggers.length) return;
  await knex.transaction(async (trx) => {
    for (const statement of dropStatements(knex, triggers)) await trx.raw(statement);
  });
}

/** Turn recording on or off (a PC that joins or leaves the cloud) */
export async function setCapture(knex, on) {
  await knex('sync_state').where('id', 1).update({ capture: on ? 1 : 0, updated_at: new Date().toISOString() });
}

/** { capture, applying } now */
export async function captureState(knex) {
  const row = await knex('sync_state').where('id', 1).first('capture', 'applying');
  return { capture: Number(row?.capture) === 1, applying: Number(row?.applying) === 1 };
}

/**
 * Run fn(trx) inside a transaction that records nothing: changes that came
 * from elsewhere. Other transactions never see the flag set (SQLite has one
 * writer at a time; PostgreSQL's see only what is committed, and it's back to
 * 0 by then).
 */
export async function withoutCapture(knex, fn) {
  return knex.transaction(async (trx) => {
    await trx('sync_state').where('id', 1).update({ applying: 1 });
    const result = await fn(trx);
    await trx('sync_state').where('id', 1).update({ applying: 0 });
    return result;
  });
}

/**
 * PostgreSQL (the cloud): run fn(trx) inside a transaction whose changes are
 * recorded as made by the PC `origin` (its device), so it isn't sent them back
 */
export async function withOrigin(knex, origin, fn) {
  if (isSqlite(knex)) throw new Error('withOrigin is for the cloud (PostgreSQL)');
  return knex.transaction(async (trx) => {
    await trx.raw('SELECT set_config(?, ?, true)', [ORIGIN_SETTING, String(origin)]);
    return fn(trx);
  });
}

/**
 * PostgreSQL (the cloud), inside withOrigin's transaction: the changes saved
 * from now until the next call are recorded as made at `changedAt` (an ISO
 * time) instead of now; null goes back to now
 */
export async function setChangeTime(trx, changedAt) {
  await trx.raw('SELECT set_config(?, ?, true)', [CHANGED_AT_SETTING, changedAt ? String(changedAt) : '']);
}

/** A row's key as the triggers record it */
export function rowKey(table, row) {
  return JSON.stringify(keyColumns(table).map((column) => (row[column] === null || row[column] === undefined ? null : String(row[column]))));
}

/** The outbox's rows after seq (oldest first) */
export async function recordedChanges(knex, { after = 0, limit = 1000 } = {}) {
  return knex('sync_outbox').where('seq', '>', after).orderBy('seq').limit(limit);
}

