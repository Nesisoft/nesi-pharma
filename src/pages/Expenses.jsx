import React, { useState, useEffect } from 'react';
import { Card, Button, Input, Modal, Table, Badge, Select, ExportButton, FeatureUpgradePage } from '@/components/common';
import { Pager } from '@/components/common/Pager';
import { Receipt, Plus, Search, Ban } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useFeatures } from '@/hooks/useFeatures';
import { useServerList } from '@/hooks/useServerList';
import { useListBranch, withBranch } from '@/hooks/useListBranch';
import { ListBranchPicker, OtherBranchNotice } from '@/components/reports/ReportBranchPicker';
import { formatCurrency } from '@/utils/money';
import { EXPENSE_CATEGORIES, EXPENSE_PAYMENT_METHODS, getExpenseSummary, createExpense, voidExpense } from '@/services/accountsPayable';
import toast from 'react-hot-toast';

const PERIODS = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'Last 7 Days' },
  { value: 'month', label: 'Last 30 Days' },
  { value: 'all', label: 'All Time' },
];
const CATEGORY_OPTIONS = Object.entries(EXPENSE_CATEGORIES).map(([value, label]) => ({ value, label }));
const METHOD_OPTIONS = Object.entries(EXPENSE_PAYMENT_METHODS).map(([value, label]) => ({ value, label }));
const todayKey = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
const formatDate = (value) => (value ? new Date(`${String(value).slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '-');

/**
 * Expenses (1.5.0): money spent other than on stock (backend routes/expenses.js).
 * Plan feature Expenses. One paid in cash from the till is also a pay-out
 * there (owner's decision).
 */
export const Expenses = () => {
  const { hasPermission } = useAuth();
  const { isFeatureEnabled } = useFeatures();
  const hasFeature = isFeatureEnabled('expenses');
  // The branch shown: the user's own, or on the cloud another to look at (only)
  const listBranch = useListBranch();
  const viewBranch = listBranch.branch;
  const otherBranch = listBranch.otherBranch;
  const canManage = hasPermission('expenses.manage') && !otherBranch;
  const [period, setPeriod] = useState('month');
  const [category, setCategory] = useState('');
  const [summary, setSummary] = useState(null);
  const [showNew, setShowNew] = useState(false);
  const [voiding, setVoiding] = useState(null);
  const list = useServerList('/expenses', {
    params: withBranch(viewBranch, { period, category: category || undefined }),
    enabled: hasFeature && listBranch.ready,
  });

  const loadSummary = () =>
    getExpenseSummary(period, viewBranch)
      .then(setSummary)
      .catch(() => setSummary(null));
  useEffect(() => {
    if (hasFeature && listBranch.ready) loadSummary();
    // loadSummary reads the period and the branch shown only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period, hasFeature, listBranch.ready, viewBranch]);
  useEffect(() => {
    if (list.error) toast.error(list.error.message || 'Could not load the expenses');
  }, [list.error]);

  if (!hasFeature) {
    return <FeatureUpgradePage feature="expenses" featureName="Expenses" icon={Receipt} />;
  }

  const changed = () => {
    list.reload();
    loadSummary();
  };

  const columns = [
    { header: 'Date', render: (row) => formatDate(row.expense_date) },
    { header: 'Number', render: (row) => <span className="font-mono text-xs">{row.expense_number}</span> },
    { header: 'Category', render: (row) => EXPENSE_CATEGORIES[row.category] || row.category },
    {
      header: 'What For',
      render: (row) => (
        <div>
          <p>{row.description}</p>
          {row.payee && <p className="text-xs text-slate-500">{row.payee}</p>}
        </div>
      ),
    },
    {
      header: 'Paid By',
      render: (row) => (
        <div className="flex items-center gap-2">
          {EXPENSE_PAYMENT_METHODS[row.payment_method] || row.payment_method}
          {row.paid_from_till && <Badge variant="primary" size="sm">From the till</Badge>}
        </div>
      ),
    },
    { header: 'Amount', render: (row) => <span className="font-semibold">{formatCurrency(row.amount)}</span> },
    { header: 'Recorded By', render: (row) => row.created_by_name || '-' },
    ...(canManage
      ? [{ header: '', render: (row) => <Button size="sm" variant="ghost" icon={Ban} onClick={() => setVoiding(row)}>Void</Button> }]
      : []),
  ];

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Expenses</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">Rent, utilities, salaries and other money spent besides stock</p>
        </div>
        <div className="flex flex-wrap items-start gap-3">
          <ListBranchPicker {...listBranch} />
          {canManage && (
            <Button variant="primary" icon={Plus} onClick={() => setShowNew(true)}>
              Record Expense
            </Button>
          )}
        </div>
      </div>
      {otherBranch && (
        <div className="mb-6">
          <OtherBranchNotice branch={otherBranch} what="expenses" />
        </div>
      )}

      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6" data-testid="expense-summary">
          <Card>
            <p className="text-sm text-slate-500">Total spent</p>
            <p className="text-2xl font-bold">{formatCurrency(summary.total)}</p>
            <p className="text-xs text-slate-500">{summary.count} {summary.count === 1 ? 'expense' : 'expenses'}</p>
          </Card>
          {summary.byCategory.slice(0, 3).map((row) => (
            <Card key={row.category}>
              <p className="text-sm text-slate-500">{row.label}</p>
              <p className="text-2xl font-bold">{formatCurrency(row.total)}</p>
              <p className="text-xs text-slate-500">{row.count} {row.count === 1 ? 'expense' : 'expenses'}</p>
            </Card>
          ))}
        </div>
      )}

      <Card className="mb-6">
        <div className="flex flex-wrap gap-4 items-end">
          <div className="flex-1 min-w-[200px]">
            <Input placeholder="Search description, payee or reference..." icon={Search} value={list.searchTerm} onChange={(e) => list.setSearchTerm(e.target.value)} />
          </div>
          <div className="w-56">
            <Select value={category} onChange={(e) => setCategory(e.target.value)} options={[{ value: '', label: 'All categories' }, ...CATEGORY_OPTIONS]} />
          </div>
          <div className="flex gap-2">
            {PERIODS.map((option) => (
              <Button key={option.value} size="sm" variant={period === option.value ? 'primary' : 'outline'} onClick={() => setPeriod(option.value)}>
                {option.label}
              </Button>
            ))}
          </div>
          <ExportButton
            fetchRows={list.fetchAll}
            columns={[
              { key: 'expense_date', header: 'Date' },
              { key: 'expense_number', header: 'Number' },
              { key: 'category', header: 'Category' },
              { key: 'description', header: 'Description' },
              { key: 'payee', header: 'Payee' },
              { key: 'payment_method', header: 'Paid by' },
              { key: 'amount', header: 'Amount', money: true },
            ]}
            filename="expenses"
            sheetName="Expenses"
          />
        </div>
      </Card>

      <Card>
        {list.loading && list.rows.length === 0 ? (
          <div className="text-center py-12">
            <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mx-auto"></div>
          </div>
        ) : list.rows.length === 0 ? (
          <div className="text-center py-12">
            <Receipt className="w-12 h-12 text-slate-400 mx-auto mb-4" />
            <p className="text-slate-600 dark:text-slate-300 font-medium">No expenses in this period</p>
          </div>
        ) : (
          <>
            <Table columns={columns} data={list.rows} />
            <Pager {...list.pagerProps} />
          </>
        )}
      </Card>

      <NewExpenseModal
        isOpen={showNew}
        onClose={() => setShowNew(false)}
        onCreated={() => {
          setShowNew(false);
          changed();
        }}
      />
      <VoidExpenseModal expense={voiding} onClose={() => setVoiding(null)} onVoided={() => { setVoiding(null); changed(); }} />
    </div>
  );
};

const EMPTY = { expenseDate: '', category: '', description: '', payee: '', amount: '', paymentMethod: 'cash', reference: '', paidFromTill: false };

function NewExpenseModal({ isOpen, onClose, onCreated }) {
  const { hasPermission } = useAuth();
  const { isFeatureEnabled } = useFeatures();
  // Paid from the till is a pay-out there (cash_sessions.pay_in_out, Cash Reconciliation)
  const canPayFromTill = hasPermission('cash_sessions.pay_in_out') && isFeatureEnabled('cashReconciliation');
  const [form, setForm] = useState({ ...EMPTY, expenseDate: todayKey() });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (isOpen) setForm({ ...EMPTY, expenseDate: todayKey() });
  }, [isOpen]);

  const set = (field) => (e) => setForm({ ...form, [field]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  const save = async () => {
    if (!form.category || !form.description.trim() || !(Number(form.amount) > 0)) {
      toast.error('Choose the kind of expense, say what it was for and enter the amount');
      return;
    }
    setSaving(true);
    try {
      const created = await createExpense({ ...form, paidFromTill: form.paidFromTill && form.paymentMethod === 'cash' });
      toast.success(`Expense ${created.expense_number} recorded${created.paid_from_till ? ', and paid out of your till' : ''}`);
      onCreated(created);
    } catch (error) {
      toast.error(error.message || 'Could not record the expense');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Record Expense"
      footer={
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={save} disabled={saving}>{saving ? 'Saving...' : 'Record Expense'}</Button>
        </div>
      }
    >
      <div className="space-y-4" data-testid="new-expense">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Input label="Date" type="date" value={form.expenseDate} max={todayKey()} onChange={set('expenseDate')} />
          <Select label="Kind of expense" value={form.category} onChange={set('category')} options={[{ value: '', label: 'Choose...' }, ...CATEGORY_OPTIONS]} />
        </div>
        <Input label="What it was for" name="expense-description" value={form.description} onChange={set('description')} placeholder="e.g. November electricity bill" />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Input label="Paid to (optional)" value={form.payee} onChange={set('payee')} placeholder="e.g. ECG" />
          <Input label="Amount (GHS)" name="expense-amount" type="number" min="0" step="0.01" value={form.amount} onChange={set('amount')} />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Select label="Paid by" value={form.paymentMethod} onChange={set('paymentMethod')} options={METHOD_OPTIONS} />
          <Input label="Receipt or reference (optional)" value={form.reference} onChange={set('reference')} />
        </div>
        {form.paymentMethod === 'cash' && canPayFromTill && (
          <label className="flex items-start gap-3 cursor-pointer">
            <input type="checkbox" className="mt-1" name="paid-from-till" checked={form.paidFromTill} onChange={set('paidFromTill')} />
            <span>
              <span className="font-medium text-slate-900 dark:text-white">Paid from the till</span>
              <span className="block text-sm text-slate-600 dark:text-slate-300">Also records a pay-out at your open till, so cash-up expects less cash in the drawer.</span>
            </span>
          </label>
        )}
      </div>
    </Modal>
  );
}

function VoidExpenseModal({ expense, onClose, onVoided }) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => setReason(''), [expense]);

  const save = async () => {
    if (!reason.trim()) {
      toast.error('Say why it is voided');
      return;
    }
    setSaving(true);
    try {
      await voidExpense(expense.id, reason);
      toast.success(`Expense ${expense.expense_number} voided`);
      onVoided();
    } catch (error) {
      toast.error(error.message || 'Could not void the expense');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={Boolean(expense)}
      onClose={onClose}
      title={expense ? `Void ${expense.expense_number}` : 'Void expense'}
      size="sm"
      footer={
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>Back</Button>
          <Button variant="danger" onClick={save} disabled={saving}>{saving ? 'Voiding...' : 'Void Expense'}</Button>
        </div>
      }
    >
      {expense && (
        <div className="space-y-3">
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {formatCurrency(expense.amount)} for {expense.description}. It stays in the list, marked voided, and leaves the totals.
            {expense.paid_from_till && ' The pay-out at the till stays: if the cash went back into the drawer, record a pay-in.'}
          </p>
          <Input label="Why is it voided?" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Entered twice" />
        </div>
      )}
    </Modal>
  );
}

export default Expenses;
