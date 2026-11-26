import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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

// The signed-in user; each test sets the role and permissions
const auth = vi.hoisted(() => ({ user: null, permissions: [] }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    user: auth.user,
    userId: auth.user?.id,
    branchId: 'b1',
    organizationId: 'o1',
    isAdmin: auth.user?.role === 'admin',
    // Admins have every permission, as in the real hook
    hasPermission: (...required) =>
      auth.user?.role === 'admin' || required.some((permission) => auth.permissions.includes(permission)),
  }),
}));
// Cash Reconciliation is on unless a test switches it off
const feature = vi.hoisted(() => ({ enabled: true }));
vi.mock('@/hooks/useFeature', () => ({
  useFeature: () => ({ isEnabled: feature.enabled, loading: false }),
}));
vi.mock('@/components/common/FeatureUpgradePage', () => ({
  FeatureUpgradePage: ({ featureName }) => <div>Upgrade page: {featureName}</div>,
}));
vi.mock('@/services/cashReconciliation', () => ({
  openCashSession: vi.fn(),
  getCurrentSession: vi.fn(),
  getSessionExpected: vi.fn(),
  getSessionMovements: vi.fn(),
  recordCashMovement: vi.fn(),
  getSalesWithoutSession: vi.fn(),
  closeCashSession: vi.fn(),
  getSessionHistory: vi.fn(),
  getReconciliationStats: vi.fn(),
  getVarianceStatus: () => ({ level: 'acceptable', label: 'Acceptable', variant: 'success' }),
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import toast from 'react-hot-toast';
import {
  getCurrentSession,
  getSessionExpected,
  getSessionMovements,
  recordCashMovement,
  getSalesWithoutSession,
  closeCashSession,
  getSessionHistory,
  getReconciliationStats,
} from '@/services/cashReconciliation';
import { CashReconciliation } from '../CashReconciliation';

const USERS = {
  cashier: { id: 'cashier-1', role: 'cashier', full_name: 'Ama Cashier' },
  accountant: { id: 'accountant-1', role: 'accountant', full_name: 'Kofi Accountant' },
  admin: { id: 'admin-1', role: 'admin', full_name: 'Owner' },
};

const session = (id, userId, userName, fields = {}) => ({
  id,
  session_number: `CS-2026-${id}`,
  user_id: userId,
  user_name: userName,
  branch_id: 'b1',
  opening_balance: 100,
  opened_at: '2026-11-12T08:00:00.000Z',
  status: 'open',
  ...fields,
});

const CASHIER_TILL = session('0007', USERS.cashier.id, USERS.cashier.full_name);
const ADMIN_TILL = session('0008', USERS.admin.id, USERS.admin.full_name, { opening_balance: 50 });

// The server's figures for a till: open 100, 20 cash taken, 10 refunded
const figures = (fields = {}) => ({
  openingBalance: 100,
  cashSales: 20,
  cashRefunds: 10,
  expectedBalance: 110,
  transactionCount: 1,
  refundCount: 1,
  status: 'open',
  ...fields,
});

const STATS = {
  totalSessions: 2,
  totalCashHandled: 300,
  netVariance: -5,
  totalShort: 10,
  totalOver: 5,
  sessionsShort: 1,
  sessionsOver: 1,
  sessionsWithVariance: 2,
  averageVariance: 7.5,
  accuracyRate: 0,
};

const signIn = (role, permissions = []) => {
  auth.user = USERS[role];
  auth.permissions = permissions;
};

const renderPage = async () => {
  render(
    <MemoryRouter>
      <CashReconciliation />
    </MemoryRouter>
  );
  await screen.findByText('Cash Reconciliation');
};

// The history list, or the open tills list when asked for status 'open'
const history = ({ open = [], closed = [] } = {}) =>
  getSessionHistory.mockImplementation(async (branchId, options = {}) =>
    (options.status === 'open' ? open : [...open, ...closed])
  );

describe('Cash Reconciliation page', () => {
  beforeEach(() => {
    getCurrentSession.mockResolvedValue(null);
    getSessionExpected.mockResolvedValue(figures());
    getSessionMovements.mockResolvedValue([]);
    recordCashMovement.mockResolvedValue({});
    getSalesWithoutSession.mockResolvedValue({ count: 0, cashTotal: 0, scope: 'own' });
    getReconciliationStats.mockResolvedValue({ ...STATS, scope: 'all' });
    closeCashSession.mockResolvedValue({ variance: -5 });
    history();
  });

  describe('for a cashier', () => {
    beforeEach(() => {
      signIn('cashier', ['pos.access', 'pos.process_sale']);
      getCurrentSession.mockResolvedValue(CASHIER_TILL);
      getReconciliationStats.mockResolvedValue({ ...STATS, scope: 'own' });
      history({ open: [CASHIER_TILL] });
    });

    it('shows the open session with the expected cash the server worked out', async () => {
      await renderPage();

      expect(await screen.findByText('Session Active')).toBeInTheDocument();
      expect(screen.getAllByText('CS-2026-0007').length).toBeGreaterThan(0);
      expect(screen.getByTestId('current-expected')).toHaveTextContent('GHS 110.00');
      expect(getSessionExpected).toHaveBeenCalledWith('0007');
      expect(screen.queryByText('Please Open a Cash Session to Start Selling')).not.toBeInTheDocument();

      // Their own totals; no list of other tills
      expect(screen.getByText('Your Sessions This Month')).toBeInTheDocument();
      expect(screen.queryByText('Open Tills')).not.toBeInTheDocument();
      expect(getSessionHistory).toHaveBeenCalledTimes(1);
    });

    it('shows no Pay In or Pay Out without the permission', async () => {
      await renderPage();
      expect(await screen.findByText('Session Active')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Pay In' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Pay Out' })).not.toBeInTheDocument();
    });

    it('shows the till\'s pay-ins and pay-outs, with their reasons, and counts them at closing', async () => {
      getSessionExpected.mockResolvedValue(figures({ payIns: 50, payOuts: 30.5, expectedBalance: 129.5 }));
      getSessionMovements.mockResolvedValue([
        { id: 'm2', direction: 'out', amount: 30.5, reason: 'Paid the delivery driver', user_name: 'Pharmacist', created_at: '2026-11-25T10:00:00Z' },
        { id: 'm1', direction: 'in', amount: 50, reason: 'Change from the bank', user_name: 'Pharmacist', created_at: '2026-11-25T09:00:00Z' },
      ]);
      await renderPage();

      expect(await screen.findByTestId('current-pay-ins')).toHaveTextContent('+GHS 50.00');
      expect(screen.getByTestId('current-pay-outs')).toHaveTextContent('-GHS 30.50');
      expect(screen.getByTestId('current-expected')).toHaveTextContent('GHS 129.50');
      const list = screen.getByTestId('movements');
      expect(within(list).getByText('Paid the delivery driver')).toBeInTheDocument();
      expect(within(list).getByText('-GHS 30.50')).toBeInTheDocument();
      expect(within(list).getByText('+GHS 50.00')).toBeInTheDocument();
      expect(getSessionMovements).toHaveBeenCalledWith('0007');

      fireEvent.click(screen.getByRole('button', { name: 'End Session' }));
      expect(await screen.findByTestId('close-pay-ins')).toHaveTextContent('+GHS 50.00');
      expect(screen.getByTestId('close-pay-outs')).toHaveTextContent('-GHS 30.50');
      expect(screen.getByTestId('close-expected')).toHaveTextContent('GHS 129.50');
    });

    it('with the permission: records a pay-out with its amount and reason, then reloads', async () => {
      signIn('cashier', ['pos.access', 'pos.process_sale', 'cash_sessions.pay_in_out']);
      await renderPage();
      await screen.findByText('Session Active');

      fireEvent.click(screen.getByRole('button', { name: 'Pay Out' }));
      fireEvent.change(screen.getByLabelText(/Amount/), { target: { value: '12.50' } });
      fireEvent.change(screen.getByLabelText(/What was it for/), { target: { value: 'Bought printer paper' } });
      const callsBefore = getSessionExpected.mock.calls.length;
      fireEvent.click(screen.getByRole('button', { name: 'Record Pay-out' }));

      await waitFor(() =>
        expect(recordCashMovement).toHaveBeenCalledWith('0007', { direction: 'out', amount: '12.50', reason: 'Bought printer paper' })
      );
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Pay-out of GHS 12.50 recorded'));
      await waitFor(() => expect(getSessionExpected.mock.calls.length).toBeGreaterThan(callsBefore));
    });

    it('keeps the form open and says why when the server refuses the pay-out', async () => {
      signIn('cashier', ['pos.access', 'cash_sessions.pay_in_out']);
      recordCashMovement.mockRejectedValue(new Error('The drawer should hold only 110.00, so the pay-out can\'t be more than that.'));
      await renderPage();
      await screen.findByText('Session Active');

      fireEvent.click(screen.getByRole('button', { name: 'Pay Out' }));
      fireEvent.change(screen.getByLabelText(/Amount/), { target: { value: '500' } });
      fireEvent.change(screen.getByLabelText(/What was it for/), { target: { value: 'Rent' } });
      fireEvent.click(screen.getByRole('button', { name: 'Record Pay-out' }));

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('should hold only 110.00')));
      expect(screen.getByRole('button', { name: 'Record Pay-out' })).toBeInTheDocument();
    });

    it('still shows the session when the totals can\'t be loaded', async () => {
      getReconciliationStats.mockRejectedValue(new Error('Insufficient permissions'));
      await renderPage();

      expect(await screen.findByText('Session Active')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'End Session' })).toBeInTheDocument();
      expect(screen.queryByTestId('accuracy-rate')).not.toBeInTheDocument();
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('the totals'));
    });

    it('fetches the expected cash again when ending the session, and shows the server\'s result', async () => {
      await renderPage();
      await screen.findByText('Session Active');

      // A sale was made since the page loaded
      getSessionExpected.mockResolvedValue(figures({ cashSales: 30, expectedBalance: 120, transactionCount: 2 }));
      fireEvent.click(screen.getByRole('button', { name: 'End Session' }));

      expect(await screen.findByTestId('close-expected')).toHaveTextContent('GHS 120.00');
      expect(getSessionExpected).toHaveBeenCalledTimes(2);

      fireEvent.click(screen.getByRole('button', { name: 'Total Only' }));
      fireEvent.change(screen.getByLabelText(/Actual Cash in Drawer/), { target: { value: '115' } });
      expect(screen.getByTestId('close-difference-label')).toHaveTextContent('Short');

      const dialog = screen.getByText('End Cash Session').closest('.relative');
      fireEvent.click(within(dialog).getByRole('button', { name: 'End Session' }));

      await waitFor(() => expect(closeCashSession).toHaveBeenCalledWith('0007', { closingBalance: 115, notes: '', varianceReason: '' }));
      // The difference the server saved, not one worked out here
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith('Session CS-2026-0007 closed. Short by GHS 5.00.', { duration: 4000 })
      );
    });

    it('counts the drawer by notes and coins and asks for a reason when it is off by more than the tolerance', async () => {
      await renderPage();
      await screen.findByText('Session Active');
      getSessionExpected.mockResolvedValue(figures({ cashSales: 30, expectedBalance: 120, transactionCount: 2 }));
      fireEvent.click(screen.getByRole('button', { name: 'End Session' }));
      await screen.findByTestId('close-expected');

      // Two GHS 50 notes: GHS 20 short, more than the GHS 5 allowed
      fireEvent.change(screen.getByLabelText('GHS 50 notes'), { target: { value: '2' } });
      expect(screen.getByTestId('denomination-total')).toHaveTextContent('GHS 100.00');
      const dialog = screen.getByText('End Cash Session').closest('.relative');
      fireEvent.click(within(dialog).getByRole('button', { name: 'End Session' }));
      expect(toast.error).toHaveBeenCalledWith('Say why the count is off, or count again');
      expect(closeCashSession).not.toHaveBeenCalled();

      fireEvent.change(screen.getByLabelText(/Why is the count off/), { target: { value: 'Paid the delivery man' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'End Session' }));
      await waitFor(() =>
        expect(closeCashSession).toHaveBeenCalledWith('0007', { denominations: { n50: 2 }, notes: '', varianceReason: 'Paid the delivery man' })
      );
    });

    it('hides the expected cash while counting blind', async () => {
      getSessionExpected.mockResolvedValue({ sessionId: '0007', sessionNumber: 'CS-2026-0007', status: 'open', blind: true, openingBalance: 100 });
      await renderPage();
      expect(await screen.findByTestId('current-blind')).toBeInTheDocument();
      expect(screen.queryByTestId('current-expected')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'End Session' }));
      expect(await screen.findByTestId('close-blind')).toBeInTheDocument();
      expect(screen.queryByTestId('close-expected')).not.toBeInTheDocument();
      fireEvent.change(screen.getByLabelText('GHS 20 notes'), { target: { value: '5' } });
      expect(screen.queryByTestId('close-difference-label')).not.toBeInTheDocument();
    });

    it('says so and reloads when someone else closed the session before End Session was clicked', async () => {
      await renderPage();
      await screen.findByText('Session Active');

      // Meanwhile the accountant closed this till
      getSessionExpected.mockResolvedValue(figures({ status: 'closed' }));
      getCurrentSession.mockResolvedValue(null);
      history({ closed: [{ ...CASHIER_TILL, status: 'closed', variance: 0, closing_balance: 110 }] });
      fireEvent.click(screen.getByRole('button', { name: 'End Session' }));

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith('Session CS-2026-0007 has already been closed by someone else.')
      );
      expect(await screen.findByText('No active session')).toBeInTheDocument();
      expect(screen.queryByText('Session Active')).not.toBeInTheDocument();
      expect(screen.queryByText('End Cash Session')).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/Actual Cash in Drawer/)).not.toBeInTheDocument();
      expect(getCurrentSession).toHaveBeenCalledTimes(2);
      expect(closeCashSession).not.toHaveBeenCalled();
    });

    it('reloads when the close is refused because the session was closed meanwhile', async () => {
      await renderPage();
      await screen.findByText('Session Active');
      fireEvent.click(screen.getByRole('button', { name: 'End Session' }));
      await screen.findByTestId('close-expected');

      // Closed by the accountant while the drawer was being counted
      closeCashSession.mockRejectedValue(
        Object.assign(new Error('This cash session is already closed'), { code: 'INVALID_STATUS' })
      );
      getCurrentSession.mockResolvedValue(null);
      history();
      fireEvent.click(screen.getByRole('button', { name: 'Total Only' }));
      fireEvent.change(screen.getByLabelText(/Actual Cash in Drawer/), { target: { value: '110' } });
      const dialog = screen.getByText('End Cash Session').closest('.relative');
      fireEvent.click(within(dialog).getByRole('button', { name: 'End Session' }));

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('This cash session is already closed'));
      expect(await screen.findByText('No active session')).toBeInTheDocument();
      expect(screen.queryByText('Session Active')).not.toBeInTheDocument();
      expect(screen.queryByText('End Cash Session')).not.toBeInTheDocument();
      expect(getCurrentSession).toHaveBeenCalledTimes(2);
    });

    it('keeps the dialog open with the count when the close fails for another reason', async () => {
      await renderPage();
      await screen.findByText('Session Active');
      fireEvent.click(screen.getByRole('button', { name: 'End Session' }));
      await screen.findByTestId('close-expected');

      closeCashSession.mockRejectedValue(Object.assign(new Error('Network error'), { code: 'NETWORK_ERROR' }));
      fireEvent.click(screen.getByRole('button', { name: 'Total Only' }));
      fireEvent.change(screen.getByLabelText(/Actual Cash in Drawer/), { target: { value: '110' } });
      const dialog = screen.getByText('End Cash Session').closest('.relative');
      fireEvent.click(within(dialog).getByRole('button', { name: 'End Session' }));

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Network error'));
      expect(screen.getByLabelText(/Actual Cash in Drawer/)).toHaveValue(110);
      expect(getCurrentSession).toHaveBeenCalledTimes(1);
    });

    it('says how many cash sales today were made with no session open', async () => {
      getCurrentSession.mockResolvedValue(null);
      history();
      getSalesWithoutSession.mockResolvedValue({ count: 2, cashTotal: 15, scope: 'own' });
      await renderPage();

      expect(
        await screen.findByText(/You made 2 cash sales today \(GHS 15\.00\) while no cash session was open\. They are not counted in any cash-up\./)
      ).toBeInTheDocument();
      expect(screen.getByText('Please Open a Cash Session to Start Selling')).toBeInTheDocument();
      expect(getSessionExpected).not.toHaveBeenCalled();
    });

    it('says how much cash was refunded today with no session open, even with no such sales', async () => {
      getCurrentSession.mockResolvedValue(null);
      history();
      getSalesWithoutSession.mockResolvedValue({ count: 0, cashTotal: 0, scope: 'own', refunds: { count: 1, cashTotal: 30 } });
      await renderPage();

      expect(
        await screen.findByText(/You paid out 1 cash refund today \(GHS 30\.00\) while no cash session was open\. It is not taken off any cash-up\./)
      ).toBeInTheDocument();
      expect(screen.queryByText(/cash sales? today/)).not.toBeInTheDocument();
    });
  });

  describe('for an accountant (sees every till, sells at none)', () => {
    beforeEach(() => {
      signIn('accountant', ['cash_sessions.view_all', 'cash_sessions.close_others', 'reports.view_financial']);
      history({ open: [CASHIER_TILL], closed: [session('0005', USERS.cashier.id, USERS.cashier.full_name, { status: 'closed', variance: -5, closing_balance: 95 })] });
    });

    it('shows the totals, the history and the open tills without asking for a till of their own', async () => {
      await renderPage();

      expect(await screen.findByText('Open Tills')).toBeInTheDocument();
      expect(getCurrentSession).not.toHaveBeenCalled();
      expect(screen.queryByText('Please Open a Cash Session to Start Selling')).not.toBeInTheDocument();
      expect(screen.queryByText('Current Session')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Start Session' })).not.toBeInTheDocument();
      expect(toast.error).not.toHaveBeenCalled();

      // Signed totals: accuracy 0% stays 0%, a net shortage is shown as one
      expect(screen.getByText('Sessions This Month')).toBeInTheDocument();
      expect(screen.getByTestId('accuracy-rate')).toHaveTextContent('0%');
      expect(screen.getByTestId('net-variance')).toHaveTextContent('-GHS 5.00');
      expect(screen.getByTestId('net-variance').className).toContain('text-red-700');
      expect(screen.getByText(/Short GHS 10\.00 \(1\) · Over GHS 5\.00 \(1\)/)).toBeInTheDocument();

      expect(getSessionHistory).toHaveBeenCalledWith('b1', { status: 'open', limit: 100 });
      expect(screen.getAllByText('CS-2026-0005').length).toBe(1);
    });

    it('closes a till the cashier left open', async () => {
      await renderPage();
      await screen.findByText('Open Tills');
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));

      expect(await screen.findByText(`Close ${USERS.cashier.full_name}'s Cash Session`)).toBeInTheDocument();
      expect(await screen.findByTestId('close-expected')).toHaveTextContent('GHS 110.00');
      expect(getSessionExpected).toHaveBeenCalledWith('0007');

      fireEvent.click(screen.getByRole('button', { name: 'Total Only' }));
      fireEvent.change(screen.getByLabelText(/Actual Cash in Drawer/), { target: { value: '110' } });
      expect(screen.getByTestId('close-difference-label')).toHaveTextContent('Balanced');
      closeCashSession.mockResolvedValue({ variance: 0 });
      fireEvent.click(screen.getByRole('button', { name: 'Close Session' }));

      await waitFor(() => expect(closeCashSession).toHaveBeenCalledWith('0007', { closingBalance: 110, notes: '', varianceReason: '' }));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Session CS-2026-0007 closed. The drawer balanced.', { duration: 4000 }));
    });

    it('shows no Close button without permission to close other users\' tills', async () => {
      signIn('accountant', ['cash_sessions.view_all']);
      await renderPage();

      expect(await screen.findByText('Open Tills')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    });

    it('shows no accuracy figure when no session was closed', async () => {
      getReconciliationStats.mockResolvedValue({ ...STATS, totalSessions: 0, netVariance: 0, accuracyRate: null, scope: 'all' });
      await renderPage();

      expect(await screen.findByTestId('accuracy-rate')).toHaveTextContent('-');
      expect(screen.getByTestId('net-variance')).toHaveTextContent('GHS 0.00');
    });
  });

  describe('for an admin', () => {
    beforeEach(() => {
      signIn('admin');
      getCurrentSession.mockResolvedValue(ADMIN_TILL);
      getSessionExpected.mockImplementation(async (id) =>
        (id === ADMIN_TILL.id ? figures({ openingBalance: 50, expectedBalance: 60 }) : figures())
      );
      history({ open: [ADMIN_TILL, CASHIER_TILL] });
      getSalesWithoutSession.mockResolvedValue({ count: 1, cashTotal: 7, scope: 'branch' });
    });

    it('shows their own till and every other open till, which they can close', async () => {
      await renderPage();

      expect(await screen.findByText('Session Active')).toBeInTheDocument();
      expect(screen.getByTestId('current-expected')).toHaveTextContent('GHS 60.00');
      expect(getCurrentSession).toHaveBeenCalledWith('b1', USERS.admin.id);

      // Their own till is not listed again among the other open tills
      const closeButtons = screen.getAllByRole('button', { name: 'Close' });
      expect(closeButtons).toHaveLength(1);
      expect(
        screen.getByText(/1 cash sale in this branch today \(GHS 7\.00\) was made while no cash session was open\. It is not counted in any cash-up\./)
      ).toBeInTheDocument();
      expect(screen.queryByText(/cash refunds? in this branch/)).not.toBeInTheDocument();

      fireEvent.click(closeButtons[0]);
      expect(await screen.findByText(`Close ${USERS.cashier.full_name}'s Cash Session`)).toBeInTheDocument();
      expect(await screen.findByTestId('close-expected')).toHaveTextContent('GHS 110.00');
    });

    it("lists the branch's cash sales and cash refunds made today with no session open", async () => {
      getSalesWithoutSession.mockResolvedValue({ count: 1, cashTotal: 12, scope: 'branch', refunds: { count: 2, cashTotal: 42 } });
      await renderPage();

      expect(
        await screen.findByText(/1 cash sale in this branch today \(GHS 12\.00\) was made while no cash session was open\. It is not counted in any cash-up\./)
      ).toBeInTheDocument();
      expect(
        screen.getByText(/2 cash refunds in this branch today \(GHS 42\.00\) were paid out while no cash session was open\. They are not taken off any cash-up\./)
      ).toBeInTheDocument();
    });
  });

  // Switched off (the plan, licence enforcement or Settings > Features)
  // while tills were open
  describe('with Cash Reconciliation switched off', () => {
    beforeEach(() => {
      feature.enabled = false;
    });
    afterEach(() => {
      feature.enabled = true;
    });

    it('lets a cashier count and close the session left open, and nothing else', async () => {
      signIn('cashier', ['pos.access', 'pos.process_sale']);
      getCurrentSession.mockResolvedValue(CASHIER_TILL);
      history({ open: [CASHIER_TILL] });
      await renderPage();

      expect(screen.getByText(/Cash Reconciliation is switched off for this pharmacy, but a cash session is still open\./)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Open Session Now' })).not.toBeInTheDocument();
      expect(screen.queryByText('Session History')).not.toBeInTheDocument();
      expect(screen.getByText('You')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(await screen.findByTestId('close-expected')).toHaveTextContent('GHS 110.00');
      fireEvent.click(screen.getByRole('button', { name: 'Total Only' }));
      fireEvent.change(screen.getByLabelText(/Actual Cash in Drawer/), { target: { value: '110' } });
      getCurrentSession.mockResolvedValue(null);
      history();
      const dialog = screen.getByText('End Cash Session').closest('.relative');
      fireEvent.click(within(dialog).getByRole('button', { name: 'End Session' }));

      await waitFor(() => expect(closeCashSession).toHaveBeenCalledWith('0007', { closingBalance: 110, notes: '', varianceReason: '' }));
      // Nothing left open: the page a switched-off feature shows
      expect(await screen.findByText('Upgrade page: Cash Reconciliation')).toBeInTheDocument();
    });

    it('lets a user who closes other tills close the ones left open', async () => {
      signIn('admin');
      history({ open: [CASHIER_TILL] });
      await renderPage();

      expect(screen.getByText(USERS.cashier.full_name)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(await screen.findByText(`Close ${USERS.cashier.full_name}'s Cash Session`)).toBeInTheDocument();
    });

    it('shows the switched-off page when no till is open', async () => {
      signIn('cashier', ['pos.access', 'pos.process_sale']);
      render(
        <MemoryRouter>
          <CashReconciliation />
        </MemoryRouter>
      );

      expect(await screen.findByText('Upgrade page: Cash Reconciliation')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    });
  });
});
