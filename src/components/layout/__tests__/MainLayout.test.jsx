// A new user, or one whose password an administrator reset, chooses their own
// password before the page is shown (MainLayout + ForcedPasswordChangeModal)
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

const auth = vi.hoisted(() => ({ user: null, refreshUser: null, logout: null }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: auth.user, userId: auth.user?.id, refreshUser: auth.refreshUser, logout: auth.logout }),
}));
vi.mock('../Sidebar', () => ({ Sidebar: () => <nav>sidebar</nav> }));
vi.mock('../Header', () => ({ Header: () => <header>header</header> }));
vi.mock('../UpdateBar', () => ({ UpdateBar: () => null }));
vi.mock('../../ProfileModal', () => ({ ProfileModal: () => null }));
vi.mock('../../NotificationBanner', () => ({ NotificationBanner: () => null }));
vi.mock('../../backup/BackupHealthBanner', () => ({ BackupHealthBanner: () => null }));
vi.mock('../../license/LicenceNoticeBanner', () => ({ LicenceNoticeBanner: () => null }));
vi.mock('@/hooks/useIdleTimer', () => ({ useIdleTimer: () => {} }));
vi.mock('@/hooks/useNotifications', () => ({ useNotifications: () => {} }));
vi.mock('@/hooks/useFeatures', () => ({ useFeatures: () => ({ hasNotifications: false }) }));
vi.mock('@/hooks/useElectron', () => ({ useElectron: () => {} }));
vi.mock('@/services/auth', async (importOriginal) => ({
  ...(await importOriginal()),
  completePasswordReset: vi.fn(async () => ({ success: true })),
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import { completePasswordReset } from '@/services/auth';
import { MainLayout } from '../MainLayout';

const renderLayout = () => render(<MainLayout><p>The page</p></MainLayout>);

describe('Choosing your own password', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.refreshUser = vi.fn(async () => {
      auth.user = { ...auth.user, password_reset_required: false };
    });
    auth.logout = vi.fn();
  });

  it('shows the page to a user with their own password', () => {
    auth.user = { id: 'u1', password_reset_required: false };
    renderLayout();
    expect(screen.getByText('The page')).toBeInTheDocument();
    expect(screen.queryByText('Choose Your Password')).not.toBeInTheDocument();
  });

  it('hides the page until a user given a password by the administrator chooses their own', async () => {
    auth.user = { id: 'u1', password_reset_required: true };
    const { rerender } = renderLayout();
    expect(screen.queryByText('The page')).not.toBeInTheDocument();
    expect(screen.getByText('Choose Your Password')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('Enter new password'), { target: { value: 'Own-pass-9' } });
    fireEvent.change(screen.getByPlaceholderText('Re-enter new password'), { target: { value: 'Own-pass-9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));

    await waitFor(() => expect(auth.refreshUser).toHaveBeenCalled());
    expect(completePasswordReset).toHaveBeenCalledWith('u1', 'Own-pass-9');
    rerender(<MainLayout><p>The page</p></MainLayout>);
    expect(screen.getByText('The page')).toBeInTheDocument();
  });

  it('also for SQLite\'s 1, and the user may sign out instead', () => {
    auth.user = { id: 'u1', password_reset_required: 1 };
    renderLayout();
    expect(screen.queryByText('The page')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(auth.logout).toHaveBeenCalled();
  });
});
