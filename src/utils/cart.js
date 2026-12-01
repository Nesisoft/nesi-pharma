import { toPesewas, fromPesewas, multiply, percentOf, sum } from './money';
import { packPriceCedis } from './packSizes';

/**
 * Pure POS cart operations. Each takes the current cart and returns a new array without
 * mutating the old one, so the POS can apply them as `setCartItems(prev => ...)` updaters
 * and never work from a stale copy of the cart.
 *
 * A cart line is a product plus the batch it is sold from (`inventory_id`,
 * `batch_number`, batch `stock` in the product's smallest unit) and the unit it is
 * sold in (`pack`: one of the product's packs, or null for the smallest unit).
 * `quantity` counts that unit, `price` is the price of one of it and `base_price`
 * the batch's price of one smallest unit. Lines of the same batch share its stock.
 */

/**
 * Identity of a cart line: the inventory batch (or the product when there is none),
 * and the pack it is sold in.
 */
export const cartLineKey = (productId, batch, packId = null) => {
    const batchKey = batch?.inventory_id ?? `${productId}:${batch?.batch_number ?? ''}`;
    return packId ? `${batchKey}#${packId}` : batchKey;
};

const lineKeyOf = (item) => cartLineKey(item.id, item, item.pack?.id);
const batchKeyOf = (item) => cartLineKey(item.id, item);
const sizeOf = (pack) => (pack ? Number(pack.size) || 1 : 1);

/** The smallest units the lines of this batch take, leaving out line `skip` */
const unitsTaken = (items, batchKey, skip = -1) =>
    items.reduce((total, item, i) => (i !== skip && batchKeyOf(item) === batchKey ? total + item.quantity * sizeOf(item.pack) : total), 0);

/**
 * Add `quantity` of `product` from `batch` (or from the product itself when `batch` is
 * null), in `pack` (one of the product's packs; null: its smallest unit). Repeat adds
 * of the same batch and pack increase that line's quantity.
 *
 * @returns {{ items: Array, status: 'added' | 'increased' | 'insufficient_stock' }}
 *   `items` is the unchanged cart when the batch doesn't have enough stock.
 */
export function addCartLine(items, product, batch, quantity = 1, pack = null) {
    const key = cartLineKey(product.id, batch, pack?.id);
    const batchKey = cartLineKey(product.id, batch);
    const stock = Number(batch ? batch.stock : product.stock) || 0;
    const index = items.findIndex((item) => lineKeyOf(item) === key);
    const size = sizeOf(pack);

    if (index >= 0) {
        const newQuantity = items[index].quantity + quantity;
        if (unitsTaken(items, batchKey, index) + newQuantity * size > stock) return { items, status: 'insufficient_stock' };
        return {
            items: items.map((item, i) => (i === index ? { ...item, quantity: newQuantity } : item)),
            status: 'increased',
        };
    }

    if (unitsTaken(items, batchKey) + quantity * size > stock) return { items, status: 'insufficient_stock' };
    const basePrice = batch ? batch.price : product.price;
    const line = batch
        ? {
            ...product,
            quantity,
            batch_number: batch.batch_number,
            expiry_date: batch.expiry_date,
            inventory_id: batch.inventory_id,
            base_price: basePrice,
            price: packPriceCedis(basePrice, pack),
            pack: pack || null,
            cost_price: batch.cost_price,
            stock: batch.stock, // stock of this batch, not the product total
        }
        : { ...product, quantity, base_price: basePrice, price: packPriceCedis(basePrice, pack), pack: pack || null };
    return { items: [...items, line], status: 'added' };
}

/**
 * Sell the line at `index` in another unit (`pack`, or null for the smallest unit),
 * keeping its quantity. A line already in that unit from the same batch takes it in.
 *
 * @returns {{ items: Array, status: 'updated' | 'merged' | 'insufficient_stock' }}
 */
export function setCartLinePack(items, index, pack) {
    const line = items[index];
    if (!line || (line.pack?.id ?? null) === (pack?.id ?? null)) return { items, status: 'updated' };
    const key = cartLineKey(line.id, line, pack?.id);
    const other = items.findIndex((item, i) => i !== index && lineKeyOf(item) === key);
    const quantity = line.quantity + (other >= 0 ? items[other].quantity : 0);
    const taken = items.reduce(
        (total, item, i) => (i !== index && i !== other && batchKeyOf(item) === batchKeyOf(line) ? total + item.quantity * sizeOf(item.pack) : total),
        0
    );
    if (taken + quantity * sizeOf(pack) > (Number(line.stock) || 0)) return { items, status: 'insufficient_stock' };
    const basePrice = line.base_price ?? line.price;
    const changed = { ...line, quantity, pack: pack || null, base_price: basePrice, price: packPriceCedis(basePrice, pack) };
    if (other < 0) {
        return { items: items.map((item, i) => (i === index ? changed : item)), status: 'updated' };
    }
    return {
        items: items.map((item, i) => (i === other ? changed : item)).filter((_, i) => i !== index),
        status: 'merged',
    };
}

/**
 * Add several batches of one product (each with its own `quantity` and `pack`, null
 * for the smallest unit, as returned by the batch selection modal) in one update.
 *
 * @returns {{ items: Array, added: Array, rejected: Array }} the batches that were added
 *   and the ones refused for lack of stock
 */
export function addCartBatches(items, product, batches) {
    const added = [];
    const rejected = [];
    const result = batches.reduce((cart, batch) => {
        const { items: next, status } = addCartLine(cart, product, batch, batch.quantity || 1, batch.pack || null);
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
 * Set the quantity of the line at `index` (in its unit). A quantity below 1 removes the line.
 *
 * @returns {{ items: Array, status: 'updated' | 'removed' | 'insufficient_stock' }}
 */
export function setCartLineQuantity(items, index, quantity) {
    const line = items[index];
    if (!line) return { items, status: 'updated' };
    if (quantity < 1) return { items: removeCartLine(items, index), status: 'removed' };
    if (unitsTaken(items, batchKeyOf(line), index) + quantity * sizeOf(line.pack) > (Number(line.stock) || 0)) {
        return { items, status: 'insufficient_stock' };
    }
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
