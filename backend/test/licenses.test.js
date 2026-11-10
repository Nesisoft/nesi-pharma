import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';

describe('Stored licence', () => {
  let t;

  before(async () => {
    t = await startTestServer();
  });

  after(async () => {
    await t?.close();
  });

  function store(body) {
    return t.request('POST', '/licenses/store', {
      body: { license_key: 'ABCD-EFGH-IJKL-MNOP-QRST', tier: 'basic', features: {}, limits: {}, ...body },
    });
  }

  it('keeps the real plan of a custom-plan licence, whose legacy tier is basic', async () => {
    const stored = await store({ tier: 'basic', plan_code: 'GOLD_TIER' });
    const current = await t.request('GET', '/licenses/current');

    assert.equal(stored.status, 201, JSON.stringify(stored.body));
    assert.equal(current.body.data.tier, 'basic');
    assert.equal(current.body.data.plan_code, 'gold_tier');
  });

  it('stores no plan code when none was sent (older app versions)', async () => {
    await store({ tier: 'professional' });
    const current = await t.request('GET', '/licenses/current');

    assert.equal(current.body.data.tier, 'professional');
    assert.equal(current.body.data.plan_code, null);
  });

  it('rejects a plan code that is not short text', async () => {
    const { status, body } = await store({ plan_code: { not: 'text' } });

    assert.equal(status, 400);
    assert.equal(body.error.code, 'VALIDATION_ERROR');
  });
});
