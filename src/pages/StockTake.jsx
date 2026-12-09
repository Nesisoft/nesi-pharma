import React, { useState, useEffect, useCallback } from 'react';
import { Card, Button, Input, Modal, Table, Badge, Select, FeatureUpgradePage } from '@/components/common';
import { Pager } from '@/components/common/Pager';
import { ClipboardCheck, Plus, Search, ArrowLeft, EyeOff, Send, CheckCircle, RotateCcw, XCircle, Eye } from 'lucide-react';
import api from '@/api/client';
import { useAuth } from '@/hooks/useAuth';
import { useFeatures } from '@/hooks/useFeatures';
import { useServerList } from '@/hooks/useServerList';
import { useListBranch, withBranch } from '@/hooks/useListBranch';
import { ListBranchPicker, OtherBranchNotice } from '@/components/reports/ReportBranchPicker';
import { formatCurrency } from '@/utils/money';
import { stockInPacks, changeInPacks, packsBiggestFirst, packCountTexts, quantityFromPackCounts, packLabel, unitNameOf } from '@/utils/packSizes';
import {
  STOCK_TAKE_STATUS_LABELS,
  VARIANCE_REASONS,
  formatChange,
  parseCountInput,
  isOpenStockTake,
  startStockTake,
  getStockTake,
  getOpenStockTake,
  saveCountLine,
  submitStockTake,
  approveStockTake,
  reopenStockTake,
  cancelStockTake,
} from '@/services/stockTakes';
import toast from 'react-hot-toast';

const STATUS_BADGES = { counting: 'primary', submitted: 'warning', approved: 'success', cancelled: 'default' };

const formatDateTime = (value) =>
  value
    ? new Date(value).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '-';

/**
 * Stock Take (1.5.0): count the branch's stock and apply the differences
 * once someone with "Approve Stock Takes" agrees (backend/src/routes/stockTakes.js).
 * Opens the branch's open stock take if there is one; otherwise lists the
 * earlier ones with "Start Stock Take".
 */
