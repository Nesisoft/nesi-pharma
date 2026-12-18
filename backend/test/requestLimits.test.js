/**
 * The cloud's proxy setting and limits on requests (middleware/requestLimits.js;
 * roadmap section 8, phase 5): TRUST_PROXY and the limits' settings, each limit
 * on an Express app set up as cloud.js sets up its own, and on the cloud
 * server itself (PostgreSQL). A PC takes the cloud's 429 as "not sure", never
 * as a refusal (here, and its joins in cloudLink.test.js and
 * branchPcSetup.test.js).
 */
import './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { testsRunOnPostgres, postgresOnly } from './postgresTestDatabase.js';

if (testsRunOnPostgres()) process.env.TEST_PHARMACY_DIRECTORY_URL = process.env.TEST_DATABASE_URL;

const { trustProxySetting, requestLimitSettings, addRequestLimits, DEFAULT_LIMITS } = await import('../src/middleware/requestLimits.js');
const { isRefusal, isLimited } = await import('../src/services/cloudLink.js');

const listen = (app) =>
  new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
const closing = (server) => new Promise((resolve) => server.close(resolve));

/** A request; forwardedFor: the X-Forwarded-For a proxy would add */
async function call(root, method, path, { body, forwardedFor, headers = {} } = {}) {
  const sent = { ...headers };
  if (body !== undefined) sent['content-type'] = 'application/json';
  if (forwardedFor) sent['x-forwarded-for'] = forwardedFor;
  const response = await fetch(`${root}${path}`, { method, headers: sent, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json(), headers: response.headers };
}

const tooMany = (answer, code, wait) => {
  assert.equal(answer.status, 429, JSON.stringify(answer.body));
  assert.equal(answer.body.success, false);
  assert.equal(answer.body.error.code, code);
  assert.match(answer.body.error.message, new RegExp(`Try again in ${wait}\\.$`));
  const retryAfter = Number(answer.headers.get('retry-after'));
  assert.ok(retryAfter > 0 && retryAfter <= (wait === 'a minute' ? 60 : 15 * 60), `Retry-After says when (${retryAfter})`);
};

describe("The cloud's proxy setting and limits: the settings", () => {
  it('reads TRUST_PROXY: none, a number of proxies or their addresses, never true', () => {
    for (const none of [undefined, '', '  ', 'false', 'FALSE', '0']) assert.equal(trustProxySetting(none), false, String(none));
    assert.equal(trustProxySetting('1'), 1);
    assert.equal(trustProxySetting(' 2 '), 2);
    assert.deepEqual(trustProxySetting('loopback'), ['loopback']);
    assert.deepEqual(trustProxySetting(' 10.0.0.0/8 , 127.0.0.1,'), ['10.0.0.0/8', '127.0.0.1']);
    assert.throws(() => trustProxySetting('true'), /TRUST_PROXY=true would trust any address/);
    assert.throws(() => trustProxySetting('True'), /TRUST_PROXY=true/);
    assert.throws(() => trustProxySetting('the-proxy'), /TRUST_PROXY: .*number of proxies/);
    assert.throws(() => trustProxySetting('10.0.0.0/99'), /TRUST_PROXY/);
  });

  it("reads the limits, with their defaults, and stops at one it can't use", () => {
    assert.deepEqual(requestLimitSettings({}), { perMinute: 1200, signInFailures: 20, joinFailures: 30 });
    assert.deepEqual(requestLimitSettings({}), { ...DEFAULT_LIMITS });
    assert.deepEqual(
      requestLimitSettings({ RATE_LIMIT_PER_MINUTE: '600', SIGN_IN_FAILURES_PER_15_MIN: ' 10 ', JOIN_FAILURES_PER_15_MIN: '' }),
      { perMinute: 600, signInFailures: 10, joinFailures: 30 }
    );
    for (const bad of ['0', '-3', '1.5', 'many']) {
      assert.throws(() => requestLimitSettings({ RATE_LIMIT_PER_MINUTE: bad }), new RegExp(`RATE_LIMIT_PER_MINUTE must be a whole number of 1 or more \\(it is "${bad}"\\)`));
    }
    assert.throws(() => requestLimitSettings({ SIGN_IN_FAILURES_PER_15_MIN: '0' }), /SIGN_IN_FAILURES_PER_15_MIN must be/);
    assert.throws(() => requestLimitSettings({ JOIN_FAILURES_PER_15_MIN: 'x' }), /JOIN_FAILURES_PER_15_MIN must be/);
  });

  it('a PC takes the cloud\'s 429 as "not sure", never as a refusal', () => {
    const answer = (status, code) => ({ status, body: { success: false, error: { code, message: 'x' } } });
    assert.equal(isLimited(answer(429, 'TOO_MANY_JOIN_TRIES')), true);
    assert.equal(isRefusal(answer(429, 'TOO_MANY_JOIN_TRIES')), false);
    assert.equal(isRefusal(answer(429, 'TOO_MANY_REQUESTS')), false);
    assert.equal(isRefusal({ status: 429, body: null }), false);
    // Still: a refusal, and the other answers that leave it unknown
    assert.equal(isRefusal(answer(404, 'INVITE_NOT_FOUND')), true);
    assert.equal(isLimited(answer(404, 'INVITE_NOT_FOUND')), false);
    assert.equal(isRefusal(answer(409, 'JOIN_UNDER_WAY')), false);
    assert.equal(isRefusal(answer(503, 'PHARMACY_UNAVAILABLE')), false);
    assert.equal(isRefusal({ error: new Error('no answer') }), false);
    assert.equal(isLimited({ error: new Error('no answer') }), false);
  });
});

describe("The cloud's proxy setting and limits on an app", () => {
  const servers = [];

  // An app with the limits as cloud.js adds them, and a stand-in for each kind of route
  async function limitedApp({ trustProxy = false, limits = {} } = {}) {
    const app = express();
    addRequestLimits(app, { trustProxy, limits: { perMinute: 100, signInFailures: 100, joinFailures: 100, ...limits } });
    app.use(express.json());
    app.get('/api/v1/where', (req, res) => res.json({ ip: req.ip }));
    app.post('/api/v1/auth/login', (req, res) => res.status(req.body.right ? 200 : 401).json({ success: Boolean(req.body.right) }));
    app.post('/api/v1/join/invite', (req, res) => res.status(req.body.right ? 200 : 404).json({ success: Boolean(req.body.right) }));
    const server = await listen(app);
    servers.push(server);
    return `http://127.0.0.1:${server.address().port}`;
  }

  after(async () => {
    await Promise.all(servers.map(closing));
  });

  it('every request counts towards its address\'s limit a minute; then 429 with Retry-After', async () => {
    const root = await limitedApp({ limits: { perMinute: 5 } });
    for (let n = 0; n < 3; n += 1) assert.equal((await call(root, 'GET', '/api/v1/where')).status, 200);
    // Sign-ins and joins are requests too
    assert.equal((await call(root, 'POST', '/api/v1/auth/login', { body: { right: true } })).status, 200);
    // The header tells of this limit, on every route
    const fifth = await call(root, 'POST', '/api/v1/join/invite', { body: { right: true } });
    assert.equal(fifth.status, 200);
    assert.match(fifth.headers.get('ratelimit') || '', /^limit=5, remaining=0, reset=\d+$/);
    tooMany(await call(root, 'GET', '/api/v1/where'), 'TOO_MANY_REQUESTS', 'a minute');
    tooMany(await call(root, 'POST', '/api/v1/auth/login', { body: { right: true } }), 'TOO_MANY_REQUESTS', 'a minute');
  });

  it('only sign-ins that failed count; past the limit even the right password waits', async () => {
    const root = await limitedApp({ limits: { signInFailures: 2 } });
    for (let n = 0; n < 3; n += 1) assert.equal((await call(root, 'POST', '/api/v1/auth/login', { body: { right: true } })).status, 200);
    assert.equal((await call(root, 'POST', '/api/v1/auth/login', { body: { right: false } })).status, 401);
    assert.equal((await call(root, 'POST', '/api/v1/auth/login', { body: { right: false } })).status, 401);
    tooMany(await call(root, 'POST', '/api/v1/auth/login', { body: { right: false } }), 'TOO_MANY_SIGN_INS', '15 minutes');
    tooMany(await call(root, 'POST', '/api/v1/auth/login', { body: { right: true } }), 'TOO_MANY_SIGN_INS', '15 minutes');
    // The rest of the cloud still answers that address, joins included
    assert.equal((await call(root, 'GET', '/api/v1/where')).status, 200);
    assert.equal((await call(root, 'POST', '/api/v1/join/invite', { body: { right: false } })).status, 404);
  });

  it("joins with codes that didn't work count on their own, the same way", async () => {
    const root = await limitedApp({ limits: { joinFailures: 2 } });
    assert.equal((await call(root, 'POST', '/api/v1/join/invite', { body: { right: true } })).status, 200);
    assert.equal((await call(root, 'POST', '/api/v1/join/invite', { body: { right: false } })).status, 404);
    assert.equal((await call(root, 'POST', '/api/v1/join/invite', { body: { right: false } })).status, 404);
    tooMany(await call(root, 'POST', '/api/v1/join/invite', { body: { right: true } }), 'TOO_MANY_JOIN_TRIES', '15 minutes');
    assert.equal((await call(root, 'POST', '/api/v1/auth/login', { body: { right: false } })).status, 401);
  });

  it("behind a proxy (TRUST_PROXY) each visitor's own address counts; without it X-Forwarded-For is ignored", async () => {
    // One proxy: the address it added (the last), never one the visitor wrote before it
    const behindOne = await limitedApp({ trustProxy: 1, limits: { perMinute: 2 } });
    assert.equal((await call(behindOne, 'GET', '/api/v1/where', { forwardedFor: '203.0.113.5' })).body.ip, '203.0.113.5');
    assert.equal((await call(behindOne, 'GET', '/api/v1/where', { forwardedFor: '198.51.100.1, 203.0.113.5' })).body.ip, '203.0.113.5');
    tooMany(await call(behindOne, 'GET', '/api/v1/where', { forwardedFor: '203.0.113.5' }), 'TOO_MANY_REQUESTS', 'a minute');
    tooMany(await call(behindOne, 'GET', '/api/v1/where', { forwardedFor: '198.51.100.9, 203.0.113.5' }), 'TOO_MANY_REQUESTS', 'a minute');
    assert.equal((await call(behindOne, 'GET', '/api/v1/where', { forwardedFor: '203.0.113.6' })).body.ip, '203.0.113.6');

    // The proxy's own address (Caddy on the same server: loopback)
    const caddy = await limitedApp({ trustProxy: ['loopback'] });
    assert.equal((await call(caddy, 'GET', '/api/v1/where', { forwardedFor: '203.0.113.7' })).body.ip, '203.0.113.7');

    // No proxy trusted: the connection's address, whatever the header says
    const direct = await limitedApp({ trustProxy: false, limits: { perMinute: 2 } });
    const seen = await call(direct, 'GET', '/api/v1/where', { forwardedFor: '203.0.113.5' });
    assert.match(seen.body.ip, /127\.0\.0\.1$/);
    assert.equal((await call(direct, 'GET', '/api/v1/where', { forwardedFor: '203.0.113.6' })).status, 200);
    tooMany(await call(direct, 'GET', '/api/v1/where', { forwardedFor: '203.0.113.7' }), 'TOO_MANY_REQUESTS', 'a minute');
  });
});

describe("The cloud server's proxy setting and limits", { skip: postgresOnly('the cloud server runs on PostgreSQL') }, () => {
  let backend;
  let server;
  let root;
  const limits = { perMinute: 4, signInFailures: 2, joinFailures: 2 };

  before(async () => {
    backend = {
      database: await import('../src/config/database.js'),
      cloud: await import('../src/cloud.js'),
      directory: await import('../src/db/directory/directory.js'),
    };
    await backend.directory.migrateDirectory();
    server = await listen(backend.cloud.createCloudApp({ webDir: null, adminKeys: new Map(), trustProxy: 1, limits }));
    root = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await closing(server);
    if (backend) await backend.database.closeConnections();
  });

  it('answers the address it sees on health, so TRUST_PROXY can be checked from outside', async () => {
    const health = await call(root, 'GET', '/api/v1/health', { forwardedFor: '198.51.100.7' });
    assert.equal(health.status, 200);
    assert.equal(health.body.ip, '198.51.100.7');
    assert.equal(health.body.cloud, true);
  });

  it("limits each address's requests, failed sign-ins and failed joins", async () => {
    // Sign-ins: without a pharmacy code, a failure (400 PHARMACY_REQUIRED)
    const signIn = () => call(root, 'POST', '/api/v1/auth/login', { body: { username: 'kofi', password: 'Wrong-password-1' }, forwardedFor: '198.51.100.8' });
    assert.equal((await signIn()).body.error.code, 'PHARMACY_REQUIRED');
    assert.equal((await signIn()).body.error.code, 'PHARMACY_REQUIRED');
    tooMany(await signIn(), 'TOO_MANY_SIGN_INS', '15 minutes');

    // Joins: an invite that doesn't exist
    const join = () => call(root, 'POST', '/api/v1/join/invite', { body: { invite: 'ZZZZ-ZZZZ-ZZZZ-ZZZZ', deviceId: 'pc-limits-0001' }, forwardedFor: '198.51.100.9' });
    assert.equal((await join()).status, 404);
    assert.equal((await join()).status, 404);
    tooMany(await join(), 'TOO_MANY_JOIN_TRIES', '15 minutes');

    // Every request
    for (let n = 0; n < limits.perMinute; n += 1) {
      assert.equal((await call(root, 'GET', '/api/v1/health', { forwardedFor: '198.51.100.10' })).status, 200);
    }
    tooMany(await call(root, 'GET', '/api/v1/health', { forwardedFor: '198.51.100.10' }), 'TOO_MANY_REQUESTS', 'a minute');
    assert.equal((await call(root, 'GET', '/api/v1/health', { forwardedFor: '198.51.100.11' })).status, 200);
  });

  it("doesn't start with a setting it can't use", () => {
    const create = () => backend.cloud.createCloudApp({ webDir: null, adminKeys: new Map() });
    const kept = { TRUST_PROXY: process.env.TRUST_PROXY, RATE_LIMIT_PER_MINUTE: process.env.RATE_LIMIT_PER_MINUTE };
    try {
      process.env.TRUST_PROXY = 'true';
      assert.throws(create, /TRUST_PROXY=true/);
      process.env.TRUST_PROXY = '1';
      process.env.RATE_LIMIT_PER_MINUTE = '0';
      assert.throws(create, /RATE_LIMIT_PER_MINUTE must be/);
      delete process.env.RATE_LIMIT_PER_MINUTE;
      assert.ok(create());
    } finally {
      for (const [name, value] of Object.entries(kept)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});
