/**
 * The API still speaks cedis now that money is stored in pesewas: known
 * amounts go through every money endpoint, and every money field in the
 * answers is in cedis with at most 2 decimals (a missed conversion shows up
 * 100x too big, or too small).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';

// Keys that hold money in the answers below
const MONEY_KEYS = new Set([
  'cost_price', 'selling_price', 'price', 'unit_price', 'unit_cost', 'line_total', 'subtotal', 'discount_amount', 'tax_amount',
  'total_amount', 'amount_tendered', 'change_amount', 'refund_total', 'net_amount', 'refunded_amount', 'amount', 'refund_amount',
  'total_refund_amount', 'total_estimated_cost', 'total_received_cost', 'amount_paid', 'balance_due', 'total_invoiced', 'total_paid',
  'opening_balance', 'closing_balance', 'expected_balance', 'variance', 'cash_sales', 'cash_refunds', 'total_purchases',
  'openingBalance', 'cashSales', 'cashRefunds', 'expectedBalance', 'grossSales', 'discounts', 'refunds', 'netSales',
  'averageTransaction', 'totalRevenue', 'totalDiscounts', 'totalRefunds', 'netRevenue', 'totalCost', 'grossProfit',
  'revenue', 'cost', 'profit', 'cashTotal',
]);

// Every money value in an answer: a number with at most 2 decimals
function assertCedis(value, where = 'answer') {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertCedis(item, `${where}[${index}]`));
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, field] of Object.entries(value)) {
    if (MONEY_KEYS.has(key) && field !== null && typeof field !== 'object') {
      assert.equal(typeof field, 'number', `${where}.${key} is a number`);
      assert.ok(Math.abs(field * 100 - Math.round(field * 100)) < 1e-6, `${where}.${key} = ${field} has at most 2 decimals`);
    } else if (typeof field === 'object') {
      assertCedis(field, `${where}.${key}`);
    }
  }
}

describe('Money in the API is cedis', () => {
  let t;
  let product;
  let supplier;

  before(async () => {
    t = await startTestServer();
    product = await t.createProduct();
    supplier = await t.createSupplier({ name: 'Contract Supplier' });
  });

  after(async () => {
    await t?.close();
  });

  async function ok(method, path, body, as = 'admin') {
    const response = await t.request(method, path, { as, body });
    assert.ok(response.status >= 200 && response.status < 300, `${method} ${path}: ${response.status} ${JSON.stringify(response.body)}`);
    assertCedis(response.body, `${method} ${path}`);
    return response.body.data ?? response.body;
  }

  it('sells, refunds and cashes up in cedis', async () => {
    const batch = await ok('POST', '/inventory', { product_id: product.id, batch_number: 'C-1', quantity: 20, cost_price: '7.25', selling_price: 12.5 });
    assert.equal(batch.selling_price, 12.5);
    assert.equal(batch.cost_price, 7.25);

    const till = await ok('POST', '/cash-sessions/open', { opening_balance: 100.5 });
    assert.equal(till.opening_balance, 100.5);

    // 3 x 12.50 = 37.50, less 0.50 = 37.00, paid with 40.00
    const sale = await ok('POST', '/sales', {
      items: [{ product_id: product.id, batch_number: 'C-1', quantity: 3 }],
      discount_amount: 0.5,
      total_amount: 37,
      payment_method: 'Cash',
      amount_tendered: 40,
    });
    assert.deepEqual(
      [sale.subtotal, sale.discount_amount, sale.total_amount, sale.amount_tendered, sale.change_amount, sale.net_amount, sale.payments[0].amount],
      [37.5, 0.5, 37, 40, 3, 37, 37]
    );

    const detail = await ok('GET', `/sales/${sale.id}`);
    assert.equal(detail.items[0].unit_price, 12.5);
    assert.equal(detail.items[0].cost_price, 7.25);
    assert.equal(detail.items[0].subtotal, 37.5);
    const receipt = await ok('GET', `/sales/${sale.id}/receipt`);
    assert.equal(receipt.total_amount, 37);
    const list = await ok('GET', '/sales?period=today');
    assert.equal(list.find((row) => row.id === sale.id).total_amount, 37);
    const pos = await ok('GET', '/sales/pos-products?search=' + encodeURIComponent(product.name));
    assert.equal(pos[0].price, 12.5);

    // One unit back: 37.00 / 3 = 12.33
    const items = [{ sale_item_id: detail.items[0].id, quantity_returned: 1 }];
    const preview = await ok('POST', '/returns/preview', { sale_id: sale.id, items });
    assert.equal(preview.total_refund_amount, 12.33);
    const refund = await ok('POST', '/returns', { sale_id: sale.id, items, refund_method: 'cash' });
    assert.equal(refund.total_refund_amount, 12.33);
    assert.equal(refund.items[0].unit_price, 12.5);
    const refunds = await ok('GET', `/returns?sale_id=${sale.id}`);
    assert.equal(refunds[0].total_refund_amount, 12.33);
    assert.equal((await ok('GET', `/sales/${sale.id}`)).refund_total, 12.33);

    const summary = await ok('GET', '/sales/summary?period=today');
    assert.ok(summary.grossSales >= 37 && summary.grossSales < 1000, `grossSales ${summary.grossSales}`);
    const report = await ok('GET', '/reports/sales-summary?period=today');
    assert.equal(report.totalRevenue, summary.grossSales);

    // 100.50 + 37.00 - 12.33 = 125.17
    const expected = await ok('GET', `/cash-sessions/${till.id}/expected`);
    assert.deepEqual([expected.openingBalance, expected.cashSales, expected.cashRefunds, expected.expectedBalance], [100.5, 37, 12.33, 125.17]);
    const closed = await ok('POST', `/cash-sessions/${till.id}/close`, { closing_balance: 125.2 });
    assert.deepEqual([closed.closing_balance, closed.expected_balance, closed.variance], [125.2, 125.17, 0.03]);
    await ok('GET', '/cash-sessions/stats?period=today');
    await ok('GET', '/cash-sessions/sales-without-session');

    for (const path of [
      '/reports/dashboard-stats', '/reports/daily-trend', '/reports/profit-analysis?period=today', '/reports/category-breakdown?period=today',
      '/reports/top-products?period=today', '/reports/inventory-value', '/reports/sales-by-hour?period=today', '/reports/profit-margin?period=today',
      '/reports/sales-by-category?period=today', '/reports/batch-stock', '/reports/expiring', '/reports/product-performance?period=today',
      '/reports/expiry-details', '/reports/dead-stock', '/reports/period-comparison?period=today', '/reports/low-stock',
      '/alerts/stock', '/alerts/stock/summary', '/alerts/expiry', '/alerts/expiry/summary', '/inventory', `/inventory/${batch.id}`,
      `/inventory/product/${product.id}`,
    ]) {
      await ok('GET', path);
    }
    const value = await ok('GET', '/reports/inventory-value');
    // 17 units at 7.25 and 12.50 (one came back to stock)
    assert.equal(value.totalCostValue, 18 * 7.25);
    assert.equal(value.totalRetailValue, 18 * 12.5);
  });

  it("works out a customer's spend from their sales, net of refunds", async () => {
    const customer = await ok('POST', '/customers', { full_name: 'Esi Contract', phone: '0240000001' });
    assert.equal(customer.total_purchases, 0);
    await t.createBatch(product, { batch_number: 'C-2', quantity: 10, selling_price: 2.5 });
    const sale = await ok('POST', '/sales', {
      customer_id: customer.id,
      items: [{ product_id: product.id, batch_number: 'C-2', quantity: 4 }],
      payment_method: 'Cash',
    });
    const detail = await ok('GET', `/sales/${sale.id}`);
    await ok('POST', '/returns', { sale_id: sale.id, items: [{ sale_item_id: detail.items[0].id, quantity_returned: 1 }], refund_method: 'cash' });

    assert.equal((await ok('GET', `/customers/${customer.id}`)).total_purchases, 7.5);
    const list = await ok('GET', '/customers?sort=total_purchases&order=desc&search=Esi');
    assert.equal(list[0].total_purchases, 7.5);
    assert.equal((await ok('GET', `/customers/${customer.id}/stats`)).totalSpent, 7.5);
    await ok('GET', `/customers/${customer.id}/purchases`);
  });

  it('buys from suppliers in cedis', async () => {
    const order = await ok('POST', '/purchase-orders', { supplier_id: supplier.id, items: [{ product_id: product.id, expected_quantity: 3, unit_cost: 1.15 }] });
    assert.equal(order.total_estimated_cost, 3.45);
    assert.equal((await ok('GET', `/purchase-orders/${order.id}`)).items[0].unit_cost, 1.15);
    await ok('GET', '/purchase-orders');

    const receipt = await ok('POST', '/goods-receipts', {
      supplier_id: supplier.id,
      items: [{ product_id: product.id, batch_number: 'GR-C', received_quantity: 4, unit_cost: 2.25, selling_price: 3.75 }],
    });
    assert.equal(receipt.total_received_cost, 9);
    const receiptDetail = await ok('GET', `/goods-receipts/${receipt.id}`);
    assert.deepEqual([receiptDetail.items[0].unit_cost, receiptDetail.items[0].selling_price, receiptDetail.items[0].line_total], [2.25, 3.75, 9]);
    await ok('PUT', `/goods-receipts/${receipt.id}/post`);
    const invoiceFromReceipt = await ok('POST', `/goods-receipts/${receipt.id}/create-invoice`, {});
    assert.equal(invoiceFromReceipt.total_amount, 9);
    assert.equal(invoiceFromReceipt.items[0].line_total, 9);

    const invoice = await ok('POST', '/supplier-invoices', {
      supplier_id: supplier.id,
      tax_amount: 1.5,
      discount_amount: 0.25,
      items: [{ product_id: product.id, quantity: 2, unit_cost: 10.1 }],
    });
    assert.deepEqual([invoice.subtotal, invoice.tax_amount, invoice.discount_amount, invoice.total_amount], [20.2, 1.5, 0.25, 21.45]);
    await ok('POST', `/supplier-invoices/${invoice.id}/post`);
    const payment = await ok('POST', '/supplier-payments', { invoice_id: invoice.id, amount: 10.45, payment_method: 'cash' });
    assert.equal(payment.amount, 10.45);
    const paid = await ok('GET', `/supplier-invoices/${invoice.id}`);
    assert.deepEqual([paid.amount_paid, paid.balance_due, paid.payments[0].amount], [10.45, 11, 10.45]);

    const accounts = await ok('GET', '/suppliers/accounts');
    const account = accounts.find((row) => row.supplier_id === supplier.id);
    assert.deepEqual([account.total_invoiced, account.total_paid, account.balance_due], [21.45, 10.45, 11]);
    assert.equal((await ok('GET', `/suppliers/${supplier.id}`)).account.balance_due, 11);
    await ok('GET', `/suppliers/${supplier.id}/stats`);
    await ok('GET', `/suppliers/${supplier.id}/account`);
    await ok('GET', '/supplier-invoices/statistics');
    await ok('GET', '/goods-receipts/statistics');
    await ok('GET', '/purchase-orders/statistics');
    await ok('GET', '/supplier-payments');
  });

  it('holds carts and changes prices in cedis', async () => {
    const cart = await ok('POST', '/held-carts', { items: [{ product_id: product.id, quantity: 3, price: 1.1 }] }, 'cashier');
    assert.equal(cart.subtotal, 3.3);
    const carts = await ok('GET', '/held-carts', undefined, 'cashier');
    assert.equal(carts.find((row) => row.id === cart.id).subtotal, 3.3);

    const batch = await t.createBatch(product, { batch_number: 'C-3', selling_price: 10 });
    const changed = await ok('PATCH', `/inventory/${batch.id}`, { selling_price: '8.75' });
    assert.equal(changed.selling_price, 8.75);
  });
});
