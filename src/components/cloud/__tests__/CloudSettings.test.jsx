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
}));

import toast from 'react-hot-toast';
import { getCloudOverview, checkCloudConnection, checkInvite, joinCloud, stopJoining, inviteCodeOrNull } from '@/services/cloudLink';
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
    expect(screen.getByText(/recorded for the cloud \(4 so far\)/)).toBeInTheDocument();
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
});
