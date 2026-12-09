import { describe, it, expect, vi, beforeEach } from 'vitest';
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

const setup = vi.hoisted(() => ({
  getCloudJoin: vi.fn(),
  checkCloudJoin: vi.fn(),
  joinCloud: vi.fn(),
  stopCloudJoin: vi.fn(),
}));

vi.mock('/icon.png', () => ({ default: 'icon.png' }));
vi.mock('@/components/backup/RestoreBackupDialog', () => ({ default: () => null }));
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock('@/services/setup', async (importOriginal) => ({ ...(await importOriginal()), ...setup }));

import { Setup } from '../Setup';

// The first-run wizard's way for a new branch's PC (cloud phase 3 step 5):
// join the pharmacy on the cloud with the pharmacy code and a PC code made on
// the cloud's Settings > Branches, and start from its data.

const pharmacy = { code: 'gamma', name: 'Gamma Pharmacy' };
const branch = { id: 'b-ksi', name: 'Kumasi', code: 'KSI' };

function failure(message, code) {
  return Object.assign(new Error(message), { code });
}

beforeEach(() => {
  for (const mock of Object.values(setup)) mock.mockReset();
  setup.getCloudJoin.mockResolvedValue({ available: true, pending: null });
});

describe('First-run wizard: joining the pharmacy on the cloud', () => {
  it("is offered only while the cloud's address is set", async () => {
    setup.getCloudJoin.mockResolvedValue({ available: false, pending: null });
    const { unmount } = render(<Setup onSetupComplete={vi.fn()} />);
    await waitFor(() => expect(setup.getCloudJoin).toHaveBeenCalled());
    expect(screen.getByText('Set up a new pharmacy')).toBeInTheDocument();
    expect(screen.queryByText("Join your pharmacy's cloud")).not.toBeInTheDocument();
    unmount();

    setup.getCloudJoin.mockResolvedValue({ available: true, pending: null });
    render(<Setup onSetupComplete={vi.fn()} />);
    expect(await screen.findByText("Join your pharmacy's cloud")).toBeInTheDocument();
  });

  it('checks the codes with the cloud, says what the PC joins, then joins and copies the data', async () => {
    setup.checkCloudJoin.mockRejectedValueOnce(failure('That branch code is not known.', 'BRANCH_CODE_NOT_FOUND'));
    setup.checkCloudJoin.mockResolvedValue({ pharmacy, branch, expiresAt: '2026-12-10T10:00:00.000Z', joined: false });
    setup.joinCloud.mockResolvedValue({ pharmacy, branch, rows: 120 });
    const onSetupComplete = vi.fn();
    render(<Setup onSetupComplete={onSetupComplete} />);
    fireEvent.click(await screen.findByText("Join your pharmacy's cloud"));
    expect(screen.getByRole('heading', { name: "Join your pharmacy's cloud" })).toBeInTheDocument();

    const check = screen.getByRole('button', { name: 'Check Codes' });
    expect(check).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText('agnes-pharmacy'), { target: { value: ' gamma ' } });
    fireEvent.change(screen.getByPlaceholderText('ABCD-EFGH-JKMN-PQRS'), { target: { value: 'abcd-efgh-jkmn-pqrs' } });
    fireEvent.click(check);
    expect(await screen.findByText('That branch code is not known.')).toBeInTheDocument();
    expect(setup.checkCloudJoin).toHaveBeenLastCalledWith({ pharmacyCode: 'gamma', code: 'ABCD-EFGH-JKMN-PQRS' });

    fireEvent.click(screen.getByRole('button', { name: 'Check Codes' }));
    expect(await screen.findByText(/Gamma Pharmacy \(gamma\)/)).toBeInTheDocument();
    expect(screen.getByText(/Kumasi \(KSI\)/)).toBeInTheDocument();
    expect(screen.getByText(/This PC will make Kumasi's sales, stock and cash/)).toBeInTheDocument();
    expect(setup.joinCloud).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Join and Copy the Data' }));
    await waitFor(() => expect(onSetupComplete).toHaveBeenCalled());
    expect(setup.joinCloud).toHaveBeenCalledWith({ pharmacyCode: 'gamma', code: 'ABCD-EFGH-JKMN-PQRS' });
  });

  it('keeps a join whose data did not arrive, to copy it again or stop', async () => {
    setup.checkCloudJoin.mockResolvedValue({ pharmacy, branch, expiresAt: '2026-12-10T10:00:00.000Z', joined: false });
    setup.joinCloud.mockRejectedValueOnce(failure("The pharmacy's data from the cloud stopped before its end.", 'FIRST_COPY_CUT_SHORT'));
    render(<Setup onSetupComplete={vi.fn()} />);
    fireEvent.click(await screen.findByText("Join your pharmacy's cloud"));
    fireEvent.change(screen.getByPlaceholderText('agnes-pharmacy'), { target: { value: 'gamma' } });
    fireEvent.change(screen.getByPlaceholderText('ABCD-EFGH-JKMN-PQRS'), { target: { value: 'ABCD-EFGH-JKMN-PQRS' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check Codes' }));
    setup.getCloudJoin.mockResolvedValue({ available: true, pending: { pharmacy, branch, joinedAt: '2026-12-09T10:00:00.000Z' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Join and Copy the Data' }));

    expect(await screen.findByText("The pharmacy's data from the cloud stopped before its end.")).toBeInTheDocument();
    expect(screen.getByText(/joined Gamma Pharmacy on the cloud as Kumasi's PC/)).toBeInTheDocument();

    // Stopping asks first, and says the cloud still counts this PC
    setup.stopCloudJoin.mockResolvedValue({ available: true, pending: null });
    fireEvent.click(screen.getByRole('button', { name: 'Stop Joining' }));
    expect(screen.getByText(/contact Adurofie support to free the branch/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Keep Joining' }));
    expect(setup.stopCloudJoin).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Stop Joining' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop Joining' }));
    expect(await screen.findByRole('button', { name: 'Check Codes' })).toBeInTheDocument();
    expect(setup.stopCloudJoin).toHaveBeenCalledTimes(1);

    // Back to the choices and in again: nothing pending any more
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByText("Join your pharmacy's cloud"));
    expect(screen.getByRole('button', { name: 'Check Codes' })).toBeInTheDocument();
  });

  it('opens a join waiting for its data at once, and copies it without the codes', async () => {
    setup.getCloudJoin.mockResolvedValue({ available: true, pending: { pharmacy, branch, joinedAt: '2026-12-09T10:00:00.000Z' } });
    setup.joinCloud.mockResolvedValue({ pharmacy, branch, rows: 120 });
    const onSetupComplete = vi.fn();
    render(<Setup onSetupComplete={onSetupComplete} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Copy the Data' }));
    await waitFor(() => expect(onSetupComplete).toHaveBeenCalled());
    expect(setup.joinCloud).toHaveBeenCalledWith({});
  });
});
