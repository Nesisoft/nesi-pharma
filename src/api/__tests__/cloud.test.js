/**
 * The app on the cloud (api/cloud.js): the server says so at /setup/status,
 * and every request then names its pharmacy with the code typed at sign-in.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { api } from '../client';
import { isCloud, setCloud, getPharmacyCode, setPharmacyCode, PHARMACY_CODE_HEADER } from '../cloud';
import { getSetupStatus } from '../../services/setup';

const answer = (data, status = 200) => ({ ok: status < 400, status, json: async () => ({ success: true, data }), blob: async () => new Blob(['x']) });

// This browser's storage (test/setup.js mocks localStorage)
let stored;
const sentHeaders = (call = 0) => fetch.mock.calls[call][1].headers;

describe('The app on the cloud', () => {
  beforeEach(() => {
    stored = {};
    localStorage.getItem.mockImplementation((key) => stored[key] ?? null);
    localStorage.setItem.mockImplementation((key, value) => {
      stored[key] = String(value);
    });
    fetch.mockReset();
    fetch.mockResolvedValue(answer({}));
  });

  afterEach(() => setCloud(false));

  it('learns it is on the cloud from the setup status, the first thing it asks', async () => {
    fetch.mockResolvedValueOnce(answer({ status: 'READY', initialized: true, cloud: true }));
    expect(await getSetupStatus()).toMatchObject({ status: 'READY', cloud: true });
    expect(isCloud()).toBe(true);

    // The desktop's backend says nothing of the cloud
    fetch.mockResolvedValueOnce(answer({ status: 'READY', initialized: true }));
    await getSetupStatus();
    expect(isCloud()).toBe(false);
  });

  it('keeps the code as typed, made comparable', () => {
    expect(getPharmacyCode()).toBe('');
    setPharmacyCode('  Agnes-Pharmacy ');
    expect(getPharmacyCode()).toBe('agnes-pharmacy');
  });

  it("names the pharmacy in every request on the cloud, files too", async () => {
    setCloud(true);
    setPharmacyCode('agnes-pharmacy');
    stored.auth_token = 'token-1';

    await api.get('/products');
    await api.post('/sales', { total: 1 });
    await api.getBlob('/attachments/a1/file');
    for (const call of [0, 1, 2]) {
      expect(sentHeaders(call)[PHARMACY_CODE_HEADER]).toBe('agnes-pharmacy');
      expect(sentHeaders(call).Authorization).toBe('Bearer token-1');
    }
  });

  it('sends no code before one was typed, or off the cloud', async () => {
    setCloud(true);
    await api.get('/setup/status');
    expect(sentHeaders(0)).not.toHaveProperty(PHARMACY_CODE_HEADER);

    // The desktop app, even with a code left in this browser
    setCloud(false);
    stored.pharmacy_code = 'agnes-pharmacy';
    await api.get('/products');
    await api.getBlob('/attachments/a1/file');
    expect(sentHeaders(1)).not.toHaveProperty(PHARMACY_CODE_HEADER);
    expect(sentHeaders(2)).not.toHaveProperty(PHARMACY_CODE_HEADER);
  });
});