export const StockTake = () => {
  const { organizationId, hasPermission } = useAuth();
  const { isFeatureEnabled } = useFeatures();
  const hasFeature = isFeatureEnabled('stockAdjustments');
  // The branch shown: the user's own, or on the cloud another to look at (only)
  const listBranch = useListBranch();
  const viewBranch = listBranch.branch;
  const otherBranch = listBranch.otherBranch;
  const canCount = hasPermission('inventory.stock_take') && !otherBranch;
  const [selectedId, setSelectedId] = useState(null);
  const [showStart, setShowStart] = useState(false);
  const takes = useServerList('/stock-takes', {
    params: withBranch(viewBranch),
    enabled: Boolean(organizationId) && hasFeature && listBranch.ready,
  });

  // The user's own branch's open stock take, if any, opens straight away
  useEffect(() => {
    if (!organizationId || !hasFeature || !listBranch.ready || viewBranch) return undefined;
    let cancelled = false;
    getOpenStockTake()
      .then((open) => {
        if (!cancelled && open) setSelectedId(open.id);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [organizationId, hasFeature, listBranch.ready, viewBranch]);

  if (!hasFeature) {
    return <FeatureUpgradePage feature="stockAdjustments" featureName="Stock Adjustments" icon={ClipboardCheck} />;
  }

  if (selectedId) {
    return (
      <StockTakeDetail
        id={selectedId}
        otherBranch={otherBranch}
        onBack={() => {
          setSelectedId(null);
          takes.reload();
        }}
      />
    );
  }

  const openTake = takes.rows.find(isOpenStockTake);
  const columns = [
    { header: 'Number', render: (row) => <span className="font-mono font-medium">{row.stock_take_number}</span> },
    { header: 'Started', render: (row) => formatDateTime(row.created_at) },
    {
      header: 'Status',
      render: (row) => (
        <div className="flex gap-2 items-center">
          <Badge variant={STATUS_BADGES[row.status]}>{STOCK_TAKE_STATUS_LABELS[row.status] || row.status}</Badge>
          {row.blind && <Badge variant="default">Blind</Badge>}
        </div>
      ),
    },
    { header: 'Counted', render: (row) => `${row.lines_counted} of ${row.lines_total}` },
    { header: 'Differences', render: (row) => (row.lines_with_variance === null ? 'Hidden' : row.lines_with_variance) },
    { header: 'Started By', render: (row) => row.created_by_name || '-' },
    {
      header: '',
      render: (row) => (
        <Button size="sm" variant="ghost" icon={Eye} onClick={() => setSelectedId(row.id)}>
          Open
        </Button>
      ),
    },
  ];

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Stock Take</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">
            Count what is on the shelves; once approved, each batch is set to what was found
          </p>
        </div>
        <div className="flex flex-wrap items-start gap-3">
          <ListBranchPicker {...listBranch} />
          {canCount && !openTake && (
            <Button variant="primary" icon={Plus} onClick={() => setShowStart(true)}>
              Start Stock Take
            </Button>
          )}
        </div>
      </div>
      {otherBranch && (
        <div className="mb-6">
          <OtherBranchNotice branch={otherBranch} what="stock takes" />
        </div>
      )}

      <Card>
        {takes.loading && takes.rows.length === 0 ? (
          <div className="text-center py-12">
            <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mx-auto"></div>
          </div>
        ) : takes.rows.length === 0 ? (
          <div className="text-center py-12">
            <ClipboardCheck className="w-12 h-12 text-slate-400 mx-auto mb-4" />
            <p className="text-slate-600 dark:text-slate-300 font-medium">No stock takes yet</p>
            <p className="text-sm text-slate-500 mt-1">
              {canCount ? 'Start one to count your stock.' : 'Someone who can count stock starts one.'}
            </p>
          </div>
        ) : (
          <>
            <Table columns={columns} data={takes.rows} />
            <Pager {...takes.pagerProps} />
          </>
        )}
      </Card>

      <StartStockTakeModal
        isOpen={showStart}
        onClose={() => setShowStart(false)}
        onStarted={(take) => {
          setShowStart(false);
          setSelectedId(take.id);
        }}
      />
    </div>
  );
};

function StartStockTakeModal({ isOpen, onClose, onStarted }) {
  const [blind, setBlind] = useState(true);
  const [includeEmpty, setIncludeEmpty] = useState(false);
  const [categoryId, setCategoryId] = useState('');
  const [notes, setNotes] = useState('');
  const [categories, setCategories] = useState([]);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    api
      .get('/product-categories', { limit: 100, status: 'active' })
      .then((response) => setCategories(Array.isArray(response?.data) ? response.data : []))
      .catch(() => setCategories([]));
  }, [isOpen]);

  const start = async () => {
    setStarting(true);
    try {
      const take = await startStockTake({ blind, categoryId, includeEmpty, notes });
      toast.success(`Stock take ${take.stock_take_number} started`);
      onStarted(take);
    } catch (error) {
      toast.error(error.message || 'Could not start the stock take');
    } finally {
      setStarting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Start Stock Take"
      footer={
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" icon={ClipboardCheck} onClick={start} disabled={starting}>
            {starting ? 'Starting...' : 'Start Counting'}
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <label className="flex items-start gap-3 cursor-pointer">
          <input type="checkbox" className="mt-1" checked={blind} onChange={(e) => setBlind(e.target.checked)} data-testid="blind-count" />
          <span>
            <span className="font-medium text-slate-900 dark:text-white">Blind count</span>
            <span className="block text-sm text-slate-600 dark:text-slate-300">
              Counters don't see how many the system expects, so they count what is really there. The differences show once the
              count is submitted.
            </span>
          </span>
        </label>
        <Select
          label="What to count"
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
          options={[{ value: '', label: 'All stock in this branch' }, ...categories.map((category) => ({ value: category.id, label: category.name }))]}
        />
        <label className="flex items-start gap-3 cursor-pointer">
          <input type="checkbox" className="mt-1" checked={includeEmpty} onChange={(e) => setIncludeEmpty(e.target.checked)} />
          <span>
            <span className="font-medium text-slate-900 dark:text-white">Include batches the system shows as empty</span>
            <span className="block text-sm text-slate-600 dark:text-slate-300">To find stock that was sold under the wrong batch.</span>
          </span>
        </label>
        <Input label="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Month-end count" />
        <p className="text-sm text-slate-500">
          Sales can go on while you count: approval changes each batch by the difference found, so sales made meanwhile stay
          counted.
        </p>
      </div>
    </Modal>
  );
}

const ACTIONS = {
  submit: {
    title: 'Submit for Approval',
    confirm: 'Submit',
    variant: 'primary',
    notes: false,
    run: submitStockTake,
    done: 'Stock take submitted for approval',
  },
  approve: {
    title: 'Approve and Adjust Stock',
    confirm: 'Approve',
    variant: 'success',
    notes: true,
    run: approveStockTake,
    done: 'Stock take approved: stock adjusted',
  },
  reopen: {
    title: 'Send Back for a Recount',
    confirm: 'Send Back',
    variant: 'primary',
    notes: true,
    run: reopenStockTake,
    done: 'Stock take sent back for a recount',
  },
  cancel: {
    title: 'Cancel Stock Take',
    confirm: 'Cancel Stock Take',
    variant: 'danger',
    notes: true,
    run: cancelStockTake,
    done: 'Stock take cancelled',
  },
};

function actionMessage(name, take) {
  const notCounted = take.lines_total - take.lines_counted;
  switch (name) {
    case 'submit':
      return `${take.lines_counted} of ${take.lines_total} batches are counted.${notCounted > 0 ? ` The ${notCounted} not counted are left as they are.` : ''} Someone who approves stock takes reviews the differences next.`;
    case 'approve':
      return `Each counted batch with a difference (${take.lines_with_variance ?? 0}) is changed by the difference found and recorded in the stock history. This can't be undone, except by another adjustment.`;
    case 'reopen':
      return take.blind
        ? 'The counts stay; counters can change them. The expected quantities are hidden again until it is submitted.'
        : 'The counts stay; counters can change them before submitting again.';
    default:
      return 'Nothing changes in stock. The counts are kept with the cancelled stock take.';
  }
}

function StockTakeDetail({ id, otherBranch = null, onBack }) {
  const { userId, hasPermission } = useAuth();
  // Another branch's stock take is only looked at
  const canCount = hasPermission('inventory.stock_take') && !otherBranch;
  const canApprove = hasPermission('inventory.approve_stock_take') && !otherBranch;
  const [take, setTake] = useState(null);
  const [filter, setFilter] = useState('');
  const [pendingAction, setPendingAction] = useState(null);
  const [actionNotes, setActionNotes] = useState('');
  const [acting, setActing] = useState(false);
  // Lines saved on this screen since its page was loaded
  const [saved, setSaved] = useState({});

  const loadTake = useCallback(async () => {
    try {
      setTake(await getStockTake(id));
    } catch (error) {
      toast.error(error.message || 'Could not load the stock take');
    }
  }, [id]);

  useEffect(() => {
    loadTake();
  }, [loadTake]);

  const lines = useServerList(`/stock-takes/${id}/lines`, {
    params: { filter: filter || undefined },
    enabled: Boolean(take),
  });
  const { rows: lineRows } = lines;
  useEffect(() => setSaved({}), [lineRows]);
  useEffect(() => {
    if (lines.error) toast.error(lines.error.message || 'Could not load the count sheet');
  }, [lines.error]);

  if (!take) {
    return (
      <div className="text-center py-12">
        <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mx-auto"></div>
      </div>
    );
  }

  const hidden = take.expected_hidden;
  const counting = take.status === 'counting';
  const submitted = take.status === 'submitted';
  const countEditable = counting && canCount;
  const reasonEditable = (counting && canCount) || (submitted && canApprove);
  const canCancel = !otherBranch && isOpenStockTake(take) && (canApprove || (counting && take.created_by === userId));
  const showCost = !hidden && take.value_short !== null;

  const saveLine = async (line, changes) => {
    const answer = await saveCountLine(take.id, line.id, changes);
    setSaved((current) => ({ ...current, [line.id]: { ...current[line.id], ...answer } }));
    loadTake();
  };

  const rows = lines.rows.map((line) => {
    const change = saved[line.id];
    if (!change) return line;
    const counted = change.counted_quantity === undefined ? line.counted_quantity : change.counted_quantity;
    const variance = line.expected_quantity === null || counted === null ? null : Math.round((counted - line.expected_quantity) * 100) / 100;
    return { ...line, counted_quantity: counted, reason: change.reason === undefined ? line.reason : change.reason, variance };
  });

  const runAction = async () => {
    const spec = ACTIONS[pendingAction];
    setActing(true);
    try {
      await spec.run(take.id, spec.notes ? actionNotes.trim() : undefined);
      toast.success(spec.done);
      setPendingAction(null);
      setActionNotes('');
      await loadTake();
      lines.reload();
    } catch (error) {
      toast.error(error.message || 'Something went wrong');
      if (error.code === 'REASONS_REQUIRED') {
        setPendingAction(null);
        setFilter('variance');
      }
    } finally {
      setActing(false);
    }
  };

  const columns = [
    {
      header: 'Product',
      render: (line) => (
        <div>
          <p className="font-medium">{line.product_name}</p>
          {line.generic_name && <p className="text-xs text-slate-500">{line.generic_name}</p>}
        </div>
      ),
    },
    {
      header: 'Batch',
      render: (line) => (
        <div>
          <p className="font-mono text-xs">{line.batch_number}</p>
          {line.expiry_date && <p className="text-xs text-slate-500">Exp. {String(line.expiry_date).slice(0, 10)}</p>}
        </div>
      ),
    },
    ...(hidden ? [] : [{ header: 'Expected', render: (line) => <InPacks quantity={line.expected_quantity} line={line} /> }]),
    {
      header: 'Counted',
      render: (line) =>
        countEditable ? (
          line.packs?.length > 0 ? (
            <PackCountInput key={line.id} line={line} onSave={saveLine} />
          ) : (
            <CountInput key={line.id} line={line} onSave={saveLine} />
          )
        ) : line.counted_quantity === null ? (
          <span className="text-slate-400">Not counted</span>
        ) : (
          <InPacks quantity={line.counted_quantity} line={line} />
        ),
    },
    ...(hidden
      ? []
      : [
          {
            header: 'Difference',
            render: (line) => (
              <div>
                <span className={`font-semibold ${line.variance > 0 ? 'text-green-600' : line.variance < 0 ? 'text-red-600' : ''}`}>
                  {formatChange(line.variance)}
                </span>
                {changeInPacks(line.variance, line) && <p className="text-xs text-slate-500">{changeInPacks(line.variance, line)}</p>}
              </div>
            ),
          },
        ]),
    ...(showCost ? [{ header: 'Value', render: (line) => (line.variance_value === null ? '-' : formatCurrency(line.variance_value)) }] : []),
    {
      header: 'Reason',
      render: (line) =>
        reasonEditable ? (
          <ReasonInput key={line.id} line={line} onSave={saveLine} needed={!hidden && line.variance !== null && line.variance !== 0} />
        ) : (
          <span className="text-sm text-slate-600 dark:text-slate-300">{line.reason || '-'}</span>
        ),
    },
    ...(take.status === 'approved'
      ? [{ header: 'Applied', render: (line) => (line.applied_quantity === null ? '-' : formatChange(line.applied_quantity)) }]
      : []),
  ];

  const filters = [
    { value: '', label: 'All' },
    { value: 'uncounted', label: 'Not Counted' },
    { value: 'counted', label: 'Counted' },
    ...(hidden ? [] : [{ value: 'variance', label: 'Differences' }]),
  ];

  return (
    <div>
      <div className="mb-6">
        <Button variant="ghost" size="sm" icon={ArrowLeft} onClick={onBack}>
          All Stock Takes
        </Button>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-3">
              Stock Take {take.stock_take_number}
              <Badge variant={STATUS_BADGES[take.status]}>{STOCK_TAKE_STATUS_LABELS[take.status] || take.status}</Badge>
              {take.blind && <Badge variant="default">Blind</Badge>}
            </h1>
            <p className="text-slate-600 dark:text-slate-300 mt-1">
              {take.category_name || 'All stock'} - started by {take.created_by_name || 'someone'} on {formatDateTime(take.created_at)}
              {take.notes ? ` - ${take.notes}` : ''}
            </p>
            {take.decision_notes && (
              <p className="text-sm text-slate-500 mt-1">
                {take.decided_by_name}: {take.decision_notes}
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {counting && canCount && (
              <Button variant="primary" icon={Send} onClick={() => setPendingAction('submit')}>
                Submit for Approval
              </Button>
            )}
            {submitted && canApprove && (
              <>
                <Button variant="success" icon={CheckCircle} onClick={() => setPendingAction('approve')}>
                  Approve
                </Button>
                <Button variant="outline" icon={RotateCcw} onClick={() => setPendingAction('reopen')}>
                  Send Back for Recount
                </Button>
              </>
            )}
            {canCancel && (
              <Button variant="ghost" icon={XCircle} onClick={() => setPendingAction('cancel')}>
                Cancel
              </Button>
            )}
          </div>
        </div>
      </div>

      {submitted && !canApprove && (
        <div className="mb-4 rounded-lg bg-orange-50 dark:bg-orange-900/20 px-4 py-3 text-sm text-orange-900 dark:text-orange-100">
          Waiting for someone who approves stock takes.
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <SummaryCard label="Counted" value={`${take.lines_counted} of ${take.lines_total}`} />
        <SummaryCard label="Batches with a Difference" value={hidden ? 'Hidden' : take.lines_with_variance} hint={hidden ? 'Shown once submitted' : null} />
        <SummaryCard label="Units Short" value={hidden ? '-' : take.units_short} hint={showCost ? formatCurrency(take.value_short) : null} tone="red" />
        <SummaryCard label="Units Over" value={hidden ? '-' : take.units_over} hint={showCost ? formatCurrency(take.value_over) : null} tone="green" />
      </div>

      {hidden && countEditable && (
        <div className="mb-4 flex items-center gap-2 rounded-lg bg-slate-50 dark:bg-slate-800 px-4 py-3 text-sm text-slate-700 dark:text-slate-200">
          <EyeOff className="w-4 h-4" />
          Blind count: type what you find on the shelf. Press Enter to go to the next batch.
        </div>
      )}

      <Card className="mb-6">
        <div className="flex flex-wrap gap-4 items-end">
          <div className="flex-1 min-w-[200px]">
            <Input placeholder="Search product or batch..." icon={Search} value={lines.searchTerm} onChange={(e) => lines.setSearchTerm(e.target.value)} />
          </div>
          <div className="flex gap-2">
            {filters.map((option) => (
              <Button key={option.value} size="sm" variant={filter === option.value ? 'primary' : 'outline'} onClick={() => setFilter(option.value)}>
                {option.label}
              </Button>
            ))}
          </div>
        </div>
      </Card>

      <Card>
        {lines.loading && rows.length === 0 ? (
          <div className="text-center py-12">
            <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mx-auto"></div>
          </div>
        ) : rows.length === 0 ? (
          <p className="text-center py-12 text-slate-500">No batches here.</p>
        ) : (
          <>
            <Table columns={columns} data={rows} />
            <Pager {...lines.pagerProps} />
          </>
        )}
      </Card>

      <datalist id="stock-take-reasons">
        {VARIANCE_REASONS.map((reason) => (
          <option key={reason} value={reason} />
        ))}
      </datalist>

      <Modal
        isOpen={Boolean(pendingAction)}
        onClose={() => setPendingAction(null)}
        title={pendingAction ? ACTIONS[pendingAction].title : ''}
        footer={
          pendingAction && (
            <div className="flex justify-end gap-3">
              <Button variant="secondary" onClick={() => setPendingAction(null)}>
                Back
              </Button>
              <Button variant={ACTIONS[pendingAction].variant} onClick={runAction} disabled={acting}>
                {acting ? 'Please wait...' : ACTIONS[pendingAction].confirm}
              </Button>
            </div>
          )
        }
      >
        {pendingAction && (
          <div className="space-y-4">
            <p className="text-slate-700 dark:text-slate-200">{actionMessage(pendingAction, take)}</p>
            {ACTIONS[pendingAction].notes && (
              <Input label="Notes (optional)" value={actionNotes} onChange={(e) => setActionNotes(e.target.value)} />
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}

function SummaryCard({ label, value, hint, tone }) {
  const color = tone === 'red' ? 'text-red-600' : tone === 'green' ? 'text-green-600' : 'text-slate-900 dark:text-white';
  return (
    <Card>
      <p className="text-sm text-slate-500 dark:text-slate-400">{label}</p>
      <p className={`text-2xl font-bold ${color}`}>{value ?? '-'}</p>
      {hint && <p className="text-xs text-slate-500 mt-1">{hint}</p>}
    </Card>
  );
}

const inputClass =
  'w-full rounded-lg border px-3 py-1.5 text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500';

// A count-in-packs box: narrow, so a line's boxes sit side by side
const packBoxClass = `${inputClass.replace('w-full ', '')} w-20`;

/** Enter in a count box moves to the next one (the last one: done) */
function nextCountBox(event) {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  const boxes = [...document.querySelectorAll('[data-testid="count-input"]')];
  const next = boxes[boxes.indexOf(event.currentTarget) + 1];
  if (next) next.focus();
  else event.currentTarget.blur();
}

/** A quantity of the smallest unit, and in packs below it when the product has packs */
function InPacks({ quantity, line }) {
  if (quantity === null || quantity === undefined) return <span>-</span>;
  const packs = stockInPacks(quantity, line);
  return (
    <div>
      <span>{quantity}</span>
      {packs && <p className="text-xs text-slate-500">{packs}</p>}
    </div>
  );
}

/**
 * The count of a product with packs (owner's decision): one box per pack,
 * biggest first, and one for loose units, added up in the smallest unit and
 * saved when the focus leaves the line's boxes; Enter moves to the next box.
 */
export function PackCountInput({ line, onSave }) {
  const [texts, setTexts] = useState(() => packCountTexts(line.counted_quantity, line));
  const [lastSaved, setLastSaved] = useState(line.counted_quantity);
  const [error, setError] = useState(false);
  const unit = unitNameOf(line);
  const total = quantityFromPackCounts(texts, line);

  const commit = async (event) => {
    // Still in this line's boxes
    if (event.currentTarget.contains(event.relatedTarget)) return;
    const value = quantityFromPackCounts(texts, line);
    if (value === undefined) {
      setError(true);
      return;
    }
    setError(false);
    if (value === lastSaved) return;
    try {
      await onSave(line, { counted_quantity: value });
      setLastSaved(value);
    } catch (saveError) {
      setError(true);
      toast.error(saveError.message || 'Could not save the count');
    }
  };

  const box = (key, label, ariaLabel, inputMode) => (
    <label key={key} className="flex flex-col text-xs text-slate-500 dark:text-slate-400">
      <span>{label}</span>
      <input
        type="text"
        inputMode={inputMode}
        value={texts[key]}
        onChange={(e) => setTexts({ ...texts, [key]: e.target.value })}
        onKeyDown={nextCountBox}
        aria-label={ariaLabel}
        data-testid="count-input"
        className={`${packBoxClass} ${error ? 'border-red-500' : 'border-slate-300 dark:border-slate-600'}`}
      />
    </label>
  );

  return (
    <div className="flex flex-wrap items-end gap-2" onBlur={commit} data-testid="pack-count">
      {packsBiggestFirst(line).map((pack) =>
        box(pack.id, packLabel(pack), `${pack.name}s of ${line.product_name} batch ${line.batch_number}`, 'numeric')
      )}
      {box('rest', unit, `Loose ${unit} of ${line.product_name} batch ${line.batch_number}`, 'decimal')}
      {total !== null && total !== undefined && (
        <span className="pb-2 text-xs text-slate-500" data-testid="pack-count-total">= {total} {unit}</span>
      )}
    </div>
  );
}

/** The counted quantity of a line: saved when the box loses focus; Enter moves to the next box */
function CountInput({ line, onSave }) {
  const initial = line.counted_quantity === null ? '' : String(line.counted_quantity);
  const [text, setText] = useState(initial);
  const [lastSaved, setLastSaved] = useState(initial);
  const [error, setError] = useState(false);

  const commit = async () => {
    if (text.trim() === lastSaved) return;
    const value = parseCountInput(text);
    if (value === undefined) {
      setError(true);
      return;
    }
    setError(false);
    try {
      await onSave(line, { counted_quantity: value });
      setLastSaved(value === null ? '' : String(value));
    } catch (saveError) {
      setError(true);
      toast.error(saveError.message || 'Could not save the count');
    }
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={nextCountBox}
      aria-label={`Counted quantity of ${line.product_name} batch ${line.batch_number}`}
      data-testid="count-input"
      className={`${inputClass} w-24 ${error ? 'border-red-500' : 'border-slate-300 dark:border-slate-600'}`}
    />
  );
}

/** The reason for a line's difference: saved when the box loses focus */
function ReasonInput({ line, onSave, needed }) {
  const initial = line.reason || '';
  const [text, setText] = useState(initial);
  const [lastSaved, setLastSaved] = useState(initial);

  const commit = async () => {
    const value = text.trim();
    if (value === lastSaved) return;
    try {
      await onSave(line, { reason: value || null });
      setLastSaved(value);
    } catch (saveError) {
      toast.error(saveError.message || 'Could not save the reason');
    }
  };

  return (
    <input
      type="text"
      list="stock-take-reasons"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      placeholder={needed ? 'Reason needed' : 'Reason'}
      aria-label={`Reason for ${line.product_name} batch ${line.batch_number}`}
      data-testid="reason-input"
      className={`${inputClass} min-w-[12rem] ${needed && !text.trim() ? 'border-orange-400' : 'border-slate-300 dark:border-slate-600'}`}
    />
  );
}

export default StockTake;
