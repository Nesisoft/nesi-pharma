/**
 * The shop network (LAN, the multiPc plan feature): the main PC's certificate,
 * sharing, pairing another PC with a code, the gate that lets only paired PCs
 * through, the plan's PC limit, and removing a PC.
 *
 * The other PC's side is done here as the desktop app will do it: HTTPS to the
 * main PC's listener (on 127.0.0.1 in tests), reading the certificate it was
 * shown, checking the main PC's proof before proving it knows the code.
 */
import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import https from 'https';
import net from 'net';
import os from 'os';
import path from 'path';
import { startTestServer, TEST_PASSWORD } from './harness.js';
import { FULL_PLAN } from './licenceSigning.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-network-'));

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/**
 * A request from another PC on the shop network: { status, body, fingerprint }
 * (fingerprint: SHA-256 of the certificate the listener showed)
 */
function fromPc(port, method, apiPath, { body, device, token, version } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = { Accept: 'application/json' };
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    if (device) headers['X-Device-Token'] = device;
    if (token) headers.Authorization = `Bearer ${token}`;
    if (version) headers['X-App-Version'] = version;
    const request = https.request(
      { host: '127.0.0.1', port, method, path: `/api/v1${apiPath}`, headers, rejectUnauthorized: false, agent: false },
      (response) => {
        const fingerprint = crypto.createHash('sha256').update(response.socket.getPeerCertificate().raw).digest('hex');
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => (text += chunk));
        response.on('end', () => {
          let parsed = text;
          try {
            parsed = JSON.parse(text);
          } catch {
            // not JSON
          }
          resolve({ status: response.statusCode, body: parsed, fingerprint });
        });
      }
    );
    request.on('error', reject);
    if (payload) request.write(payload);
    request.end();
  });
}

/**
 * A request from this PC's page to the desktop app's proxy on a PC that uses
 * the main PC (electron/tillProxy.js): { status, body, headers }
 */
function toProxy(proxyPort, method, url, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const sent = { Accept: 'application/json', ...headers };
    if (payload) {
      sent['Content-Type'] = 'application/json';
      sent['Content-Length'] = Buffer.byteLength(payload);
    }
    const request = http.request({ host: '127.0.0.1', port: proxyPort, method, path: url, headers: sent, agent: false }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => (text += chunk));
      response.on('end', () => {
        let parsed = text;
        try {
          parsed = JSON.parse(text);
        } catch {
          // not JSON
        }
        resolve({ status: response.statusCode, body: parsed, headers: response.headers });
      });
    });
    request.on('error', reject);
    if (payload) request.write(payload);
    request.end();
  });
}

