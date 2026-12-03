/**
 * Report queries must read only their period, not every sale of the branch:
 * the backend answers one request at a time, so a slow report holds up the
 * till (migration 026). Captures the SQL the real report endpoints run and
 * checks SQLite's plan for each query that filters sales by date or refunds
 * by return date.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, sqliteOnly } from './harness.js';

describe('Report queries use the period indexes', { skip: sqliteOnly('it reads SQLite query plans') }, () => {
  let t;

  before(async () => {
    t = await startTestServer();
  });

  after(async () => {
    await t?.close();
  });

  async function plansFor(route) {
    const captured = [];
    const listener = (query) => {
      if (/^\s*select/i.test(query.sql) && /(sale_date|return_date)\W+(>=|<)/i.test(query.sql)) captured.push(query);
    };
    t.db.on('query', listener);
    try {
      const { status, body } = await t.request('GET', route);
      assert.equal(status, 200, JSON.stringify(body));
    } finally {
      t.db.removeListener('query', listener);
    }
    const plans = [];
    for (const { sql, bindings } of captured) {
      const rows = await t.db.raw(`EXPLAIN QUERY PLAN ${sql}`, bindings);
      plans.push({ sql, plan: rows.map((row) => row.detail).join(' | ') });
    }
    return plans;
  }

  it('has both indexes after the migrations', async () => {
    const names = (await t.db.raw("SELECT name FROM sqlite_master WHERE type = 'index'")).map((row) => row.name);
    assert.ok(names.includes('sales_branch_id_sale_date_index'));
    assert.ok(names.includes('returns_branch_id_return_date_index'));
  });

  for (const route of [
    '/reports/sales-summary?period=month',
    '/reports/profit-analysis?period=week',
    '/reports/dashboard-stats',
    '/reports/daily-trend?days=30',
  ]) {
    it(`${route} reads only the period`, async () => {
      const plans = await plansFor(route);
      assert.ok(plans.length > 0, 'no dated report query was captured');
      for (const { sql, plan } of plans) {
        const readsSales = /\bsales\W+as\W+s\b/i.test(sql) && /sale_date\W+(>=|<)/i.test(sql);
        const readsReturns = /\breturns\W+as\W+r\b/i.test(sql) && /return_date\W+(>=|<)/i.test(sql);
        if (readsSales && !readsReturns) {
          assert.match(plan, /sales_branch_id_sale_date_index/, `${sql}\n${plan}`);
        }
        if (readsReturns) {
          assert.match(plan, /returns_branch_id_return_date_index/, `${sql}\n${plan}`);
        }
      }
    });
  }
});
