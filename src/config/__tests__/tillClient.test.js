import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import {
  MAIN_PC_FILE,
  DEFAULT_NETWORK_PORT,
  PinnedAgent,
  parseMainPcAddress,
  addressText,
  formatFingerprint,
  readMainPc,
  writeMainPc,
  forgetMainPc,
  createMainPcMonitor,
  stateOfRefusal,
  stateOfConnectionError,
  sameAppRelease,
} from '../../../electron/tillClient.js';
import { createTillMode } from '../../../electron/tillMode.js';

// A PC that uses the main PC's data (LAN part 3: electron/tillClient.js,
// tillMode.js; main.js wires them to the window). Pairing, the pinned
// connection and the proxy are tested against a real main PC in
// backend/test/network.test.js.

const protect = {
  encrypt: (text) => Buffer.from(`enc:${text}`).toString('base64'),
  decrypt: (value) => {
    const text = Buffer.from(value, 'base64').toString('utf8');
    if (!text.startsWith('enc:')) throw new Error('Not this Windows user\'s');
    return text.slice(4);
  },
};
const paired = {
  host: '192.168.1.20',
  port: DEFAULT_NETWORK_PORT,
  fingerprint: 'ab'.repeat(32),
  device: { id: 'device-1', name: 'Till 2' },
  token: 't'.repeat(43),
  pharmacy: 'Test Pharmacy',
};
const connected = { state: 'connected', message: null };

/** GET from this PC's proxy, as a page without the client token: { status, body } */
function getFromProxy(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => (text += chunk));
        response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(text) }));
      })
      .on('error', reject);
  });
}
const unreachable = { state: 'unreachable', message: 'No answer' };

let dataDir;
beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-till-'));
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('The main PC\'s address', () => {
  it('reads it as people type it, the sharing port by default', () => {
    expect(parseMainPcAddress('192.168.1.20:47821')).toEqual({ host: '192.168.1.20', port: 47821 });
    expect(parseMainPcAddress(' 192.168.1.20 ')).toEqual({ host: '192.168.1.20', port: 47821 });
    expect(parseMainPcAddress('https://192.168.1.20:50000/')).toEqual({ host: '192.168.1.20', port: 50000 });
    expect(parseMainPcAddress('FRONT-DESK')).toEqual({ host: 'FRONT-DESK', port: 47821 });
    expect(parseMainPcAddress('front-desk.local:47822')).toEqual({ host: 'front-desk.local', port: 47822 });
    expect(parseMainPcAddress('[fe80::1]:47821')).toEqual({ host: 'fe80::1', port: 47821 });
    for (const typed of ['', '192.168.1.300', '192.168.1.20:80', '192.168.1.20:70000', 'front desk', 'a:b:c', 'user@host', 'host/path', '-front', null]) {
      expect(parseMainPcAddress(typed), String(typed)).toBeNull();
    }
    expect(addressText({ host: '192.168.1.20', port: 47821 })).toBe('192.168.1.20:47821');
    expect(addressText({ host: 'fe80::1', port: 47821 })).toBe('[fe80::1]:47821');
    expect(formatFingerprint('ab'.repeat(4))).toBe('AB:AB:AB:AB');
  });

  it('agrees on versions as the main PC does (major.minor)', () => {
    expect(sameAppRelease('1.6.0', '1.6.3')).toBe(true);
    expect(sameAppRelease('1.6.0', '1.7.0')).toBe(false);
    expect(sameAppRelease(null, '1.7.0')).toBe(true);
  });

  it('pins connections to a certificate fingerprint', () => {
    expect(new PinnedAgent('AB'.repeat(32)).fingerprint).toBe('ab'.repeat(32));
    expect(() => new PinnedAgent('not a fingerprint')).toThrow();
  });
});

describe('main-pc.json', () => {
  it('keeps the main PC, with the device token encrypted', () => {
    expect(readMainPc(dataDir, protect)).toBeNull();
    writeMainPc(dataDir, paired, protect);
    const text = fs.readFileSync(path.join(dataDir, MAIN_PC_FILE), 'utf8');
    expect(text).not.toContain(paired.token);
    expect(JSON.parse(text).token.protection).toBe('dpapi');
    const saved = readMainPc(dataDir, protect);
    expect(saved).toMatchObject({
      host: paired.host,
      port: paired.port,
      fingerprint: paired.fingerprint,
      token: paired.token,
      device: paired.device,
      pharmacy: paired.pharmacy,
    });
    expect(saved.problem).toBeUndefined();
    expect(Date.parse(saved.pairedAt)).toBeGreaterThan(0);
    forgetMainPc(dataDir);
    expect(readMainPc(dataDir, protect)).toBeNull();
  });

  it('keeps the token as the data folder keeps its other secrets when Windows can\'t encrypt', () => {
    writeMainPc(dataDir, paired, { encrypt: () => null });
    expect(JSON.parse(fs.readFileSync(path.join(dataDir, MAIN_PC_FILE), 'utf8')).token.protection).toBe('none');
    expect(readMainPc(dataDir, {}).token).toBe(paired.token);
  });

  it('still means "uses a main PC" when it can\'t be read, so the PC pairs again', () => {
    writeMainPc(dataDir, paired, protect);
    // Copied to another Windows user: DPAPI can't open the token
    expect(readMainPc(dataDir, { decrypt: () => { throw new Error('Not this user\'s'); } })).toMatchObject({
      host: paired.host,
      token: null,
      problem: 'unreadable',
    });
    fs.writeFileSync(path.join(dataDir, MAIN_PC_FILE), '{ broken');
    expect(readMainPc(dataDir, protect)).toMatchObject({ host: null, token: null, problem: 'unreadable' });
  });
});

