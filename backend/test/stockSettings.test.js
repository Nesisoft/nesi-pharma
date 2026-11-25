/**
 * Settings > System stock levels (services/stockSettings.js):
 * "Default Reorder Level" (low_stock_threshold) fills in a new product's
 * reorder level; "Expiring Soon (days)" (expiry_alert_days) is the expiring
 * soon window. Also: the stock value report leaves out switched-off products.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, daysFromToday } from './harness.js';
import { stockSettingsFrom } from '../src/services/stockSettings.js';
import { planImport } from '../src/services/productImport.js';

describe('stockSettingsFrom', () => {
  it('uses the setup wizard defaults without settings', () => {
    assert.deepEqual(stockSettingsFrom(), { defaultReorderLevel: 10, expiryAlertDays: 90 });
  });

  it('reads whole numbers saved as text', () => {
    assert.deepEqual(stockSettingsFrom({ low_stock_threshold: '25', expiry_alert_days: ' 60 ' }), {
      defaultReorderLevel: 25,
      expiryAlertDays: 60,
    });
    assert.equal(stockSettingsFrom({ low_stock_threshold: '0' }).defaultReorderLevel, 0);
  });

  it('falls back to the defaults for values it cannot use', () => {
    for (const [reorder, days] of [['-1', '0'], ['2.5', '366'], ['ten', ''], [null, 'abc']]) {
      assert.deepEqual(stockSettingsFrom({ low_stock_threshold: reorder, expiry_alert_days: days }), {
        defaultReorderLevel: 10,
        expiryAlertDays: 90,
      });
    }
  });
});

describe('Stock settings in use', () => {
  let t;
  const batches = {};

  async function setSetting(key, value) {
    const { status } = await t.request('POST', '/system-settings', {
      body: { setting_key: key, setting_value: String(value), setting_type: 'string' },
    });
    assert.ok(status === 200 || status === 201, `saving ${key}`);
  }

  before(async () => {
    t = await startTestServer();
    const product = await t.createProduct({ name: 'Expiry product' });
    batches.in20 = await t.createBatch(product, { batch_number: 'IN-20', expiry_date: daysFromToday(20), quantity: 5 });
    batches.in50 = await t.createBatch(product, { batch_number: 'IN-50', expiry_date: daysFromToday(50), quantity: 5 });
    batches.in100 = await t.createBatch(product, { batch_number: 'IN-100', expiry_date: daysFromToday(100), quantity: 5 });
  });

  after(async () => {
    await t?.close();
  });

  it('serves the stock settings with the runtime settings', async () => {
    let { body } = await t.request('GET', '/settings/runtime');
    assert.deepEqual(body.data.stock, { defaultReorderLevel: 10, expiryAlertDays: 90 });
    await setSetting('low_stock_threshold', 25);
    await setSetting('expiry_alert_days', 40);
    ({ body } = await t.request('GET', '/settings/runtime'));
    assert.deepEqual(body.data.stock, { defaultReorderLevel: 25, expiryAlertDays: 40 });
  });

  it('gives a new product the default reorder level when none is sent', async () => {
    await setSetting('low_stock_threshold', 25);
    const made = await t.request('POST', '/products', { body: { name: 'Defaulted' } });
    assert.equal(made.status, 201);
    assert.equal(made.body.data.reorder_level, 25);

    const zero = await t.request('POST', '/products', { body: { name: 'Warn when out', reorder_level: 0 } });
    assert.equal(zero.status, 201);
    assert.equal(zero.body.data.reorder_level, 0, 'a reorder level of 0 is kept, not replaced by the default');

    const bad = await t.request('POST', '/products', { body: { name: 'Bad level', reorder_level: -3 } });
    assert.equal(bad.status, 400);
  });

  it('gives an imported row without a reorder level the default', async () => {
    await setSetting('low_stock_threshold', 25);
    const plan = await planImport(t.db, [{ name: 'Imported', reorder_level: '' }, { name: 'Imported 2', reorder_level: '7' }], {
      organizationId: t.organization.id,
      branchId: t.branch.id,
    });
    assert.deepEqual(
      plan.rows.map((row) => row.product.reorder_level),
      [25, 7]
    );
  });

  it('counts batches expiring within the setting as expiring soon', async () => {
    await setSetting('expiry_alert_days', 30);
    const numbers = (body) => body.data.map((row) => row.batch_number).sort();

    let { body } = await t.request('GET', '/inventory?status=expiring');
    assert.deepEqual(numbers(body), ['IN-20']);
    ({ body } = await t.request('GET', '/inventory?status=expiring&expiring_within_days=60'));
    assert.deepEqual(numbers(body), ['IN-20', 'IN-50'], 'a window sent with the request still wins');

    ({ body } = await t.request('GET', '/reports/dashboard-stats'));
    assert.equal(body.data.expiringSoon, 1);
    assert.equal(body.data.expiringWithinDays, 30);

    ({ body } = await t.request('GET', '/reports/expiring'));
    assert.deepEqual(body.data.map((row) => row.batchNumber), ['IN-20']);

    await setSetting('expiry_alert_days', 60);
    ({ body } = await t.request('GET', '/inventory?status=expiring'));
    assert.deepEqual(numbers(body), ['IN-20', 'IN-50']);
    ({ body } = await t.request('GET', '/reports/dashboard-stats'));
    assert.equal(body.data.expiringSoon, 2);
    assert.equal(body.data.expiringWithinDays, 60);
  });

  it('ends the Expiry page Upcoming band at the setting, never before 30 days', async () => {
    await setSetting('expiry_alert_days', 60);
    let { body } = await t.request('GET', '/alerts/expiry/summary');
    assert.equal(body.data.upcoming.days, 60);
    assert.equal(body.data.warning.count, 1);
    assert.equal(body.data.upcoming.count, 1);
    ({ body } = await t.request('GET', '/alerts/expiry?range=all'));
    assert.deepEqual(body.data.map((row) => row.batch_number), ['IN-20', 'IN-50']);

    await setSetting('expiry_alert_days', 14);
    ({ body } = await t.request('GET', '/alerts/expiry/summary'));
    assert.equal(body.data.upcoming.days, 30);
    assert.equal(body.data.warning.count, 1, 'the warning band (8-30 days) always shows');
    assert.equal(body.data.upcoming.count, 0);

    await setSetting('expiry_alert_days', 120);
    ({ body } = await t.request('GET', '/alerts/expiry?range=upcoming'));
    assert.deepEqual(body.data.map((row) => row.batch_number), ['IN-50', 'IN-100']);
  });
});
