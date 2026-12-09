import React, { useState, useEffect, useCallback } from 'react';
import { Card, Button, Input, Modal, Table, Badge, Select, ExportButton, FeatureUpgradePage } from '@/components/common';
import { Pager } from '@/components/common/Pager';
import { SearchSelect } from '@/components/common/SearchSelect';
import { ACTIVE_BY_NAME } from '@/components/common/pickers';
import { Landmark, Undo2, Plus, Search, Trash2, Eye, CircleDollarSign } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useFeatures } from '@/hooks/useFeatures';
import { useServerList } from '@/hooks/useServerList';
import { useListBranch, withBranch } from '@/hooks/useListBranch';
import { ListBranchPicker, OtherBranchNotice } from '@/components/reports/ReportBranchPicker';
import { formatCurrency, toPesewas, fromPesewas, multiply, sum } from '@/utils/money';
import { PackUnitPicker } from '@/components/features/PackUnitPicker';
import { packFieldsOf, stockInPacks } from '@/utils/packSizes';
import api from '@/api/client';
import {
  AGING_COLUMNS,
  getPayablesAging,
  getSupplierReturn,
  createSupplierReturn,
  applySupplierCredit,
  getOpenInvoices,
} from '@/services/accountsPayable';
import toast from 'react-hot-toast';

