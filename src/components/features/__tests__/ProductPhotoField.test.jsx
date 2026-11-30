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
  uploadAttachment: vi.fn(),
  removeAttachment: vi.fn(),
  attachmentUrl: vi.fn(),
}));
vi.mock('@/services/attachments', () => attachments);
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: toast }));

import { ProductPhotoField } from '../ProductPhotoField';

describe('A product\'s photo on the Products form', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    attachments.attachmentUrl.mockImplementation(async (id) => `blob:${id}`);
    URL.createObjectURL = vi.fn(() => 'blob:pending');
    URL.revokeObjectURL = vi.fn();
  });

  it('shows an existing product\'s photo and removes it at once', async () => {
    attachments.removeAttachment.mockResolvedValue({ removed: true });
    const onChanged = vi.fn();
    render(<ProductPhotoField productId="p1" photo={{ id: 'ph1', has_thumbnail: true }} onChanged={onChanged} />);
    await waitFor(() => expect(screen.getByAltText("The product's photo").getAttribute('src')).toBe('blob:ph1'));
    expect(screen.getByText('Change Photo')).toBeTruthy();
    fireEvent.click(screen.getByText('Remove Photo'));
    await waitFor(() => expect(attachments.removeAttachment).toHaveBeenCalledWith('ph1'));
    expect(onChanged).toHaveBeenCalledWith(null);
  });

  it('keeps a new product\'s photo until the product exists', () => {
    const onPendingChange = vi.fn();
    const { rerender } = render(<ProductPhotoField onPendingChange={onPendingChange} />);
    expect(screen.getByText('No photo')).toBeTruthy();
    expect(screen.getByText('Add Photo')).toBeTruthy();
    rerender(<ProductPhotoField pending={{ url: 'blob:pending', picture: {} }} onPendingChange={onPendingChange} />);
    expect(screen.getByAltText("The product's photo").getAttribute('src')).toBe('blob:pending');
    fireEvent.click(screen.getByText('Remove Photo'));
    expect(onPendingChange).toHaveBeenCalledWith(null);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:pending');
    expect(attachments.removeAttachment).not.toHaveBeenCalled();
  });

  it('offers nothing to change without permission', () => {
    render(<ProductPhotoField productId="p1" photo={null} canEdit={false} />);
    expect(screen.queryByText('Add Photo')).toBeNull();
  });
});
