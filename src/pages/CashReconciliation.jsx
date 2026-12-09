import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Card, Button, Modal, Table, Badge, FeatureUpgradePage } from '@/components/common';
import { DollarSign, Clock, CheckCircle, AlertTriangle, TrendingUp, TrendingDown, Play, Square, History, Wallet, ArrowDownCircle, ArrowUpCircle, ShieldCheck, EyeOff } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useFeature } from '@/hooks/useFeature';
import { FEATURES } from '@/config/features';
import { useListBranch } from '@/hooks/useListBranch';
import { ListBranchPicker, OtherBranchNotice } from '@/components/reports/ReportBranchPicker';
import {
  openCashSession,
  getCurrentSession,
  getSessionExpected,
  getSessionMovements,
  recordCashMovement,
  getSalesWithoutSession,
  closeCashSession,
  getSessionHistory,
  getReconciliationStats,
  getVarianceStatus,
  reviewCashSession,
} from '@/services/cashReconciliation';
import { getControlSettings, DEFAULT_CONTROL_SETTINGS } from '@/services/runtimeSettings';
import { DenominationCount } from '@/components/features/DenominationCount';
import { countToSend, countTotal, describeCount } from '@/utils/denominations';
import toast from 'react-hot-toast';
import { roundMoney, fromPesewas, formatCurrency as formatMoneyAmount } from '@/utils/money';

const toAmount = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};


// The size of an amount ('GHS 5.00'); the sign is shown separately where it matters
const formatCurrency = (amount) => formatMoneyAmount(Math.abs(toAmount(amount)));

// +GHS 5.00 over, -GHS 5.00 short
const formatSignedCurrency = (amount) => {
  const value = roundMoney(toAmount(amount));
  if (value > 0) return `+${formatCurrency(value)}`;
  if (value < 0) return `-${formatCurrency(value)}`;
  return formatCurrency(0);
};

