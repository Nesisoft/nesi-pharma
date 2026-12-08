/**
 * Saving the cloud's changes on a joined PC (cloud phase 3 step 4; roadmap
 * section 8). services/cloudSync.js fetches them after each send
 * (GET /api/v1/sync/pull, services/syncPull.js on the cloud) and hands them
 * here: the shared records changed on the cloud's web pages or at another
 * branch (customers, suppliers, staff, store credit, and products, packs,
 * categories, the pharmacy's details and settings), each row as it is now.
 *
 * In one transaction, with the cursor the cloud gave:
 * - each change is saved without being recorded (applying = 1: it came from
 *   elsewhere, so it isn't sent back), in a savepoint of its own: one this PC
 *   can't save (a unique value taken here) is skipped and kept in
 *   sync_refusals for Adurofie support, as the cloud does with a PC's; the
 *   rest go in;
 * - the later change wins: a row this PC changed after the cloud's change
 *   (its own change not yet sent) is left as it is, and its change goes up
 *   and wins there too. This PC's times are corrected by its clock's
 *   difference from the cloud's;
 * - a row's columns this PC doesn't have (a cloud newer than this PC) are
 *   left out, and its own columns (sign-in counters) stay;
 * - then, recorded and sent up like any change made here: a recall that
 *   came down holds this PC's batches of that batch number (released when it
 *   comes back closed with release_on_close), a pack removed takes this
 *   PC's branch prices of it along, and staff deactivated or whose password
 *   changed elsewhere are signed out here.
 */
import { SYNC_TABLES, keyColumns, isLocalColumn, comesDown } from '../sync/syncTables.js';
import { readRowsByKey } from '../sync/rowsByKey.js';
import { tableColumns } from '../sync/changeCapture.js';
import { holdBatch, releaseBatch } from './batchHolds.js';
import { generateId, now } from '../utils/helpers.js';

// Why this PC didn't save one of the cloud's changes (sync_refusals.reason)
export const FETCH_REFUSALS = Object.freeze({
  BAD_CHANGE: 'BAD_CHANGE',
  NOT_SHARED: 'NOT_SHARED',
  NOT_SAVED: 'NOT_SAVED',
});

// sync_refusals.device_id of the cloud's changes refused on a PC
export const FROM_CLOUD = 'cloud';
// The user agent of what this PC does for a change that came down
const SYNC_AGENT = 'Adurofie cloud sync';
const MESSAGE_LENGTH = 500;
const CHUNK = 500;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isLocalSetting = (rules, row) => Boolean(rules.localKeys && row && rules.localKeys.values.includes(row[rules.localKeys.column]));

function refusal(reason, message) {
  return { refused: { reason, message: String(message).slice(0, MESSAGE_LENGTH) } };
}

/** A change as sent: { table, rules, key, rowKey, op, row, changedAt } or a refusal */
function readChange(change) {
  if (!isObject(change)) return refusal(FETCH_REFUSALS.BAD_CHANGE, 'A change must be an object');
  const { table, key, op, row, changedAt } = change;
  const rules = typeof table === 'string' ? SYNC_TABLES[table] : undefined;
  if (!rules) return refusal(FETCH_REFUSALS.BAD_CHANGE, `This PC doesn't know the table ${String(table).slice(0, 100)}`);
  if (!comesDown(table)) return refusal(FETCH_REFUSALS.NOT_SHARED, `${table} isn't shared from the cloud`);
  const columns = keyColumns(table);
  if (!Array.isArray(key) || key.length !== columns.length || key.some((part) => part === null || part === undefined || part === '')) {
    return refusal(FETCH_REFUSALS.BAD_CHANGE, `${table}: the row's key must be [${columns.join(', ')}]`);
  }
  if (op !== 'upsert' && op !== 'delete') return refusal(FETCH_REFUSALS.BAD_CHANGE, `${table}: op must be upsert or delete`);
  if (!Number.isFinite(Date.parse(changedAt))) return refusal(FETCH_REFUSALS.BAD_CHANGE, `${table}: changedAt must be a time`);
  const text = key.map(String);
  if (op === 'upsert') {
    if (!isObject(row)) return refusal(FETCH_REFUSALS.BAD_CHANGE, `${table}: an upsert needs the row`);
    if (columns.some((column, i) => row[column] === null || row[column] === undefined || String(row[column]) !== text[i])) {
      return refusal(FETCH_REFUSALS.BAD_CHANGE, `${table}: the row's key doesn't match its key columns`);
    }
  }
  return { table, rules, key: text, rowKey: JSON.stringify(text), op, row: op === 'upsert' ? row : null, changedAt };
}

