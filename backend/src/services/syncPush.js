/**
 * The cloud taking a PC's changes (cloud phase 3 step 3; roadmap section 8;
 * owner's decisions of 2026-12-08). A joined PC sends what its outbox
 * recorded (services/cloudSync.js on the PC) to POST /api/v1/sync/push with
 * its device token:
 *
 *   { fromSeq, toSeq, sentAt, schema, licence: { token },
 *     changes: [{ table, key: [...], op: 'upsert' | 'delete', changedAt, row }] }
 *
 * toSeq is the last outbox seq the batch covers; each row is as it was when
 * the batch was read (a row gone by then is a delete). The answer says up to
 * which seq the cloud has them (acked), and the PC removes them from its
 * outbox. A batch sent again (the PC never heard the answer) is taken once:
 * sync_devices keeps each PC's last seq.
 *
 * Before the changes:
 * - the PC's signed licence renews the cloud's copy of it (the cloud never
 *   asks the licence server: each pharmacy's plan is its PC's licence);
 * - the plan must include Cloud Sync (403 CLOUD_NOT_IN_PLAN);
 * - the cloud must have every migration the PC has (409 CLOUD_NEEDS_UPDATE),
 *   so no column it doesn't know arrives.
 *
 * Each change is checked, then saved in a savepoint of its own: a change the
 * cloud refuses (another branch's record, a value it can't hold, a unique
 * value taken) is skipped and recorded in sync_refusals with the row as
 * sent, and the rest go in (owner's decision). A branch's records come only
 * from the PCs that write for that branch (the device's branch_ids, in the
 * directory). Records shared by every branch (customers, suppliers, staff)
 * and, until step 4, the ones changed online: the later change wins, by the
 * time it was made on the PC corrected by the PC's clock (changedAt +
 * (serverNow - sentAt), never later than now). A change older than one the
 * cloud already has from elsewhere is skipped ("older", not refused).
 *
 * Changes are saved inside withOrigin (sync/changeCapture.js), so the
 * cloud's outbox records them as this PC's (step 4 won't send them back)
 * at the time they were made (setChangeTime). Supplier balances aren't
 * synced: the cloud works out those of the suppliers a batch touched again.
 */
import { isCompletePlan, planLimits, toAppFeatures, FEATURE_MODULES } from '../constants/features.js';
import { MigrateError, toColumnType } from '../db/postgres/pmsMigrate.js';
import { SYNC_TABLES, SYNC_WRITERS, keyColumns, isLocalColumn } from '../sync/syncTables.js';
import { setChangeTime, withOrigin } from '../sync/changeCapture.js';
import { knowsMigration } from '../sync/schemaVersion.js';
import { readRowsByKey } from '../sync/rowsByKey.js';
import { keepLinkedPcBranches } from '../sync/branchPcs.js';
import { activeLicence, entitlement } from './entitlement.js';
import { applyPlanToFeatureConfig } from './licenceCheck.js';
import { checkLicenceToken } from './licenceToken.js';
import { recomputeSupplierAccounts } from './supplierAccounts.js';
import { cloudFeatureName } from './cloudJoin.js';
import { ApiError, generateId } from '../utils/helpers.js';

const { BRANCH, LOCAL } = SYNC_WRITERS;

// A PC sends at most 500 changes a batch (services/cloudSync.js)
export const MAX_CHANGES = 1000;

// Why a change was refused (sync_refusals.reason)
export const REFUSALS = Object.freeze({
  UNKNOWN_TABLE: 'UNKNOWN_TABLE',
  LOCAL_TABLE: 'LOCAL_TABLE',
  BAD_CHANGE: 'BAD_CHANGE',
  OTHER_BRANCH: 'OTHER_BRANCH',
  PARENT_NOT_FOUND: 'PARENT_NOT_FOUND',
  BAD_VALUE: 'BAD_VALUE',
  NOT_SAVED: 'NOT_SAVED',
});

// How many refused changes an answer lists (all are recorded)
const ANSWER_REFUSALS = 50;
const MESSAGE_LENGTH = 500;
const CHUNK = 500;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isSeq = (value) => Number.isSafeInteger(value) && value >= 0;

