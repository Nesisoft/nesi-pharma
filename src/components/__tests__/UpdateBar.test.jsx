import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { UpdateBar } from '../layout/UpdateBar';

describe('The update bar', () => {
  let emit;
  let stop;

  beforeEach(() => {
    stop = vi.fn();
    window.electronAPI = {
      getUpdateState: vi.fn(async () => ({ phase: 'idle', version: null, percent: 0 })),
      onUpdaterEvent: vi.fn((callback) => {
        emit = callback;
        return stop;
      }),
      installUpdate: vi.fn(async () => ({ success: true })),
      downloadUpdate: vi.fn(async () => ({ success: true })),
    };
  });

  afterEach(() => {
    delete window.electronAPI;
  });

  it('shows nothing while no update is under way, and outside the desktop app', async () => {
    const { container, unmount } = render(<UpdateBar />);
    await waitFor(() => expect(window.electronAPI.getUpdateState).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    unmount();
    expect(stop).toHaveBeenCalled();

    delete window.electronAPI;
    expect(render(<UpdateBar />).container).toBeEmptyDOMElement();
  });

  it('shows the download as it goes, then offers to restart', async () => {
    render(<UpdateBar />);
    act(() => emit({ type: 'state', phase: 'downloading', version: '1.3.0', percent: 41.6 }));
    expect(screen.getByRole('status')).toHaveTextContent('Downloading Adurofie 1.3.0: 42%. You can keep working');

    act(() => emit({ type: 'progress', percent: 50 }));
    act(() => emit({ type: 'state', phase: 'downloaded', version: '1.3.0', percent: 100 }));
    fireEvent.click(screen.getByRole('button', { name: 'Restart now' }));
    expect(window.electronAPI.installUpdate).toHaveBeenCalled();
  });

  it('picks up a download already running when the window loads', async () => {
    window.electronAPI.getUpdateState.mockResolvedValue({ phase: 'downloading', version: '1.3.0', percent: 10 });
    render(<UpdateBar />);
    expect(await screen.findByText(/Downloading Adurofie 1\.3\.0: 10%/)).toBeInTheDocument();
  });

  it('offers to try a failed download again', async () => {
    render(<UpdateBar />);
    act(() => emit({ type: 'state', phase: 'failed', version: '1.3.0', percent: 0, message: 'Network error.' }));
    expect(screen.getByRole('alert')).toHaveTextContent('could not be downloaded: Network error.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(window.electronAPI.downloadUpdate).toHaveBeenCalled();
  });
});