/** The latest time this PC changed each row and hasn't sent it yet: Map rowKey -> changed_at */
async function unsentChanges(trx, table, rowKeys) {
  const latest = new Map();
  const keys = [...new Set(rowKeys)];
  for (let i = 0; i < keys.length; i += CHUNK) {
    const rows = await trx('sync_outbox')
      .where('table_name', table)
      .whereIn('row_key', keys.slice(i, i + CHUNK))
      .groupBy('row_key')
      .select('row_key', trx.raw('MAX(changed_at) AS changed_at'));
    for (const row of rows) latest.set(row.row_key, row.changed_at);
  }
  return latest;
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

// --- What follows a change, recorded ------------------------------------------

/**
 * Recalls that came down: an open one holds this PC's batches of its product
 * and batch number (one held by hand is taken over, as when it is recorded
 * here); a closed one that released its batches releases this PC's
 */
async function followRecalls(trx, recalls, branchIds) {
  const counts = { held: 0, released: 0 };
  const inBranches = (query) => (branchIds.length ? query.whereIn('i.branch_id', branchIds) : query);
  for (const recall of recalls) {
    if (recall.status === 'open') {
      const actor = { userId: recall.created_by, organizationId: recall.organization_id, ip: null, userAgent: SYNC_AGENT };
      const reason = `Recall ${recall.recall_number}: ${recall.reason}`;
      const batches = await inBranches(
        trx('inventory as i')
          .join('products as p', 'i.product_id', 'p.id')
          .where('i.product_id', recall.product_id)
          .where('i.batch_number', recall.batch_number)
          .where((query) => query.whereNull('i.recall_id').orWhereNot('i.recall_id', recall.id))
      ).select('i.*', 'p.name as product_name');
      for (const batch of batches) {
        if (batch.hold_status) {
          await trx('inventory').where({ id: batch.id }).update({ recall_id: recall.id, hold_reason: reason, updated_at: now() });
          counts.held += 1;
        } else if (await holdBatch(trx, actor, batch, { reason, recallId: recall.id })) {
          counts.held += 1;
        }
      }
    } else if (recall.status === 'closed' && Number(recall.release_on_close) === 1) {
      const actor = { userId: recall.closed_by || recall.created_by, organizationId: recall.organization_id, ip: null, userAgent: SYNC_AGENT };
      const batches = await inBranches(
        trx('inventory as i').join('products as p', 'i.product_id', 'p.id').where('i.recall_id', recall.id).whereNotNull('i.hold_status')
      ).select('i.*', 'p.name as product_name');
      for (const batch of batches) {
        if (await releaseBatch(trx, actor, batch, { notes: `Recall ${recall.recall_number} closed`, ignoreRecall: true })) counts.released += 1;
      }
    }
  }
  return counts;
}

const truthy = (value) => value === true || Number(value) === 1;

// --- Saving a batch -----------------------------------------------------------

/**
 * Save the cloud's answer on this PC (conn), if this PC's data is still
 * where it was when it asked (sentCursor; joinId: the link's). branchIds:
 * the branches this PC writes for (recall holds touch only theirs).
 * Resolves to { outcome: 'saved' | 'moved' | 'restored', applied, older,
 * ignored, refused: [{ table, key, reason, message }], held, released }.
 */
export async function applyCloudChanges(conn, { changes, cursor, sentCursor = '', serverTime, at = new Date(), branchIds = [], joinId = null }) {
  const cloudNow = Date.parse(serverTime);
  const offset = Number.isFinite(cloudNow) ? cloudNow - at.getTime() : 0;
  const stamp = at.toISOString();

  return conn.transaction(async (trx) => {
    const state = await trx('sync_state').where('id', 1).first('join_id', 'pull_cursor');
    if (!state) return { outcome: 'restored' };
    if (joinId && state.join_id !== joinId) return { outcome: 'restored' };
    if ((state.pull_cursor || '') !== (sentCursor || '')) return { outcome: 'moved' };
    await trx('sync_state').where('id', 1).update({ applying: 1 });

    const items = (Array.isArray(changes) ? changes : []).map((change) => ({ change, ...readChange(change) }));
    const valid = items.filter((item) => !item.refused);
    const byTable = groupBy(valid, (item) => item.table);
    const columnsOf = new Map();
    const existing = new Map();
    const unsent = new Map();
    for (const [table, list] of byTable) {
      columnsOf.set(table, new Set(await tableColumns(trx, table)));
      existing.set(table, await readRowsByKey(trx, table, list.map((item) => item.key)));
      unsent.set(table, await unsentChanges(trx, table, list.map((item) => item.rowKey)));
    }

    const counts = { applied: 0, older: 0, ignored: 0 };
    const refused = [];
    const done = [];
    for (const item of items) {
      if (item.refused) {
        refused.push({ item, ...item.refused });
        continue;
      }
      const before = existing.get(item.table).get(item.rowKey) || null;
      if (isLocalSetting(item.rules, item.row) || isLocalSetting(item.rules, before)) {
        counts.ignored += 1;
        continue;
      }
      const mine = unsent.get(item.table).get(item.rowKey);
      if (mine && Date.parse(mine) + offset > Date.parse(item.changedAt)) {
        counts.older += 1;
        continue;
      }

      const keys = keyColumns(item.table);
      let values = null;
      if (item.op === 'upsert') {
        const columns = columnsOf.get(item.table);
        values = {};
        for (const [column, value] of Object.entries(item.row)) {
          if (columns.has(column) && !isLocalColumn(item.table, column)) values[column] = value;
        }
      }
      try {
        await trx.transaction(async (sp) => {
          if (item.op === 'delete') {
            await sp(item.table).where(Object.fromEntries(keys.map((column, i) => [column, item.key[i]]))).del();
          } else {
            const others = Object.keys(values).filter((column) => !keys.includes(column));
            const insert = sp(item.table).insert(values).onConflict(keys);
            await (others.length ? insert.merge(others) : insert.ignore());
          }
        });
      } catch (error) {
        refused.push({ item, reason: FETCH_REFUSALS.NOT_SAVED, message: String(error?.message || 'This PC could not save it').slice(0, MESSAGE_LENGTH) });
        continue;
      }
      counts.applied += 1;
      done.push({ table: item.table, op: item.op, key: item.key, before, values });
    }

    for (const { item, reason, message } of refused) {
      const change = isObject(item.change) ? item.change : {};
      await trx('sync_refusals').insert({
        id: generateId(),
        device_id: FROM_CLOUD,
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

    // Where this PC has the cloud's changes up to; from here on its writes
    // are recorded again
    await trx('sync_state').where('id', 1).update({ applying: 0, pull_cursor: cursor, updated_at: stamp });

    // Staff deactivated, removed or given a new password elsewhere: signed out here
    const signOut = done
      .filter((entry) => entry.table === 'users')
      .filter(({ op, before, values }) => op === 'delete' || !truthy(values.is_active ?? 1) || (before && values.password_hash !== undefined && values.password_hash !== before.password_hash))
      .map((entry) => entry.key[0]);
    if (signOut.length) await trx('sessions').whereIn('user_id', signOut).del();

    // A pack removed takes this PC's branch prices of it along
    const packsGone = done.filter((entry) => entry.table === 'product_packs' && entry.op === 'delete').map((entry) => entry.key[0]);
    if (packsGone.length) await trx('branch_pack_prices').whereIn('pack_id', packsGone).del();

    const recalls = done.filter((entry) => entry.table === 'recalls' && entry.op === 'upsert').map((entry) => ({ ...entry.before, ...entry.values }));
    const followed = recalls.length ? await followRecalls(trx, recalls, (branchIds || []).map(String)) : { held: 0, released: 0 };

    return {
      outcome: 'saved',
      ...counts,
      refused: refused.map(({ item, reason, message }) => ({
        table: isObject(item.change) ? item.change.table ?? null : null,
        key: isObject(item.change) && Array.isArray(item.change.key) ? item.change.key : null,
        reason,
        message,
      })),
      ...followed,
    };
  });
}
