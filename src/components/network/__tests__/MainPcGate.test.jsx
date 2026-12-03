import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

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

import MainPcGate from '../MainPcGate';
import MainPcPairForm from '../MainPcPairForm';

// A PC using the main PC's data (LAN part 3): nothing opens until the main PC
// answers, a later problem covers the window, and pairing again. The desktop
// app (electron/tillMode.js) is the preload's window.electronAPI here.

let listeners;
function desktop(overrides = {}) {
  listeners = [];
  window.electronAPI = {
    tillMode: true,
    getTillInfo: vi.fn(async () => ({
      tillMode: true,
      computerName: 'FRONT-DESK',
      mainPc: { address: '192.168.1.20:47821', fingerprint: 'AB:CD', device: { id: 'd1', name: 'Till 2' }, pharmacy: 'Test Pharmacy' },
      status: null,
    })),
    getTillStatus: vi.fn(async () => ({ state: 'connected', message: null })),
    retryMainPc: vi.fn(async () => ({ state: 'connected', message: null })),
    pairWithMainPc: vi.fn(async () => ({ ok: true, info: {} })),
    disconnectFromMainPc: vi.fn(async () => ({ ok: true })),
    checkForUpdates: vi.fn(async () => ({ success: true })),
    onTillStatus: vi.fn((callback) => {
      listeners.push(callback);
      return () => {
        listeners = listeners.filter((listener) => listener !== callback);
      };
    }),
    ...overrides,
  };
  return window.electronAPI;
}
const tell = (status) => act(() => listeners.forEach((listener) => listener(status)));

const app = () => (
  <MainPcGate>
    <p>The till</p>
  </MainPcGate>
);

beforeEach(() => {
  delete window.electronAPI;
});
afterEach(() => {
  delete window.electronAPI;
});

describe('MainPcGate', () => {
  it('is just the app on a PC with its own data', () => {
    render(app());
    expect(screen.getByText('The till')).toBeInTheDocument();
  });

  it('opens the app once the main PC answers, and covers it while the main PC can\'t be reached', async () => {
    desktop();
    render(app());
    expect(await screen.findByText('The till')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    await tell({ state: 'unreachable', message: 'ECONNREFUSED' });
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('Can\'t reach the main PC')).toBeInTheDocument();
    expect(screen.getByText(/\(192\.168\.1\.20:47821\)/)).toBeInTheDocument();
    // The page underneath (a cart, say) is kept
    expect(screen.getByText('The till')).toBeInTheDocument();

    await tell({ state: 'connected', message: null });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByText('The till')).toBeInTheDocument();
  });

  it('opens nothing until the main PC answers; Try Again asks it at once', async () => {
    const api = desktop({ getTillStatus: vi.fn(async () => ({ state: 'unreachable', message: 'No answer' })) });
    render(app());
    expect(await screen.findByText('Can\'t reach the main PC')).toBeInTheDocument();
    expect(screen.queryByText('The till')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    await waitFor(() => expect(api.retryMainPc).toHaveBeenCalled());
    expect(await screen.findByText('The till')).toBeInTheDocument();
  });

  it('offers pairing again first when the main PC removed this PC', async () => {
    const api = desktop({ getTillStatus: vi.fn(async () => ({ state: 'removed', message: 'This PC isn\'t paired with the main PC (any more).' })) });
    render(app());
    expect(await screen.findByText('This PC isn\'t paired with the main PC any more')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pair Again' }));
    expect(screen.getByText('Pair with the main PC again')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('192.168.1.20:47821'), { target: { value: '192.168.1.20' } });
    fireEvent.change(screen.getByPlaceholderText('AB1CD-EF0GH'), { target: { value: 'ab1cdef0gh' } });
    expect(screen.getByPlaceholderText('AB1CD-EF0GH')).toHaveValue('AB1CD-EF0GH');
    await waitFor(() => expect(screen.getByPlaceholderText('Front counter')).toHaveValue('FRONT-DESK'));
    fireEvent.click(screen.getByRole('button', { name: 'Pair with the Main PC' }));
    await waitFor(() => expect(api.pairWithMainPc).toHaveBeenCalledWith({ address: '192.168.1.20', code: 'AB1CD-EF0GH', name: 'FRONT-DESK' }));
    expect(await screen.findByText('Paired. Opening the main PC\'s data...')).toBeInTheDocument();
  });

  it('offers updates when the versions differ', async () => {
    const api = desktop({
      getTillStatus: vi.fn(async () => ({ state: 'version-differs', message: 'This PC has 1.6.0 and the main PC has 1.7.0.' })),
    });
    render(app());
    expect(await screen.findByText('This PC has 1.6.0 and the main PC has 1.7.0.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check for Updates' }));
    await waitFor(() => expect(api.checkForUpdates).toHaveBeenCalled());
  });

  it('lets this PC use its own data instead, after asking', async () => {
    const api = desktop({ getTillStatus: vi.fn(async () => ({ state: 'unreachable', message: null })) });
    render(app());
    fireEvent.click(await screen.findByRole('button', { name: 'Use this PC on its own instead' }));
    expect(screen.getByText(/Nothing on the main PC changes/)).toBeInTheDocument();
    expect(api.disconnectFromMainPc).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Stop Using the Main PC' }));
    await waitFor(() => expect(api.disconnectFromMainPc).toHaveBeenCalled());
  });
});

describe('MainPcPairForm', () => {
  it('waits for the address and the whole code, and shows why pairing failed', async () => {
    const api = desktop({ pairWithMainPc: vi.fn(async () => ({ ok: false, code: 'WRONG_CODE', message: 'That code doesn\'t match the one the main PC shows.' })) });
    const onCancel = vi.fn();
    render(<MainPcPairForm onCancel={onCancel} />);
    const pair = screen.getByRole('button', { name: 'Pair with the Main PC' });
    expect(pair).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText('192.168.1.20:47821'), { target: { value: '192.168.1.20:47821' } });
    fireEvent.change(screen.getByPlaceholderText('AB1CD-EF0GH'), { target: { value: 'AB1CD-EF0G' } });
    expect(pair).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText('AB1CD-EF0GH'), { target: { value: 'AB1CD-EF0GJ' } });
    fireEvent.change(screen.getByPlaceholderText('Front counter'), { target: { value: 'Dispensary' } });
    fireEvent.click(pair);
    expect(await screen.findByText('That code doesn\'t match the one the main PC shows.')).toBeInTheDocument();
    expect(api.pairWithMainPc).toHaveBeenCalledWith({ address: '192.168.1.20:47821', code: 'AB1CD-EF0GJ', name: 'Dispensary' });
    // The typed name stays (Windows' name doesn't replace it)
    expect(screen.getByPlaceholderText('Front counter')).toHaveValue('Dispensary');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(onCancel).toHaveBeenCalled();
  });
});