describe('Checking the main PC', () => {
  it('checks every 15 seconds while it works, every 3 while not, and tells each change once', async () => {
    vi.useFakeTimers();
    const answers = [connected, connected, unreachable, unreachable, connected];
    const check = vi.fn(async () => answers.shift() ?? connected);
    const changes = [];
    const monitor = createMainPcMonitor({ check, onChange: (status) => changes.push(status.state) });
    await monitor.now();
    expect(changes).toEqual(['connected']);
    await vi.advanceTimersByTimeAsync(14999);
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(check).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(15000);
    expect(changes).toEqual(['connected', 'unreachable']);
    await vi.advanceTimersByTimeAsync(3000);
    expect(check).toHaveBeenCalledTimes(4);
    expect(changes).toEqual(['connected', 'unreachable']);
    await vi.advanceTimersByTimeAsync(3000);
    expect(changes).toEqual(['connected', 'unreachable', 'connected']);
    expect(monitor.last().state).toBe('connected');
    monitor.stop();
    await vi.advanceTimersByTimeAsync(60000);
    expect(check).toHaveBeenCalledTimes(5);
  });

  it('tells at once when a request found a problem, then checks again soon', async () => {
    vi.useFakeTimers();
    const check = vi.fn(async () => ({ state: 'removed', message: 'Pair it again' }));
    check.mockResolvedValueOnce(connected);
    const changes = [];
    const monitor = createMainPcMonitor({ check, onChange: (status) => changes.push(status.state) });
    await monitor.now();
    monitor.report({ state: 'removed', message: 'Pair it again' });
    expect(changes).toEqual(['connected', 'removed']);
    await vi.advanceTimersByTimeAsync(3000);
    expect(check).toHaveBeenCalledTimes(2);
    // The same problem again: not told twice
    expect(changes).toEqual(['connected', 'removed']);
    monitor.stop();
  });

  it('counts a check that fails as no answer', async () => {
    const monitor = createMainPcMonitor({ check: async () => { throw Object.assign(new Error('boom'), { code: 'ECONNRESET' }); } });
    expect((await monitor.now()).state).toBe('unreachable');
    monitor.stop();
  });

  it('knows which refusals are about this PC', () => {
    expect(stateOfRefusal('DEVICE_NOT_PAIRED')).toBe('removed');
    expect(stateOfRefusal('NETWORK_NOT_IN_PLAN')).toBe('not-in-plan');
    expect(stateOfRefusal('APP_VERSION_DIFFERS')).toBe('version-differs');
    // A sign-in that ran out, or the main PC's own things: the page handles them
    expect(stateOfRefusal('TOKEN_EXPIRED')).toBeNull();
    expect(stateOfRefusal('MAIN_PC_ONLY')).toBeNull();
    expect(stateOfConnectionError({ code: 'CERTIFICATE_CHANGED' }).state).toBe('certificate-changed');
    expect(stateOfConnectionError({ code: 'ECONNREFUSED', message: 'refused' })).toEqual({ state: 'unreachable', message: 'refused' });
  });
});

describe('A PC using the main PC (electron/tillMode.js)', () => {
  it('starts the page\'s proxy and asks the main PC once before the window opens', async () => {
    writeMainPc(dataDir, paired, protect);
    const check = vi.fn(async () => ({ ...connected, device: paired.device, pharmacy: paired.pharmacy }));
    const statuses = [];
    const till = createTillMode({ dataDir, version: '1.6.0', clientToken: 'c'.repeat(64), protect, onStatus: (status) => statuses.push(status.state), check });
    expect(till.isConfigured()).toBe(true);
    expect(till.isOn()).toBe(false);
    try {
      const status = await till.start();
      expect(status.state).toBe('connected');
      expect(statuses).toEqual(['connected']);
      expect(till.isOn()).toBe(true);
      expect(till.baseUrl()).toBe(`http://127.0.0.1:${till.port()}`);
      expect(check).toHaveBeenCalledWith(expect.objectContaining({ host: paired.host, port: paired.port, token: paired.token, version: '1.6.0' }));
      expect(check.mock.calls[0][0].agent).toBeInstanceOf(PinnedAgent);
      expect(till.info()).toMatchObject({
        tillMode: true,
        mainPc: { address: '192.168.1.20:47821', pharmacy: paired.pharmacy, device: paired.device },
        status: { state: 'connected' },
      });
      expect(till.info().mainPc.fingerprint).toMatch(/^AB:AB:/);
      // Only the app's page: a request without its client token never leaves this PC
      const refused = await getFromProxy(`${till.baseUrl()}/api/v1/products`);
      expect(refused.status).toBe(403);
      expect(refused.body.error.code).toBe('FORBIDDEN_CLIENT');

      await till.disconnect();
      expect(till.isOn()).toBe(false);
      expect(till.isConfigured()).toBe(false);
    } finally {
      await till.stop();
    }
  });

  it('asks to pair again, without reaching out, when main-pc.json can\'t be read', async () => {
    fs.writeFileSync(path.join(dataDir, MAIN_PC_FILE), '{ broken');
    const check = vi.fn();
    const till = createTillMode({ dataDir, version: '1.6.0', clientToken: 'c'.repeat(64), protect, check });
    try {
      expect(till.isConfigured()).toBe(true);
      const status = await till.start();
      expect(status.state).toBe('removed');
      expect(status.message).toMatch(/Pair it again/);
      expect(check).not.toHaveBeenCalled();
    } finally {
      await till.stop();
    }
  });
});
