import { describe, it, expect, vi, beforeEach } from 'vitest';

// The real licenseApi against answers shaped like the admin platform's
// (licensePublic.controller.ts), with the Verify step that uses it
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock('../../api/client', () => ({ default: api, api }));

import { verifyLicense, activateLicense, checkServerConnection } from '../licenseApi';
import { verifyLicenseKey } from '../license';

const KEY = 'BQ2W-ABCD-EFGH-JKLM-NPQR';
const jsonResponse = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('licenseApi errors', () => {
  beforeEach(() => {
    globalThis.fetch.mockReset();
  });

  it('keeps the HTTP status and the server\'s answer', async () => {
    globalThis.fetch.mockResolvedValue(jsonResponse(403, { success: false, error: 'License has been revoked' }));

    const error = await verifyLicense(KEY).catch((e) => e);

    expect(error.message).toBe('License has been revoked');
    expect(error.status).toBe(403);
    expect(error.body).toEqual({ success: false, error: 'License has been revoked' });
    expect(error.network).toBe(false);
  });

  it('marks an HTML error page as an unexpected answer, with its status', async () => {
    globalThis.fetch.mockResolvedValue(new Response('<html>Bad gateway</html>', { status: 502 }));

    const error = await verifyLicense(KEY).catch((e) => e);

    expect(error.status).toBe(502);
    expect(error.unexpected).toBe(true);
    expect(error.message).toMatch(/502/);
  });

  it('marks a request that got no answer as a network failure, in plain words', async () => {
    globalThis.fetch.mockRejectedValue(new TypeError('Failed to fetch'));

    const error = await verifyLicense(KEY).catch((e) => e);

    expect(error.network).toBe(true);
    expect(error.status).toBeUndefined();
    expect(error.message).toBe('Could not reach the licence server. Check the internet connection and try again.');
    expect(error.cause).toBeInstanceOf(TypeError);
  });

  it('tells the pharmacist in plain words when Activate gets no answer', async () => {
    // Verify falls back to the format check offline, so Activate goes on to
    // the licence server and Settings shows this message as it is
    globalThis.fetch.mockRejectedValue(new TypeError('Failed to fetch'));
    // No WebGL in jsdom (the device fingerprint skips it)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

    const error = await activateLicense(KEY, { name: 'Test Pharmacy' }).catch((e) => e);

    expect(error.network).toBe(true);
    expect(error.message).toBe('Could not reach the licence server. Check the internet connection and try again.');
    expect(error.message).not.toMatch(/CORS|fetch/i);
  });

  it('says so in plain words when the connection is cut off during the answer', async () => {
    globalThis.fetch.mockResolvedValue({ ok: true, status: 200, text: () => Promise.reject(new TypeError('network error')) });

    const error = await verifyLicense(KEY).catch((e) => e);

    expect(error.network).toBe(true);
    expect(error.status).toBe(200);
    expect(error.message).toBe('The connection to the licence server was cut off. Check the internet connection and try again.');
  });

  it('reports a server that can\'t be reached without guessing from the message', async () => {
    globalThis.fetch.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await checkServerConnection()).toEqual({
      connected: false,
      error: 'Could not reach the licence server. Check the internet connection and try again.',
      network: true,
    });

    globalThis.fetch.mockResolvedValue(jsonResponse(500, { success: false, error: 'Database unavailable' }));
    expect(await checkServerConnection()).toMatchObject({ connected: false, network: false });
  });

  it('reads a valid answer', async () => {
    globalThis.fetch.mockResolvedValue(
      jsonResponse(200, {
        success: true,
        message: 'License is valid',
        data: { valid: true, license: { tier: 'BASIC', tierCode: 'GOLD_TIER', status: 'ACTIVE' }, pharmacy: null },
      })
    );

    expect(await verifyLicense(KEY)).toMatchObject({ valid: true, tier: 'basic', status: 'active' });
  });
});

describe('Verify step (verifyLicenseKey with the real licenseApi)', () => {
  beforeEach(() => {
    globalThis.fetch.mockReset();
  });

  it.each([
    [403, 'License has been revoked'],
    [403, 'License has been suspended'],
    [403, 'License has expired'],
    [403, 'Pharmacy account is not active'],
    [404, 'License key not found'],
    [400, 'Invalid license key checksum'],
  ])('shows %i "%s" as not valid (never as valid offline)', async (status, error) => {
    globalThis.fetch.mockResolvedValue(jsonResponse(status, { success: false, error }));

    expect(await verifyLicenseKey(KEY)).toEqual({ valid: false, error });
  });

  it.each([
    ['too many requests', () => jsonResponse(429, { success: false, error: 'Too many verification requests, please try again later.' })],
    ['a server error', () => jsonResponse(500, { success: false, error: 'License verification failed' })],
    ['an HTML error page', () => new Response('<html>Bad gateway</html>', { status: 502 })],
  ])('checks only the format when the server is unavailable (%s)', async (_, answer) => {
    globalThis.fetch.mockResolvedValue(answer());

    expect(await verifyLicenseKey(KEY)).toMatchObject({ valid: true, offlineValidation: true });
  });

  it('checks only the format without a network', async () => {
    globalThis.fetch.mockRejectedValue(new TypeError('Failed to fetch'));

    expect(await verifyLicenseKey(KEY)).toMatchObject({ valid: true, offlineValidation: true });
    expect(await verifyLicenseKey('not-a-key')).toMatchObject({ valid: false });
  });
});
