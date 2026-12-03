import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';

// jsdom has no matchMedia; the theme code in components/common reads it on import
vi.hoisted(() => {
  window.matchMedia ??= (query) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  });
});

import TillConnectionSettings from '../TillConnectionSettings';

// Settings > Main PC (LAN) on a PC using the main PC's data (LAN part 3)

let listeners = [];
function desktop() {
  listeners = [];
  window.electronAPI = {
    tillMode: true,
    getTillInfo: vi.fn(async () => ({
      tillMode: true,
      computerName: 'TILL-2',
      mainPc: {
        address: '192.168.1.20:47821',
        fingerprint: 'AB:CD:EF',
        device: { id: 'd1', name: 'Front counter' },
        pharmacy: 'Test Pharmacy',
        pairedAt: '2026-12-03T08:00:00Z',
      },
      status: { state: 'connected', message: null, checkedAt: '2026-12-03T09:00:00Z' },
    })),
    retryMainPc: vi.fn(async () => ({ state: 'connected', message: null, checkedAt: '2026-12-03T09:01:00Z' })),
    disconnectFromMainPc: vi.fn(async () => ({ ok: true })),
    onTillStatus: vi.fn((callback) => {
      listeners.push(callback);
      return () => {};
    }),
  };
  return window.electronAPI;
}

afterEach(() => {
  delete window.electronAPI;
});

describe('TillConnectionSettings', () => {
  it('shows which main PC this PC uses, and whether it works', async () => {
    const api = desktop();
    render(<TillConnectionSettings />);
    expect(await screen.findByTestId('main-pc-connected')).toBeInTheDocument();
    expect(screen.getByText('192.168.1.20:47821')).toBeInTheDocument();
    expect(screen.getByText('Test Pharmacy')).toBeInTheDocument();
    expect(screen.getByText('Front counter')).toBeInTheDocument();
    expect(screen.getByText('AB:CD:EF')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check Now' }));
    await waitFor(() => expect(api.retryMainPc).toHaveBeenCalled());

    act(() => listeners.forEach((listener) => listener({ state: 'unreachable', message: null })));
    expect(screen.getByText('Can\'t reach the main PC')).toBeInTheDocument();
  });

  it('stops using the main PC only after asking', async () => {
    const api = desktop();
    render(<TillConnectionSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop Using the Main PC' }));
    const dialog = screen.getByText(/so it no longer counts towards your plan/).closest('div.space-y-4');
    expect(api.disconnectFromMainPc).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop Using the Main PC' }));
    await waitFor(() => expect(api.disconnectFromMainPc).toHaveBeenCalled());
  });
});
