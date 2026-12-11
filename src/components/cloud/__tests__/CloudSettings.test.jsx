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

vi.mock('@/services/cloudLink', async (importOriginal) => ({
  ...(await importOriginal()),
  getCloudOverview: vi.fn(),
  checkCloudConnection: vi.fn(),
  checkInvite: vi.fn(),
  joinCloud: vi.fn(),
  stopJoining: vi.fn(),
  syncNow: vi.fn(),
  takeCloudCopy: vi.fn(),
  checkJoinAgain: vi.fn(),
  joinAgain: vi.fn(),
}));

import toast from 'react-hot-toast';
import {
  getCloudOverview,
  checkCloudConnection,
  checkInvite,
  joinCloud,
  stopJoining,
  syncNow,
  takeCloudCopy,
  checkJoinAgain,
  joinAgain,
  inviteCodeOrNull,
} from '@/services/cloudLink';
import { CloudSettings } from '../CloudSettings';

const notJoined = (overrides = {}) => ({
  available: true,
  inPlan: true,
  state: 'not_joined',
  branchesWithoutCode: [],
  recording: false,
  ...overrides,
});

const joined = (overrides = {}) => ({
  ...notJoined({ state: 'joined', recording: true }),
  pharmacy: { code: 'agnes-pharmacy', name: 'Agnes Pharmacy' },
  device: { id: 'device-1', name: 'FRONT-DESK' },
  joinedAt: '2026-12-07T10:00:00.000Z',
  waitingChanges: 4,
  ...overrides,
});

const invite = { pharmacyCode: 'agnes-pharmacy', name: 'Agnes Pharmacy', expiresAt: '2026-12-14T10:00:00.000Z', joined: false };

