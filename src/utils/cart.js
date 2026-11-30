import { toPesewas, fromPesewas, multiply, percentOf, sum } from './money';

/**
 * Pure POS cart operations. Each takes the current cart and returns a new array without
 * mutating the old one, so the POS can apply them as `setCartItems(prev => ...)` updaters
 * and never work from a stale copy of the cart.
 *
 * A cart line is a product plus the batch it is sold from (`inventory_id`,
 * `batch_number`, batch `price` and `stock`).
 */

/** Identity of a cart line: the inventory batch, or the product when there is none. */
export const cartLineKey = (productId, batch) =>
    batch?.inventory_id ?? `${productId}:${batch?.batch_number ?? ''}`;

const lineKeyOf = (item) => cartLineKey(item.id, item);

/**
 * Add `quantity` of `product` from `batch` (or from the product itself when `batch` is
 * null). Repeat adds of the same batch increase that line's quantity.
 *
 * @returns {{ items: Array, status: 'added' | 'increased' | 'insufficient_stock' }}
 *   `items` is the unchanged cart when the batch doesn't have enough stock.
 */
export function addCartLine(items, product, batch, quantity = 1) {
    const key = cartLineKey(product.id, batch);
    const stock = Number(batch ? batch.stock : product.stock) || 0;
    const index = items.findIndex((item) => lineKeyOf(item) === key);

    if (index >= 0) {
        const newQuantity = items[index].quantity + quantity;
        if (newQuantity > stock) return { items, status: 'insufficient_stock' };
        return {
            items: items.map((item, i) => (i === index ? { ...item, quantity: newQuantity } : item)),
            status: 'increased',
        };
    }

    if (quantity > stock) return { items, status: 'insufficient_stock' };
    const line = batch
        ? {
            ...product,
            quantity,
            batch_number: batch.batch_number,
            expiry_date: batch.expiry_date,
            inventory_id: batch.inventory_id,
            price: batch.price,
            cost_price: batch.cost_price,
            stock: batch.stock, // stock of this batch, not the product total
        }
        : { ...product, quantity };
    return { items: [...items, line], status: 'added' };
}

/**
 * Add several batches of one product (each with its own `quantity`, as returned by the
 * batch selection modal) in one update.
 *
 * @returns {{ items: Array, added: Array, rejected: Array }} the batches that were added
 *   and the ones refused for lack of stock
 */
export function addCartBatches(items, product, batches) {
    const added = [];
    const rejected = [];
    const result = batches.reduce((cart, batch) => {
        const { items: next, status } = addCartLine(cart, product, batch, batch.quantity || 1);
        (status === 'insufficient_stock' ? rejected : added).push(batch);
        return next;
    }, items);
    return { items: result, added, rejected };
}

/**
 * The batches that cover `quantity` of a product, first expiry first (the
 * order the till's product list gives them), each with the `quantity` to take
 * from it; `short` is what its batches can't cover. Used to put what is left
 * of a prescription into the cart.
 *
 * @returns {{ batches: Array, short: number }}
 */
export function fefoBatchesFor(product, quantity) {
    const batches = [];
    let left = Number(quantity) || 0;
    for (const batch of product?.batches || []) {
        if (left <= 0) break;
        const take = Math.min(left, Number(batch.stock) || 0);
        if (take > 0) {
            batches.push({ ...batch, quantity: take });
            left -= take;
        }
    }
    return { batches, short: Math.max(0, left) };
}

/**
 * Set the quantity of the line at `index`. A quantity below 1 removes the line.
 *
 * @returns {{ items: Array, status: 'updated' | 'removed' | 'insufficient_stock' }}
 */
export function setCartLineQuantity(items, index, quantity) {
    if (!items[index]) return { items, status: 'updated' };
    if (quantity < 1) return { items: removeCartLine(items, index), status: 'removed' };
    if (quantity > (Number(items[index].stock) || 0)) return { items, status: 'insufficient_stock' };
    return {
        items: items.map((item, i) => (i === index ? { ...item, quantity } : item)),
        status: 'updated',
    };
}

export const removeCartLine = (items, index) => items.filter((_, i) => i !== index);

/** Merge restored (held) cart lines into the cart, adding quantities of matching lines. */
export function mergeCartLines(items, incoming) {
    return incoming.reduce((cart, newItem) => {
        const index = cart.findIndex((item) => lineKeyOf(item) === lineKeyOf(newItem));
        if (index < 0) return [...cart, newItem];
        return cart.map((item, i) =>
            i === index ? { ...item, quantity: item.quantity + newItem.quantity } : item
        );
    }, items);
}

/**
 * Cart totals in cedis, worked out in pesewas by the server's rules (each line price x
 * quantity to the pesewa, added up), so the total the till sends is the one the server
 * finds. The discount is an amount in cedis or a percentage of the subtotal; negative
 * discounts count as 0 and a discount never exceeds the subtotal.
 */
export function getCartTotals(items, discountValue = 0, discountType = 'amount') {
    const subtotal = sum(items.map((item) => {
        const price = toPesewas(item.price);
        return Number.isFinite(price) ? multiply(price, Number(item.quantity) || 0) : 0;
    }));
    const value = Math.max(0, parseFloat(discountValue) || 0);
    const discount = discountType === 'percentage' ? percentOf(subtotal, Math.min(value, 100)) : toPesewas(value);
    const discountAmount = Math.min(discount, subtotal);
    return {
        subtotal: fromPesewas(subtotal),
        discountAmount: fromPesewas(discountAmount),
        total: fromPesewas(subtotal - discountAmount),
    };
}
