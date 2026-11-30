import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// The common components pull in the theme store, which reads matchMedia at import time
vi.hoisted(() => {
  window.matchMedia ??= (query) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  });
});

const attachments = vi.hoisted(() => ({
  listAttachments: vi.fn(),
  uploadAttachment: vi.fn(),
  removeAttachment: vi.fn(),
  attachmentUrl: vi.fn(),
}));
vi.mock('@/services/attachments', () => attachments);
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: toast }));

import { ScanPages } from '../ScanPages';

const page = (id, extra = {}) => ({ id, has_thumbnail: true, created_at: '2026-11-30T10:00:00Z', created_by_name: 'Ama Pharmacist', ...extra });

describe('A prescription\'s scanned pages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    attachments.attachmentUrl.mockImplementation(async (id, { thumbnail } = {}) => `blob:${id}:${thumbnail ? 'thumb' : 'full'}`);
  });

  it('shows the pages\' previews and opens one full size', async () => {
    attachments.listAttachments.mockResolvedValue([page('a1'), page('a2')]);
    const onCountChange = vi.fn();
    render(<ScanPages entityId="rx-1" label="Prescription RX-1" onCountChange={onCountChange} />);
    await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(2));
    expect(screen.getByAltText('Prescription RX-1 page 1').getAttribute('src')).toBe('blob:a1:thumb');
    expect(onCountChange).toHaveBeenCalledWith(2);
    // Nothing to add or remove without permission
    expect(screen.queryByText('Add Page')).toBeNull();
    expect(screen.queryByTitle('Remove page 1')).toBeNull();

    fireEvent.click(screen.getByTitle('Open page 2'));
    const viewer = await screen.findByTestId('image-viewer');
    expect(viewer.textContent).toContain('page 2 of 2');
    await waitFor(() => expect(screen.getByAltText('Prescription RX-1, page 2').getAttribute('src')).toBe('blob:a2:full'));
    expect(viewer.textContent).toContain('Added by Ama Pharmacist');
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByTestId('image-viewer').textContent).toContain('page 1 of 2');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('image-viewer')).toBeNull();
  });

  it('removes a page while allowed, and says why not once dispensed', async () => {
    attachments.listAttachments.mockResolvedValueOnce([page('a1')]).mockResolvedValueOnce([]);
    attachments.removeAttachment.mockResolvedValue({ removed: true });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { unmount } = render(<ScanPages entityId="rx-1" canAdd canRemove />);
    await screen.findByTitle('Remove page 1');
    expect(screen.getByText('Add Page')).toBeTruthy();
    fireEvent.click(screen.getByTitle('Remove page 1'));
    await waitFor(() => expect(attachments.removeAttachment).toHaveBeenCalledWith('a1'));
    await waitFor(() => expect(screen.queryByTitle('Remove page 1')).toBeNull());
    unmount();

    attachments.listAttachments.mockResolvedValue([page('a3')]);
    render(<ScanPages entityId="rx-2" canAdd lockedHint="Kept as the record" />);
    await screen.findByTitle('Open page 1');
    expect(screen.queryByTitle('Remove page 1')).toBeNull();
    expect(screen.getByText('Kept as the record')).toBeTruthy();
  });

  it('says when a picture isn\'t on this PC', async () => {
    attachments.listAttachments.mockResolvedValue([page('gone')]);
    attachments.attachmentUrl.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ATTACHMENT_FILE_MISSING' }));
    render(<ScanPages entityId="rx-3" />);
    expect(await screen.findByText('Not on this PC')).toBeTruthy();
  });

  it('offers a file or the camera for a new page', async () => {
    attachments.listAttachments.mockResolvedValue([]);
    render(<ScanPages entityId="rx-4" canAdd label="Prescription" />);
    fireEvent.click(await screen.findByText('Add Page'));
    const dialog = await screen.findByTestId('photo-capture');
    expect(dialog.textContent).toContain('Choose a File');
    expect(dialog.textContent).toContain('Use the Camera');
    // Without camera access it says so
    fireEvent.click(screen.getByText('Use the Camera'));
    expect(await screen.findByText(/no camera access/)).toBeTruthy();
    expect(screen.getByText('Take Photo').closest('button').disabled).toBe(true);
    fireEvent.click(screen.getByText('Back'));
    // A file that isn't a picture is refused before anything is saved
    fireEvent.change(screen.getByTestId('photo-file-input'), { target: { files: [new File(['%PDF'], 'scan.pdf', { type: 'application/pdf' })] } });
    expect(await screen.findByText(/JPEG, PNG or WebP/)).toBeTruthy();
    expect(attachments.uploadAttachment).not.toHaveBeenCalled();
  });
});
