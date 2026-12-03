import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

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

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

// The plan's message comes from the plans list (tested with FeatureLockedHint)
vi.mock('@/components/common/FeatureLockedHint', () => ({
  FeatureLockedHint: ({ feature }) => <p>Locked: {feature}</p>,
}));

vi.mock('@/services/network', async (importOriginal) => ({
  ...(await importOriginal()),
  getNetworkOverview: vi.fn(),
  setSharing: vi.fn(),
  createPairingCode: vi.fn(),
  cancelPairingCode: vi.fn(),
  renamePc: vi.fn(),
  removePc: vi.fn(),
}));

import toast from 'react-hot-toast';
import { getNetworkOverview, setSharing, createPairingCode, cancelPairingCode, renamePc, removePc } from '@/services/network';
import { NetworkSettings } from '../NetworkSettings';

const FINGERPRINT = 'AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89';

const till = (overrides = {}) => ({
  id: 'pc-1',
  name: 'Front till',
  pairedAt: '2026-12-03T08:00:00Z',
  pairedBy: 'Ama Owusu',
  lastSeenAt: null,
  lastSeenAddress: null,
  appVersion: null,
  needsPairing: false,
  ...overrides,
});

function overview({ sharing = {}, devices = [], pcs, inPlan = true, pairing = { active: false, expiresAt: null } } = {}) {
  return {
    inPlan,
    sharing: { enabled: false, port: 47821, running: false, error: null, ...sharing },
    addresses: [{ address: '192.168.1.20', network: 'Wi-Fi' }],
    certificate: { fingerprint: FINGERPRINT },
    pcs: pcs || { used: 1 + devices.length, limit: 3 },
    devices,
    pairing,
    version: '1.6.0',
  };
}

const sharingOn = (rest = {}) => overview({ sharing: { enabled: true, running: true }, ...rest });

