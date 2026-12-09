import React, { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Card, Button, Input, Modal, Table, Select } from '@/components/common';
import { Pager } from '@/components/common/Pager';
import { Search, History, ShieldCheck, X, CheckCircle, AlertTriangle } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useServerList } from '@/hooks/useServerList';
import { useListBranch, withBranch } from '@/hooks/useListBranch';
import { ListBranchPicker, OtherBranchNotice } from '@/components/reports/ReportBranchPicker';
import { MOVEMENT_KIND_LABELS, formatChange, checkStockHistory } from '@/services/stockTakes';
import toast from 'react-hot-toast';

const PERIODS = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'Last 7 Days' },
  { value: 'month', label: 'Last 30 Days' },
  { value: 'all', label: 'All Time' },
];

const KIND_OPTIONS = [
  { value: '', label: 'Everything' },
  ...Object.entries(MOVEMENT_KIND_LABELS).map(([value, label]) => ({ value, label })),
];

const formatDateTime = (value) =>
  value
    ? new Date(value).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '-';

/**
 * Stock History (1.5.0): every change to the branch's stock, newest first
 * (GET /inventory/movements). Inventory's History button opens it for one
 * batch (?product_id=&batch_number=&product=). "Check History" asks the
 * server whether each batch's history ends at its current quantity. On the
 * cloud, the branch picked for the lists (hooks/useListBranch.js).
 */
export const StockHistory = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { organizationId, hasPermission } = useAuth();
  const listBranch = useListBranch();
  const viewBranch = listBranch.branch;
  const productId = searchParams.get('product_id') || '';
  const batchNumber = searchParams.get('batch_number') || '';
  const productName = searchParams.get('product') || '';
  const forBatch = Boolean(productId);

  const [kind, setKind] = useState('');
  const [period, setPeriod] = useState(forBatch ? 'all' : 'week');
  const list = useServerList('/inventory/movements', {
    params: withBranch(viewBranch, {
      kind: kind || undefined,
      period,
      product_id: productId || undefined,
      batch_number: batchNumber || undefined,
    }),
    enabled: Boolean(organizationId && listBranch.ready),
  });

  const canCheck = hasPermission('inventory.adjust_stock', 'inventory.stock_take', 'inventory.approve_stock_take');
  const [check, setCheck] = useState(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (list.error) toast.error(list.error.message || 'Could not load the stock history');
  }, [list.error]);

  const runCheck = async () => {
    setChecking(true);
    try {
      setCheck(await checkStockHistory(withBranch(viewBranch)));
    } catch (error) {
      toast.error(error.message || 'Could not check the stock history');
    } finally {
      setChecking(false);
    }
  };

  const columns = [
    { header: 'Date', render: (row) => <span className="whitespace-nowrap">{formatDateTime(row.created_at)}</span> },
    ...(forBatch ? [] : [{ header: 'Product', render: (row) => <span className="font-medium">{row.product_name}</span> }]),
    { header: 'Batch', render: (row) => <span className="font-mono text-xs">{row.batch_number}</span> },
    {
      header: 'What Happened',
      render: (row) => (
        <div>
          <p>{row.kind_label}</p>
          {row.reference_number && <p className="text-xs text-slate-500 font-mono">{row.reference_number}</p>}
        </div>
      ),
    },
    {
      header: 'Change',
      render: (row) => (
        <span className={`font-semibold ${row.change > 0 ? 'text-green-600' : row.change < 0 ? 'text-red-600' : ''}`} data-testid="movement-change">
          {formatChange(row.change)}
        </span>
      ),
    },
    { header: 'Stock After', render: (row) => (row.new_quantity === null ? '-' : row.new_quantity) },
    { header: 'By', render: (row) => row.user_name || '-' },
    {
      header: 'Reason',
      render: (row) => (
        <p className="text-sm text-slate-600 dark:text-slate-300 max-w-xs truncate" title={row.reason || ''}>
          {row.reason || '-'}
        </p>
      ),
    },
  ];

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Stock History</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">
            Every sale, refund, delivery, adjustment, disposal, return and stock take that changed your stock
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <ListBranchPicker
            {...listBranch}
            setBranch={(value) => {
              listBranch.setBranch(value);
              setCheck(null);
            }}
          />
          {canCheck && (
            <Button variant="outline" icon={ShieldCheck} onClick={runCheck} disabled={checking}>
              {checking ? 'Checking...' : 'Check History'}
            </Button>
          )}
        </div>
      </div>
      {listBranch.otherBranch && (
        <div className="mb-4">
          <OtherBranchNotice branch={listBranch.otherBranch} what="stock history" />
        </div>
      )}

      {forBatch && (
        <div className="mb-4 flex items-center gap-3 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900 dark:border-blue-800 dark:bg-blue-900/20 dark:text-blue-100">
          <History className="w-4 h-4" />
          <span>
            Showing {productName || 'one product'}
            {batchNumber ? `, batch ${batchNumber}` : ''}
          </span>
          <Button size="sm" variant="ghost" icon={X} onClick={() => navigate('/stock-history')}>
            Show all
          </Button>
        </div>
      )}

      <Card className="mb-6">
        <div className="flex flex-wrap gap-4 items-end">
          <div className="flex-1 min-w-[200px]">
            <Input
              placeholder="Search product, batch or document number..."
              icon={Search}
              value={list.searchTerm}
              onChange={(e) => list.setSearchTerm(e.target.value)}
            />
          </div>
          <div className="w-56">
            <Select value={kind} onChange={(e) => setKind(e.target.value)} options={KIND_OPTIONS} />
          </div>
          <div className="flex gap-2">
            {PERIODS.map((option) => (
              <Button
                key={option.value}
                size="sm"
                variant={period === option.value ? 'primary' : 'outline'}
                onClick={() => setPeriod(option.value)}
              >
                {option.label}
              </Button>
            ))}
          </div>
        </div>
      </Card>

      <Card>
        {list.loading ? (
          <div className="text-center py-12">
            <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mx-auto"></div>
            <p className="mt-4 text-slate-600 dark:text-slate-300">Loading the stock history...</p>
          </div>
        ) : list.rows.length === 0 ? (
          <div className="text-center py-12">
            <History className="w-12 h-12 text-slate-400 mx-auto mb-4" />
            <p className="text-slate-600 dark:text-slate-300 font-medium">No stock changes found</p>
            <p className="text-sm text-slate-500 mt-1">Try another period or filter</p>
          </div>
        ) : (
          <>
            <Table columns={columns} data={list.rows} />
            <Pager {...list.pagerProps} />
          </>
        )}
      </Card>

      <Modal isOpen={Boolean(check)} onClose={() => setCheck(null)} title="Stock History Check" size="lg">
        {check && <HistoryCheck check={check} onOpenBatch={(row) => {
          setCheck(null);
          navigate(`/stock-history?product_id=${encodeURIComponent(row.product_id)}&batch_number=${encodeURIComponent(row.batch_number)}&product=${encodeURIComponent(row.product_name)}`);
        }} />}
      </Modal>
    </div>
  );
};

