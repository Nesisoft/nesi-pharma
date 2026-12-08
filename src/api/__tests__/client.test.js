import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const toast = vi.hoisted(() => vi.fn());
vi.mock('react-hot-toast', () => ({ default: toast }));

import { api } from '@/api/client';

const answer = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

describe('API client', () => {
  beforeEach(() => {
    toast.mockReset();
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows the notice of a change saved on the cloud that hasn't reached this PC yet", async () => {
    const notice = 'Saved on the cloud. It will show on this PC within a minute.';
    fetch.mockResolvedValueOnce(answer(201, { success: true, data: { id: 'c1' }, notice }));
    const response = await api.post('/product-categories', { name: 'Vitamins' });
    expect(response.data.id).toBe('c1');
    expect(toast).toHaveBeenCalledWith(notice, expect.objectContaining({ duration: expect.any(Number) }));

    fetch.mockResolvedValueOnce(answer(201, { success: true, data: { id: 'c2' } }));
    await api.post('/product-categories', { name: 'Syrups' });
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it('throws the server\'s error with its code and status', async () => {
    fetch.mockResolvedValueOnce(answer(503, { success: false, error: { code: 'CLOUD_UNREACHABLE', message: "This PC can't reach the cloud. Nothing was saved." } }));
    await expect(api.post('/product-categories', { name: 'Offline' })).rejects.toMatchObject({ code: 'CLOUD_UNREACHABLE', status: 503 });
    expect(toast).not.toHaveBeenCalled();
  });
});