describe('Shop network (LAN)', () => {
  let t;
  let pairing;
  let sharing;
  let certificate;
  let port;

  const network = () => t.request('GET', '/network');

  // The other PC's side of pairing; checks the main PC's proof first
  async function pair(code, { name = 'Till 2', tillNonce = pairing.makeNonce(), fingerprint } = {}) {
    const start = await fromPc(port, 'POST', '/network/pair/start', { body: { tillNonce } });
    if (start.status !== 200) return start;
    const seen = fingerprint || start.fingerprint;
    const { serverNonce, serverProof } = start.body.data;
    assert.equal(serverProof, pairing.serverProof({ code, fingerprint: start.fingerprint, tillNonce, serverNonce }), 'the main PC knows the code');
    const tillProof = pairing.tillProof({ code, fingerprint: seen, tillNonce, serverNonce });
    return fromPc(port, 'POST', '/network/pair/finish', { body: { serverNonce, tillProof, name } });
  }

  async function newCode() {
    const answer = await t.request('POST', '/network/pairing-code');
    assert.equal(answer.status, 201, JSON.stringify(answer.body));
    return answer.body.data.code;
  }

  async function pairedPc(name) {
    const paired = await pair(await newCode(), { name });
    assert.equal(paired.status, 201, JSON.stringify(paired.body));
    return paired.body.data;
  }

  async function signInFrom(device, username = 'admin') {
    const login = await fromPc(port, 'POST', '/auth/login', { device, body: { username, password: TEST_PASSWORD } });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    return login.body.data.token;
  }

  async function usePlan(features) {
    const stored = await t.request('POST', '/licenses/store', {
      body: t.storeBody({ licenseKey: `TEST-NET-${crypto.randomBytes(4).toString('hex').toUpperCase()}`, features }),
    });
    assert.equal(stored.status, 201, JSON.stringify(stored.body));
  }

  before(async () => {
    t = await startTestServer({ dataDir: tempDir });
    pairing = await import('../src/services/networkPairing.js');
    sharing = await import('../src/services/networkSharing.js');
    certificate = await import('../src/services/networkCertificate.js');
    port = await freePort();
  });

  after(async () => {
    mock.timers.reset();
    delete process.env.APP_VERSION;
    await t?.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('makes a self-signed certificate once and keeps it in the data folder', () => {
    certificate.resetNetworkIdentityCache();
    const made = certificate.getNetworkIdentity();
    const x509 = new crypto.X509Certificate(made.certificate);
    assert.equal(x509.subject, 'CN=Adurofie PMS main PC');
    assert.equal(x509.publicKey.asymmetricKeyDetails.namedCurve, 'prime256v1');
    assert.equal(x509.verify(x509.publicKey), true);
    assert.equal(x509.ca, false);
    assert.ok(x509.checkPrivateKey(crypto.createPrivateKey(made.privateKey)));
    assert.match(made.fingerprint, /^[0-9a-f]{64}$/);

    certificate.resetNetworkIdentityCache();
    assert.equal(certificate.getNetworkIdentity().fingerprint, made.fingerprint, 'read back from network-certificate.json');
    assert.ok(fs.existsSync(path.join(tempDir, certificate.CERTIFICATE_FILE)));
  });

  it('shares only for an administrator, on the main PC, with Multi-PC in the plan', async () => {
    assert.equal((await t.request('GET', '/network', { as: 'cashier' })).status, 403);
    const before = await network();
    assert.equal(before.status, 200, JSON.stringify(before.body));
    assert.equal(before.body.data.inPlan, true);
    assert.equal(before.body.data.sharing.enabled, false);
    assert.equal(before.body.data.sharing.running, false);
    assert.deepEqual(before.body.data.pcs, { used: 1, limit: null });
    assert.deepEqual(before.body.data.devices, []);

    // No code before sharing is on
    assert.equal((await t.request('POST', '/network/pairing-code')).body.error.code, 'SHARING_OFF');
    assert.equal((await t.request('PUT', '/network/sharing', { body: { enabled: true, port: 80 } })).status, 400);

    await usePlan({ ...FULL_PLAN, multiPc: false });
    const refused = await t.request('PUT', '/network/sharing', { body: { enabled: true, port } });
    assert.equal(refused.status, 403);
    assert.equal(refused.body.error.code, 'FEATURE_NOT_IN_PLAN');
    await usePlan(FULL_PLAN);

    const on = await t.request('PUT', '/network/sharing', { body: { enabled: true, port } });
    assert.equal(on.status, 200, JSON.stringify(on.body));
    assert.equal(on.body.data.sharing.running, true);
    assert.equal(on.body.data.sharing.port, port);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(tempDir, sharing.SHARING_FILE), 'utf8')), { enabled: true, port });
    const [audit] = await t.db('audit_logs').where({ entity_type: 'network_sharing' });
    assert.match(audit.description, /Started sharing/);

    // The network answers the health check (version only), and nothing else without pairing
    const health = await fromPc(port, 'GET', '/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.app, 'adurofie-pms');
    assert.equal(health.body.instance, undefined);
    assert.equal(health.fingerprint, certificate.getNetworkIdentity().fingerprint);
    const products = await fromPc(port, 'GET', '/products');
    assert.equal(products.status, 401);
    assert.equal(products.body.error.code, 'DEVICE_NOT_PAIRED');
  });

  it('pairs a PC with a code; the PC then signs in and works as on the main PC', async () => {
    const code = await newCode();
    assert.match(code, /^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
    assert.equal((await network()).body.data.pairing.active, true);
    assert.equal((await network()).body.data.pairing.code, undefined, 'the code is shown once');
    // Pairing is for the network's listener only
    assert.equal((await t.request('POST', '/network/pair/start', { body: { tillNonce: pairing.makeNonce() } })).status, 404);

    // Typed in lower case with spaces: still the code
    const paired = await pair(code.toLowerCase().replace('-', ' '), { name: '  Till   2 ' });
    assert.equal(paired.status, 201, JSON.stringify(paired.body));
    const { device, token } = paired.body.data;
    assert.equal(device.name, 'Till 2');
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    const row = await t.db('paired_devices').where({ id: device.id }).first();
    assert.equal(row.token_hash, pairing.tokenHash(token));
    assert.notEqual(row.token_hash, token);
    assert.equal(row.organization_id, t.organization.id);
    assert.equal(row.paired_by, t.users.admin.id);
    const [audit] = await t.db('audit_logs').where({ entity_type: 'paired_device', action: 'create' });
    assert.match(audit.description, /Paired the PC "Till 2"/);

    // One PC per code
    const again = await pair(code);
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'NO_PAIRING_CODE');

    const listed = (await network()).body.data;
    assert.equal(listed.pairing.active, false);
    assert.deepEqual(listed.pcs, { used: 2, limit: null });
    assert.equal(listed.devices.length, 1);
    assert.equal(listed.devices[0].name, 'Till 2');
    assert.equal(listed.devices[0].pairedBy, t.users.admin.full_name || 'admin');
    assert.equal(listed.devices[0].lastSeenAddress, '127.0.0.1');
    assert.equal(listed.devices[0].needsPairing, false);

    // Signs in and works, with the same routes as the main PC
    const signedIn = await signInFrom(token, 'cashier');
    const products = await fromPc(port, 'GET', '/products', { device: token, token: signedIn });
    assert.equal(products.status, 200, JSON.stringify(products.body));
    // A wrong device token, or none, gets nothing
    assert.equal((await fromPc(port, 'GET', '/products', { device: `${token}x`, token: signedIn })).status, 401);
    assert.equal((await fromPc(port, 'GET', '/products', { token: signedIn })).status, 401);

    // The PC checks it still works with the main PC, before anyone signs in
    const check = await fromPc(port, 'GET', '/network/device', { device: token });
    assert.equal(check.status, 200, JSON.stringify(check.body));
    assert.deepEqual(check.body.data.device, { id: device.id, name: 'Till 2' });
    assert.equal(check.body.data.pharmacy, t.organization.name);
    assert.equal((await fromPc(port, 'GET', '/network/device')).body.error.code, 'DEVICE_NOT_PAIRED');
    // Only the shop network's listener answers it
    assert.equal((await t.request('GET', '/network/device')).status, 404);
  });

  it('pairs and works through the desktop app\'s own client and proxy (electron/tillClient.js, tillProxy.js)', async () => {
    const till = await import('../../electron/tillClient.js');
    const { startTillProxy } = await import('../../electron/tillProxy.js');
    const address = `127.0.0.1:${port}`;
    process.env.APP_VERSION = '1.7.0';
    const agents = [];
    const proxies = [];
    try {
      const code = await newCode();
      // A wrong code: the main PC's proof doesn't match, so this PC sends nothing more
      const wrong = `${code[0] === 'A' ? 'B' : 'A'}${code.slice(1)}`;
      await assert.rejects(till.pairWithMainPc({ address, code: wrong, name: 'Till 5', version: '1.7.1' }), { code: 'WRONG_CODE' });
      // Another version: refused before pairing, and the code still works
      await assert.rejects(till.pairWithMainPc({ address, code, name: 'Till 5', version: '1.6.0' }), (error) => {
        assert.equal(error.code, 'APP_VERSION_DIFFERS');
        assert.match(error.message, /1\.6\.0.*1\.7\.0/);
        return true;
      });
      await assert.rejects(till.pairWithMainPc({ address: '127.0.0.1:1', code, version: '1.7.1' }), { code: 'NOT_AN_ADDRESS' });
      await assert.rejects(till.pairWithMainPc({ address, code: 'ABCD', version: '1.7.1' }), { code: 'NOT_A_CODE' });

      const paired = await till.pairWithMainPc({ address, code, name: 'Till 5', version: '1.7.1' });
      assert.equal(paired.fingerprint, certificate.getNetworkIdentity().fingerprint);
      assert.equal(paired.device.name, 'Till 5');
      assert.equal(paired.version, '1.7.0');
      const row = await t.db('paired_devices').where({ id: paired.device.id }).first();
      assert.equal(row.token_hash, pairing.tokenHash(paired.token));
      assert.equal(row.app_version, '1.7.1');

      const agent = new till.PinnedAgent(paired.fingerprint);
      agents.push(agent);
      const target = { host: '127.0.0.1', port, agent, token: paired.token };
      const status = await till.checkMainPc({ ...target, version: '1.7.1' });
      assert.equal(status.state, 'connected', JSON.stringify(status));
      assert.deepEqual(status.device, paired.device);
      assert.equal(status.pharmacy, t.organization.name);
      assert.equal((await till.checkMainPc({ ...target, version: '1.6.0' })).state, 'version-differs');

      const problems = [];
      const clientToken = crypto.randomBytes(32).toString('hex');
      const proxy = await startTillProxy({ getTarget: () => target, clientToken, version: '1.7.1', onProblem: (problem) => problems.push(problem) });
      proxies.push(proxy);
      const page = { 'X-Client-Token': clientToken, Origin: 'null' };

      const login = await toProxy(proxy.port, 'POST', '/api/v1/auth/login', { headers: page, body: { username: 'cashier', password: TEST_PASSWORD } });
      assert.equal(login.status, 200, JSON.stringify(login.body));
      assert.equal(login.headers['access-control-allow-origin'], 'null');
      const signedIn = { ...page, Authorization: `Bearer ${login.body.data.token}` };
      const products = await toProxy(proxy.port, 'GET', '/api/v1/products', { headers: signedIn });
      assert.equal(products.status, 200, JSON.stringify(products.body));
      // The page can't send another PC's device token: the proxy sets this PC's
      assert.equal((await toProxy(proxy.port, 'GET', '/api/v1/products', { headers: { ...signedIn, 'X-Device-Token': 'x'.repeat(43) } })).status, 200);
      // The main PC's own things stay there
      assert.equal((await toProxy(proxy.port, 'GET', '/api/v1/backups', { headers: signedIn })).body.error.code, 'MAIN_PC_ONLY');

      // The page's preflight (packaged: Origin null; development: the Vite server)
      const preflight = await toProxy(proxy.port, 'OPTIONS', '/api/v1/products', {
        headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization,x-client-token' },
      });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers['access-control-allow-origin'], 'http://localhost:5173');
      assert.equal(preflight.headers['access-control-allow-headers'], 'authorization,x-client-token');

      // Only the app's page on this PC: its token, its origin, a loopback Host, the API
      assert.equal((await toProxy(proxy.port, 'GET', '/api/v1/products', { headers: { ...signedIn, 'X-Client-Token': 'nope' } })).body.error.code, 'FORBIDDEN_CLIENT');
      assert.equal((await toProxy(proxy.port, 'GET', '/api/v1/products', { headers: { ...signedIn, Origin: 'https://example.com' } })).body.error.code, 'FORBIDDEN_ORIGIN');
      assert.equal((await toProxy(proxy.port, 'GET', '/api/v1/products', { headers: { ...signedIn, Host: `example.com:${proxy.port}` } })).body.error.code, 'FORBIDDEN_HOST');
      assert.equal((await toProxy(proxy.port, 'GET', '/index.html', { headers: signedIn })).status, 404);
      const health = await toProxy(proxy.port, 'GET', '/api/v1/health');
      assert.equal(health.status, 200);
      assert.equal(health.body.app, 'adurofie-pms');
      assert.deepEqual(problems, []);

      // Something else answering at the main PC's address
      const otherAgent = new till.PinnedAgent('ab'.repeat(32));
      agents.push(otherAgent);
      assert.equal((await till.checkMainPc({ ...target, agent: otherAgent })).state, 'certificate-changed');
      const impostor = await startTillProxy({ getTarget: () => ({ ...target, agent: otherAgent }), clientToken, version: '1.7.1', onProblem: (problem) => problems.push(problem) });
      proxies.push(impostor);
      const refused = await toProxy(impostor.port, 'GET', '/api/v1/products', { headers: signedIn });
      assert.equal(refused.status, 503);
      assert.equal(refused.body.error.code, 'CERTIFICATE_CHANGED');
      assert.equal(problems.at(-1).state, 'certificate-changed');

      // Nothing answering
      const closedPort = await freePort();
      const offAgent = new till.PinnedAgent(paired.fingerprint);
      agents.push(offAgent);
      assert.equal((await till.checkMainPc({ ...target, port: closedPort, agent: offAgent })).state, 'unreachable');
      const off = await startTillProxy({ getTarget: () => ({ ...target, port: closedPort, agent: offAgent }), clientToken, version: '1.7.1', onProblem: (problem) => problems.push(problem) });
      proxies.push(off);
      const unreachable = await toProxy(off.port, 'GET', '/api/v1/products', { headers: signedIn });
      assert.equal(unreachable.status, 503);
      assert.equal(unreachable.body.error.code, 'MAIN_PC_UNREACHABLE');
      assert.equal(problems.at(-1).state, 'unreachable');

      // Removed on the main PC: the next request says so
      await t.request('DELETE', `/network/devices/${paired.device.id}`);
      const removed = await toProxy(proxy.port, 'GET', '/api/v1/products', { headers: signedIn });
      assert.equal(removed.status, 401);
      assert.equal(removed.body.error.code, 'DEVICE_NOT_PAIRED');
      assert.equal(problems.at(-1).state, 'removed');
      assert.equal((await till.checkMainPc({ ...target, version: '1.7.1' })).state, 'removed');
    } finally {
      delete process.env.APP_VERSION;
      for (const proxy of proxies) await proxy.close();
      for (const agent of agents) agent.destroy();
    }
  });

  it('keeps the main PC\'s own things on the main PC', async () => {
    const { token } = await pairedPc('Back office');
    const admin = await signInFrom(token);
    for (const [method, apiPath] of [
      ['GET', '/network'],
      ['PUT', '/network/sharing'],
      ['POST', '/network/pairing-code'],
      ['GET', '/backups'],
      ['POST', '/licenses/store'],
      ['POST', '/licenses/clear'],
      ['GET', '/licenses/device'],
    ]) {
      const answer = await fromPc(port, method, apiPath, { device: token, token: admin, body: {} });
      assert.equal(answer.status, 403, `${method} ${apiPath}`);
      assert.equal(answer.body.error.code, 'MAIN_PC_ONLY', `${method} ${apiPath}`);
    }
    // ...while the rest of Settings works from there
    assert.equal((await fromPc(port, 'GET', '/licenses/current', { device: token, token: admin })).status, 200);
  });

  it('never sends the code: the main PC proves itself first, and wrong proofs void the code', async () => {
    const code = await newCode();
    const tillNonce = pairing.makeNonce();
    const start = await fromPc(port, 'POST', '/network/pair/start', { body: { tillNonce } });
    const { serverNonce, serverProof } = start.body.data;
    // A PC shown another certificate (someone in between) sees the proof fail and stops
    assert.notEqual(serverProof, pairing.serverProof({ code, fingerprint: 'ab'.repeat(32), tillNonce, serverNonce }));
    assert.equal(JSON.stringify(start.body).includes(code.replace('-', '')), false);

    // A PC given a wrong code sees the main PC's proof fail too
    const wrong = code === 'ZZZZZ-ZZZZZ' ? 'YYYYY-YYYYY' : 'ZZZZZ-ZZZZZ';
    assert.notEqual(serverProof, pairing.serverProof({ code: wrong, fingerprint: start.fingerprint, tillNonce, serverNonce }));

    // Someone in between passing on a proof made for its own certificate
    const relayed = pairing.tillProof({ code, fingerprint: 'ab'.repeat(32), tillNonce, serverNonce });
    assert.equal((await fromPc(port, 'POST', '/network/pair/finish', { body: { serverNonce, tillProof: relayed } })).body.error.code, 'PAIRING_FAILED');
    // Proofs of a wrong code, twice more: the code is void
    for (let attempt = 0; attempt < pairing.MAX_WRONG_PROOFS - 1; attempt += 1) {
      const nonce = pairing.makeNonce();
      const step = await fromPc(port, 'POST', '/network/pair/start', { body: { tillNonce: nonce } });
      assert.equal(step.status, 200, JSON.stringify(step.body));
      const proof = pairing.tillProof({ code: wrong, fingerprint: step.fingerprint, tillNonce: nonce, serverNonce: step.body.data.serverNonce });
      const finish = await fromPc(port, 'POST', '/network/pair/finish', { body: { serverNonce: step.body.data.serverNonce, tillProof: proof } });
      assert.equal(finish.status, 403);
      assert.equal(finish.body.error.code, 'PAIRING_FAILED');
    }
    const afterWrong = await pair(code);
    assert.equal(afterWrong.status, 409, JSON.stringify(afterWrong.body));
    assert.equal(afterWrong.body.error.code, 'NO_PAIRING_CODE');

    // At most 5 starts per code
    const busy = await newCode();
    for (let attempt = 0; attempt < pairing.MAX_STARTS; attempt += 1) {
      assert.equal((await fromPc(port, 'POST', '/network/pair/start', { body: { tillNonce: pairing.makeNonce() } })).status, 200);
    }
    assert.equal((await fromPc(port, 'POST', '/network/pair/start', { body: { tillNonce: pairing.makeNonce() } })).body.error.code, 'PAIRING_FAILED');
    assert.equal((await pair(busy)).status, 409);

    // A code lasts 10 minutes
    await newCode();
    mock.timers.enable({ apis: ['Date'], now: Date.now() + pairing.CODE_MINUTES * 60 * 1000 + 1000 });
    try {
      assert.throws(
        () => pairing.startPairing({ tillNonce: pairing.makeNonce(), fingerprint: certificate.getNetworkIdentity().fingerprint }),
        { code: 'NO_PAIRING_CODE' }
      );
    } finally {
      mock.timers.reset();
    }

    // Cancelled on the main PC
    const cancelled = await newCode();
    assert.equal((await t.request('DELETE', '/network/pairing-code')).body.data.active, false);
    assert.equal((await pair(cancelled)).status, 409);
  });

  it('counts the main PC in the plan\'s PC limit; removing a PC frees its place and stops it at once', async () => {
    const { used } = (await network()).body.data.pcs;
    await usePlan({ ...FULL_PLAN, maxPcs: used + 1 });
    assert.deepEqual((await network()).body.data.pcs, { used, limit: used + 1 });
    const { device, token } = await pairedPc('Dispensary');

    const full = await t.request('POST', '/network/pairing-code');
    assert.equal(full.status, 403);
    assert.equal(full.body.error.code, 'PLAN_LIMIT_REACHED');
    assert.match(full.body.error.message, new RegExp(`Your plan allows ${used + 1} PCs on the shop network, the main PC included`));

    // A smaller plan: the PCs paired keep working
    await usePlan({ ...FULL_PLAN, maxPcs: 1 });
    const admin = await signInFrom(token);
    assert.equal((await fromPc(port, 'GET', '/products', { device: token, token: admin })).status, 200);

    const removed = await t.request('DELETE', `/network/devices/${device.id}`);
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.equal(removed.body.data.devices.some((pc) => pc.id === device.id), false);
    const stopped = await fromPc(port, 'GET', '/products', { device: token, token: admin });
    assert.equal(stopped.status, 401);
    assert.equal(stopped.body.error.code, 'DEVICE_NOT_PAIRED');
    assert.equal((await fromPc(port, 'GET', '/network/device', { device: token })).body.error.code, 'DEVICE_NOT_PAIRED');
    assert.equal((await t.request('DELETE', `/network/devices/${device.id}`)).status, 404);
    const [audit] = await t.db('audit_logs').where({ entity_type: 'paired_device', action: 'delete', entity_id: device.id });
    assert.match(audit.description, /Removed the PC "Dispensary"/);

    await usePlan({ ...FULL_PLAN, maxPcs: used + 1 });
    assert.equal((await t.request('POST', '/network/pairing-code')).status, 201);
    await t.request('DELETE', '/network/pairing-code');
    await usePlan(FULL_PLAN);
  });

  it('renames a PC', async () => {
    const { device } = await pairedPc('PC');
    const renamed = await t.request('PATCH', `/network/devices/${device.id}`, { body: { name: 'Front counter' } });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal(renamed.body.data.devices.find((pc) => pc.id === device.id).name, 'Front counter');
    assert.equal((await t.request('PATCH', `/network/devices/${device.id}`, { body: { name: 'x'.repeat(61) } })).status, 400);
  });

  it('stops the PCs when the plan drops Multi-PC or the versions differ', async () => {
    const { token } = await pairedPc('Till 3');
    const admin = await signInFrom(token);

    await usePlan({ ...FULL_PLAN, multiPc: false });
    const outOfPlan = await fromPc(port, 'GET', '/products', { device: token, token: admin });
    assert.equal(outOfPlan.status, 403);
    assert.equal(outOfPlan.body.error.code, 'NETWORK_NOT_IN_PLAN');
    // The PC's check says so before anyone signs in
    assert.equal((await fromPc(port, 'GET', '/network/device', { device: token })).body.error.code, 'NETWORK_NOT_IN_PLAN');
    await usePlan(FULL_PLAN);

    process.env.APP_VERSION = '1.7.0';
    try {
      const older = await fromPc(port, 'GET', '/products', { device: token, token: admin, version: '1.6.3' });
      assert.equal(older.status, 409);
      assert.equal(older.body.error.code, 'APP_VERSION_DIFFERS');
      assert.match(older.body.error.message, /1\.6\.3.*1\.7\.0/);
      const olderCheck = await fromPc(port, 'GET', '/network/device', { device: token, version: '1.6.3' });
      assert.equal(olderCheck.status, 409);
      assert.equal(olderCheck.body.error.code, 'APP_VERSION_DIFFERS');
      assert.equal((await fromPc(port, 'GET', '/network/device', { device: token, version: '1.7.2' })).body.data.version, '1.7.0');
      assert.equal((await fromPc(port, 'GET', '/products', { device: token, token: admin, version: '1.7.2' })).status, 200);
      assert.equal((await fromPc(port, 'GET', '/health')).body.version, '1.7.0');
    } finally {
      delete process.env.APP_VERSION;
    }
  });

  it('makes every PC pair again when the main PC\'s certificate changes', async () => {
    const { device, token } = await pairedPc('Till 4');
    fs.rmSync(path.join(tempDir, certificate.CERTIFICATE_FILE));
    certificate.resetNetworkIdentityCache();
    // Sharing again shows the new certificate
    await t.request('PUT', '/network/sharing', { body: { enabled: false } });
    await t.request('PUT', '/network/sharing', { body: { enabled: true, port } });
    const answer = await fromPc(port, 'GET', '/products', { device: token });
    assert.equal(answer.status, 401);
    assert.equal(answer.body.error.code, 'DEVICE_NOT_PAIRED');
    assert.equal(answer.fingerprint, certificate.getNetworkIdentity().fingerprint);
    const listed = (await network()).body.data.devices.find((pc) => pc.id === device.id);
    assert.equal(listed.needsPairing, true);
  });

  it('stops listening on the shop network when sharing is turned off', async () => {
    // src/index.js tells the desktop app after each change (its tray and starting with Windows)
    const seen = [];
    const stopWatching = sharing.onSharingChange(() => seen.push({ ...sharing.readSharingSettings(), ...sharing.networkListenerState() }));
    try {
      const off = await t.request('PUT', '/network/sharing', { body: { enabled: false } });
      assert.equal(off.status, 200);
      assert.equal(off.body.data.sharing.running, false);
      assert.equal(off.body.data.sharing.enabled, false);
      await assert.rejects(fromPc(port, 'GET', '/health'), { code: 'ECONNREFUSED' });
      assert.equal(sharing.readSharingSettings().enabled, false);
      assert.ok(seen.length >= 1);
      assert.equal(seen.at(-1).enabled, false);
      assert.equal(seen.at(-1).running, false);
    } finally {
      stopWatching();
    }
  });

  it('reports a port another program uses instead of failing', async () => {
    const blocker = net.createServer();
    await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    try {
      const busy = blocker.address().port;
      const answer = await t.request('PUT', '/network/sharing', { body: { enabled: true, port: busy } });
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      assert.equal(answer.body.data.sharing.running, false);
      assert.match(answer.body.data.sharing.error, new RegExp(`Port ${busy} is already used by another program`));
    } finally {
      await t.request('PUT', '/network/sharing', { body: { enabled: false } });
      await new Promise((resolve) => blocker.close(resolve));
    }
  });
});

