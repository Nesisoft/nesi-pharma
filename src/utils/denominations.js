/**
 * Counting a drawer by notes and coins (1.5.0): the rules are the backend's
 * (backend/src/constants/denominations.js), shared like money.js.
 */
import { DENOMINATIONS, denominationTotal } from '../../backend/src/constants/denominations.js';

export { DENOMINATIONS };

/** A count as the server takes it: { id: pieces } for the boxes filled in */
export function countToSend(counts) {
  return Object.fromEntries(
    Object.entries(counts || {})
      .filter(([, value]) => String(value ?? '').trim() !== '')
      .map(([id, value]) => [id, Number(value)])
  );
}

/** The total of a count in pesewas */
export const countTotal = (counts) => denominationTotal(countToSend(counts));

/** "GHS 50 note x 2, 50p coin x 3" for a saved count */
export function describeCount(counts) {
  return DENOMINATIONS.filter((d) => Number(counts?.[d.id]) > 0)
    .map((d) => `${d.label} ${d.kind} x ${counts[d.id]}`)
    .join(', ');
}
