import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api, api }));
const auth = vi.hoisted(() => ({ isAdmin: true }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ isAdmin: auth.isAdmin }) }));

import { LicenceNoticeBanner } from '../LicenceNoticeBanner';
import { LICENCE_CHECKED_EVENT } from '@/services/license';

let backend;
function useBackend({ notice = null, licence = null } = {}) {
  backend = { notice, licence, posts: [] };
  api.get.mockImplementation(async (path) => {
    if (path === '/licenses/notice') return { success: true, data: backend.notice };
    if (path === '/licenses/current') return { success: true, data: backend.licence };
    throw new Error(`Unexpected GET ${path}`);
  });
  api.post.mockImplementation(async (path, body) => {
    backend.posts.push([path, body]);
    if (path === '/licenses/notice/dismiss') backend.notice = null;
    return { success: true, data: {} };
  });
}

const recently = () => new Date(Date.now() - 3600 * 1000).toISOString();
// A moment a little under that many days from now (the countdown rounds up)
const inDays = (days) => new Date(Date.now() + days * 24 * 3600 * 1000 - 60 * 1000).toISOString();
const licenceRow = (extra = {}) => ({
  id: 'l1',
  tier: 'basic',
  plan_code: 'gold_tier',
  status: 'active',
  license_key: 'GOLD-AAAA-BBBB-CCCC-DDDD',
  activated_at: recently(),
  last_verified_at: recently(),
  check_status: 'valid',
  features: {},
  limits: { users: 1, branches: 1, products: 1 },
  ...extra,
});

const renderBanner = () =>
  render(
    <MemoryRouter>
      <LicenceNoticeBanner />
    </MemoryRouter>
  );

describe('LicenceNoticeBanner', () => {
  beforeEach(() => {
    api.get.mockReset();
    api.post.mockReset();
    localStorage.getItem.mockReturnValue(null);
    auth.isAdmin = true;
  });

  it('tells an admin once which features were switched off', async () => {
    useBackend({ notice: { id: 'n1', features: ['backupRestore'], planCode: 'gold_tier', source: 'licence' }, licence: licenceRow() });

    renderBanner();

    expect(await screen.findByText(/Backup & Restore is not in your plan \(Gold Tier\) and was switched off\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));

    await waitFor(() => expect(screen.queryByText(/was switched off/)).not.toBeInTheDocument());
    expect(backend.posts).toContainEqual(['/licenses/notice/dismiss', { id: 'n1' }]);
  });

  it('warns an admin about what the licence check found', async () => {
    useBackend({ licence: licenceRow({ check_status: 'expired' }) });

    renderBanner();

    expect(await screen.findByRole('alert')).toHaveTextContent('The licence server says this licence has expired.');
  });

  it('says nothing when the licence is fine', async () => {
    useBackend({ licence: licenceRow() });

    renderBanner();

    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/licenses/current'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('waits for the first licence check before telling an admin to connect to the internet', async () => {
    const longAgo = new Date(Date.now() - 60 * 24 * 3600 * 1000).toISOString();
    // A PC updated to this version: activated two months ago, never checked
    useBackend({ licence: licenceRow({ activated_at: longAgo, last_verified_at: null, check_status: null }) });

    renderBanner();

    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/licenses/current'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // The check could not reach the licence server
    backend.licence = licenceRow({
      activated_at: longAgo,
      last_verified_at: null,
      check_status: null,
      last_checked_at: recently(),
      check_error: 'Could not reach the licence server (ENOTFOUND)',
    });
    window.dispatchEvent(new CustomEvent(LICENCE_CHECKED_EVENT, { detail: {} }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not reach the licence server at its last check/);
  });

  it('shows other staff nothing about the licence check or the plan', async () => {
    auth.isAdmin = false;
    useBackend({
      notice: { id: 'n1', features: ['backupRestore'] },
      licence: licenceRow({ check_status: 'revoked', enforcement: { state: 'warning', kind: 'revoked', since: recently(), downgradeOn: inDays(10) } }),
    });

    renderBanner();

    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/licenses/current'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.get).not.toHaveBeenCalledWith('/licenses/notice');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('tells other staff, plainly, when features are switched off by licence enforcement', async () => {
    auth.isAdmin = false;
    useBackend({ licence: licenceRow({ enforcement: { state: 'downgraded', kind: 'revoked', since: recently(), downgradeOn: null } }) });

    renderBanner();

    expect(await screen.findByRole('status')).toHaveTextContent('Some features are switched off. Ask your administrator.');
    expect(screen.queryByText(/revoked/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hide until tomorrow' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('lets an admin hide the countdown until tomorrow, except in its last days', async () => {
    useBackend({ licence: licenceRow({ check_status: 'revoked', enforcement: { state: 'warning', kind: 'revoked', since: recently(), downgradeOn: inDays(10) } }) });

    const { unmount } = renderBanner();

    expect(await screen.findByRole('alert')).toHaveTextContent(/will be switched off on .+ \(in 10 days\)/);
    fireEvent.click(screen.getByRole('button', { name: 'Hide until tomorrow' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    unmount();

    // Two days left: shown even though it was hidden today, with no cross
    localStorage.getItem.mockImplementation((key) => (key === 'licence_banner_dismissed_on' ? new Date().toISOString().slice(0, 10) : null));
    backend.licence = licenceRow({ check_status: 'revoked', enforcement: { state: 'warning', kind: 'revoked', since: recently(), downgradeOn: inDays(2) } });
    renderBanner();

    expect(await screen.findByRole('alert')).toHaveTextContent(/\(in 2 days\)/);
    expect(screen.queryByRole('button', { name: 'Hide until tomorrow' })).not.toBeInTheDocument();
  });

  it('tells an admin which features licence enforcement switched off', async () => {
    useBackend({
      notice: { id: 'n2', features: ['backupRestore'], source: 'enforced', reason: 'suspended' },
      licence: licenceRow({ enforcement: { state: 'downgraded', kind: 'suspended', since: recently(), downgradeOn: null } }),
    });

    renderBanner();

    expect(await screen.findByText(/Backup & Restore was switched off because the licence server said this licence has been suspended\./)).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent(/Features outside the free plan were switched off on/);
  });
});