describe('Settings > Cloud', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    checkCloudConnection.mockResolvedValue({ ok: true, checkedAt: '2026-12-07T10:05:00.000Z' });
  });

  it('reads an invite code as typed', () => {
    expect(inviteCodeOrNull('abcd efgh jkmn pqrs')).toBe('ABCD-EFGH-JKMN-PQRS');
    expect(inviteCodeOrNull('ABCD-EFGH')).toBeNull();
  });

  it("only says what it is when the plan doesn't include Cloud Sync", async () => {
    getCloudOverview.mockResolvedValue(notJoined({ inPlan: false }));
    render(<CloudSettings />);
    expect(await screen.findByText('Locked: cloudSync')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('ABCD-EFGH-JKMN-PQRS')).not.toBeInTheDocument();
  });

  it("says the cloud isn't open yet when there is none to join", async () => {
    getCloudOverview.mockResolvedValue(notJoined({ available: false }));
    render(<CloudSettings />);
    expect(await screen.findByText(/The Adurofie cloud isn't open yet/)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('ABCD-EFGH-JKMN-PQRS')).not.toBeInTheDocument();
  });

  it('checks the invite code, says what it joins as, then joins', async () => {
    getCloudOverview.mockResolvedValue(notJoined());
    checkInvite.mockResolvedValue(invite);
    joinCloud.mockResolvedValue(joined());
    render(<CloudSettings />);

    fireEvent.change(await screen.findByPlaceholderText('ABCD-EFGH-JKMN-PQRS'), { target: { value: 'abcd efgh jkmn pqrs' } });
    fireEvent.click(screen.getByRole('button', { name: /Check Code/ }));
    await waitFor(() => expect(checkInvite).toHaveBeenCalledWith('ABCD-EFGH-JKMN-PQRS'));
    expect(await screen.findByText(/Staff will sign in on the cloud with the pharmacy code/)).toBeInTheDocument();
    expect(screen.getAllByText('agnes-pharmacy').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /Join the Cloud/ }));
    await waitFor(() => expect(joinCloud).toHaveBeenCalledWith('ABCD-EFGH-JKMN-PQRS'));
    expect(await screen.findByText('This pharmacy is on the Adurofie cloud')).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith('This pharmacy has joined the cloud as agnes-pharmacy');
    expect(await screen.findByText('Connected to the cloud')).toBeInTheDocument();
    expect(screen.getByText('Changes waiting').nextSibling).toHaveTextContent('4');
    expect(screen.getByText('Last sent').nextSibling).toHaveTextContent('Not yet');
    expect(screen.getByText('Last received').nextSibling).toHaveTextContent('Not yet');
  });

  it("doesn't send a code that can't be one, and shows the cloud's refusal", async () => {
    getCloudOverview.mockResolvedValue(notJoined());
    checkInvite.mockRejectedValue(Object.assign(new Error('That invite code has run out. Ask Adurofie for a new one.'), { code: 'INVITE_EXPIRED' }));
    render(<CloudSettings />);

    fireEvent.change(await screen.findByPlaceholderText('ABCD-EFGH-JKMN-PQRS'), { target: { value: 'ABCD-EFGH' } });
    fireEvent.click(screen.getByRole('button', { name: /Check Code/ }));
    expect(checkInvite).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/16 letters and digits/));

    fireEvent.change(screen.getByPlaceholderText('ABCD-EFGH-JKMN-PQRS'), { target: { value: 'ABCD-EFGH-JKMN-PQRS' } });
    fireEvent.click(screen.getByRole('button', { name: /Check Code/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('That invite code has run out. Ask Adurofie for a new one.'));
    expect(screen.queryByRole('button', { name: /Join the Cloud/ })).not.toBeInTheDocument();
  });

  it('asks for branch codes first, and keeps Join off until every branch has one', async () => {
    getCloudOverview.mockResolvedValue(notJoined({ branchesWithoutCode: ['Kumasi'] }));
    checkInvite.mockResolvedValue(invite);
    render(<CloudSettings />);
    expect(await screen.findByText(/Without one: Kumasi/)).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('ABCD-EFGH-JKMN-PQRS'), { target: { value: 'ABCD-EFGH-JKMN-PQRS' } });
    fireEvent.click(screen.getByRole('button', { name: /Check Code/ }));
    expect(await screen.findByRole('button', { name: /Join the Cloud/ })).toBeDisabled();
  });

  it("a join that got no answer can be tried again, or stopped after a warning", async () => {
    const joining = notJoined({ state: 'joining', recording: true, invite: { pharmacyCode: 'agnes-pharmacy', name: null, startedAt: '2026-12-07T10:00:00.000Z' }, waitingChanges: 2 });
    getCloudOverview.mockResolvedValue(joining);
    joinCloud.mockRejectedValueOnce(Object.assign(new Error("The pharmacy's data was sent, but the cloud's answer didn't arrive"), { code: 'CLOUD_JOIN_UNSURE' }));
    render(<CloudSettings />);

    expect(await screen.findByText(/can't tell whether the pharmacy joined/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Try Again/ }));
    await waitFor(() => expect(joinCloud).toHaveBeenCalledWith(null));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/answer didn't arrive/)));
    expect(await screen.findByRole('button', { name: /Try Again/ })).toBeEnabled();

    stopJoining.mockResolvedValue(notJoined());
    fireEvent.click(screen.getByRole('button', { name: /Stop Joining/ }));
    const dialog = await screen.findByText(/Adurofie support has\s+to remove it/);
    const modal = dialog.closest('div[role="dialog"]') || document.body;
    fireEvent.click(within(modal).getAllByRole('button', { name: /Stop Joining/ }).at(-1));
    await waitFor(() => expect(stopJoining).toHaveBeenCalled());
    expect(await screen.findByPlaceholderText('ABCD-EFGH-JKMN-PQRS')).toBeInTheDocument();
  });

  it("says so when the joined PC can't reach the cloud", async () => {
    getCloudOverview.mockResolvedValue(joined());
    checkCloudConnection.mockResolvedValue({ ok: false, error: { message: "Can't reach the cloud from this PC at the moment." } });
    render(<CloudSettings />);
    expect(await screen.findByText("Can't reach the cloud from this PC at the moment.")).toBeInTheDocument();
    checkCloudConnection.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByRole('button', { name: /Check Again/ }));
    expect(await screen.findByText('Connected to the cloud')).toBeInTheDocument();
  });

  it('sends the waiting changes and receives the cloud\'s now, and shows when', async () => {
    getCloudOverview.mockResolvedValue(joined());
    const sentAt = '2026-12-08T09:00:00.000Z';
    const receivedAt = '2026-12-08T09:00:01.000Z';
    syncNow.mockResolvedValue({
      result: { outcome: 'sent', sent: 4, fetch: { outcome: 'fetched', applied: 1 } },
      overview: joined({ waitingChanges: 0, sync: { lastPushAt: sentAt, lastError: null, refusedTotal: 0, stopped: null, lastFetchAt: receivedAt, fetchError: null, fetchRefusedTotal: 0 } }),
    });
    render(<CloudSettings />);

    fireEvent.click(await screen.findByRole('button', { name: /Sync Now/ }));
    await waitFor(() => expect(syncNow).toHaveBeenCalled());
    expect(toast.success).toHaveBeenCalledWith('Sent 4 changes to the cloud and received 1 change');
    await waitFor(() => expect(screen.getByText('Changes waiting').nextSibling).toHaveTextContent('0'));
    expect(screen.getByText('Last sent').nextSibling).toHaveTextContent(new Date(sentAt).toLocaleString());
    expect(screen.getByText('Last received').nextSibling).toHaveTextContent(new Date(receivedAt).toLocaleString());
  });

  it('says so when nothing needed syncing, and when the cloud\'s changes could not be received', async () => {
    getCloudOverview.mockResolvedValue(joined());
    syncNow.mockResolvedValueOnce({ result: { outcome: 'sent', sent: 0, fetch: { outcome: 'fetched', applied: 0 } }, overview: joined() });
    render(<CloudSettings />);
    fireEvent.click(await screen.findByRole('button', { name: /Sync Now/ }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('This PC and the cloud are up to date'));

    const message = "This pharmacy's data can't be opened at the moment.";
    syncNow.mockResolvedValueOnce({
      result: { outcome: 'sent', sent: 0, fetch: { outcome: 'failed', error: { code: 'PHARMACY_UNAVAILABLE', message } } },
      overview: joined({ sync: { lastPushAt: null, lastError: null, refusedTotal: 0, stopped: null, lastFetchAt: null, fetchError: { code: 'PHARMACY_UNAVAILABLE', message }, fetchRefusedTotal: 2 } }),
    });
    fireEvent.click(await screen.findByRole('button', { name: /Sync Now/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message));
    expect(await screen.findByText("The cloud's latest changes didn't reach this PC")).toBeInTheDocument();
    expect(screen.getByText("This PC couldn't save 2 of the cloud's changes")).toBeInTheDocument();
  });

  it("shows the cloud's error when the changes didn't go", async () => {
    getCloudOverview.mockResolvedValue(joined());
    const message = "Can't reach the cloud from this PC at the moment. Its changes wait here.";
    syncNow.mockResolvedValue({
      result: { outcome: 'failed', error: { code: 'CLOUD_UNREACHABLE', message } },
      overview: joined({ sync: { lastPushAt: null, lastError: { code: 'CLOUD_UNREACHABLE', message }, refusedTotal: 0, stopped: null } }),
    });
    render(<CloudSettings />);

    fireEvent.click(await screen.findByRole('button', { name: /Sync Now/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message));
    expect(await screen.findByText("The last changes didn't reach the cloud")).toBeInTheDocument();
  });

  it('says how many changes the cloud refused', async () => {
    getCloudOverview.mockResolvedValue(joined({ sync: { lastPushAt: '2026-12-08T09:00:00.000Z', lastError: null, refusedTotal: 2, stopped: null } }));
    render(<CloudSettings />);
    expect(await screen.findByText("The cloud refused 2 of this PC's changes")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Sync Now/ })).toBeEnabled();
  });

  it('says how the photos and scans are going across', async () => {
    getCloudOverview.mockResolvedValueOnce(joined({ files: { sending: true, waitingHere: 0, error: null } }));
    const { unmount } = render(<CloudSettings />);
    expect((await screen.findByText('Photos and scans')).nextSibling).toHaveTextContent("Sending this PC's photos to the cloud");
    unmount();

    const message = "Can't reach the cloud from this PC at the moment. Its changes wait here.";
    getCloudOverview.mockResolvedValueOnce(joined({ files: { sending: false, waitingHere: 3, error: { code: 'CLOUD_UNREACHABLE', message } } }));
    render(<CloudSettings />);
    expect((await screen.findByText('Photos and scans')).nextSibling).toHaveTextContent('3 not here yet: they come once the PC they were added on syncs');
    expect(screen.getByText("Some photos and scans didn't go across")).toBeInTheDocument();
    expect(screen.getByText(`${message} This PC tries again by itself.`)).toBeInTheDocument();
  });

  it('says the PC stopped sending, and keeps Send Now off', async () => {
    const message = "This PC's data was restored from a backup, so it no longer matches the cloud's. It has stopped sending its changes to the cloud: take the cloud's copy below to start again.";
    getCloudOverview.mockResolvedValue(
      joined({ sync: { lastPushAt: null, lastError: null, refusedTotal: 0, stopped: { code: 'DATA_RESTORED', message, at: '2026-12-08T09:00:00.000Z' } } })
    );
    render(<CloudSettings />);
    expect(await screen.findByText('This PC has stopped sending its changes to the cloud')).toBeInTheDocument();
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Sync Now/ })).toBeDisabled();
  });

  const stoppedWith = (code, waitingChanges = 3) =>
    joined({ waitingChanges, sync: { lastPushAt: null, lastError: null, refusedTotal: 0, stopped: { code, message: 'Stopped.', at: '2026-12-08T09:00:00.000Z' } } });
  const syncing = joined({ waitingChanges: 0, sync: { lastPushAt: '2026-12-11T09:00:00.000Z', lastError: null, refusedTotal: 0, stopped: null } });

  it("a PC restored from a backup takes the cloud's copy, once told what is lost", async () => {
    getCloudOverview.mockResolvedValue(stoppedWith('DATA_RESTORED'));
    takeCloudCopy.mockRejectedValueOnce(new Error('A backup is being made. Try again when it has finished.'));
    render(<CloudSettings />);

    fireEvent.click(await screen.findByRole('button', { name: /Take the Cloud's Copy/ }));
    // Nothing happens before the confirmation, which says what goes and what stays
    expect(takeCloudCopy).not.toHaveBeenCalled();
    const said = await screen.findByText(/3 changes waiting/);
    expect(screen.getByText(/keeps its licence, its shop network PCs, its backups/)).toBeInTheDocument();
    expect(screen.getByText(/&quot;Before a restore&quot;|"Before a restore"/)).toBeInTheDocument();
    const modal = said.closest('div[role="dialog"]') || document.body;
    fireEvent.click(within(modal).getAllByRole('button', { name: /Take the Cloud's Copy/ }).at(-1));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('A backup is being made. Try again when it has finished.'));
    // Still stopped: it can be tried again
    expect(await screen.findByRole('button', { name: /Take the Cloud's Copy/ })).toBeEnabled();

    takeCloudCopy.mockResolvedValueOnce({ rows: 120, safetyCopy: { name: 'x.db' }, overview: syncing });
    fireEvent.click(screen.getByRole('button', { name: /Take the Cloud's Copy/ }));
    const again = await screen.findByText(/3 changes waiting/);
    fireEvent.click(within(again.closest('div[role="dialog"]') || document.body).getAllByRole('button', { name: /Take the Cloud's Copy/ }).at(-1));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("This PC has the cloud's data now and syncs again"));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Take the Cloud's Copy/ })).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /Sync Now/ })).toBeEnabled();
  });

  it('a PC the cloud no longer knows joins again with a new PC code, then takes the copy', async () => {
    getCloudOverview.mockResolvedValue(stoppedWith('DEVICE_NOT_LINKED'));
    checkJoinAgain.mockResolvedValue({ pharmacy: { code: 'agnes-pharmacy' }, branch: { id: 'b2', name: 'Kumasi', code: 'KSI' }, expiresAt: '2026-12-12T10:00:00.000Z', joined: false });
    joinAgain.mockResolvedValue({ branch: { id: 'b2', name: 'Kumasi', code: 'KSI' }, rows: 80, safetyCopy: null, overview: syncing });
    render(<CloudSettings />);

    expect(screen.queryByRole('button', { name: /Take the Cloud's Copy/ })).not.toBeInTheDocument();
    expect(await screen.findByText('PC code')).toBeInTheDocument();
    const field = screen.getByPlaceholderText('ABCD-EFGH-JKMN-PQRS');
    fireEvent.change(field, { target: { value: 'abcd' } });
    fireEvent.click(screen.getByRole('button', { name: /Check Code/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/16 letters and digits/)));
    expect(checkJoinAgain).not.toHaveBeenCalled();

    fireEvent.change(field, { target: { value: 'wxyz 2345 6789 abcd' } });
    fireEvent.click(screen.getByRole('button', { name: /Check Code/ }));
    await waitFor(() => expect(checkJoinAgain).toHaveBeenCalledWith('WXYZ-2345-6789-ABCD'));
    expect(await screen.findByText('Kumasi (KSI)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Join Again/ }));
    const said = await screen.findByText(/becomes the PC of/);
    expect(within(said).getByText('Kumasi')).toBeInTheDocument();
    expect(joinAgain).not.toHaveBeenCalled();
    fireEvent.click(within(said.closest('div[role="dialog"]') || document.body).getAllByRole('button', { name: /Join Again/ }).at(-1));
    await waitFor(() => expect(joinAgain).toHaveBeenCalledWith('WXYZ-2345-6789-ABCD'));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("This PC has the cloud's data now and syncs again"));
    await waitFor(() => expect(screen.queryByPlaceholderText('ABCD-EFGH-JKMN-PQRS')).not.toBeInTheDocument());
  });
});