const formatDateTime = (dateStr) => {
  if (!dateStr) return '-';
  const date = new Date(dateStr);
  return date.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const plural = (count, one, many) => (count === 1 ? one : many);

// Short, over or balanced, for a counted amount against the expected one
const describeDifference = (difference) => {
  if (difference > 0) return { label: 'Over', tone: 'green', Icon: TrendingUp };
  if (difference < 0) return { label: 'Short', tone: 'red', Icon: TrendingDown };
  return { label: 'Balanced', tone: 'green', Icon: CheckCircle };
};

export const CashReconciliation = () => {
  const { branchId, user, hasPermission } = useAuth();
  const { isEnabled: cashReconciliationEnabled, loading: featureLoading } = useFeature(FEATURES.MODULES.CASH_RECONCILIATION);

  // On the cloud: another branch's tills, to look at (its history, totals and
  // open tills). The user's own till, closing and reviewing stay in their own
  // branch, so they are hidden meanwhile.
  const listBranch = useListBranch();
  const otherBranch = listBranch.otherBranch;
  const shownBranch = listBranch.branch || branchId;

  // Till users (pos.access) have their own session; cash_sessions.view_all
  // sees every till of the branch; close_others closes a till left open
  const canUseTill = hasPermission('pos.access') && !otherBranch;
  const canViewAll = hasPermission('cash_sessions.view_all');
  const canCloseOthers = hasPermission('cash_sessions.close_others') && !otherBranch;
  // Pay-ins and pay-outs (owner's decision: admins and pharmacists by default)
  const canPayInOut = hasPermission('cash_sessions.pay_in_out');

  const [currentSession, setCurrentSession] = useState(null);
  const [sessionLoadFailed, setSessionLoadFailed] = useState(false);
  const [cashFlowData, setCashFlowData] = useState(null);
  // The open till's pay-ins and pay-outs, newest first
  const [movements, setMovements] = useState([]);
  // The pay-in / pay-out being recorded: { direction, amount, reason } or null
  const [movementForm, setMovementForm] = useState(null);
  const [sessionHistory, setSessionHistory] = useState([]);
  const [openTills, setOpenTills] = useState([]);
  const [stats, setStats] = useState(null);
  const [outsideSessions, setOutsideSessions] = useState(null);
  const [loading, setLoading] = useState(true);

  // Modal states
  const [showOpenModal, setShowOpenModal] = useState(false);
  const [closeTarget, setCloseTarget] = useState(null);
  const [closeFigures, setCloseFigures] = useState(null);
  const [closeFiguresError, setCloseFiguresError] = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const closeRequest = useRef(0);

  // Form states
  const [openingBalance, setOpeningBalance] = useState('');
  const [openingNotes, setOpeningNotes] = useState('');
  const [closingBalance, setClosingBalance] = useState('');
  const [closingNotes, setClosingNotes] = useState('');
  // Count by notes and coins (1.5.0), or type the total
  const [countByPieces, setCountByPieces] = useState(true);
  const [pieceCounts, setPieceCounts] = useState({});
  const [varianceReason, setVarianceReason] = useState('');
  // Settings > System cash-up rules: { blindCount, varianceTolerance }
  const [cashUpRules, setCashUpRules] = useState(DEFAULT_CONTROL_SETTINGS.cashUp);
  // Tills closed further off than the tolerance, and the one being reviewed
  const canReview = hasPermission('cash_sessions.review_variances') && !otherBranch;
  const [showPendingOnly, setShowPendingOnly] = useState(false);
  const [reviewTarget, setReviewTarget] = useState(null);
  const [reviewNotes, setReviewNotes] = useState('');

  useEffect(() => {
    let active = true;
    getControlSettings().then((rules) => {
      if (active) setCashUpRules(rules.cashUp);
    });
    return () => {
      active = false;
    };
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    // Each part loads on its own: one that fails (or that the user may not
    // see) doesn't hide the others
    const [sessionResult, historyResult, statsResult, outsideResult, openTillsResult] = await Promise.allSettled([
      canUseTill ? getCurrentSession(branchId, user.id) : Promise.resolve(null),
      getSessionHistory(shownBranch, showPendingOnly ? { review: 'pending', limit: 100 } : { limit: 20 }),
      getReconciliationStats(shownBranch, 'month'),
      getSalesWithoutSession(shownBranch),
      canViewAll ? getSessionHistory(shownBranch, { status: 'open', limit: 100 }) : Promise.resolve([]),
    ]);

    const failed = [];
    const session = sessionResult.status === 'fulfilled' ? sessionResult.value : null;
    setCurrentSession(session);
    setSessionLoadFailed(sessionResult.status === 'rejected');
    if (sessionResult.status === 'rejected') failed.push('your cash session');

    setSessionHistory(historyResult.status === 'fulfilled' ? historyResult.value : []);
    if (historyResult.status === 'rejected') failed.push('the session history');

    setStats(statsResult.status === 'fulfilled' ? statsResult.value : null);
    if (statsResult.status === 'rejected') failed.push('the totals');

    setOutsideSessions(outsideResult.status === 'fulfilled' ? outsideResult.value : null);

    setOpenTills(openTillsResult.status === 'fulfilled' ? openTillsResult.value : []);
    if (openTillsResult.status === 'rejected') failed.push('the open tills');

    // The expected cash comes from the server, worked out the way the close does it
    let figures = null;
    let sessionMovements = [];
    if (session) {
      const [expectedResult, movementsResult] = await Promise.allSettled([
        getSessionExpected(session.id),
        getSessionMovements(session.id),
      ]);
      if (expectedResult.status === 'fulfilled') figures = expectedResult.value;
      else failed.push('the expected cash');
      if (movementsResult.status === 'fulfilled') sessionMovements = movementsResult.value;
      else failed.push('the pay-ins and pay-outs');
    }
    setCashFlowData(figures);
    setMovements(sessionMovements);

    if (failed.length > 0) {
      toast.error(`Could not load ${failed.join(', ')}. Try again in a moment.`);
    }
    setLoading(false);
  }, [branchId, shownBranch, user?.id, canUseTill, canViewAll, showPendingOnly]);

  useEffect(() => {
    if (branchId && user?.id && listBranch.ready) {
      loadData();
    }
  }, [branchId, user?.id, listBranch.ready, loadData]);

  const handleRecordMovement = async (e) => {
    e.preventDefault();
    if (!currentSession || !movementForm) return;
    const amount = Number(movementForm.amount);
    if (!(amount > 0)) {
      toast.error('Enter an amount above 0');
      return;
    }
    if (!movementForm.reason.trim()) {
      toast.error('Say what the cash was for');
      return;
    }
    setIsProcessing(true);
    try {
      await recordCashMovement(currentSession.id, {
        direction: movementForm.direction,
        amount: movementForm.amount,
        reason: movementForm.reason,
      });
      toast.success(`${movementForm.direction === 'in' ? 'Pay-in' : 'Pay-out'} of ${formatCurrency(amount)} recorded`);
      setMovementForm(null);
      await loadData();
    } catch (error) {
      toast.error(error.message || 'Could not record it');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleOpenSession = async (e) => {
    e.preventDefault();

    if (openingBalance === '' || !(parseFloat(openingBalance) >= 0)) {
      toast.error('Enter the cash in the drawer (0 or more)');
      return;
    }

    setIsProcessing(true);
    try {
      await openCashSession({
        branchId,
        userId: user.id,
        openingBalance: parseFloat(openingBalance),
        notes: openingNotes,
      });

      toast.success('Cash session opened successfully');
      setShowOpenModal(false);
      setOpeningBalance('');
      setOpeningNotes('');
      loadData();
    } catch (error) {
      console.error('Error opening session:', error);
      toast.error(error.message || 'Failed to open session');
    } finally {
      setIsProcessing(false);
    }
  };

  // Open the close dialog for a session, with the expected cash worked out
  // by the server at this moment
  const startClosing = async (session) => {
    const request = closeRequest.current + 1;
    closeRequest.current = request;
    setCloseTarget(session);
    setClosingBalance('');
    setClosingNotes('');
    setPieceCounts({});
    setVarianceReason('');
    setCountByPieces(true);
    setCloseFigures(null);
    setCloseFiguresError(null);
    try {
      const figures = await getSessionExpected(session.id);
      if (closeRequest.current !== request) return;
      if (figures?.status && figures.status !== 'open') {
        // Closed meanwhile (an accountant or an admin closed the till):
        // nothing to count, show the page as it is now
        toast.error(`Session ${session.session_number} has already been closed by someone else.`);
        stopClosing();
        loadData();
        return;
      }
      setCloseFigures(figures);
    } catch (error) {
      if (closeRequest.current === request) {
        setCloseFiguresError(error.message || 'Could not work out the expected cash');
      }
    }
  };

  const stopClosing = () => {
    closeRequest.current += 1;
    setCloseTarget(null);
  };

  const handleCloseSession = async (e) => {
    e.preventDefault();

    if (countByPieces) {
      if (Object.keys(countToSend(pieceCounts)).length === 0) {
        toast.error('Count the notes and coins in the drawer (enter 0 if it is empty)');
        return;
      }
    } else if (closingBalance === '' || !(parseFloat(closingBalance) >= 0)) {
      toast.error('Enter the cash counted in the drawer (0 or more)');
      return;
    }
    if (needsReason && !varianceReason.trim()) {
      toast.error('Say why the count is off, or count again');
      return;
    }

    setIsProcessing(true);
    try {
      const result = await closeCashSession(closeTarget.id, {
        ...(countByPieces ? { denominations: countToSend(pieceCounts) } : { closingBalance: parseFloat(closingBalance) }),
        notes: closingNotes,
        varianceReason,
      });

      // The difference the server saved
      const variance = roundMoney(toAmount(result.variance));
      const outcome = variance === 0
        ? 'The drawer balanced'
        : `${variance > 0 ? 'Over' : 'Short'} by ${formatCurrency(variance)}`;
      const review = result.reviewStatus === 'pending' ? ' It goes to a supervisor for review.' : '';

      toast.success(`Session ${closeTarget.session_number} closed. ${outcome}.${review}`, { duration: review ? 10000 : 4000 });
      stopClosing();
      setClosingBalance('');
      setClosingNotes('');
      loadData();
    } catch (error) {
      console.error('Error closing session:', error);
      toast.error(error.message || 'Failed to close session');
      // Someone else closed it meanwhile, or it is no longer there: show the
      // page as it is now. Other errors keep the dialog and the count.
      if (error.code === 'INVALID_STATUS' || error.code === 'NOT_FOUND') {
        stopClosing();
        loadData();
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleReview = async (e) => {
    e.preventDefault();
    if (!reviewNotes.trim()) {
      toast.error('Write what was found or done about the difference');
      return;
    }
    setIsProcessing(true);
    try {
      await reviewCashSession(reviewTarget.id, reviewNotes);
      toast.success(`Difference at ${reviewTarget.session_number} reviewed`);
      setReviewTarget(null);
      setReviewNotes('');
      loadData();
    } catch (error) {
      toast.error(error.message || 'Could not save the review');
    } finally {
      setIsProcessing(false);
    }
  };

  const historyColumns = [
    {
      header: 'Session',
      accessor: 'session_number',
      render: (row) => <span className="font-mono text-sm">{row.session_number}</span>,
    },
    {
      header: 'Opened',
      accessor: 'opened_at',
      render: (row) => formatDateTime(row.opened_at),
    },
    {
      header: 'Cashier',
      accessor: 'user_name',
    },
    {
      header: 'Opening',
      accessor: 'opening_balance',
      render: (row) => formatCurrency(row.opening_balance),
    },
    {
      header: 'Closing',
      accessor: 'closing_balance',
      render: (row) => (row.closing_balance !== null && row.closing_balance !== undefined ? formatCurrency(row.closing_balance) : '-'),
    },
    {
      header: 'Over/Short',
      accessor: 'variance',
      render: (row) => {
        if (row.variance === null || row.variance === undefined) return '-';
        const variance = roundMoney(toAmount(row.variance));
        const status = getVarianceStatus(Math.abs(variance));
        return (
          <div className="flex items-center gap-2">
            <span className={variance < 0 ? 'text-red-600' : 'text-green-600'}>
              {formatSignedCurrency(variance)}
            </span>
            {Math.abs(variance) > 5 && (
              <Badge variant={status.variant} size="sm">{status.label}</Badge>
            )}
          </div>
        );
      },
    },
    {
      header: 'Status',
      accessor: 'status',
      render: (row) => (
        <Badge variant={row.status === 'open' ? 'warning' : 'success'}>
          {row.status === 'open' ? 'Open' : 'Closed'}
        </Badge>
      ),
    },
    {
      header: 'Review',
      accessor: 'review_status',
      render: (row) => {
        if (row.review_status === 'pending') {
          const mayReview = canReview && (row.user_id !== user?.id || user?.role === 'admin');
          return (
            <div className="flex items-center gap-2">
              <Badge variant="warning" size="sm">Waiting</Badge>
              {mayReview && (
                <Button size="sm" variant="ghost" icon={ShieldCheck} onClick={() => { setReviewTarget(row); setReviewNotes(''); }}>
                  Review
                </Button>
              )}
            </div>
          );
        }
        if (row.review_status === 'reviewed') {
          return (
            <span title={row.review_notes || ''}>
              <Badge variant="success" size="sm">Reviewed</Badge>
            </span>
          );
        }
        return '-';
      },
    },
  ];

  // Other users' tills that are still open (for users who see every till)
  const otherOpenTills = openTills.filter((session) => session.user_id !== user?.id);
  const openTillColumns = [
    {
      header: 'Session',
      accessor: 'session_number',
      render: (row) => <span className="font-mono text-sm">{row.session_number}</span>,
    },
    { header: 'Cashier', accessor: 'user_name' },
    {
      header: 'Opened',
      accessor: 'opened_at',
      render: (row) => formatDateTime(row.opened_at),
    },
    {
      header: 'Opening',
      accessor: 'opening_balance',
      render: (row) => formatCurrency(row.opening_balance),
    },
    ...(canCloseOthers
      ? [{
        header: '',
        accessor: 'id',
        render: (row) => (
          <Button size="sm" variant="secondary" icon={Square} onClick={() => startClosing(row)}>
            Close
          </Button>
        ),
      }]
      : []),
  ];

  if (loading || featureLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  const closingOwnSession = closeTarget && closeTarget.user_id === user?.id;
  const blindClose = Boolean(closeFigures?.blind);
  const piecesTyped = Object.keys(countToSend(pieceCounts)).length > 0;
  const counted = countByPieces
    ? (piecesTyped ? fromPesewas(countTotal(pieceCounts)) : null)
    : (closingBalance === '' ? null : parseFloat(closingBalance));
  const difference = closeFigures && !blindClose && counted !== null && Number.isFinite(counted)
    ? roundMoney(counted - toAmount(closeFigures.expectedBalance))
    : null;
  // Off by more than Settings' tolerance where the expected cash is shown: a reason
  const needsReason = difference !== null && Math.abs(difference) > toAmount(cashUpRules.varianceTolerance);
  const differenceView = difference === null ? null : describeDifference(difference);

  // Close Session Modal: the page's, and the close-only page's below
  const closeSessionModal = (
    <Modal
      isOpen={Boolean(closeTarget)}
      onClose={stopClosing}
      title={closingOwnSession ? 'End Cash Session' : `Close ${closeTarget?.user_name || 'another user'}'s Cash Session`}
      size="md"
    >
      {closeTarget && (
        <form onSubmit={handleCloseSession} className="space-y-4">
          {/* Session Summary, worked out by the server just now */}
          <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4 space-y-3">
            <div className="flex justify-between text-sm text-slate-500 dark:text-slate-400">
              <span>Session {closeTarget.session_number}</span>
              <span>Opened {formatDateTime(closeTarget.opened_at)}</span>
            </div>
            {closeFiguresError ? (
              <p className="text-sm text-red-600">
                The expected cash could not be worked out ({closeFiguresError}). You can still close the session: the difference is worked out when it closes.
              </p>
            ) : !closeFigures ? (
              <p className="text-sm text-slate-500">Working out the expected cash...</p>
            ) : blindClose ? (
              <div className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200" data-testid="close-blind">
                <EyeOff className="w-4 h-4 mt-0.5" />
                <span>
                  Blind count: count the drawer without the expected figure. You see the result once the session is closed.
                  Opening balance {formatCurrency(closeFigures.openingBalance)}.
                </span>
              </div>
            ) : (
              <>
                <div className="flex justify-between">
                  <span className="text-slate-600 dark:text-slate-300">Opening Balance:</span>
                  <span className="font-medium">{formatCurrency(closeFigures.openingBalance)}</span>
                </div>
                <div className="flex justify-between text-green-600">
                  <span>Cash Sales:</span>
                  <span className="font-medium">+{formatCurrency(closeFigures.cashSales)}</span>
                </div>
                <div className="flex justify-between text-red-600">
                  <span>Cash Refunds:</span>
                  <span className="font-medium">-{formatCurrency(closeFigures.cashRefunds)}</span>
                </div>
                {toAmount(closeFigures.payIns) > 0 && (
                  <div className="flex justify-between text-green-600">
                    <span>Pay-ins:</span>
                    <span className="font-medium" data-testid="close-pay-ins">+{formatCurrency(closeFigures.payIns)}</span>
                  </div>
                )}
                {toAmount(closeFigures.payOuts) > 0 && (
                  <div className="flex justify-between text-red-600">
                    <span>Pay-outs:</span>
                    <span className="font-medium" data-testid="close-pay-outs">-{formatCurrency(closeFigures.payOuts)}</span>
                  </div>
                )}
                <div className="flex justify-between pt-3 border-t border-slate-200 dark:border-slate-700">
                  <span className="font-medium text-slate-900 dark:text-white">Expected Balance:</span>
                  <span className="font-bold text-lg" data-testid="close-expected">{formatCurrency(closeFigures.expectedBalance)}</span>
                </div>
              </>
            )}
          </div>

          <div className="flex gap-2">
            <Button size="sm" variant={countByPieces ? 'primary' : 'outline'} onClick={() => setCountByPieces(true)}>
              Notes and Coins
            </Button>
            <Button size="sm" variant={countByPieces ? 'outline' : 'primary'} onClick={() => setCountByPieces(false)}>
              Total Only
            </Button>
          </div>
          {countByPieces ? (
            <DenominationCount counts={pieceCounts} onChange={setPieceCounts} disabled={isProcessing} />
          ) : (
          <div>
            <label htmlFor="closing-balance" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
              Actual Cash in Drawer <span className="text-red-500">*</span>
            </label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500">GHS</span>
              <input
                id="closing-balance"
                type="number"
                min="0"
                step="0.01"
                value={closingBalance}
                onChange={(e) => setClosingBalance(e.target.value)}
                className="w-full pl-14 pr-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                placeholder="0.00"
                required
              />
            </div>
          </div>
          )}

          {/* Over/short against the server's expected cash */}
          {differenceView && (
            <div className={`rounded-lg p-4 ${differenceView.tone === 'red' ? 'bg-red-50 border border-red-200' : 'bg-green-50 border border-green-200'}`}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <differenceView.Icon className={`w-5 h-5 ${differenceView.tone === 'red' ? 'text-red-600' : 'text-green-600'}`} />
                  <span className="font-medium" data-testid="close-difference-label">{differenceView.label}</span>
                </div>
                <span className={`text-xl font-bold ${differenceView.tone === 'red' ? 'text-red-600' : 'text-green-600'}`}>
                  {formatCurrency(difference)}
                </span>
              </div>
            </div>
          )}

          {(needsReason || blindClose) && (
            <div>
              <label htmlFor="variance-reason" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                {needsReason ? <>Why is the count off? <span className="text-red-500">*</span></> : 'If you know of a difference, why? (Optional)'}
              </label>
              <textarea
                id="variance-reason"
                value={varianceReason}
                onChange={(e) => setVarianceReason(e.target.value)}
                placeholder="e.g. Change given twice, a pay-out not recorded..."
                rows={2}
                maxLength={500}
                className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              />
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
              Notes (Optional)
            </label>
            <textarea
              value={closingNotes}
              onChange={(e) => setClosingNotes(e.target.value)}
              placeholder="Anything else about this session..."
              rows={2}
              className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            />
          </div>

          <div className="flex justify-end gap-3 pt-4">
            <Button
              type="button"
              variant="ghost"
              onClick={stopClosing}
              disabled={isProcessing}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="danger"
              icon={Square}
              disabled={isProcessing || (!closeFigures && !closeFiguresError)}
            >
              {isProcessing ? 'Closing...' : closingOwnSession ? 'End Session' : 'Close Session'}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );

  if (!cashReconciliationEnabled) {
    // Switched off (the plan, licence enforcement or Settings > Features)
    // while tills were open: those can still be counted and closed, so no
    // cash is left in an open session; nothing new can be opened
    const tillsToClose = [
      ...(currentSession ? [currentSession] : []),
      ...(canCloseOthers ? otherOpenTills : []),
    ];
    if (tillsToClose.length === 0) {
      return <FeatureUpgradePage feature="cashReconciliation" featureName="Cash Reconciliation" icon={Wallet} />;
    }
    const closeOnlyColumns = [
      {
        header: 'Session',
        accessor: 'session_number',
        render: (row) => <span className="font-mono text-sm">{row.session_number}</span>,
      },
      { header: 'Cashier', accessor: 'user_name', render: (row) => (row.user_id === user?.id ? 'You' : row.user_name) },
      { header: 'Opened', accessor: 'opened_at', render: (row) => formatDateTime(row.opened_at) },
      {
        header: '',
        accessor: 'id',
        render: (row) => (
          <Button size="sm" variant="secondary" icon={Square} onClick={() => startClosing(row)}>
            Close
          </Button>
        ),
      },
    ];
    return (
      <div>
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Cash Reconciliation</h1>
        </div>
        <div
          role="status"
          className="mb-6 flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-100"
        >
          <AlertTriangle className="w-5 h-5 mt-0.5 flex-shrink-0" />
          <p>
            Cash Reconciliation is switched off for this pharmacy, but {tillsToClose.length === 1 ? 'a cash session is' : 'cash sessions are'} still open.
            Count the drawer and close {tillsToClose.length === 1 ? 'it' : 'them'}. New sessions can't be opened while it is off.
          </p>
        </div>
        <Card title="Open cash sessions">
          <Table columns={closeOnlyColumns} data={tillsToClose} />
        </Card>
        {closeSessionModal}
      </div>
    );
  }

  const ownStats = stats?.scope === 'own';
  const netVariance = roundMoney(toAmount(stats?.netVariance));
  const netTone = netVariance < 0 ? 'red' : 'green';
  const NetIcon = netVariance < 0 ? TrendingDown : TrendingUp;

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Cash Reconciliation</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">Track and reconcile cash at start and end of shifts</p>
        </div>
        <ListBranchPicker {...listBranch} />
      </div>
      {otherBranch && (
        <div className="mb-6">
          <OtherBranchNotice branch={otherBranch} what="tills" />
        </div>
      )}

      {/* No Session Banner */}
      {canUseTill && !currentSession && !sessionLoadFailed && (
        <div className="mb-6 bg-gradient-to-r from-blue-600 to-blue-700 text-white rounded-lg p-6 shadow-lg">
          <div className="flex items-center gap-4">
            <div className="bg-white dark:bg-slate-800/20 p-3 rounded-lg">
              <DollarSign className="w-8 h-8" />
            </div>
            <div className="flex-1">
              <h3 className="text-xl font-bold mb-1">Please Open a Cash Session to Start Selling</h3>
              <p className="text-blue-100">
                Count your cash drawer and record the opening balance. Cash sales and cash refunds made while no session is open are not counted in any cash-up.
              </p>
            </div>
            <Button
              variant="secondary"
              onClick={() => setShowOpenModal(true)}
              className="bg-white dark:bg-slate-800 text-blue-700 hover:bg-blue-50"
            >
              Open Session Now
            </Button>
          </div>
        </div>
      )}

      {/* Cash sales and cash refunds today that no session counts */}
      {(outsideSessions?.count > 0 || outsideSessions?.refunds?.count > 0) && (
        <div className="mb-6 flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-100">
          <AlertTriangle className="w-5 h-5 mt-0.5 flex-shrink-0" />
          <div className="space-y-1 text-sm">
            {outsideSessions.count > 0 && (
              <p>
                {outsideSessions.scope === 'own'
                  ? `You made ${outsideSessions.count} cash ${plural(outsideSessions.count, 'sale', 'sales')} today (${formatCurrency(outsideSessions.cashTotal)}) while no cash session was open.`
                  : `${outsideSessions.count} cash ${plural(outsideSessions.count, 'sale', 'sales')} in this branch today (${formatCurrency(outsideSessions.cashTotal)}) ${plural(outsideSessions.count, 'was', 'were')} made while no cash session was open.`}
                {' '}{plural(outsideSessions.count, 'It is', 'They are')} not counted in any cash-up.
              </p>
            )}
            {outsideSessions.refunds?.count > 0 && (
              <p>
                {outsideSessions.scope === 'own'
                  ? `You paid out ${outsideSessions.refunds.count} cash ${plural(outsideSessions.refunds.count, 'refund', 'refunds')} today (${formatCurrency(outsideSessions.refunds.cashTotal)}) while no cash session was open.`
                  : `${outsideSessions.refunds.count} cash ${plural(outsideSessions.refunds.count, 'refund', 'refunds')} in this branch today (${formatCurrency(outsideSessions.refunds.cashTotal)}) ${plural(outsideSessions.refunds.count, 'was', 'were')} paid out while no cash session was open.`}
                {' '}{plural(outsideSessions.refunds.count, 'It is', 'They are')} not taken off any cash-up.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Stats Cards */}
      {stats && (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
          <Card className="bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-blue-100 dark:bg-blue-800/50 rounded-lg">
                <History className="w-6 h-6 text-blue-600 dark:text-blue-400" />
              </div>
              <div>
                <div className="text-blue-600 dark:text-blue-400 text-sm font-medium">
                  {ownStats ? 'Your Sessions This Month' : 'Sessions This Month'}
                </div>
                <div className="text-2xl font-bold text-blue-900 dark:text-blue-100">{stats.totalSessions ?? 0}</div>
              </div>
            </div>
          </Card>
          <Card className="bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-green-100 dark:bg-green-800/50 rounded-lg">
                <DollarSign className="w-6 h-6 text-green-600 dark:text-green-400" />
              </div>
              <div>
                <div className="text-green-600 dark:text-green-400 text-sm font-medium">Cash Handled</div>
                <div className="text-2xl font-bold text-green-900 dark:text-green-100">{formatCurrency(stats.totalCashHandled)}</div>
              </div>
            </div>
          </Card>
          <Card className="bg-purple-50 dark:bg-purple-900/20 border-purple-200 dark:border-purple-800">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-purple-100 dark:bg-purple-800/50 rounded-lg">
                <CheckCircle className="w-6 h-6 text-purple-600 dark:text-purple-400" />
              </div>
              <div>
                <div className="text-purple-600 dark:text-purple-400 text-sm font-medium">Accuracy Rate</div>
                <div className="text-2xl font-bold text-purple-900 dark:text-purple-100" data-testid="accuracy-rate">
                  {stats.accuracyRate === null || stats.accuracyRate === undefined ? '-' : `${stats.accuracyRate}%`}
                </div>
                <div className="text-xs text-purple-600 dark:text-purple-400">Sessions that balanced exactly</div>
              </div>
            </div>
          </Card>
          <Card className={netTone === 'red' ? 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800' : 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800'}>
            <div className="flex items-center gap-3">
              <div className={netTone === 'red' ? 'p-2 bg-red-100 dark:bg-red-800/50 rounded-lg' : 'p-2 bg-green-100 dark:bg-green-800/50 rounded-lg'}>
                <NetIcon className={netTone === 'red' ? 'w-6 h-6 text-red-600 dark:text-red-400' : 'w-6 h-6 text-green-600 dark:text-green-400'} />
              </div>
              <div>
                <div className={netTone === 'red' ? 'text-red-600 dark:text-red-400 text-sm font-medium' : 'text-green-600 dark:text-green-400 text-sm font-medium'}>
                  Net Over/Short
                </div>
                <div
                  data-testid="net-variance"
                  className={netTone === 'red' ? 'text-2xl font-bold text-red-700 dark:text-red-300' : 'text-2xl font-bold text-green-900 dark:text-green-100'}
                >
                  {formatSignedCurrency(netVariance)}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-300">
                  Short {formatCurrency(stats.totalShort)} ({stats.sessionsShort ?? 0}) · Over {formatCurrency(stats.totalOver)} ({stats.sessionsOver ?? 0})
                </div>
              </div>
            </div>
          </Card>
        </div>
      )}

      {/* Current Session (users who sell at a till) */}
      {canUseTill && (
        <Card className="mb-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Current Session</h2>
            {currentSession ? (
              <div className="flex flex-wrap gap-2">
                {canPayInOut && (
                  <>
                    <Button variant="secondary" icon={ArrowDownCircle} onClick={() => setMovementForm({ direction: 'in', amount: '', reason: '' })}>
                      Pay In
                    </Button>
                    <Button variant="secondary" icon={ArrowUpCircle} onClick={() => setMovementForm({ direction: 'out', amount: '', reason: '' })}>
                      Pay Out
                    </Button>
                  </>
                )}
                <Button variant="danger" icon={Square} onClick={() => startClosing(currentSession)}>
                  End Session
                </Button>
              </div>
            ) : !sessionLoadFailed && (
              <Button variant="primary" icon={Play} onClick={() => setShowOpenModal(true)}>
                Start Session
              </Button>
            )}
          </div>

          {sessionLoadFailed ? (
            <div className="text-center py-8">
              <AlertTriangle className="w-12 h-12 text-amber-500 mx-auto mb-3" />
              <p className="text-slate-600 dark:text-slate-300">Your cash session could not be loaded.</p>
              <Button variant="secondary" className="mt-3" onClick={loadData}>Try again</Button>
            </div>
          ) : currentSession ? (
            <div className="space-y-4">
              <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-4">
                <div className="flex items-center gap-2 mb-3">
                  <CheckCircle className="w-5 h-5 text-green-600 dark:text-green-400" />
                  <span className="font-medium text-green-900 dark:text-green-100">Session Active</span>
                  <Badge variant="success" size="sm">{currentSession.session_number}</Badge>
                </div>

                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  <div>
                    <p className="text-sm text-slate-500 dark:text-slate-400">Opened At</p>
                    <p className="font-medium text-slate-900 dark:text-white">{formatDateTime(currentSession.opened_at)}</p>
                  </div>
                  <div>
                    <p className="text-sm text-slate-500 dark:text-slate-400">Opening Balance</p>
                    <p className="font-medium text-slate-900 dark:text-white">{formatCurrency(currentSession.opening_balance)}</p>
                  </div>
                  {!cashFlowData?.blind && (<>
                  <div>
                    <p className="text-sm text-slate-500 dark:text-slate-400">Cash Sales</p>
                    <p className="font-medium text-green-600 dark:text-green-400">
                      +{formatCurrency(cashFlowData?.cashSales)} ({cashFlowData?.transactionCount ?? 0} {plural(cashFlowData?.transactionCount, 'sale', 'sales')})
                    </p>
                  </div>
                  <div>
                    <p className="text-sm text-slate-500 dark:text-slate-400">Cash Refunds</p>
                    <p className="font-medium text-red-600 dark:text-red-400">
                      -{formatCurrency(cashFlowData?.cashRefunds)} ({cashFlowData?.refundCount ?? 0})
                    </p>
                  </div>
                  <div>
                    <p className="text-sm text-slate-500 dark:text-slate-400">Pay-ins</p>
                    <p className="font-medium text-green-600 dark:text-green-400" data-testid="current-pay-ins">
                      +{formatCurrency(cashFlowData?.payIns)}
                    </p>
                  </div>
                  <div>
                    <p className="text-sm text-slate-500 dark:text-slate-400">Pay-outs</p>
                    <p className="font-medium text-red-600 dark:text-red-400" data-testid="current-pay-outs">
                      -{formatCurrency(cashFlowData?.payOuts)}
                    </p>
                  </div>
                  </>)}
                </div>

                <div className="mt-4 pt-4 border-t border-green-200 dark:border-green-800">
                  {cashFlowData?.blind ? (
                    <p className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300" data-testid="current-blind">
                      <EyeOff className="w-4 h-4" />
                      Blind count: the cash this till should hold is shown once you close it and count the drawer.
                    </p>
                  ) : (<>
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-slate-600 dark:text-slate-300">Expected Cash in Drawer:</span>
                    <span className="text-xl font-bold text-slate-900 dark:text-white" data-testid="current-expected">
                      {cashFlowData ? formatCurrency(cashFlowData.expectedBalance) : '-'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-2">
                    Counts the cash part of every sale and refund at this till since it opened, including those by staff with no session of their own, and its pay-ins and pay-outs.
                  </p>
                  </>)}
                </div>
              </div>

              {movements.length > 0 && (
                <div data-testid="movements">
                  <h3 className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">Pay-ins and pay-outs</h3>
                  <ul className="divide-y divide-slate-200 dark:divide-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg">
                    {movements.map((movement) => (
                      <li key={movement.id} className="flex items-start justify-between gap-4 px-4 py-2 text-sm">
                        <div>
                          <p className="text-slate-900 dark:text-white">{movement.reason}</p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {formatDateTime(movement.created_at)}{movement.user_name ? ` · ${movement.user_name}` : ''}
                          </p>
                        </div>
                        <span className={`font-medium whitespace-nowrap ${movement.direction === 'in' ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                          {movement.direction === 'in' ? '+' : '-'}{formatCurrency(movement.amount)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ) : (
            <div className="text-center py-8">
              <Clock className="w-12 h-12 text-slate-400 mx-auto mb-3" />
              <p className="text-slate-600 dark:text-slate-300">No active session</p>
              <p className="text-sm text-slate-500 mt-1">Start a new session to begin tracking cash</p>
            </div>
          )}
        </Card>
      )}

      {/* Other users' open tills (users who see every till) */}
      {canViewAll && (
        <Card className="mb-6">
          <div className="flex items-center gap-2 mb-4">
            <Wallet className="w-5 h-5 text-slate-600" />
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Open Tills</h2>
          </div>
          {otherOpenTills.length > 0 ? (
            <Table columns={openTillColumns} data={otherOpenTills} />
          ) : (
            <div className="text-center py-6">
              <p className="text-slate-500">No other tills are open</p>
            </div>
          )}
        </Card>
      )}

      {/* Session History */}
      <Card>
        <div className="flex items-center gap-2 mb-4">
          <History className="w-5 h-5 text-slate-600" />
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Session History</h2>
          {(showPendingOnly || (stats?.pendingReviews ?? 0) > 0) && (
            <Button
              size="sm"
              variant={showPendingOnly ? 'primary' : 'outline'}
              icon={ShieldCheck}
              className="ml-auto"
              onClick={() => setShowPendingOnly((value) => !value)}
            >
              {showPendingOnly ? 'Show All' : `Waiting for Review (${stats?.pendingReviews ?? 0})`}
            </Button>
          )}
        </div>

        {sessionHistory.length > 0 ? (
          <Table columns={historyColumns} data={sessionHistory} />
        ) : (
          <div className="text-center py-8">
            <p className="text-slate-500">No session history yet</p>
          </div>
        )}
      </Card>

      {/* Review of a difference */}
      <Modal isOpen={Boolean(reviewTarget)} onClose={() => setReviewTarget(null)} title={`Review ${reviewTarget?.session_number || ''}`} size="md">
        {reviewTarget && (
          <form onSubmit={handleReview} className="space-y-4" data-testid="review-dialog">
            <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4 space-y-2 text-sm">
              <div className="flex justify-between"><span>Cashier</span><span className="font-medium">{reviewTarget.user_name || '-'}</span></div>
              <div className="flex justify-between"><span>Closed</span><span>{formatDateTime(reviewTarget.closed_at)}</span></div>
              <div className="flex justify-between"><span>Expected</span><span>{formatCurrency(reviewTarget.expected_balance)}</span></div>
              <div className="flex justify-between"><span>Counted{reviewTarget.blind_count ? ' (blind)' : ''}</span><span>{formatCurrency(reviewTarget.closing_balance)}</span></div>
              <div className="flex justify-between font-semibold">
                <span>{toAmount(reviewTarget.variance) < 0 ? 'Short' : 'Over'}</span>
                <span className={toAmount(reviewTarget.variance) < 0 ? 'text-red-600' : 'text-green-600'}>{formatSignedCurrency(reviewTarget.variance)}</span>
              </div>
              {reviewTarget.closing_denominations && (
                <p className="text-xs text-slate-500 pt-2 border-t border-slate-200 dark:border-slate-700">
                  {describeCount(reviewTarget.closing_denominations)}
                </p>
              )}
            </div>
            <div>
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">Reason given at closing</p>
              <p className="text-sm text-slate-600 dark:text-slate-300">{reviewTarget.variance_reason || 'None given'}</p>
              {reviewTarget.closing_notes && <p className="text-xs text-slate-500 mt-1">Notes: {reviewTarget.closing_notes}</p>}
            </div>
            <div>
              <label htmlFor="review-notes" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                What was found or done <span className="text-red-500">*</span>
              </label>
              <textarea
                id="review-notes"
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
                rows={3}
                maxLength={1000}
                placeholder="e.g. Counted again with the cashier: GHS 10 was in the cheque slot"
                className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              />
            </div>
            <div className="flex justify-end gap-3">
              <Button variant="ghost" onClick={() => setReviewTarget(null)} disabled={isProcessing}>Cancel</Button>
              <Button type="submit" variant="primary" icon={ShieldCheck} disabled={isProcessing}>
                {isProcessing ? 'Saving...' : 'Mark as Reviewed'}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Pay In / Pay Out Modal */}
      <Modal
        isOpen={Boolean(movementForm)}
        onClose={() => setMovementForm(null)}
        title={movementForm?.direction === 'in' ? 'Pay In' : 'Pay Out'}
        size="sm"
      >
        {movementForm && (
          <form onSubmit={handleRecordMovement} className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {movementForm.direction === 'in'
                ? 'Cash put into the drawer that is not from a sale, for example change brought from the bank.'
                : 'Cash taken out of the drawer that is not a refund, for example paying a delivery or buying supplies.'}
            </p>
            <div>
              <label htmlFor="movement-amount" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                Amount <span className="text-red-500">*</span>
              </label>
              <input
                id="movement-amount"
                type="number"
                min="0.01"
                step="0.01"
                value={movementForm.amount}
                onChange={(e) => setMovementForm({ ...movementForm, amount: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg focus:ring-2 focus:ring-blue-500 dark:bg-slate-700 dark:text-white"
                required
                autoFocus
              />
            </div>
            <div>
              <label htmlFor="movement-reason" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                What was it for? <span className="text-red-500">*</span>
              </label>
              <input
                id="movement-reason"
                type="text"
                maxLength={200}
                value={movementForm.reason}
                onChange={(e) => setMovementForm({ ...movementForm, reason: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg focus:ring-2 focus:ring-blue-500 dark:bg-slate-700 dark:text-white"
                required
              />
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">It counts in the cash this till should hold, and is recorded in the audit trail.</p>
            <div className="flex justify-end gap-3 pt-2">
              <Button variant="ghost" onClick={() => setMovementForm(null)}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={isProcessing}>
                {isProcessing ? 'Saving...' : movementForm.direction === 'in' ? 'Record Pay-in' : 'Record Pay-out'}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Open Session Modal */}
      <Modal
        isOpen={showOpenModal}
        onClose={() => setShowOpenModal(false)}
        title="Start Cash Session"
        size="sm"
      >
        <form onSubmit={handleOpenSession} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
              Opening Balance (Cash in Drawer) <span className="text-red-500">*</span>
            </label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500">GHS</span>
              <input
                type="number"
                min="0"
                step="0.01"
                value={openingBalance}
                onChange={(e) => setOpeningBalance(e.target.value)}
                className="w-full pl-14 pr-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                placeholder="0.00"
                required
              />
            </div>
            <p className="text-sm text-slate-500 mt-1">
              Count the cash in your drawer before starting
            </p>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
              Notes (Optional)
            </label>
            <textarea
              value={openingNotes}
              onChange={(e) => setOpeningNotes(e.target.value)}
              placeholder="Any notes about the opening..."
              rows={2}
              className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            />
          </div>

          <div className="flex justify-end gap-3 pt-4">
            <Button
              type="button"
              variant="ghost"
              onClick={() => setShowOpenModal(false)}
              disabled={isProcessing}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              icon={Play}
              disabled={isProcessing}
            >
              {isProcessing ? 'Opening...' : 'Start Session'}
            </Button>
          </div>
        </form>
      </Modal>

      {closeSessionModal}
    </div>
  );
};
