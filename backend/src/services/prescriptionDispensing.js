/**
 * Dispensing prescriptions at the till (1.5.0, migration 043).
 *
 * Owner's decisions (to be confirmed by a pharmacist):
 * - A sale with prescription_id dispenses the prescription: each line of a
 *   product the prescription lists counts towards that item, never more
 *   than what is left of it (400 OVER_PRESCRIBED). No repeats: once every
 *   item is fully dispensed the prescription is 'dispensed'; part of it,
 *   'partial'.
 * - A pharmacist checks every dispensing: the seller when they are one,
 *   else a pharmacist's approval at the till (routes/sales.js). The sale
 *   records them (sales.pharmacist_approved_by).
 * - A prescription past its optional valid_until can't be dispensed (400
 *   PRESCRIPTION_EXPIRED), nor a cancelled or fully dispensed one (409).
 * - A refund of dispensed lines gives the quantities back to the
 *   prescription (whether or not the stock goes back on the shelf).
 * - Owner's decision (2026-12-11): a prescription is dispensed only at the
 *   branch that recorded it, an admin's till too (409
 *   PRESCRIPTION_OTHER_BRANCH). Branches sell offline, so only the
 *   prescription's own branch knows what is left of it: two branches
 *   dispensing it at once could hand out more than was prescribed. It is
 *   also how sync already works (a prescription is its branch's record and
 *   never reaches another branch's PC). The other branch records the paper
 *   prescription itself; a recorded move to another branch may come later.
 */
import { now, today, createAuditLog, ApiError } from '../utils/helpers.js';
import { roundQuantity } from './stockMovements.js';

export const PRESCRIPTION_STATUSES = ['pending', 'partial', 'dispensed', 'cancelled'];
export const OPEN_PRESCRIPTION = ['pending', 'partial'];

const left = (item) => roundQuantity(Number(item.quantity) - Number(item.quantity_dispensed || 0));

/** The status a prescription's items give: nothing dispensed, part, or all */
export function statusOfItems(items) {
  const dispensed = items.map((item) => Number(item.quantity_dispensed || 0));
  if (dispensed.every((value) => value <= 0)) return 'pending';
  return items.every((item) => left(item) <= 0) ? 'dispensed' : 'partial';
}

/** Is a prescription past its valid_until (a local day) on day `onDate`? */
export const isExpired = (prescription, onDate = today()) =>
  Boolean(prescription.valid_until) && String(prescription.valid_until).slice(0, 10) < onDate;

/** What the till says about a prescription another branch recorded (the app says the same) */
export const otherBranchMessage = (prescription, branchName) =>
  `Prescription ${prescription.prescription_number} was recorded at ${branchName || 'another branch'}: dispense it there, or record the paper prescription at this branch.`;

/**
 * Inside the sale's transaction: what the sale's priced lines dispense of
 * prescription `prescriptionId` at the sale's branch `branchId`. Returns
 * { prescription, allocations: [{ itemId, quantity }] }. Throws for a
 * prescription that can't be dispensed (another branch's, closed or past
 * its date), a line over what is left, or a sale with nothing on it.
 */
