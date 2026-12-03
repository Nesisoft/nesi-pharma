import { describe, it, before, after, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { startTestServer } from './harness.js';
import { makeTempDir, removeDir } from './backupFixtures.js';

// The licence check timer, on a real data folder: the device id it sends is
// this PC's install id (backup-settings.json), as the admin platform logs it
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const VALID = json.bind(null, 200, {
  success: true,
  data: {
    valid: true,
    license: { tier: 'BASIC', tierCode: 'GOLD_TIER', features: { customers: true, maxUsers: 5, maxBranches: 1, maxProducts: -1 } },
  },
});

const waitFor = async (condition, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error('Timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Licence check timer', () => {
  let t;
  let root;
  let dataDir;
  let service;
  const calls = [];

  before(async () => {
    root = makeTempDir('adurofie-licence-');
    dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);
    t = await startTestServer({ dataDir, plan: 'free' });
    // After the harness: the service must open the test database
    service = await import('../src/services/licenceCheck.js');
    const stored = await t.request('POST', '/licenses/store', {
      body: t.storeBody({ licenseKey: 'GOLD-AAAA-BBBB-CCCC-DDDD', features: { customers: true, maxUsers: 5, maxBranches: 1, maxProducts: -1 } }),
    });
    assert.equal(stored.status, 201);
  });

  after(async () => {
    service?.stopLicenceCheckScheduler();
    await t?.close();
    removeDir(root);
  });

  beforeEach(async () => {
    calls.length = 0;
    service.configureLicenceCheck({
      apiUrl: 'https://licence.test',
      fetchImpl: async (url, init) => {
        calls.push(JSON.parse(init.body));
        return VALID();
      },
      isBusy: () => false,
    });
    await t.db('licenses').update({ last_checked_at: null });
  });

  // A look of the timer has finished: its check, the result saved and the
  // enforcement after it (they take a few round trips on PostgreSQL)
  const idle = () => !service.getCheckState().checking && !service.isLicenceCheckLookRunning();
  const checked = (count) => () => calls.length === count && idle();

  afterEach(async () => {
    service.stopLicenceCheckScheduler();
    await waitFor(idle);
  });

  it('checks soon after start, sends this PC\'s device id, then waits 12 hours', async () => {
    assert.equal(service.startLicenceCheckScheduler({ firstCheckMs: 10, lookEveryMs: 20 }), true);

    await waitFor(checked(1));
    // The PC's own id, kept in the data folder (services/deviceId.js)
    const { id } = JSON.parse(fs.readFileSync(path.join(dataDir, 'device-id.json'), 'utf8'));
    assert.match(id, /^[0-9a-f-]{36}$/);
    assert.equal(calls[0].deviceId, id);
    assert.equal(calls[0].licenseKey, 'GOLD-AAAA-BBBB-CCCC-DDDD');
    // Asks for a signed licence for this PC (1.4.0)
    assert.equal(calls[0].tokenVersion, 1);

    // It keeps looking, but the last check is not 12 hours old yet
    await sleep(150);
    assert.equal(calls.length, 1);
    assert.equal(service.isLicenceCheckSchedulerRunning(), true);
  });

  it('checks again once the last check is 12 hours old', async () => {
    service.startLicenceCheckScheduler({ firstCheckMs: 10, lookEveryMs: 20 });
    await waitFor(checked(1));

    await t.db('licenses').update({ last_checked_at: new Date(Date.now() - 13 * 3600 * 1000).toISOString() });
    await waitFor(checked(2));
  });

  it('skips the first check if the last one is less than an hour old', async () => {
    await t.db('licenses').update({ last_checked_at: new Date(Date.now() - 30 * 60 * 1000).toISOString() });
    service.startLicenceCheckScheduler({ firstCheckMs: 10, lookEveryMs: 20 });

    await sleep(150);
    assert.equal(calls.length, 0);
  });

  it('waits while a backup or restore runs, then checks', async () => {
    let busy = true;
    service.configureLicenceCheck({ isBusy: () => busy });
    service.startLicenceCheckScheduler({ firstCheckMs: 10, lookEveryMs: 1000, busyRetryMs: 20 });

    await sleep(150);
    assert.equal(calls.length, 0);
    busy = false;
    await waitFor(checked(1));
  });

  it('keeps going after a failed check', async () => {
    let fail = true;
    service.configureLicenceCheck({
      fetchImpl: async (url, init) => {
        calls.push(JSON.parse(init.body));
        if (fail) throw new TypeError('fetch failed');
        return VALID();
      },
    });
    service.startLicenceCheckScheduler({ firstCheckMs: 10, lookEveryMs: 20 });
    await waitFor(checked(1));
    const row = await t.db('licenses').where({ status: 'active' }).first();
    assert.match(row.check_error, /Could not reach the licence server/);

    fail = false;
    await t.db('licenses').update({ last_checked_at: null });
    await waitFor(async () => (await t.db('licenses').where({ status: 'active' }).first()).check_status === 'valid');
  });

  it('uses the real timings: a minute after start, then a look every hour, a check once the last is 12 hours old', async () => {
    // Fake setTimeout only (the clock and the database run for real), so
    // wait with setImmediate, up to a real deadline: a count of turns can
    // run out before a few PostgreSQL round trips on a busy machine
    const settle = async (condition = () => true) => {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        if (idle() && (await condition())) {
          // Let the timer's callback schedule its next look
          for (let more = 0; more < 20; more += 1) await new Promise((resolve) => setImmediate(resolve));
          return;
        }
        await new Promise((resolve) => setImmediate(resolve));
      }
      throw new Error('Timed out waiting');
    };
    const hoursAgo = (hours) => new Date(Date.now() - hours * 3600 * 1000).toISOString();
    const MINUTE = 60 * 1000;

    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      assert.equal(service.startLicenceCheckScheduler(), true);

      // First check one minute after start
      mock.timers.tick(59 * 1000);
      await settle();
      assert.equal(calls.length, 0);
      mock.timers.tick(1000);
      await settle(() => calls.length === 1);

      // Then a look every hour: a check 12 hours old is checked at the next
      // look, and not before it
      await t.db('licenses').where({ status: 'active' }).update({ last_checked_at: hoursAgo(12.01) });
      mock.timers.tick(59 * MINUTE);
      await settle();
      assert.equal(calls.length, 1);
      mock.timers.tick(MINUTE);
      await settle(() => calls.length === 2);

      // 11.5 hours is not due yet
      await t.db('licenses').where({ status: 'active' }).update({ last_checked_at: hoursAgo(11.5) });
      mock.timers.tick(60 * MINUTE);
      await settle();
      assert.equal(calls.length, 2);
      await t.db('licenses').where({ status: 'active' }).update({ last_checked_at: hoursAgo(12.01) });
      mock.timers.tick(60 * MINUTE);
      await settle(() => calls.length === 3);
    } finally {
      service.stopLicenceCheckScheduler();
      mock.timers.reset();
    }
  });

  it('is off without a licence server address', () => {
    service.configureLicenceCheck({ apiUrl: '' });

    assert.equal(service.startLicenceCheckScheduler({ firstCheckMs: 10 }), false);
    assert.equal(service.isLicenceCheckSchedulerRunning(), false);
  });
});