describe('Pairing codes and proofs', () => {
  it('reads a code as people type it', async () => {
    const { normalizeCode, formatCode } = await import('../src/services/networkPairing.js');
    assert.equal(normalizeCode('ab1cd-ef0gh'), 'AB1CDEF0GH');
    assert.equal(normalizeCode('abicd efogh'), 'AB1CDEF0GH');
    assert.equal(normalizeCode('ABLCD-EFOGH'), 'AB1CDEF0GH');
    assert.equal(normalizeCode('ABCD-EFGH'), null);
    assert.equal(normalizeCode('ABCDE-FGHJU'), null);
    assert.equal(formatCode('AB1CDEF0GH'), 'AB1CD-EF0GH');
  });

  it('gives a different proof for each side, certificate, nonce and code', async () => {
    const { serverProof, tillProof, makeNonce } = await import('../src/services/networkPairing.js');
    const values = { code: 'AB1CD-EF0GH', fingerprint: 'cd'.repeat(32), tillNonce: makeNonce(), serverNonce: makeNonce() };
    const proofs = new Set([
      serverProof(values),
      tillProof(values),
      serverProof({ ...values, fingerprint: 'ce'.repeat(32) }),
      serverProof({ ...values, tillNonce: makeNonce() }),
      serverProof({ ...values, code: 'AB1CD-EF0GJ' }),
    ]);
    assert.equal(proofs.size, 5);
    assert.equal(serverProof(values), serverProof({ ...values, code: 'ab1cd ef0gh', fingerprint: values.fingerprint.toUpperCase() }));
  });

  it('gives the same proofs as the desktop app\'s copy (electron/tillClient.js)', async () => {
    const server = await import('../src/services/networkPairing.js');
    const till = await import('../../electron/tillClient.js');
    const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    for (let i = 0; i < 20; i += 1) {
      const code = Array.from(crypto.randomBytes(10), (byte) => alphabet[byte % 32]).join('');
      const values = { code, fingerprint: crypto.randomBytes(32).toString('hex'), tillNonce: server.makeNonce(), serverNonce: server.makeNonce() };
      assert.equal(till.serverProof(values), server.serverProof(values));
      assert.equal(till.tillProof(values), server.tillProof(values));
    }
    for (const typed of ['ab1cd-ef0gh', 'ABLCD EFOGH', 'abicd efogh', 'ABCD-EFGH', 'ABCDE-FGHJU', '', null]) {
      assert.equal(till.normalizeCode(typed), server.normalizeCode(typed), String(typed));
    }
  });

  it('counts the main PC against the limit (pure)', async () => {
    const { pcLimitRefusal } = await import('../src/services/networkPairing.js');
    assert.equal(pcLimitRefusal({ used: 1, limit: 2 }), null);
    assert.match(pcLimitRefusal({ used: 2, limit: 2 }), /allows 2 PCs.*has 2/);
    assert.match(pcLimitRefusal({ used: 1, limit: 1 }), /allows 1 PC on/);
    assert.equal(pcLimitRefusal({ used: 50, limit: -1 }), null);
    assert.equal(pcLimitRefusal({ used: 50, limit: null }), null);
  });
});