export async function planDispensing(trx, req, prescriptionId, lines, { branchId }) {
  const prescription = await trx('prescriptions').where({ id: String(prescriptionId), organization_id: req.organizationId }).first();
  if (!prescription) throw new ApiError(400, 'PRESCRIPTION_NOT_FOUND', 'That prescription is not one of your pharmacy\'s');
  if (prescription.branch_id !== branchId) {
    const branch = await trx('branches').where({ id: prescription.branch_id, organization_id: req.organizationId }).first('name');
    throw new ApiError(409, 'PRESCRIPTION_OTHER_BRANCH', otherBranchMessage(prescription, branch?.name));
  }
  if (prescription.status === 'cancelled') throw new ApiError(409, 'PRESCRIPTION_CANCELLED', `Prescription ${prescription.prescription_number} was cancelled`);
  if (prescription.status === 'dispensed') throw new ApiError(409, 'PRESCRIPTION_DISPENSED', `Prescription ${prescription.prescription_number} has been fully dispensed`);
  if (isExpired(prescription)) {
    throw new ApiError(400, 'PRESCRIPTION_EXPIRED', `Prescription ${prescription.prescription_number} was valid until ${String(prescription.valid_until).slice(0, 10)}`);
  }
  const items = await trx('prescription_items as pi')
    .join('products as p', 'pi.product_id', 'p.id')
    .where('pi.prescription_id', prescription.id)
    .orderBy('pi.id')
    .select('pi.*', 'p.name as product_name');
  const remaining = new Map(items.map((item) => [item.id, left(item)]));

  // Lines of the same product add up; they draw on that product's items in turn
  const wanted = new Map();
  for (const line of lines) wanted.set(line.product_id, roundQuantity((wanted.get(line.product_id) || 0) + Number(line.quantity)));
  const allocations = [];
  for (const [productId, quantity] of wanted) {
    const productItems = items.filter((item) => item.product_id === productId);
    if (productItems.length === 0) continue; // not prescribed: an ordinary line
    let toDispense = quantity;
    for (const item of productItems) {
      const take = Math.min(toDispense, remaining.get(item.id));
      if (take > 0) {
        allocations.push({ itemId: item.id, quantity: roundQuantity(take) });
        remaining.set(item.id, roundQuantity(remaining.get(item.id) - take));
        toDispense = roundQuantity(toDispense - take);
      }
    }
    if (toDispense > 0) {
      const stillLeft = roundQuantity(productItems.reduce((sum, item) => sum + Math.max(0, left(item)), 0));
      throw new ApiError(400, 'OVER_PRESCRIBED', `Only ${stillLeft} of ${productItems[0].product_name} ${stillLeft === 1 ? 'is' : 'are'} left on prescription ${prescription.prescription_number}`);
    }
  }
  if (allocations.length === 0) {
    throw new ApiError(400, 'NOT_ON_PRESCRIPTION', `None of these items is left to dispense on prescription ${prescription.prescription_number}`);
  }
  return { prescription, allocations };
}

async function refreshStatus(trx, prescriptionId) {
  const items = await trx('prescription_items').where('prescription_id', prescriptionId).select('quantity', 'quantity_dispensed');
  const status = statusOfItems(items);
  await trx('prescriptions').where({ id: prescriptionId }).whereIn('status', OPEN_PRESCRIPTION.concat('dispensed')).update({ status, updated_at: now() });
  return status;
}

/** Inside the sale's transaction, after the sale is saved: record what it dispensed */
export async function applyDispensing(trx, req, { prescription, allocations }, sale) {
  for (const { itemId, quantity } of allocations) {
    // Guarded: never past the prescribed quantity, even if two tills raced
    const changed = await trx('prescription_items')
      .where('id', itemId)
      .whereRaw('quantity - COALESCE(quantity_dispensed, 0) >= ?', [quantity - 1e-9])
      .update({ quantity_dispensed: trx.raw('COALESCE(quantity_dispensed, 0) + ?', [quantity]) });
    if (changed === 0) throw new ApiError(409, 'OVER_PRESCRIBED', `Prescription ${prescription.prescription_number} changed meanwhile: reload it and try again`);
  }
  const status = await refreshStatus(trx, prescription.id);
  await createAuditLog(trx, {
    organizationId: req.organizationId,
    userId: req.user.id,
    branchId: sale.branch_id,
    entityType: 'prescription',
    entityId: prescription.id,
    action: 'dispense',
    description: `Prescription ${prescription.prescription_number} dispensed with sale ${sale.sale_number} (${status === 'dispensed' ? 'fully' : 'in part'})`,
    newValues: { sale_number: sale.sale_number, status, items: allocations },
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  });
  return status;
}

/**
 * Inside a refund's transaction: give the refunded quantities of a
 * dispensing sale back to its prescription. returned: [{ product_id, quantity }]
 */
export async function undoDispensing(trx, prescriptionId, returned) {
  const items = await trx('prescription_items').where('prescription_id', prescriptionId).orderBy('id', 'desc');
  for (const { product_id: productId, quantity } of returned) {
    let toGive = Number(quantity);
    for (const item of items.filter((row) => row.product_id === productId)) {
      const give = Math.min(toGive, Number(item.quantity_dispensed || 0));
      if (give > 0) {
        await trx('prescription_items').where('id', item.id).update({ quantity_dispensed: roundQuantity(Number(item.quantity_dispensed) - give) });
        item.quantity_dispensed = roundQuantity(Number(item.quantity_dispensed) - give);
        toGive = roundQuantity(toGive - give);
      }
    }
  }
  return refreshStatus(trx, prescriptionId);
}
