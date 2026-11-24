// Users page: password reset with a temporary password, activate/deactivate,
// a user's sales figures
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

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

const ADMIN = { id: 'admin-1', role: 'admin', full_name: 'Owner', username: 'owner' };
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    user: ADMIN,
    userId: ADMIN.id,
    branchId: 'b1',
    organizationId: 'o1',
    isAdmin: true,
    hasPermission: () => true,
  }),
}));

const list = vi.hoisted(() => ({ rows: [], reload: vi.fn() }));
vi.mock('@/hooks/useServerList', () => ({
  useServerList: () => ({
    rows: list.rows,
    loading: false,
    searchTerm: '',
    setSearchTerm: () => {},
    reload: list.reload,
    error: null,
    total: list.rows.length,
    page: 1,
    pageCount: 1,
    setPage: () => {},
  }),
}));
vi.mock('@/components/common/Pager', () => ({ Pager: () => null }));
vi.mock('@/api/client', () => ({ default: { get: vi.fn(async () => ({ data: { total: 2, active: 1, admins: 1, signedInToday: 0 } })) } }));
vi.mock('@/components/features', () => ({ PermissionsEditor: () => <div>permissions</div> }));
vi.mock('@/services/permissions', () => ({
  ROLE_DEFAULT_PERMISSIONS: {},
  getUserPermissions: vi.fn(async () => []),
  setUserPermissions: vi.fn(),
}));
vi.mock('@/services/auth', () => ({ resetUserPassword: vi.fn() }));
const usage = vi.hoisted(() => ({ users: null }));
vi.mock('@/services/license', () => ({ getPlanUsage: vi.fn(async () => ({ users: usage.users })) }));
vi.mock('@/services/users', async (importOriginal) => ({
  ...(await importOriginal()),
  createUser: vi.fn(),
  updateUser: vi.fn(),
  deleteUser: vi.fn(),
  setUserActive: vi.fn(async () => ({})),
  getUserStats: vi.fn(),
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import toast from 'react-hot-toast';
import { resetUserPassword } from '@/services/auth';
import { setUserActive, getUserStats } from '@/services/users';
import { Users } from '../Users';

const CASHIER = { id: 'cashier-1', username: 'ama', full_name: 'Ama Mensah', role: 'cashier', is_active: 1, created_at: '2026-11-01T08:00:00.000Z' };
const LEFT = { id: 'cashier-2', username: 'kofi', full_name: 'Kofi Boateng', role: 'cashier', is_active: 0, created_at: '2026-10-01T08:00:00.000Z' };

const renderPage = () => render(<MemoryRouter><Users /></MemoryRouter>);
const rowOf = (name) => screen.getByText(name).closest('tr');

describe('Users page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    list.rows = [{ ...ADMIN, is_active: 1, created_at: '2026-01-01T00:00:00.000Z' }, CASHIER, LEFT];
    usage.users = null;
  });

  it('says what the plan allows, and can\'t add a user once the limit is reached', async () => {
    usage.users = { used: 2, limit: 2 };
    renderPage();

    expect(await screen.findByTestId('user-limit')).toHaveTextContent('Your plan allows 2 active users: 2 in use. To add someone, deactivate a user or move to a bigger plan in Settings > License.');
    expect(screen.getByRole('button', { name: 'Add User' })).toBeDisabled();
  });

  it('can add users below the limit, and says nothing on a plan without one', async () => {
    usage.users = { used: 1, limit: 2 };
    const { unmount } = renderPage();
    expect(await screen.findByTestId('user-limit')).toHaveTextContent('Your plan allows 2 active users: 1 in use.');
    expect(screen.getByRole('button', { name: 'Add User' })).toBeEnabled();
    unmount();

    usage.users = { used: 9, limit: -1 };
    renderPage();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add User' })).toBeEnabled());
    expect(screen.queryByTestId('user-limit')).not.toBeInTheDocument();
  });

  it('resets a password and shows the temporary one in the dialog until Done', async () => {
    resetUserPassword.mockResolvedValue({ temporaryPassword: 'Kp7mWx3rTq' });
    renderPage();

    fireEvent.click(within(rowOf('Ama Mensah')).getByTitle('Reset Password'));
    // The dialog's button (the row's icon button has the same name)
    const resetButtons = screen.getAllByRole('button', { name: 'Reset Password' });
    fireEvent.click(resetButtons[resetButtons.length - 1]);

    expect(await screen.findByTestId('temporary-password')).toHaveTextContent('Kp7mWx3rTq');
    expect(resetUserPassword).toHaveBeenCalledWith('admin-1', 'cashier-1');
    expect(screen.getByText(/It is not shown again/)).toBeInTheDocument();
    expect(list.reload).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByTestId('temporary-password')).not.toBeInTheDocument());
  });

  it('can\'t reset the administrator\'s own password here', () => {
    renderPage();
    const own = within(rowOf('Owner')).getByTitle('Change your own password in My Profile');
    expect(own).toBeDisabled();
  });

  it('deactivates an active user and activates an inactive one', async () => {
    renderPage();

    fireEvent.click(within(rowOf('Ama Mensah')).getByTitle('Deactivate'));
    await waitFor(() => expect(setUserActive).toHaveBeenCalledWith('cashier-1', false));
    expect(toast.success).toHaveBeenCalledWith('Ama Mensah deactivated');

    fireEvent.click(within(rowOf('Kofi Boateng')).getByTitle('Activate'));
    await waitFor(() => expect(setUserActive).toHaveBeenCalledWith('cashier-2', true));
    expect(toast.success).toHaveBeenCalledWith('Kofi Boateng activated');
  });

  it('says why a status change was refused', async () => {
    setUserActive.mockRejectedValueOnce(new Error('The owner account cannot be demoted or deactivated'));
    renderPage();

    fireEvent.click(within(rowOf('Ama Mensah')).getByTitle('Deactivate'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The owner account cannot be demoted or deactivated'));
  });

  it('shows a user\'s sales over the last 30 days and today', async () => {
    getUserStats.mockResolvedValue({ days: 30, salesCount: 42, salesTotal: 1250.5, averageSale: 29.77, todayCount: 3, todayTotal: 75 });
    renderPage();

    fireEvent.click(within(rowOf('Ama Mensah')).getByTitle('View Details'));

    expect(await screen.findByTestId('user-stats-count')).toHaveTextContent('42');
    expect(screen.getByTestId('user-stats-total')).toHaveTextContent('GHS 1,250.50');
    expect(screen.getByTestId('user-stats-today')).toHaveTextContent('3 (GHS 75.00)');
    expect(screen.getByText('Sales, last 30 days')).toBeInTheDocument();
    expect(getUserStats).toHaveBeenCalledWith('cashier-1');
  });
});
