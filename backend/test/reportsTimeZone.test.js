// Reports group sales by local day and hour from 15-minute UTC slots. Check
// it in a zone whose offset is not a whole hour (UTC+5:45), set in code: a
// TZ set in the environment from Git Bash is not honoured by Node on Windows.
process.env.TZ = 'Asia/Kathmandu';

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';

describe('Report days in a UTC+5:45 zone', () => {
  let t;

  before(async () => {
    t = await startTestServer();
  });

  after(async () => {
    await t?.close();
  });

  function localAt(daysAgo, hours, minutes) {
    const date = new Date();
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysAgo, hours, minutes).toISOString();
  }

  it('puts sales near midnight on the right local day and hour', async () => {
    assert.equal(new Date(2026, 0, 15).getTimezoneOffset(), -345, 'process.env.TZ must be in effect');
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 10, selling_price: 10 });
    for (const at of [localAt(0, 0, 10), localAt(1, 23, 50), localAt(0, 23, 59)]) {
      const { status, body } = await t.request('POST', '/sales', {
        body: { payment_method: 'Cash', items: [{ product_id: product.id, batch_number: batch.batch_number, quantity: 1 }] },
      });
      assert.equal(status, 201, JSON.stringify(body));
      await t.db('sales').where('id', body.data.id).update({ sale_date: at });
    }

    const trend = (await t.request('GET', '/reports/daily-trend?days=2')).body.data;
    assert.deepEqual(trend.map((day) => day.transactions), [1, 2]);

    const hours = (await t.request('GET', '/reports/sales-by-hour?period=today')).body.data;
    assert.equal(hours[0].transactions, 1);
    assert.equal(hours[23].transactions, 1);

    const summary = (await t.request('GET', '/reports/sales-summary?period=yesterday')).body.data;
    assert.equal(summary.totalTransactions, 1);
  });
});
