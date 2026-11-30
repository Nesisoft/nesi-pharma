import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../api/client', () => ({
  api: { get: vi.fn(), post: vi.fn(), delete: vi.fn(), getBlob: vi.fn() },
}));

import { api } from '../../api/client';
import { listAttachments, uploadAttachment, removeAttachment, attachmentUrl } from '../attachments';

describe('Attachments service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    URL.createObjectURL = vi.fn((blob) => `blob:${blob.size}`);
  });

  it('lists, saves and removes a record\'s pictures', async () => {
    api.get.mockResolvedValue({ success: true, data: [{ id: 'a1' }] });
    expect(await listAttachments('prescription', 'rx-1')).toEqual([{ id: 'a1' }]);
    expect(api.get).toHaveBeenCalledWith('/attachments', { entity_type: 'prescription', entity_id: 'rx-1' });

    api.post.mockResolvedValue({ success: true, data: { id: 'a2' } });
    const picture = { file: new Blob([new Uint8Array([1, 2, 3])]), thumbnail: new Blob([new Uint8Array([4])]) };
    await uploadAttachment({ entityType: 'prescription', entityId: 'rx-1', picture, fileName: 'page.jpg' });
    expect(api.post).toHaveBeenCalledWith('/attachments', {
      entity_type: 'prescription',
      entity_id: 'rx-1',
      data: 'AQID',
      thumbnail: 'BA==',
      file_name: 'page.jpg',
    });

    api.delete.mockResolvedValue({ success: true, data: { removed: true } });
    await removeAttachment('a2');
    expect(api.delete).toHaveBeenCalledWith('/attachments/a2');
  });

  it('loads a picture once, and tries again after a failure', async () => {
    api.getBlob.mockResolvedValueOnce(new Blob([new Uint8Array(5)]));
    expect(await attachmentUrl('p1')).toBe('blob:5');
    expect(await attachmentUrl('p1')).toBe('blob:5');
    expect(api.getBlob).toHaveBeenCalledTimes(1);
    expect(api.getBlob).toHaveBeenCalledWith('/attachments/p1/file');

    api.getBlob.mockRejectedValueOnce(Object.assign(new Error('missing'), { code: 'ATTACHMENT_FILE_MISSING' }));
    await expect(attachmentUrl('p2', { thumbnail: true })).rejects.toMatchObject({ code: 'ATTACHMENT_FILE_MISSING' });
    api.getBlob.mockResolvedValueOnce(new Blob([new Uint8Array(2)]));
    expect(await attachmentUrl('p2', { thumbnail: true })).toBe('blob:2');
    expect(api.getBlob).toHaveBeenLastCalledWith('/attachments/p2/thumbnail');
  });
});
