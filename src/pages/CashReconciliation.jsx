import React, { useState, useEffect } from 'react';
import { Card, Button, Input, Modal, Table, Badge, FeatureUpgradePage } from '@/components/common';
import { DollarSign, Clock, CheckCircle, AlertTriangle, TrendingUp, TrendingDown, Play, Square, History, Wallet } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useFeature } from '@/hooks/useFeature';
import { FEATURES } from '@/config/features';
import {
  openCashSession,
  getCurrentSession,
  calculateExpectedCash,
  closeCashSession,
  getSessionHistory,
  getReconciliationStats,
  getVarianceStatus,
  SESSION_STATUS,
} from '@/services/cashReconciliation';
import toast from 'react-hot-toast';

export const CashReconciliation = () => {
  const { branchId, user } = useAuth();
  const { isEnabled: cashReconciliationEnabled, loading: featureLoading } = useFeature(FEATURES.MODULES.CASH_RECONCILIATION);

  const [currentSession, setCurrentSession] = useState(null);
  const [sessionHistory, setSessionHistory] = useState([]);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [cashFlowData, setCashFlowData] = useState(null);

  // Modal states
  const [showOpenModal, setShowOpenModal] = useState(false);
  const [showCloseModal, setShowCloseModal] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);

  // Form states
  const [openingBalance, setOpeningBalance] = useState('');
  const [openingNotes, setOpeningNotes] = useState('');
  const [closingBalance, setClosingBalance] = useState('');
  const [closingNotes, setClosingNotes] = useState('');

  useEffect(() => {
    if (branchId && user?.id) {
      loadData();
    }
  }, [branchId, user?.id]);

  const loadData = async () => {
    setLoading(true);
    try {
      const [session, history, statsData] = await Promise.all([
        getCurrentSession(branchId, user.id),
        getSessionHistory(branchId, { limit: 20 }),
        getReconciliationStats(branchId, 'month'),
      ]);

      setCurrentSession(session);
      setSessionHistory(history);
      setStats(statsData);

      // If there's an open session, calculate current cash flow
      if (session) {
        const cashFlow = await calculateExpectedCash(branchId, session.opened_at);
        setCashFlowData(cashFlow);
      }
    } catch (error) {
      console.error('Error loading data:', error);
      toast.error('Failed to load data');
    } finally {
      setLoading(false);
    }
  };

  const handleOpenSession = async (e) => {
    e.preventDefault();

    if (!openingBalance || parseFloat(openingBalance) < 0) {
      toast.error('Please enter a valid opening balance');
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

  const handleCloseSession = async (e) => {
    e.preventDefault();

    if (!closingBalance || parseFloat(closingBalance) < 0) {
      toast.error('Please enter a valid closing balance');
      return;
    }

    setIsProcessing(true);
    try {
      const result = await closeCashSession(currentSession.id, {
        closingBalance: parseFloat(closingBalance),
        notes: closingNotes,
      });

      const varianceMsg = result.variance >= 0
        ? `Over by GHS ${result.variance.toFixed(2)}`
        : `Short by GHS ${Math.abs(result.variance).toFixed(2)}`;

      toast.success(`Session closed. ${varianceMsg}`);
      setShowCloseModal(false);
      setClosingBalance('');
      setClosingNotes('');
      loadData();
    } catch (error) {
      console.error('Error closing session:', error);
      toast.error(error.message || 'Failed to close session');
    } finally {
      setIsProcessing(false);
    }
  };

  const formatCurrency = (amount) => {
    return `GHS ${(amount || 0).toFixed(2)}`;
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

  const getExpectedClosingBalance = () => {
    if (!currentSession || !cashFlowData) return 0;
    return currentSession.opening_balance + cashFlowData.netCash;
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
      render: (row) => row.closing_balance !== null ? formatCurrency(row.closing_balance) : '-',
    },
    {
      header: 'Variance',
      accessor: 'variance',
      render: (row) => {
        if (row.variance === null) return '-';
        const status = getVarianceStatus(Math.abs(row.variance));
        return (
          <div className="flex items-center gap-2">
            <span className={row.variance >= 0 ? 'text-green-600' : 'text-red-600'}>
              {row.variance >= 0 ? '+' : ''}{formatCurrency(row.variance)}
            </span>
            {Math.abs(row.variance) > 5 && (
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
  ];

  if (loading || featureLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  // Show upgrade page if feature is not enabled
  if (!cashReconciliationEnabled) {
    return <FeatureUpgradePage featureName="Cash Reconciliation" icon={Wallet} />;
  }

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Cash Reconciliation</h1>
        <p className="text-slate-600 dark:text-slate-300 mt-1">Track and reconcile cash at start and end of shifts</p>
      </div>

      {/* No Session Banner */}
      {!currentSession && (
        <div className="mb-6 bg-gradient-to-r from-blue-600 to-blue-700 text-white rounded-lg p-6 shadow-lg">
          <div className="flex items-center gap-4">
            <div className="bg-white dark:bg-slate-800/20 p-3 rounded-lg">
              <DollarSign className="w-8 h-8" />
            </div>
            <div className="flex-1">
              <h3 className="text-xl font-bold mb-1">Please Open a Cash Session to Start Selling</h3>
              <p className="text-blue-100">
                You need to open a cash session before you can process sales in the POS. Count your cash drawer and record the opening balance.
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

      {/* Stats Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
        <Card className="bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-100 dark:bg-blue-800/50 rounded-lg">
              <History className="w-6 h-6 text-blue-600 dark:text-blue-400" />
            </div>
            <div>
              <div className="text-blue-600 dark:text-blue-400 text-sm font-medium">Sessions This Month</div>
              <div className="text-2xl font-bold text-blue-900 dark:text-blue-100">{stats?.totalSessions || 0}</div>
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
              <div className="text-2xl font-bold text-green-900 dark:text-green-100">{formatCurrency(stats?.totalCashHandled)}</div>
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
              <div className="text-2xl font-bold text-purple-900 dark:text-purple-100">{stats?.accuracyRate || 100}%</div>
            </div>
          </div>
        </Card>
        <Card className={stats?.totalVariance >= 0 ? "bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800" : "bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800"}>
          <div className="flex items-center gap-3">
            <div className={stats?.totalVariance >= 0 ? "p-2 bg-green-100 dark:bg-green-800/50 rounded-lg" : "p-2 bg-red-100 dark:bg-red-800/50 rounded-lg"}>
              {stats?.totalVariance >= 0 ? (
                <TrendingUp className="w-6 h-6 text-green-600 dark:text-green-400" />
              ) : (
                <TrendingDown className="w-6 h-6 text-red-600 dark:text-red-400" />
              )}
            </div>
            <div>
              <div className={stats?.totalVariance >= 0 ? "text-green-600 dark:text-green-400 text-sm font-medium" : "text-red-600 dark:text-red-400 text-sm font-medium"}>
                Net Variance
              </div>
              <div className={stats?.totalVariance >= 0 ? "text-2xl font-bold text-green-900 dark:text-green-100" : "text-2xl font-bold text-red-900 dark:text-red-100"}>
                {stats?.totalVariance >= 0 ? '+' : ''}{formatCurrency(stats?.totalVariance)}
              </div>
            </div>
          </div>
        </Card>
      </div>

      {/* Current Session */}
      <Card className="mb-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Current Session</h2>
          {!currentSession ? (
            <Button variant="primary" icon={Play} onClick={() => setShowOpenModal(true)}>
              Start Session
            </Button>
          ) : (
            <Button variant="danger" icon={Square} onClick={() => setShowCloseModal(true)}>
              End Session
            </Button>
          )}
        </div>

        {currentSession ? (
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
                <div>
                  <p className="text-sm text-slate-500 dark:text-slate-400">Cash Sales</p>
                  <p className="font-medium text-green-600 dark:text-green-400">
                    +{formatCurrency(cashFlowData?.totalCashSales)} ({cashFlowData?.transactionCount || 0} txns)
                  </p>
                </div>
                <div>
                  <p className="text-sm text-slate-500 dark:text-slate-400">Cash Refunds</p>
                  <p className="font-medium text-red-600 dark:text-red-400">
                    -{formatCurrency(cashFlowData?.totalCashRefunds)} ({cashFlowData?.refundCount || 0})
                  </p>
                </div>
              </div>

              <div className="mt-4 pt-4 border-t border-green-200 dark:border-green-800">
                <div className="flex justify-between items-center">
                  <span className="text-sm text-slate-600 dark:text-slate-300">Expected Cash in Drawer:</span>
                  <span className="text-xl font-bold text-slate-900 dark:text-white">{formatCurrency(getExpectedClosingBalance())}</span>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="text-center py-8">
            <Clock className="w-12 h-12 text-slate-400 mx-auto mb-3" />
            <p className="text-slate-600 dark:text-slate-300">No active session</p>
            <p className="text-sm text-slate-500 mt-1">Start a new session to begin tracking cash</p>
          </div>
        )}
      </Card>

      {/* Session History */}
      <Card>
        <div className="flex items-center gap-2 mb-4">
          <History className="w-5 h-5 text-slate-600" />
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Session History</h2>
        </div>

        {sessionHistory.length > 0 ? (
          <Table columns={historyColumns} data={sessionHistory} />
        ) : (
          <div className="text-center py-8">
            <p className="text-slate-500">No session history yet</p>
          </div>
        )}
      </Card>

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

      {/* Close Session Modal */}
      <Modal
        isOpen={showCloseModal}
        onClose={() => setShowCloseModal(false)}
        title="End Cash Session"
        size="md"
      >
        {currentSession && (
          <form onSubmit={handleCloseSession} className="space-y-4">
            {/* Session Summary */}
            <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4 space-y-3">
              <div className="flex justify-between">
                <span className="text-slate-600 dark:text-slate-300">Opening Balance:</span>
                <span className="font-medium">{formatCurrency(currentSession.opening_balance)}</span>
              </div>
              <div className="flex justify-between text-green-600">
                <span>Cash Sales:</span>
                <span className="font-medium">+{formatCurrency(cashFlowData?.totalCashSales)}</span>
              </div>
              <div className="flex justify-between text-red-600">
                <span>Cash Refunds:</span>
                <span className="font-medium">-{formatCurrency(cashFlowData?.totalCashRefunds)}</span>
              </div>
              <div className="flex justify-between pt-3 border-t border-slate-200 dark:border-slate-700">
                <span className="font-medium text-slate-900 dark:text-white">Expected Balance:</span>
                <span className="font-bold text-lg">{formatCurrency(getExpectedClosingBalance())}</span>
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                Actual Cash in Drawer <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500">GHS</span>
                <input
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

            {/* Variance Preview */}
            {closingBalance && (
              <div className={`rounded-lg p-4 ${
                parseFloat(closingBalance) >= getExpectedClosingBalance()
                  ? 'bg-green-50 border border-green-200'
                  : 'bg-red-50 border border-red-200'
              }`}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    {parseFloat(closingBalance) >= getExpectedClosingBalance() ? (
                      <TrendingUp className="w-5 h-5 text-green-600" />
                    ) : (
                      <TrendingDown className="w-5 h-5 text-red-600" />
                    )}
                    <span className="font-medium">
                      {parseFloat(closingBalance) >= getExpectedClosingBalance() ? 'Over' : 'Short'}
                    </span>
                  </div>
                  <span className={`text-xl font-bold ${
                    parseFloat(closingBalance) >= getExpectedClosingBalance()
                      ? 'text-green-600'
                      : 'text-red-600'
                  }`}>
                    {formatCurrency(Math.abs(parseFloat(closingBalance) - getExpectedClosingBalance()))}
                  </span>
                </div>
              </div>
            )}

            <div>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                Notes (Optional)
              </label>
              <textarea
                value={closingNotes}
                onChange={(e) => setClosingNotes(e.target.value)}
                placeholder="Explain any variance..."
                rows={2}
                className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              />
            </div>

            <div className="flex justify-end gap-3 pt-4">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setShowCloseModal(false)}
                disabled={isProcessing}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="danger"
                icon={Square}
                disabled={isProcessing}
              >
                {isProcessing ? 'Closing...' : 'End Session'}
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
};
