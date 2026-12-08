/**
 * Batches on hold (quarantine) and recalls (1.5.0, migration 042).
 *
 * A held batch (inventory.hold_status = 'quarantined') is not sellable: the
 * till leaves it out (routes/sales.js), POST /sales refuses it, and it counts
 * neither as sellable stock (low stock, stock value: services/stockLevels.js)
 * nor in the FEFO list. It is still in stock: a stock take counts it,
 * disposing of it or returning it to the supplier works as for any batch.
 *
 * A batch is held by hand (POST /inventory/:id/hold, a reason), or by a
 * recall of its batch number, which holds it in every branch (owner's
 * decision). One held by an open recall is released only once the recall is
 * closed (closing can release them all). Since cloud phase 3 step 4, a
 * branch with its own PC holds and releases its batches there, when the
 * recall reaches it (services/cloudFetch.js): the cloud leaves them alone.
 *
 * Who did it (actor): { userId, organizationId, ip, userAgent }, from a
 * request (requestActor) or, for a recall that came from the cloud, the user
 * who recorded or closed it.
 */
import { now, createAuditLog, ApiError } from '../utils/helpers.js';

export const HELD = 'quarantined';

/** The actor of a signed-in request */
export function requestActor(req) {
  return { userId: req.user.id, organizationId: req.organizationId, ip: req.ip, userAgent: req.headers['user-agent'] };
}

// SQL: a batch (alias) that isn't held
export const notHeld = (alias) => `${alias}.hold_status IS NULL`;

/** Hold a batch row (as read in the transaction); returns whether it changed */
export async function holdBatch(trx, actor, batch, { reason, recallId = null }) {
  const changed = await trx('inventory')
    .where({ id: batch.id })
    .whereNull('hold_status')
    .update({ hold_status: HELD, hold_reason: reason, held_by: actor.userId, held_at: now(), recall_id: recallId, updated_at: now() });
  if (changed > 0) {
    await createAuditLog(trx, {
      organizationId: actor.organizationId,
      userId: actor.userId,
      branchId: batch.branch_id,
      entityType: 'inventory',
      entityId: batch.id,
      action: 'hold',
      description: `Batch ${batch.batch_number} of ${batch.product_name || 'a product'} put on hold: ${reason}`,
      newValues: { hold_status: HELD, reason, recall_id: recallId },
      ipAddress: actor.ip,
      userAgent: actor.userAgent,
    });
  }
  return changed > 0;
}

/** Release a held batch row; refused while an open recall holds it */
export async function releaseBatch(trx, actor, batch, { notes = null, ignoreRecall = false } = {}) {
  if (!batch.hold_status) throw new ApiError(409, 'NOT_ON_HOLD', 'This batch is not on hold');
  if (batch.recall_id && !ignoreRecall) {
    const recall = await trx('recalls').where({ id: batch.recall_id }).first('status', 'recall_number');
    if (recall?.status === 'open') {
      throw new ApiError(409, 'RECALL_OPEN', `Recall ${recall.recall_number} holds this batch: close the recall first, or dispose of the stock.`);
    }
  }
  const changed = await trx('inventory')
    .where({ id: batch.id, hold_status: batch.hold_status })
    .update({ hold_status: null, hold_reason: null, held_by: null, held_at: null, recall_id: null, updated_at: now() });
  if (changed > 0) {
    await createAuditLog(trx, {
      organizationId: actor.organizationId,
      userId: actor.userId,
      branchId: batch.branch_id,
      entityType: 'inventory',
      entityId: batch.id,
      action: 'release',
      description: `Batch ${batch.batch_number} of ${batch.product_name || 'a product'} released from hold${notes ? `: ${notes}` : ''}`,
      newValues: { hold_status: null, notes },
      ipAddress: actor.ip,
      userAgent: actor.userAgent,
    });
  }
  return changed > 0;
}