describe('Settings > Other PCs (LAN)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('only says what it is when the plan doesn\'t include it', async () => {
    getNetworkOverview.mockResolvedValue(overview({ inPlan: false }));
    render(<NetworkSettings />);

    expect(await screen.findByText('Locked: multiPc')).toBeInTheDocument();
    expect(screen.getByText(/This PC becomes the main PC/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Turn On Sharing/ })).not.toBeInTheDocument();
  });

  it('turns sharing on, then shows where the other PCs find this PC', async () => {
    getNetworkOverview.mockResolvedValue(overview());
    setSharing.mockResolvedValue(sharingOn());
    render(<NetworkSettings />);

    fireEvent.click(await screen.findByRole('button', { name: /Turn On Sharing/ }));

    await waitFor(() => expect(setSharing).toHaveBeenCalledWith({ enabled: true, port: 47821 }));
    expect(await screen.findByText('192.168.1.20:47821')).toBeInTheDocument();
    expect(screen.getByText('Sharing')).toBeInTheDocument();
    expect(screen.getByText(FINGERPRINT)).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith('This PC now shares with the other PCs');
    // Starting with Windows and the tray, and the firewall question
    expect(screen.getByText(/starts when Windows starts and keeps running in the tray/)).toBeInTheDocument();
    expect(screen.getByText(/choose Allow/)).toBeInTheDocument();
  });

  it('turns sharing on with another port, and refuses one that isn\'t a port', async () => {
    getNetworkOverview.mockResolvedValue(overview());
    setSharing.mockResolvedValue(sharingOn());
    render(<NetworkSettings />);

    // The common Input doesn't tie its label to the box
    const portBox = await screen.findByRole('spinbutton');
    fireEvent.change(portBox, { target: { value: '80' } });
    fireEvent.click(screen.getByRole('button', { name: /Turn On Sharing/ }));
    expect(toast.error).toHaveBeenCalledWith('The port must be a whole number from 1024 to 65535');
    expect(setSharing).not.toHaveBeenCalled();

    fireEvent.change(portBox, { target: { value: '48000' } });
    fireEvent.click(screen.getByRole('button', { name: /Turn On Sharing/ }));
    await waitFor(() => expect(setSharing).toHaveBeenCalledWith({ enabled: true, port: 48000 }));
  });

  it('shows why it isn\'t sharing (a port another program uses)', async () => {
    getNetworkOverview.mockResolvedValue(
      overview({ sharing: { enabled: true, running: false, error: 'Port 47821 is already used by another program on this PC. Choose another port.' } })
    );
    render(<NetworkSettings />);

    expect(await screen.findByText(/Port 47821 is already used by another program/)).toBeInTheDocument();
    expect(screen.getByText('Not sharing')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Pair a PC/ })).toBeDisabled();
  });

  it('asks before turning sharing off, since the other PCs stop', async () => {
    getNetworkOverview.mockResolvedValue(sharingOn());
    setSharing.mockResolvedValue(overview());
    render(<NetworkSettings />);

    fireEvent.click(await screen.findByRole('button', { name: /Turn Off Sharing/ }));
    expect(screen.getByText(/The other PCs stop working at once/)).toBeInTheDocument();
    expect(setSharing).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Turn Off' }));
    await waitFor(() => expect(setSharing).toHaveBeenCalledWith({ enabled: false }));
    expect(await screen.findByRole('button', { name: /Turn On Sharing/ })).toBeInTheDocument();
  });

  it('pairs a PC with a code, and says when the PC has paired', async () => {
    getNetworkOverview.mockResolvedValue(sharingOn());
    createPairingCode.mockResolvedValue({
      code: 'K7M2Q-9XR4T',
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      minutes: 10,
      port: 47821,
      addresses: [{ address: '192.168.1.20', network: 'Wi-Fi' }],
    });
    render(<NetworkSettings pollMs={50} />);

    fireEvent.click(await screen.findByRole('button', { name: /Pair a PC/ }));

    expect(await screen.findByTestId('pairing-code')).toHaveTextContent('K7M2Q-9XR4T');
    expect(screen.getByText(/It works once, for (10:00|9:5\d) more/)).toBeInTheDocument();
    expect(screen.getByText(/If it asks for this PC's address: 192.168.1.20:47821/)).toBeInTheDocument();

    // The other PC used it
    getNetworkOverview.mockResolvedValue(sharingOn({ devices: [till()] }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Front till is paired'));
    expect(screen.queryByTestId('pairing-code')).not.toBeInTheDocument();
    expect(screen.getByText('Front till')).toBeInTheDocument();
  });

  it('cancels a code', async () => {
    getNetworkOverview.mockResolvedValue(sharingOn({ pairing: { active: true, expiresAt: null } }));
    createPairingCode.mockResolvedValue({ code: 'K7M2Q-9XR4T', expiresAt: new Date(Date.now() + 600000).toISOString(), port: 47821, addresses: [] });
    cancelPairingCode.mockResolvedValue({ active: false, expiresAt: null });
    render(<NetworkSettings />);

    fireEvent.click(await screen.findByRole('button', { name: /Pair a PC/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Cancel Code/ }));

    await waitFor(() => expect(cancelPairingCode).toHaveBeenCalled());
    expect(screen.queryByTestId('pairing-code')).not.toBeInTheDocument();
  });

  it('pairs no more PCs than the plan allows, this PC included', async () => {
    getNetworkOverview.mockResolvedValue(sharingOn({ devices: [till(), till({ id: 'pc-2', name: 'Back office' })], pcs: { used: 3, limit: 3 } }));
    render(<NetworkSettings />);

    expect(await screen.findByText('3 of 3 PCs, this PC included')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Pair a PC/ })).toBeDisabled();
    expect(screen.getByText(/Your plan allows 3 PCs, this PC included/)).toBeInTheDocument();
  });

  it('lists the PCs: when they were last used, and which must pair again', async () => {
    getNetworkOverview.mockResolvedValue(
      sharingOn({
        devices: [
          till({ lastSeenAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(), lastSeenAddress: '192.168.1.31', appVersion: '1.6.0' }),
          till({ id: 'pc-2', name: 'Back office', needsPairing: true }),
        ],
      })
    );
    render(<NetworkSettings />);

    expect(await screen.findByText(/Last used 5 minutes ago from 192.168.1.31, Adurofie 1.6.0/)).toBeInTheDocument();
    expect(screen.getByText('Not used yet')).toBeInTheDocument();
    expect(screen.getByText('Pair again')).toBeInTheDocument();
    expect(screen.getAllByText(/by Ama Owusu/)).toHaveLength(2);
  });

  it('renames a PC', async () => {
    getNetworkOverview.mockResolvedValue(sharingOn({ devices: [till()] }));
    renamePc.mockResolvedValue(sharingOn({ devices: [till({ name: 'Till 1' })] }));
    render(<NetworkSettings />);

    fireEvent.click(await screen.findByRole('button', { name: 'Rename Front till' }));
    const nameBox = screen.getByDisplayValue('Front till');
    fireEvent.change(nameBox, { target: { value: 'Till 1' } });
    fireEvent.keyDown(nameBox, { key: 'Enter' });

    await waitFor(() => expect(renamePc).toHaveBeenCalledWith('pc-1', 'Till 1'));
    expect(await screen.findByText('Till 1')).toBeInTheDocument();
  });

  it('asks before removing a PC', async () => {
    getNetworkOverview.mockResolvedValue(sharingOn({ devices: [till()] }));
    removePc.mockResolvedValue(sharingOn());
    render(<NetworkSettings />);

    fireEvent.click(await screen.findByRole('button', { name: 'Remove Front till' }));
    const dialog = screen.getByText(/It stops working at once/).closest('div');
    expect(removePc).not.toHaveBeenCalled();

    fireEvent.click(within(dialog.parentElement.parentElement).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(removePc).toHaveBeenCalledWith('pc-1'));
    expect(await screen.findByText('No other PCs are paired yet.')).toBeInTheDocument();
  });

  it('still lets a pharmacy whose plan dropped it turn sharing off and remove PCs', async () => {
    getNetworkOverview.mockResolvedValue(overview({ inPlan: false, sharing: { enabled: true, running: true }, devices: [till()] }));
    render(<NetworkSettings />);

    expect(await screen.findByText('Locked: multiPc')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Turn Off Sharing/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Remove Front till' })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Pair a PC/ })).toBeDisabled();
  });
});
