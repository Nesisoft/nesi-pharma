/**
 * The shop network (LAN) in the real backend process (src/index.js), started
 * as the desktop app starts it: sharing comes back on at start when this
 * PC's setting says so, requests from the network need no client token and
 * may name the main PC by its network address, but still a paired PC's
 * device token, and the app's own loopback listener keeps its checks.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import https from 'https';
import net from 'net';
import os from 'os';
import path from 'path';
import { spawnBackend } from './backendProcess.js';
import { buildPharmacyDatabase } from './backupFixtures.js';
import { sqliteOnly } from './postgresTestDatabase.js';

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

// HTTPS from "another PC", naming the main PC by a network address
function fromPc(port, apiPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = https.request(
      {
        host: '127.0.0.1',
        port,
        path: `/api/v1${apiPath}`,
        headers: { Host: `192.168.1.20:${port}`, ...headers },
        rejectUnauthorized: false,
        agent: false,
      },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => (text += chunk));
        response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(text) }));
      }
    );
    request.on('error', reject);
    request.end();
  });
}

describe('Shop network in the backend process', { skip: sqliteOnly('the desktop backend runs on its SQLite file') }, () => {
  let dataDir;
  let backend;
  let port;

  before(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-network-process-'));
    await buildPharmacyDatabase(path.join(dataDir, 'pharmacy.db'));
    port = await freePort();
    fs.writeFileSync(path.join(dataDir, 'network-sharing.json'), JSON.stringify({ enabled: true, port }));
    backend = spawnBackend(dataDir, { logLevel: 'silent', env: { NETWORK_HOST: '127.0.0.1', APP_VERSION: '1.6.0' } });
    await backend.ready;
  });

  after(async () => {
    await backend?.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('shares again at start, with the version but nothing else for an unpaired PC', async () => {
    let health = null;
    // The listener starts just after the "ready" message
    for (let attempt = 0; attempt < 50 && !health; attempt += 1) {
      health = await fromPc(port, '/health').catch(() => null);
      if (!health) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(health, 'the backend listens on the shop network');
    assert.equal(health.status, 200);
    assert.deepEqual(health.body, { success: true, app: 'adurofie-pms', version: '1.6.0' });
    assert.ok(fs.existsSync(path.join(dataDir, 'network-certificate.json')));

    // No client token and a network address are fine here: the device token decides
    const products = await fromPc(port, '/products');
    assert.equal(products.status, 401);
    assert.equal(products.body.error.code, 'DEVICE_NOT_PAIRED');
    assert.equal((await fromPc(port, '/products', { 'X-Device-Token': 'not-a-paired-pc-token-at-all' })).body.error.code, 'DEVICE_NOT_PAIRED');
  });

  it('tells the desktop app it shares, and whether the plan includes Multi-PC', async () => {
    // electron/mainPc.js keeps the app in the tray and starts it with Windows from this
    const notice = await backend.waitForMessage((message) => message.type === 'network' && message.running);
    assert.deepEqual(notice, { type: 'network', enabled: true, running: true, port, error: null, inPlan: false });
  });

  it('keeps the loopback listener\'s own checks', async () => {
    const { port: loopbackPort } = await backend.ready;
    const noToken = await fetch(`http://127.0.0.1:${loopbackPort}/api/v1/products`);
    assert.equal(noToken.status, 403);
    assert.equal((await noToken.json()).error.code, 'FORBIDDEN_CLIENT');
    // Pairing only on the network's listener
    const pairing = await backend.request('POST', '/network/pair/start', { body: { tillNonce: '0'.repeat(32) } });
    assert.equal(pairing.status, 404);
  });

  it('stops quickly with the network listener open', async () => {
    const { code, ms } = await backend.shutdown();
    assert.equal(code, 0);
    assert.ok(ms < 1500, `took ${ms} ms`);
    await assert.rejects(fromPc(port, '/health'), { code: 'ECONNREFUSED' });
  });
});
