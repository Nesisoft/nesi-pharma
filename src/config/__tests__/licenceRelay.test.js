// The desktop app sends the backend's licence requests (electron/licenceRelay.js)
import { describe, it, expect, vi } from 'vitest';
import { isLicenceServerRequest, relayLicenceRequest } from '../../../electron/licenceRelay.js';

const SERVER = 'https://adurofie.nesisoft.com';

describe('Licence request relay', () => {
  it('only sends requests to the licence server\'s public licence API', () => {
    expect(isLicenceServerRequest(`${SERVER}/api/public/license/verify`, SERVER)).toBe(true);
    expect(isLicenceServerRequest(`${SERVER}/api/public/license/plans`, SERVER)).toBe(true);
    expect(isLicenceServerRequest(`${SERVER}/api/admin/licenses`, SERVER)).toBe(false);
    expect(isLicenceServerRequest('https://evil.example/api/public/license/verify', SERVER)).toBe(false);
    expect(isLicenceServerRequest('not a url', SERVER)).toBe(false);
  });

  it('sends the request and answers with the status, the Date header and the body', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"success":true}', { status: 200, headers: { date: 'Tue, 24 Nov 2026 08:00:00 GMT' } }));

    const result = await relayLicenceRequest(
      { id: 'r1', url: `${SERVER}/api/public/license/verify`, method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"licenseKey":"K"}', timeoutMs: 5000 },
      { licenceServer: SERVER, fetchImpl }
    );

    expect(result).toEqual({ type: 'licence-fetch-result', id: 'r1', status: 200, date: 'Tue, 24 Nov 2026 08:00:00 GMT', text: '{"success":true}' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(`${SERVER}/api/public/license/verify`);
    expect(init).toMatchObject({ method: 'POST', body: '{"licenseKey":"K"}' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('answers with the error when the request fails, and refuses other addresses without sending', async () => {
    const failing = vi.fn(async () => {
      throw Object.assign(new Error('net::ERR_PROXY_CONNECTION_FAILED'), { code: 'ERR_PROXY' });
    });
    const failed = await relayLicenceRequest({ id: 'r2', url: `${SERVER}/api/public/license/plans` }, { licenceServer: SERVER, fetchImpl: failing });
    expect(failed.error).toMatchObject({ message: 'net::ERR_PROXY_CONNECTION_FAILED', code: 'ERR_PROXY' });

    const fetchImpl = vi.fn();
    const refused = await relayLicenceRequest({ id: 'r3', url: 'https://evil.example/x' }, { licenceServer: SERVER, fetchImpl });
    expect(refused.error.message).toMatch(/Only the licence server/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
