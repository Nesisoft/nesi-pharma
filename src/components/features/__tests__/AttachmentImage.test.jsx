import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('@/services/attachments', () => ({ attachmentUrl: vi.fn() }));

import { attachmentUrl } from '@/services/attachments';
import { AttachmentImage } from '../AttachmentImage';

const failWith = (code) => {
  const error = new Error('Not here');
  error.code = code;
  attachmentUrl.mockRejectedValue(error);
};

describe('AttachmentImage', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows the picture once loaded', async () => {
    attachmentUrl.mockResolvedValue('blob:photo-1');
    render(<AttachmentImage attachment={{ id: 'a1', has_thumbnail: false }} alt="Scan, page 1" />);
    expect(await screen.findByAltText('Scan, page 1')).toHaveAttribute('src', 'blob:photo-1');
  });

  it('says a picture missing after a restore can be brought back', async () => {
    failWith('ATTACHMENT_FILE_MISSING');
    render(<AttachmentImage attachment={{ id: 'a2' }} alt="Scan" />);
    const text = await screen.findByText('Not on this PC');
    expect(text.closest('div')).toHaveAttribute('title', 'Bring it back in Settings > Backup & Restore');
  });

  it('says a picture still going across with sync is on its way', async () => {
    failWith('ATTACHMENT_NOT_HERE_YET');
    render(<AttachmentImage attachment={{ id: 'a3' }} alt="Scan" />);
    const text = await screen.findByText('Not here yet');
    expect(text.closest('div')).toHaveAttribute('title', 'It comes with the next sync');
  });

  it("says when a picture couldn't load for another reason", async () => {
    failWith('NETWORK_ERROR');
    render(<AttachmentImage attachment={{ id: 'a4' }} alt="Scan" />);
    const text = await screen.findByText('Could not load');
    expect(text.closest('div')).not.toHaveAttribute('title');
  });
});