function validTime(value) {
  if (typeof value !== 'string' || !value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

function parseJson(text) {
  if (typeof text !== 'string' || !text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// The batch's shape

function checkBatch(body) {
  const bad = (message) => new ApiError(400, 'VALIDATION_ERROR', message);
  if (!isObject(body)) throw bad('Send the changes as JSON');
  const { fromSeq, toSeq, sentAt, schema, changes } = body;
  if (!isSeq(fromSeq) || !isSeq(toSeq) || fromSeq > toSeq) throw bad('fromSeq and toSeq must be whole numbers, fromSeq no more than toSeq');
  if (validTime(sentAt) === null) throw bad('sentAt must be the time the PC sent the changes');
  if (typeof schema !== 'string' || !schema) throw bad("schema must name the PC's last migration");
  if (!Array.isArray(changes)) throw bad('changes must be a list');
  if (changes.length > MAX_CHANGES) throw bad(`Send at most ${MAX_CHANGES} changes at a time`);
  if (body.licence !== undefined && body.licence !== null && !isObject(body.licence)) throw bad('licence must be { token }');
  return { fromSeq, toSeq, sentAt, schema, changes };
}

// ---------------------------------------------------------------------------
// The licence

/**
 * The PC's signed licence, kept when it is a newer lease of the cloud's
 * licence (any PC's: the cloud server takes the main PC's licence). A whole
 * plan in it is applied to the pharmacy's features as a licence check would.
 * { outcome: none | no_licence | renewed | kept | <checkLicenceToken reason> }
 */
export async function renewLicence(conn, organizationId, licence, { at = new Date() } = {}) {
  const token = isObject(licence) && typeof licence.token === 'string' ? licence.token : '';
  if (!token) return { outcome: 'none' };
  return conn.transaction(async (trx) => {
    const current = await activeLicence(trx, organizationId).forUpdate();
    if (!current) return { outcome: 'no_licence' };
    const check = checkLicenceToken(token, { licenseKey: current.license_key, anyDevice: true, now: at });
    if (!check.valid) return { outcome: check.reason };
    const stored = checkLicenceToken(current.licence_token, { licenseKey: current.license_key, anyDevice: true, now: at });
    const issued = Date.parse(check.claims.iat);
    const storedIssued = stored.claims ? Date.parse(stored.claims.iat) : NaN;
    if (Number.isFinite(storedIssued) && issued <= storedIssued) return { outcome: 'kept' };

    const { claims } = check;
    const stamp = at.toISOString();
    const update = { licence_token: token, updated_at: stamp };
    if (typeof claims.tier === 'string' && claims.tier) update.tier = claims.tier.toLowerCase();
    const planSource = claims.plan || claims.tier;
    const planCode = typeof planSource === 'string' && planSource ? planSource.toLowerCase().slice(0, 100) : current.plan_code;
    if (planCode) update.plan_code = planCode;
    if (claims.exp === null || validTime(claims.exp) !== null) {
      update.expires_at = claims.exp === null ? null : new Date(validTime(claims.exp)).toISOString();
    }
    const planKnown = isCompletePlan(claims.features);
    let changed = false;
    if (planKnown) {
      update.features = JSON.stringify(toAppFeatures(claims.features));
      update.limits = JSON.stringify(planLimits(claims.features));
      const applied = await applyPlanToFeatureConfig(trx, {
        organizationId,
        plan: toAppFeatures(claims.features),
        source: 'licence',
        licenceId: current.id,
        planCode,
        fallbackPrevious: parseJson(current.features),
        at: stamp,
      });
      changed = applied.changed;
    }
    await trx('licenses').where('id', current.id).update(update);
    if (update.tier) {
      await trx('organizations').where('id', organizationId).update({ subscription_tier: update.tier, updated_at: stamp });
    }
    return { outcome: 'renewed', planCode, changed };
  });
}

// ---------------------------------------------------------------------------
// Reading what the cloud has

// Column -> PostgreSQL type, per pharmacy's database and table. A pharmacy's
// columns change only when its migrations run, before its first request
const columnTypeCache = new Map();

async function columnTypes(trx, pharmacyCode, table) {
  const cacheKey = `${pharmacyCode}\u0000${table}`;
  if (!columnTypeCache.has(cacheKey)) {
    const rows = await trx.raw(
      'SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ?',
      [table]
    );
    columnTypeCache.set(cacheKey, new Map(rows.map((row) => [row.column_name, row.data_type])));
  }
  return columnTypeCache.get(cacheKey);
}

/** For tests that change a table's columns */
export function forgetColumnTypesForTests() {
  columnTypeCache.clear();
}

/**
 * The latest time each row was changed on the cloud by anyone but this PC: Map rowKey -> changed_at.
 * Pruning keeps what this reads: each row's newest entry by changed_at of each origin
 * (services/outboxPruning.js).
 */
async function latestOtherChanges(trx, table, rowKeys, origin) {
  const latest = new Map();
  const keys = [...new Set(rowKeys)];
  for (let i = 0; i < keys.length; i += CHUNK) {
    const rows = await trx('sync_outbox')
      .where('table_name', table)
      .whereIn('row_key', keys.slice(i, i + CHUNK))
      .where((query) => query.whereNull('origin').orWhereNot('origin', origin))
      .groupBy('row_key')
      .select('row_key', trx.raw('MAX(changed_at) AS changed_at'));
    for (const row of rows) latest.set(row.row_key, row.changed_at);
  }
  return latest;
}

// ---------------------------------------------------------------------------
// Checking one change

function refusal(reason, message) {
  return { refused: { reason, message: String(message).slice(0, MESSAGE_LENGTH) } };
}

/** A change's shape: { table, key (strings), op, row, changedAt } or a refusal */
function readChange(change) {
  if (!isObject(change)) return refusal(REFUSALS.BAD_CHANGE, 'A change must be an object');
  const { table, key, op, row, changedAt } = change;
  const rules = typeof table === 'string' ? SYNC_TABLES[table] : undefined;
  if (!rules) return refusal(REFUSALS.UNKNOWN_TABLE, `The cloud doesn't know the table ${String(table).slice(0, 100)}`);
  if (rules.writer === LOCAL) return refusal(REFUSALS.LOCAL_TABLE, `${table} stays on each PC`);
  const columns = keyColumns(table);
  if (
    !Array.isArray(key) ||
    key.length !== columns.length ||
    key.some((part) => !(typeof part === 'string' && part) && !Number.isSafeInteger(part))
  ) {
    return refusal(REFUSALS.BAD_CHANGE, `${table}: the row's key must be [${columns.join(', ')}]`);
  }
  if (op !== 'upsert' && op !== 'delete') return refusal(REFUSALS.BAD_CHANGE, `${table}: op must be upsert or delete`);
  if (validTime(changedAt) === null) return refusal(REFUSALS.BAD_CHANGE, `${table}: changedAt must be a time`);
  const text = key.map(String);
  if (op === 'upsert') {
    if (!isObject(row)) return refusal(REFUSALS.BAD_CHANGE, `${table}: an upsert needs the row`);
    if (columns.some((column, i) => row[column] === null || row[column] === undefined || String(row[column]) !== text[i])) {
      return refusal(REFUSALS.BAD_CHANGE, `${table}: the row's key doesn't match its key columns`);
    }
  }
  return { table, rules, key: text, op, row: op === 'upsert' ? row : null, changedAt };
}

/** The row's values in the cloud's column types (the PC's own columns left out), or a refusal */
function rowValues(table, rules, row, types, organizationId) {
  const values = {};
  for (const [column, value] of Object.entries(row)) {
    if (isLocalColumn(table, column)) continue;
    const type = types.get(column);
    if (!type) return refusal(REFUSALS.BAD_VALUE, `${table}.${column} isn't a column the cloud has`);
    try {
      values[column] = toColumnType(value, type, `${table}.${column}`);
    } catch (error) {
      if (error instanceof MigrateError) return refusal(REFUSALS.BAD_VALUE, error.message);
      throw error;
    }
  }
  if (types.has('organization_id') && 'organization_id' in values && values.organization_id !== organizationId) {
    return refusal(REFUSALS.BAD_VALUE, `${table}: the row is another pharmacy's`);
  }
  return { values };
}

const isLocalSetting = (rules, row) => Boolean(rules.localKeys && row && rules.localKeys.values.includes(row[rules.localKeys.column]));

// ---------------------------------------------------------------------------
// Taking a batch

/**
 * Take a batch of a PC's changes into the pharmacy's database (conn).
 * device: the directory's devices row of the PC (its branch_ids say which
 * branches' records it writes). It is refused (401 DEVICE_NOT_LINKED) once
 * its token stopped working (support freed the PC meanwhile; stillLinked:
 * the directory's check, or a test's). Resolves to the answer for the PC:
 * { acked, duplicate, applied, older, ignored, refused: [...], refusedCount,
 *   refusedTotal, licence: { outcome }, serverTime }.
 */
/** 403 CLOUD_NOT_IN_PLAN unless the pharmacy's plan (its main PC's licence) includes Cloud Sync */
export async function assertCloudSyncPlan(conn, organizationId) {
  const entitled = await entitlement(conn, organizationId, { anyDevice: true });
  if (entitled.features?.[FEATURE_MODULES.CLOUD_SYNC] !== true) {
    throw new ApiError(
      403,
      'CLOUD_NOT_IN_PLAN',
      `${cloudFeatureName()} isn't included in this pharmacy's plan (its main PC's licence). Settings > License shows the plans that include it.`
    );
  }
}

export async function receivePush(conn, { pharmacyCode, organizationId, device, body, at = new Date(), stillLinked }) {
  const batch = checkBatch(body);
  const licence = await renewLicence(conn, organizationId, body.licence, { at });

  await assertCloudSyncPlan(conn, organizationId);
  if (!knowsMigration(batch.schema)) {
    throw new ApiError(409, 'CLOUD_NEEDS_UPDATE', "The cloud doesn't have this version of Adurofie yet. Your changes stay on this PC and are sent once it has.");
  }

  const origin = String(device.device_id);
  const branchIds = new Set(parseJson(device.branch_ids) || []);
  const serverNow = at.getTime();
  const clockOffset = serverNow - validTime(batch.sentAt);
  const stamp = at.toISOString();

  const result = await withOrigin(conn, origin, async (trx) => {
    // Its row, with the branches it writes for (the cloud's guards read them),
    // while its token still works (support may have freed it meanwhile)
    await keepLinkedPcBranches(trx, device, { at: stamp, stillLinked });
    const state = await trx('sync_devices').where('device_id', origin).forUpdate().first();
    const lastSeq = Number(state.last_seq) || 0;
    if (batch.changes.length && batch.toSeq <= lastSeq) {
      await trx('sync_devices').where('device_id', origin).update({ last_push_at: stamp, updated_at: stamp });
      return { acked: lastSeq, duplicate: true, applied: 0, older: 0, ignored: 0, refused: [], refusedTotal: Number(state.refused_count) || 0 };
    }

    // 1. Each change's shape
    const items = batch.changes.map((change, index) => {
      const read = readChange(change);
      return read.refused ? { index, change, ...read } : { index, change, ...read, rowKey: JSON.stringify(read.key) };
    });
    const valid = items.filter((item) => !item.refused);

    // 2. What the cloud has: each row, and the parents of branch records
    const byTable = groupBy(valid, (item) => item.table);
    const existing = new Map();
    for (const [table, list] of byTable) existing.set(table, await readRowsByKey(trx, table, list.map((item) => item.key)));

    // Parents sent in this batch (the last upsert of each), then the cloud's
    const batchParents = new Map();
    for (const item of valid) {
      if (item.op === 'upsert') batchParents.set(`${item.table}\u0000${item.key[0]}`, item.row);
    }
    const parentIds = new Map();
    for (const item of valid) {
      const branchOf = item.rules.branchOf;
      if (item.rules.writer !== BRANCH || !branchOf?.parent) continue;
      const before = existing.get(item.table).get(item.rowKey);
      for (const source of [item.row, before]) {
        const id = source?.[branchOf.column];
        if (id === null || id === undefined) continue;
        if (!parentIds.has(branchOf.parent)) parentIds.set(branchOf.parent, new Set());
        parentIds.get(branchOf.parent).add(String(id));
      }
    }
    const cloudParents = new Map();
    for (const [table, ids] of parentIds) {
      cloudParents.set(table, await readRowsByKey(trx, table, [...ids].map((id) => [id])));
    }
    const parentRow = (table, id) =>
      batchParents.get(`${table}\u0000${id}`) || cloudParents.get(table)?.get(JSON.stringify([String(id)])) || null;

    // The later change wins for every table but a branch's own records
    const laterWins = valid.filter((item) => item.rules.writer !== BRANCH);
    const latest = new Map();
    for (const [table, list] of groupBy(laterWins, (item) => item.table)) {
      latest.set(table, await latestOtherChanges(trx, table, list.map((item) => item.rowKey), origin));
    }

    // 3. Check, then save, each change in turn
    const counts = { applied: 0, older: 0, ignored: 0 };
    const refused = [];
    const supplierIds = new Set();
    const refuse = (item, reason, message) => refused.push({ item, reason, message: String(message).slice(0, MESSAGE_LENGTH) });

    // A branch record's branch: its own column, or its parent's (null: none)
    const branchOfRow = (item, row) => {
      const branchOf = item.rules.branchOf;
      if (!row) return { branch: null };
      if (!branchOf.parent) return { branch: row[branchOf.column] ?? null };
      const parentId = row[branchOf.column];
      if (parentId === null || parentId === undefined) return { branch: null };
      const parent = parentRow(branchOf.parent, parentId);
      if (!parent) return { missing: `${item.table}: its ${branchOf.parent} row ${String(parentId).slice(0, 64)} isn't on the cloud or in this batch` };
      return { branch: parent.branch_id ?? null };
    };

    for (const item of items) {
      if (item.refused) {
        refused.push({ item, reason: item.refused.reason, message: item.refused.message });
        continue;
      }
      const before = existing.get(item.table).get(item.rowKey) || null;

      // Settings rows each PC keeps for itself
      if (isLocalSetting(item.rules, item.row) || isLocalSetting(item.rules, before)) {
        counts.ignored += 1;
        continue;
      }
      // Deleting a row the cloud doesn't have: nothing to do
      if (item.op === 'delete' && !before) {
        counts.applied += 1;
        continue;
      }

      if (item.rules.writer === BRANCH) {
        let problem = null;
        for (const row of [item.row, before]) {
          const found = branchOfRow(item, row);
          if (found.missing) {
            problem = [REFUSALS.PARENT_NOT_FOUND, found.missing];
            break;
          }
          if (found.branch !== null && !branchIds.has(String(found.branch))) {
            problem = [REFUSALS.OTHER_BRANCH, `${item.table}: the row is another branch's, which this PC doesn't write for`];
            break;
          }
        }
        if (problem) {
          refuse(item, ...problem);
          continue;
        }
      }

      const correctedAt = new Date(Math.min(serverNow, validTime(item.changedAt) + clockOffset)).toISOString();
      if (item.rules.writer !== BRANCH) {
        const other = latest.get(item.table)?.get(item.rowKey);
        if (other && other > correctedAt) {
          counts.older += 1;
          continue;
        }
      }

      let values = null;
      if (item.op === 'upsert') {
        const types = await columnTypes(trx, pharmacyCode, item.table);
        const converted = rowValues(item.table, item.rules, item.row, types, organizationId);
        if (converted.refused) {
          refuse(item, converted.refused.reason, converted.refused.message);
          continue;
        }
        values = converted.values;
      }

      const columns = keyColumns(item.table);
      const where = Object.fromEntries(columns.map((column) => [column, before ? before[column] : values[column]]));
      try {
        await trx.transaction(async (sp) => {
          await setChangeTime(sp, correctedAt);
          if (item.op === 'delete') {
            await sp(item.table).where(where).del();
          } else {
            const others = Object.keys(values).filter((column) => !columns.includes(column));
            const insert = sp(item.table).insert(values).onConflict(columns);
            await (others.length ? insert.merge(others) : insert.ignore());
          }
        });
      } catch (error) {
        refuse(item, REFUSALS.NOT_SAVED, error?.message || 'The cloud could not save it');
        continue;
      }
      counts.applied += 1;

      // The suppliers whose balances this changes
      if (item.table === 'suppliers') supplierIds.add(item.key[0]);
      if (item.table === 'supplier_invoices' || item.table === 'supplier_payments') {
        for (const row of [values, before]) if (row?.supplier_id) supplierIds.add(String(row.supplier_id));
      }
    }
    await setChangeTime(trx, null);

    if (supplierIds.size) await recomputeSupplierAccounts(trx, organizationId, [...supplierIds]);

    for (const { item, reason, message } of refused) {
      const change = isObject(item.change) ? item.change : {};
      await trx('sync_refusals').insert({
        id: generateId(),
        device_id: origin,
        table_name: String(change.table ?? '').slice(0, 100),
        row_key: Array.isArray(change.key) ? JSON.stringify(change.key).slice(0, 1000) : '',
        op: String(change.op ?? '').slice(0, 20),
        reason,
        message,
        row_data: isObject(change.row) ? JSON.stringify(change.row) : null,
        changed_at: typeof change.changedAt === 'string' ? change.changedAt.slice(0, 40) : null,
        received_at: stamp,
      });
    }

    const refusedTotal = (Number(state.refused_count) || 0) + refused.length;
    await trx('sync_devices')
      .where('device_id', origin)
      .update({ last_seq: Math.max(lastSeq, batch.toSeq), refused_count: refusedTotal, last_push_at: stamp, updated_at: stamp });

    return {
      acked: Math.max(lastSeq, batch.toSeq),
      duplicate: false,
      ...counts,
      refused: refused.map(({ item, reason, message }) => ({
        table: isObject(item.change) ? item.change.table ?? null : null,
        key: isObject(item.change) && Array.isArray(item.change.key) ? item.change.key : null,
        reason,
        message,
      })),
      refusedTotal,
    };
  });

  return {
    acked: result.acked,
    duplicate: result.duplicate,
    applied: result.applied,
    older: result.older,
    ignored: result.ignored,
    refusedCount: result.refused.length,
    refused: result.refused.slice(0, ANSWER_REFUSALS),
    refusedTotal: result.refusedTotal,
    licence,
    serverTime: stamp,
  };
}

function groupBy(list, keyOf) {
  const groups = new Map();
  for (const item of list) {
    const key = keyOf(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
}