/** The answer of GET /inventory/reconciliation */
function HistoryCheck({ check, onOpenBatch }) {
  const allGood = check.differences_count === 0 && check.without_history_count === 0;
  return (
    <div className="space-y-4" data-testid="history-check">
      <div className={`flex items-start gap-3 rounded-lg p-4 ${allGood ? 'bg-green-50 dark:bg-green-900/20' : 'bg-orange-50 dark:bg-orange-900/20'}`}>
        {allGood ? <CheckCircle className="w-6 h-6 text-green-600" /> : <AlertTriangle className="w-6 h-6 text-orange-600" />}
        <div>
          <p className="font-medium text-slate-900 dark:text-white">
            {allGood
              ? `All ${check.batches_checked} batches match their history.`
              : `${check.matching} of ${check.batches_checked} batches match their history.`}
          </p>
          {!allGood && (
            <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
              A batch that doesn't match was changed without a record (for example, the database was edited). A stock take
              puts the quantity right and records it.
            </p>
          )}
        </div>
      </div>

      {check.differences_count > 0 && (
        <div>
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
            Quantity differs from its history ({check.differences_count})
          </p>
          <div className="max-h-64 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-700">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 dark:bg-slate-800 text-left">
                <tr>
                  <th className="px-3 py-2">Product</th>
                  <th className="px-3 py-2">Batch</th>
                  <th className="px-3 py-2 text-right">In Stock</th>
                  <th className="px-3 py-2 text-right">History Says</th>
                  <th className="px-3 py-2 text-right">Difference</th>
                </tr>
              </thead>
              <tbody>
                {check.differences.map((row) => (
                  <tr key={row.inventory_id} className="border-t border-slate-100 dark:border-slate-700 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700" onClick={() => onOpenBatch(row)}>
                    <td className="px-3 py-2">{row.product_name}</td>
                    <td className="px-3 py-2 font-mono text-xs">{row.batch_number}</td>
                    <td className="px-3 py-2 text-right">{row.quantity_in_stock}</td>
                    <td className="px-3 py-2 text-right">{row.history_quantity}</td>
                    <td className="px-3 py-2 text-right font-semibold">{formatChange(row.difference)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {check.without_history_count > 0 && (
        <div>
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
            Stock with no history ({check.without_history_count})
          </p>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {check.without_history.slice(0, 10).map((row) => `${row.product_name} ${row.batch_number} (${row.quantity_in_stock})`).join(', ')}
            {check.without_history_count > 10 ? ', ...' : ''}
          </p>
        </div>
      )}
    </div>
  );
}

export default StockHistory;