const formatDate = (value) => (value ? new Date(`${String(value).slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '-');

/**
 * Accounts Payable (1.5.0): what the pharmacy owes each supplier by age, and
 * returns to suppliers with the credit they give (backend services/payables.js,
 * routes/supplierReturns.js). Plan feature Supplier Invoicing.
 */
export const AccountsPayable = () => {
  const { hasPermission } = useAuth();
  const { isFeatureEnabled } = useFeatures();
  const hasFeature = isFeatureEnabled('supplierInvoicing');
  const canSeeAging = hasPermission('supplier_invoices.view');
  const [tab, setTab] = useState(canSeeAging ? 'aging' : 'returns');
  // The branch shown: the user's own, or on the cloud another to look at (only)
  const listBranch = useListBranch();
  const viewBranch = listBranch.branch;
  const otherBranch = listBranch.otherBranch;

  if (!hasFeature) {
    return <FeatureUpgradePage feature="supplierInvoicing" featureName="Supplier Invoicing" icon={Landmark} />;
  }
  return (
    <div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Accounts Payable</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">What you owe suppliers, and stock returned to them for credit</p>
        </div>
        <ListBranchPicker {...listBranch} />
      </div>
      {otherBranch && (
        <div className="mb-6">
          <OtherBranchNotice branch={otherBranch} what="payables and returns to suppliers" />
        </div>
      )}
      <div className="flex gap-2 mb-6">
        {canSeeAging && (
          <Button variant={tab === 'aging' ? 'primary' : 'outline'} icon={CircleDollarSign} onClick={() => setTab('aging')}>
            Payables Aging
          </Button>
        )}
        <Button variant={tab === 'returns' ? 'primary' : 'outline'} icon={Undo2} onClick={() => setTab('returns')}>
          Returns to Suppliers
        </Button>
      </div>
      {!listBranch.ready ? null : tab === 'aging' && canSeeAging ? (
        <AgingTab branch={viewBranch} />
      ) : (
        <ReturnsTab branch={viewBranch} otherBranch={otherBranch} />
      )}
    </div>
  );
};

function AgingTab({ branch }) {
  const [asOf, setAsOf] = useState('');
  const [aging, setAging] = useState(null);
  const [failed, setFailed] = useState(false);

  // Another day keeps the last answer on screen until the new one arrives
  useEffect(() => {
    let active = true;
    getPayablesAging(asOf, branch)
      .then((data) => {
        if (!active) return;
        setAging(data);
        setFailed(false);
      })
      .catch((error) => {
        if (!active) return;
        setFailed(true);
        toast.error(error.message || 'Could not work out the aging');
      });
    return () => {
      active = false;
    };
  }, [asOf, branch]);
  const loading = !aging && !failed;

  const money = (value) => (Number(value) ? formatCurrency(value) : '-');
  const columns = [
    { header: 'Supplier', render: (row) => <span className="font-medium">{row.supplier_name}</span> },
    ...AGING_COLUMNS.map((column) => ({
      header: column.label,
      render: (row) => <span className={column.key === 'over_90' && Number(row[column.key]) ? 'text-red-600 font-semibold' : ''}>{money(row[column.key])}</span>,
    })),
    { header: 'Total Owed', render: (row) => <span className="font-semibold">{formatCurrency(row.total)}</span> },
    { header: 'Credit Available', render: (row) => (Number(row.credit_available) ? <Badge variant="success">{formatCurrency(row.credit_available)}</Badge> : '-') },
  ];

  return (
    <Card>
      <div className="flex flex-wrap items-end gap-4 mb-4">
        <div className="w-48">
          <Input label="As of" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} helperText="Empty: today" />
        </div>
        {aging && (
          <div className="flex-1 grid grid-cols-2 md:grid-cols-3 gap-3" data-testid="aging-totals">
            <div>
              <p className="text-sm text-slate-500">Total owed</p>
              <p className="text-xl font-bold">{formatCurrency(aging.totals.total)}</p>
            </div>
            <div>
              <p className="text-sm text-slate-500">Past due</p>
              <p className="text-xl font-bold text-orange-600">{formatCurrency(Number(aging.totals.total) - Number(aging.totals.current))}</p>
            </div>
            <div>
              <p className="text-sm text-slate-500">Over 90 days</p>
              <p className="text-xl font-bold text-red-600">{formatCurrency(aging.totals.over_90)}</p>
            </div>
          </div>
        )}
        {aging && aging.suppliers.length > 0 && (
          <ExportButton
            fetchRows={async () => aging.suppliers}
            columns={[
              { key: 'supplier_name', header: 'Supplier' },
              ...AGING_COLUMNS.map((column) => ({ key: column.key, header: column.label, money: true })),
              { key: 'total', header: 'Total Owed', money: true },
              { key: 'credit_available', header: 'Credit Available', money: true },
            ]}
            filename={`payables-aging-${aging.as_of}`}
            sheetName="Payables Aging"
          />
        )}
      </div>
      {loading && !aging ? (
        <div className="text-center py-12">
          <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mx-auto"></div>
        </div>
      ) : !aging || aging.suppliers.length === 0 ? (
        <p className="text-center py-12 text-slate-500">Nothing is owed to suppliers.</p>
      ) : (
        <>
          <Table columns={columns} data={aging.suppliers} />
          <p className="text-xs text-slate-500 mt-3">
            Posted and part-paid supplier invoices, by days past their due date on {formatDate(aging.as_of)} (an invoice without a due date is due on its invoice date).
          </p>
        </>
      )}
    </Card>
  );
}

function ReturnsTab({ branch, otherBranch }) {
  const { hasPermission } = useAuth();
  // Another branch's returns are only looked at
  const canManage = hasPermission('supplier_returns.manage') && !otherBranch;
  const canApply = (canManage || hasPermission('supplier_payments.create')) && !otherBranch;
  const list = useServerList('/supplier-returns', { params: withBranch(branch) });
  const [showNew, setShowNew] = useState(false);
  const [openId, setOpenId] = useState(null);

  useEffect(() => {
    if (list.error) toast.error(list.error.message || 'Could not load the returns');
  }, [list.error]);

  const columns = [
    { header: 'Return', render: (row) => <span className="font-mono font-medium">{row.return_number}</span> },
    { header: 'Date', render: (row) => formatDate(row.return_date) },
    { header: 'Supplier', render: (row) => row.supplier_name },
    { header: 'Reason', render: (row) => <span className="text-sm text-slate-600 dark:text-slate-300">{row.reason}</span> },
    { header: 'Credit', render: (row) => formatCurrency(row.total_credit) },
    {
      header: 'Credit Left',
      render: (row) => (Number(row.credit_remaining) > 0 ? <Badge variant="warning">{formatCurrency(row.credit_remaining)}</Badge> : <Badge variant="success">Used</Badge>),
    },
    { header: '', render: (row) => <Button size="sm" variant="ghost" icon={Eye} onClick={() => setOpenId(row.id)}>Open</Button> },
  ];

  return (
    <>
      <Card>
        <div className="flex flex-wrap gap-4 items-end mb-4">
          <div className="flex-1 min-w-[200px]">
            <Input placeholder="Search return number, credit note or supplier..." icon={Search} value={list.searchTerm} onChange={(e) => list.setSearchTerm(e.target.value)} />
          </div>
          {canManage && (
            <Button variant="primary" icon={Plus} onClick={() => setShowNew(true)}>
              Return Stock to a Supplier
            </Button>
          )}
        </div>
        {list.loading && list.rows.length === 0 ? (
          <div className="text-center py-12">
            <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mx-auto"></div>
          </div>
        ) : list.rows.length === 0 ? (
          <p className="text-center py-12 text-slate-500">No returns to suppliers yet.</p>
        ) : (
          <>
            <Table columns={columns} data={list.rows} />
            <Pager {...list.pagerProps} />
          </>
        )}
      </Card>
      <NewReturnModal
        isOpen={showNew}
        onClose={() => setShowNew(false)}
        onCreated={(created) => {
          setShowNew(false);
          list.reload();
          setOpenId(created.id);
        }}
      />
      <ReturnDetailModal id={openId} canApply={canApply} onClose={() => setOpenId(null)} onChanged={list.reload} />
    </>
  );
}

function NewReturnModal({ isOpen, onClose, onCreated }) {
  const [supplier, setSupplier] = useState(null);
  const [reason, setReason] = useState('');
  const [creditNote, setCreditNote] = useState('');
  const [lines, setLines] = useState([]);
  const [batchSearch, setBatchSearch] = useState('');
  const [batches, setBatches] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [applyTo, setApplyTo] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setSupplier(null);
    setReason('');
    setCreditNote('');
    setLines([]);
    setBatchSearch('');
    setBatches([]);
    setInvoices([]);
    setApplyTo('');
  }, [isOpen]);

  // The supplier's batches with stock (or with no supplier recorded) matching the search
  useEffect(() => {
    if (!isOpen || !supplier) return undefined;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const response = await api.get('/inventory', { search: batchSearch || undefined, limit: 50 });
        const rows = (response?.data || []).filter((row) => Number(row.quantity_in_stock) > 0 && (!row.supplier_id || row.supplier_id === supplier.id));
        if (active) setBatches(rows);
      } catch {
        if (active) setBatches([]);
      }
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [isOpen, supplier, batchSearch]);

  useEffect(() => {
    if (!supplier) return;
    getOpenInvoices(supplier.id).then(setInvoices).catch(() => setInvoices([]));
  }, [supplier]);

  // A line counts the product's smallest unit or one of its packs (packId):
  // the quantity and the credit are per that unit; the batch's cost is per
  // smallest unit (hidden from users who may not see costs: the server uses it)
  const addBatch = (batch) => {
    if (lines.some((line) => line.inventoryId === batch.id)) return;
    setLines([
      ...lines,
      {
        inventoryId: batch.id,
        label: `${batch.product_name} - ${batch.batch_number}`,
        stock: Number(batch.quantity_in_stock),
        product: packFieldsOf(batch),
        packId: '',
        batchCost: batch.cost_price ?? null,
        quantity: '1',
        unitCost: batch.cost_price ?? '',
      },
    ]);
  };
  const setLine = (index, field, value) => setLines(lines.map((line, i) => (i === index ? { ...line, [field]: value } : line)));
  // Another unit: the credit per unit becomes the batch's cost for it
  const setLinePack = (index, packId) =>
    setLines(
      lines.map((line, i) => {
        if (i !== index) return line;
        const pack = line.product.packs.find((row) => row.id === packId) || null;
        const unitCost = line.batchCost === null ? '' : String(fromPesewas(multiply(toPesewas(line.batchCost), pack ? pack.size : 1)));
        return { ...line, packId, unitCost };
      })
    );
  const credit = fromPesewas(sum(lines.map((line) => multiply(toPesewas(Number(line.unitCost) || 0), Number(line.quantity) || 0))));

  const save = async () => {
    if (!supplier || !reason.trim() || lines.length === 0) {
      toast.error('Choose the supplier, say why, and add at least one batch');
      return;
    }
    setSaving(true);
    try {
      const created = await createSupplierReturn({ supplierId: supplier.id, reason, creditNoteNumber: creditNote, lines, applyToInvoiceId: applyTo });
      toast.success(`Return ${created.return_number} recorded: ${formatCurrency(created.total_credit)} credit`);
      onCreated(created);
    } catch (error) {
      toast.error(error.message || 'Could not record the return');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Return Stock to a Supplier"
      size="lg"
      footer={
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon={Undo2} onClick={save} disabled={saving}>{saving ? 'Saving...' : 'Record Return'}</Button>
        </div>
      }
    >
      <div className="space-y-4" data-testid="new-supplier-return">
        <SearchSelect
          label="Supplier"
          path="/suppliers"
          params={ACTIVE_BY_NAME}
          placeholder="Search suppliers..."
          value={supplier?.id || ''}
          onChange={(e) => {
            setSupplier(e.target.item || null);
            setLines([]);
            setApplyTo('');
          }}
        />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Input label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Short expiry, damaged in delivery" />
          <Input label="Supplier's credit note number (optional)" value={creditNote} onChange={(e) => setCreditNote(e.target.value)} />
        </div>
        {supplier && (
          <>
            <div>
              <Input label="Add a batch" placeholder="Search product or batch..." icon={Search} value={batchSearch} onChange={(e) => setBatchSearch(e.target.value)} />
              <div className="mt-2 max-h-40 overflow-y-auto rounded border border-slate-200 dark:border-slate-700">
                {batches.length === 0 ? (
                  <p className="p-3 text-sm text-slate-500">No batches of this supplier with stock match.</p>
                ) : (
                  batches.map((batch) => (
                    <button
                      key={batch.id}
                      type="button"
                      onClick={() => addBatch(batch)}
                      className="w-full text-left px-3 py-2 text-sm hover:bg-slate-50 dark:hover:bg-slate-700 border-b border-slate-100 dark:border-slate-700 last:border-0"
                    >
                      {batch.product_name} - <span className="font-mono">{batch.batch_number}</span>
                      <span className="text-slate-500"> ({Number(batch.quantity_in_stock)} in stock)</span>
                    </button>
                  ))
                )}
              </div>
            </div>
            {lines.length > 0 && (
              <div className="space-y-2" data-testid="return-lines">
                {lines.map((line, index) => (
                  <div key={line.inventoryId} className="grid grid-cols-12 gap-2 items-end">
                    <p className="col-span-5 text-sm pb-2">
                      {line.label}{' '}
                      <span className="text-slate-500">
                        ({line.stock} in stock{stockInPacks(line.stock, line.product) ? `: ${stockInPacks(line.stock, line.product)}` : ''})
                      </span>
                    </p>
                    <div className="col-span-3">
                      <Input label="Quantity" type="number" min="0" value={line.quantity} onChange={(e) => setLine(index, 'quantity', e.target.value)} />
                    </div>
                    <div className="col-span-3">
                      <Input
                        label={`Credit per ${line.packId ? line.product.packs.find((row) => row.id === line.packId)?.name || 'pack' : 'unit'} (GHS)`}
                        type="number"
                        min="0"
                        step="0.01"
                        value={line.unitCost}
                        onChange={(e) => setLine(index, 'unitCost', e.target.value)}
                      />
                    </div>
                    <Button className="col-span-1 mb-1" variant="ghost" size="sm" icon={Trash2} title="Remove" onClick={() => setLines(lines.filter((_, i) => i !== index))} />
                    {line.product.packs.length > 0 && (
                      <PackUnitPicker
                        label="Returned in"
                        product={line.product}
                        packId={line.packId}
                        quantity={line.quantity}
                        onChange={(packId) => setLinePack(index, packId)}
                        withSellingPrice={false}
                      />
                    )}
                  </div>
                ))}
                <p className="text-right font-semibold">Credit: {formatCurrency(credit)}</p>
              </div>
            )}
            <Select
              label="Use the credit to pay (optional)"
              value={applyTo}
              onChange={(e) => setApplyTo(e.target.value)}
              options={[
                { value: '', label: 'Keep the credit for later' },
                ...invoices.map((invoice) => ({ value: invoice.id, label: `${invoice.invoice_number} - ${formatCurrency(invoice.balance_due)} left${invoice.due_date ? `, due ${formatDate(invoice.due_date)}` : ''}` })),
              ]}
            />
          </>
        )}
      </div>
    </Modal>
  );
}

function ReturnDetailModal({ id, canApply, onClose, onChanged }) {
  const [detail, setDetail] = useState(null);
  const [invoices, setInvoices] = useState([]);
  const [applyTo, setApplyTo] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const data = await getSupplierReturn(id);
      setDetail(data);
      if (Number(data.credit_remaining) > 0) setInvoices(await getOpenInvoices(data.supplier_id));
    } catch (error) {
      toast.error(error.message || 'Could not load the return');
    }
  }, [id]);

  useEffect(() => {
    setDetail(null);
    setInvoices([]);
    setApplyTo('');
    load();
  }, [load]);

  const apply = async () => {
    setBusy(true);
    try {
      const payment = await applySupplierCredit(id, applyTo);
      toast.success(`${formatCurrency(payment.amount)} of credit paid ${payment.payment_reference}`);
      setApplyTo('');
      await load();
      onChanged?.();
    } catch (error) {
      toast.error(error.message || 'Could not apply the credit');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen={Boolean(id)} onClose={onClose} title={detail ? `Return ${detail.return_number}` : 'Return'} size="lg">
      {!detail ? (
        <div className="text-center py-8">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto"></div>
        </div>
      ) : (
        <div className="space-y-4" data-testid="supplier-return-detail">
          <div className="grid grid-cols-2 gap-3 text-sm">
            <p><span className="text-slate-500">Supplier:</span> {detail.supplier_name}</p>
            <p><span className="text-slate-500">Date:</span> {formatDate(detail.return_date)}</p>
            <p><span className="text-slate-500">Reason:</span> {detail.reason}</p>
            <p><span className="text-slate-500">Supplier&apos;s credit note:</span> {detail.supplier_credit_note_number || '-'}</p>
          </div>
          <table className="w-full text-sm">
            <thead className="text-left text-slate-500">
              <tr><th className="py-1">Product</th><th>Batch</th><th className="text-right">Quantity</th><th className="text-right">Credit per unit or pack</th><th className="text-right">Credit</th></tr>
            </thead>
            <tbody>
              {detail.items.map((item) => (
                <tr key={item.id} className="border-t border-slate-100 dark:border-slate-700">
                  <td className="py-1">{item.product_name}</td>
                  <td className="font-mono text-xs">{item.batch_number}</td>
                  <td className="text-right">{Number(item.quantity)}{Number(item.pack_size) > 1 ? ` x ${item.pack_name} (${Number(item.pack_size)})` : ''}</td>
                  <td className="text-right">{formatCurrency(item.unit_cost)}</td>
                  <td className="text-right">{formatCurrency(item.line_total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex justify-between font-semibold">
            <span>Credit {formatCurrency(detail.total_credit)} · used {formatCurrency(detail.credit_applied)}</span>
            <span>Left: {formatCurrency(detail.credit_remaining)}</span>
          </div>
          {detail.applications.length > 0 && (
            <div className="text-sm">
              <p className="font-medium mb-1">Paid with this credit</p>
              {detail.applications.map((payment) => (
                <p key={payment.id}>{payment.payment_reference}: {formatCurrency(payment.amount)} on invoice {payment.invoice_number}</p>
              ))}
            </div>
          )}
          {canApply && Number(detail.credit_remaining) > 0 && (
            <div className="flex gap-2 items-end border-t border-slate-200 dark:border-slate-700 pt-4">
              <div className="flex-1">
                <Select
                  label="Use the credit left to pay"
                  value={applyTo}
                  onChange={(e) => setApplyTo(e.target.value)}
                  options={[
                    { value: '', label: invoices.length ? 'Choose an open invoice' : 'No open invoices of this supplier' },
                    ...invoices.map((invoice) => ({ value: invoice.id, label: `${invoice.invoice_number} - ${formatCurrency(invoice.balance_due)} left` })),
                  ]}
                />
              </div>
              <Button variant="primary" onClick={apply} disabled={!applyTo || busy}>{busy ? 'Applying...' : 'Apply Credit'}</Button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

export default AccountsPayable;
