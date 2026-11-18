// Exports read the same lists as the pages (?export=1): pages of up to 1000
// rows, and for the lists that grow every day (sales, the audit log) a
// period of at most 366 days.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';

let t;
let helpers;

before(async () => {
  t = await startTestServer({ roles: ['admin'] });
  helpers = await import('../src/utils/helpers.js');
  const rows = [];
  for (let n = 0; n < 1200; n += 1) {
    rows.push({ id: helpers.generateId(), organization_id: t.organization.id, full_name: `Customer ${String(n).padStart(4, '0')}`, is_active: 1, created_at: helpers.now(), updated_at: helpers.now() });
  }
  for (let n = 0; n < rows.length; n += 100) await t.db('customers').insert(rows.slice(n, n + 100));
});

after(async () => {
  await t?.close();
});

async function get(path, status = 200) {
  const response = await t.request('GET', path);
  assert.equal(response.status, status, `GET ${path}: ${JSON.stringify(response.body).slice(0, 300)}`);
  return response.body;
}

describe('Exports', () => {
  it('read pages of up to 1000 rows, where the page lists stop at 100', async () => {
    assert.equal((await get('/customers?limit=1000')).data.length, 100);

    const first = await get('/customers?export=1&page=1&limit=1000&sort=name');
    assert.equal(first.data.length, 1000);
    assert.equal(first.total, 1200);
    const second = await get('/customers?export=1&page=2&limit=1000&sort=name');
    assert.equal(second.data.length, 200);
    assert.equal(second.data.at(-1).full_name, 'Customer 1199');

    // Never more than 1000 at a time
    assert.equal((await get('/customers?export=1&limit=5000')).data.length, 1000);
  });

  it('of sales and the audit log need a period of at most 366 days', async () => {
    let body = await get('/sales?export=1&period=all', 400);
    assert.equal(body.error.code, 'EXPORT_PERIOD_REQUIRED');
    body = await get('/sales?export=1&date_from=2025-01-01&date_to=2026-06-30', 400);
    assert.equal(body.error.code, 'EXPORT_PERIOD_TOO_LONG');
    await get('/sales?export=1&period=year');
    await get('/sales?export=1&date_from=2025-01-01&date_to=2025-12-31');

    body = await get('/audit-logs?export=1', 400);
    assert.equal(body.error.code, 'EXPORT_PERIOD_REQUIRED');
    await get('/audit-logs?export=1&period=month');

    // The pages themselves still list every period
    await get('/sales?period=all');
    await get('/audit-logs');
  });
});
