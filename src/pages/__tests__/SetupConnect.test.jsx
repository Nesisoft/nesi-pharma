import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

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

vi.mock('/icon.png', () => ({ default: 'icon.png' }));
vi.mock('@/components/backup/RestoreBackupDialog', () => ({ default: () => null }));
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
// No cloud here (SetupCloudJoin.test.jsx tries joining it)
vi.mock('@/services/setup', async (importOriginal) => ({
  ...(await importOriginal()),
  getCloudJoin: vi.fn(async () => ({ available: false, pending: null })),
}));

import { Setup } from '../Setup';

// The first-run wizard's third way to start (LAN part 3): another PC in the
// pharmacy pairs with the main PC instead of setting up a pharmacy.

afterEach(() => {
  delete window.electronAPI;
});

describe('First-run wizard: connecting to the main PC', () => {
  it('is offered in the desktop app only', () => {
    render(<Setup onSetupComplete={vi.fn()} />);
    expect(screen.getByText('Set up a new pharmacy')).toBeInTheDocument();
    expect(screen.getByText('Restore from a backup')).toBeInTheDocument();
    expect(screen.queryByText('Connect to the main PC')).not.toBeInTheDocument();
  });

  it('pairs with the code from the main PC, or goes back', async () => {
    window.electronAPI = {
      getTillInfo: vi.fn(async () => ({ tillMode: false, computerName: 'TILL-2', mainPc: null, status: null })),
      pairWithMainPc: vi.fn(async () => ({ ok: true, info: { address: '192.168.1.20:47821' } })),
    };
    render(<Setup onSetupComplete={vi.fn()} />);
    fireEvent.click(screen.getByText('Connect to the main PC'));
    expect(screen.getByRole('heading', { name: 'Connect to the main PC' })).toBeInTheDocument();
    expect(screen.queryByText('Set up a new pharmacy')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByText('Set up a new pharmacy')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Connect to the main PC'));
    fireEvent.change(screen.getByPlaceholderText('192.168.1.20:47821'), { target: { value: '192.168.1.20' } });
    fireEvent.change(screen.getByPlaceholderText('AB1CD-EF0GH'), { target: { value: 'ab1cd-ef0gh' } });
    await waitFor(() => expect(screen.getByPlaceholderText('Front counter')).toHaveValue('TILL-2'));
    fireEvent.click(screen.getByRole('button', { name: 'Pair with the Main PC' }));
    await waitFor(() =>
      expect(window.electronAPI.pairWithMainPc).toHaveBeenCalledWith({ address: '192.168.1.20', code: 'AB1CD-EF0GH', name: 'TILL-2' })
    );
    expect(await screen.findByText('Paired. Opening the main PC\'s data...')).toBeInTheDocument();
  });
});
