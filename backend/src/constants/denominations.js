/**
 * Ghana cedi notes and coins, for counting a till at closing (1.5.0).
 * Shared with the app (src/pages/CashReconciliation.jsx): no imports.
 *
 * A count is stored as { id: number of pieces } (cash_sessions.
 * closing_denominations); its total in pesewas is denominationTotal().
 * The 2 and 1 cedi notes and coins are counted apart (different drawers).
 */

export const DENOMINATIONS = Object.freeze([
  { id: 'n200', label: 'GHS 200', kind: 'note', pesewas: 20000 },
  { id: 'n100', label: 'GHS 100', kind: 'note', pesewas: 10000 },
  { id: 'n50', label: 'GHS 50', kind: 'note', pesewas: 5000 },
  { id: 'n20', label: 'GHS 20', kind: 'note', pesewas: 2000 },
  { id: 'n10', label: 'GHS 10', kind: 'note', pesewas: 1000 },
  { id: 'n5', label: 'GHS 5', kind: 'note', pesewas: 500 },
  { id: 'n2', label: 'GHS 2', kind: 'note', pesewas: 200 },
  { id: 'n1', label: 'GHS 1', kind: 'note', pesewas: 100 },
  { id: 'c2', label: 'GHS 2', kind: 'coin', pesewas: 200 },
  { id: 'c1', label: 'GHS 1', kind: 'coin', pesewas: 100 },
  { id: 'p50', label: '50p', kind: 'coin', pesewas: 50 },
  { id: 'p20', label: '20p', kind: 'coin', pesewas: 20 },
  { id: 'p10', label: '10p', kind: 'coin', pesewas: 10 },
  { id: 'p5', label: '5p', kind: 'coin', pesewas: 5 },
  { id: 'p1', label: '1p', kind: 'coin', pesewas: 1 },
]);

export const MAX_PIECES = 100000;

const BY_ID = new Map(DENOMINATIONS.map((denomination) => [denomination.id, denomination]));

/**
 * A count of notes and coins checked: { counts } with only the pieces
 * counted (whole numbers above 0), or { error } for an unknown note or a
 * count that is not a whole number from 0 to MAX_PIECES.
 */
export function readDenominations(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'The count of notes and coins must list each one with how many there are' };
  }
  const counts = {};
  for (const [id, value] of Object.entries(input)) {
    if (!BY_ID.has(id)) return { error: `Unknown note or coin "${id}"` };
    if (value === null || value === undefined || value === '') continue;
    const number = typeof value === 'number' ? value : Number(String(value).trim());
    if (!Number.isInteger(number) || number < 0 || number > MAX_PIECES) {
      return { error: `The number of ${BY_ID.get(id).label} ${BY_ID.get(id).kind}s must be a whole number from 0 to ${MAX_PIECES}` };
    }
    if (number > 0) counts[id] = number;
  }
  return { counts };
}

/** The total of a count in pesewas (unknown ids and bad counts count 0) */
export function denominationTotal(counts) {
  let total = 0;
  for (const [id, value] of Object.entries(counts || {})) {
    const denomination = BY_ID.get(id);
    const number = Number(value);
    if (denomination && Number.isInteger(number) && number > 0) total += denomination.pesewas * number;
  }
  return total;
}
