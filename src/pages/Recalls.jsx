import React, { useState, useEffect, useCallback } from 'react';
import { Card, Button, Input, Modal, Table, Badge, Select, ExportButton } from '@/components/common';
import { Pager } from '@/components/common/Pager';
import { SearchSelect } from '@/components/common/SearchSelect';
import { ACTIVE_BY_NAME, productLabel } from '@/components/common/pickers';
import { ShieldAlert, Plus, Search, Eye } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useServerList } from '@/hooks/useServerList';
import { useCloudLock } from '@/hooks/useCloudLock';
import { CloudLockNotice } from '@/components/cloud/CloudLockNotice';
import api from '@/api/client';
import { RECALL_SOURCES } from '../../backend/src/constants/recalls.js';
import toast from 'react-hot-toast';

const SOURCE_OPTIONS = Object.entries(RECALL_SOURCES).map(([value, label]) => ({ value, label }));
const formatDateTime = (value) =>
  value ? new Date(value).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-';

/**
 * Recalls (1.5.0, backend routes/recalls.js): a batch number recalled is put
 * on hold in every branch (the till can't sell it), with the list of who
 * bought it so they can be contacted (owner's decision).
 */
export const Recalls = () => {
  const { hasPermission } = useAuth();
  const canManage = hasPermission('inventory.manage_batches');
  // On a PC that joined the cloud, recalls are recorded there first: locked
  // while it can't be reached
  const cloudLock = useCloudLock();
  const [status, setStatus] = useState('open');
  const list = useServerList('/recalls', { params: { status } });
  const [showNew, setShowNew] = useState(false);
  const [openId, setOpenId] = useState(null);

  useEffect(() => {
    if (list.error) toast.error(list.error.message || 'Could not load the recalls');
  }, [list.error]);

  const columns = [
    { header: 'Recall', render: (row) => <span className="font-mono font-medium">{row.recall_number}</span> },
    { header: 'Recorded', render: (row) => formatDateTime(row.created_at) },
    { header: 'Product', render: (row) => row.product_name },
    { header: 'Batch', render: (row) => <span className="font-mono text-xs">{row.batch_number}</span> },
    { header: 'From', render: (row) => RECALL_SOURCES[row.source] || row.source },
    { header: 'On Hold', render: (row) => (row.batches_held ? <Badge variant="danger">{row.batches_held} {row.batches_held === 1 ? 'batch' : 'batches'}</Badge> : '-') },
    { header: 'Status', render: (row) => <Badge variant={row.status === 'open' ? 'warning' : 'success'}>{row.status === 'open' ? 'Open' : 'Closed'}</Badge> },
    { header: '', render: (row) => <Button size="sm" variant="ghost" icon={Eye} onClick={() => setOpenId(row.id)}>Open</Button> },
  ];

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Recalls</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">A recalled batch is put on hold in every branch, with the list of who bought it</p>
        </div>
        {canManage && (
          <Button variant="primary" icon={Plus} onClick={() => setShowNew(true)} disabled={cloudLock.locked}>
            Record a Recall
          </Button>
        )}
      </div>
      {cloudLock.locked && (
        <div className="mb-6">
          <CloudLockNotice lock={cloudLock} />
        </div>
      )}
      <Card className="mb-6">
        <div className="flex flex-wrap gap-4 items-end">
          <div className="flex-1 min-w-[200px]">
            <Input placeholder="Search recall, batch, product or notice number..." icon={Search} value={list.searchTerm} onChange={(e) => list.setSearchTerm(e.target.value)} />
          </div>
          <div className="flex gap-2">
            {[['open', 'Open'], ['closed', 'Closed'], ['', 'All']].map(([value, label]) => (
              <Button key={label} size="sm" variant={status === value ? 'primary' : 'outline'} onClick={() => setStatus(value)}>
                {label}
              </Button>
            ))}
          </div>
        </div>
      </Card>
      <Card>
        {list.loading && list.rows.length === 0 ? (
          <div className="text-center py-12">
            <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mx-auto"></div>
          </div>
        ) : list.rows.length === 0 ? (
          <div className="text-center py-12">
            <ShieldAlert className="w-12 h-12 text-slate-400 mx-auto mb-4" />
            <p className="text-slate-600 dark:text-slate-300 font-medium">No recalls here</p>
          </div>
        ) : (
          <>
            <Table columns={columns} data={list.rows} />
            <Pager {...list.pagerProps} />
          </>
        )}
      </Card>
      <NewRecallModal
        isOpen={showNew}
        onClose={() => setShowNew(false)}
        onCreated={(recall) => {
          setShowNew(false);
          list.reload();
          setOpenId(recall.id);
        }}
      />
      <RecallDetail id={openId} canManage={canManage} locked={cloudLock.locked} onClose={() => setOpenId(null)} onChanged={list.reload} />
    </div>
  );
};

function NewRecallModal({ isOpen, onClose, onCreated }) {
  const [productId, setProductId] = useState('');
  const [batchNumber, setBatchNumber] = useState('');
  const [reason, setReason] = useState('');
  const [source, setSource] = useState('fda');
  const [reference, setReference] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setProductId('');
    setBatchNumber('');
    setReason('');
    setSource('fda');
    setReference('');
  }, [isOpen]);

  const save = async () => {
    if (!productId || !batchNumber.trim() || !reason.trim()) {
      toast.error('Choose the product, and enter the batch number and the reason');
      return;
    }
    setSaving(true);
    try {
      const response = await api.post('/recalls', { product_id: productId, batch_number: batchNumber.trim(), reason, source, reference: reference || undefined });
      toast.success(`Recall ${response.data.recall_number} recorded: the batch is on hold in every branch`);
      onCreated(response.data);
    } catch (error) {
      toast.error(error.message || 'Could not record the recall');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Record a Recall"
      footer={
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="danger" icon={ShieldAlert} onClick={save} disabled={saving}>{saving ? 'Saving...' : 'Record Recall'}</Button>
        </div>
      }
    >
      <div className="space-y-4" data-testid="new-recall">
        <SearchSelect label="Product" path="/products" params={ACTIVE_BY_NAME} placeholder="Search products..." getOptionLabel={productLabel} value={productId} onChange={(e) => setProductId(e.target.value)} />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Input label="Batch number" name="recall-batch" value={batchNumber} onChange={(e) => setBatchNumber(e.target.value)} />
          <Select label="Recalled by" value={source} onChange={(e) => setSource(e.target.value)} options={SOURCE_OPTIONS} />
        </div>
        <Input label="Reason" name="recall-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Contamination found" />
        <Input label="Notice number (optional)" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. the FDA alert's number" />
        <p className="text-sm text-slate-500">
          Every batch with this number, in every branch, goes on hold at once: the till can&apos;t sell it. The recall then lists the sales of it so customers can be contacted.
        </p>
      </div>
    </Modal>
  );
}

function RecallDetail({ id, canManage, locked = false, onClose, onChanged }) {
  const [recall, setRecall] = useState(null);
  const [notes, setNotes] = useState('');
  const [release, setRelease] = useState(false);
  const [busy, setBusy] = useState(false);
  const buyers = useServerList(`/recalls/${id}/buyers`, { enabled: Boolean(id) });

  const load = useCallback(async () => {
    if (!id) return;
    try {
      setRecall((await api.get(`/recalls/${id}`)).data);
    } catch (error) {
      toast.error(error.message || 'Could not load the recall');
    }
  }, [id]);

  useEffect(() => {
    setRecall(null);
    setNotes('');
    setRelease(false);
    load();
  }, [load]);

  const close = async () => {
    if (!notes.trim()) {
      toast.error('Write what was done');
      return;
    }
    setBusy(true);
    try {
      await api.post(`/recalls/${id}/close`, { notes, release });
      toast.success('Recall closed');
      await load();
      onChanged?.();
    } catch (error) {
      toast.error(error.message || 'Could not close the recall');
    } finally {
      setBusy(false);
    }
  };

  const buyerColumns = [
    { header: 'Sold', render: (row) => formatDateTime(row.sale_date) },
    { header: 'Receipt', render: (row) => <span className="font-mono text-xs">{row.sale_number}</span> },
    { header: 'Branch', render: (row) => row.branch_name },
    { header: 'Quantity', render: (row) => row.quantity },
    { header: 'Customer', render: (row) => row.customer_name || <span className="text-slate-400">No customer on the sale</span> },
    { header: 'Phone', render: (row) => row.customer_phone || '-' },
  ];

  return (
    <Modal isOpen={Boolean(id)} onClose={onClose} title={recall ? `Recall ${recall.recall_number}` : 'Recall'} size="xl">
      {!recall ? (
        <div className="text-center py-8">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto"></div>
        </div>
      ) : (
        <div className="space-y-5" data-testid="recall-detail">
          <div className="grid grid-cols-2 gap-3 text-sm">
            <p><span className="text-slate-500">Product:</span> {recall.product_name}</p>
            <p><span className="text-slate-500">Batch:</span> <span className="font-mono">{recall.batch_number}</span></p>
            <p><span className="text-slate-500">Recalled by:</span> {recall.source_label}{recall.reference ? ` (${recall.reference})` : ''}</p>
            <p><span className="text-slate-500">Recorded:</span> {formatDateTime(recall.created_at)} by {recall.created_by_name || '-'}</p>
            <p className="col-span-2"><span className="text-slate-500">Reason:</span> {recall.reason}</p>
            {recall.status === 'closed' && <p className="col-span-2"><span className="text-slate-500">Closed:</span> {formatDateTime(recall.closed_at)}: {recall.closing_notes}</p>}
          </div>

          <div>
            <p className="font-medium mb-2">Stock of this batch</p>
            {recall.batches.length === 0 ? (
              <p className="text-sm text-slate-500">No branch has this batch.</p>
            ) : (
              <table className="w-full text-sm">
                <thead className="text-left text-slate-500"><tr><th className="py-1">Branch</th><th>In stock</th><th>Expiry</th><th>Status</th></tr></thead>
                <tbody>
                  {recall.batches.map((batch) => (
                    <tr key={batch.inventory_id} className="border-t border-slate-100 dark:border-slate-700">
                      <td className="py-1">{batch.branch_name}</td>
                      <td>{batch.quantity_in_stock}</td>
                      <td>{batch.expiry_date ? String(batch.expiry_date).slice(0, 10) : '-'}</td>
                      <td>{batch.on_hold ? <Badge variant="danger">On hold</Badge> : <Badge variant="success">Sellable</Badge>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="text-xs text-slate-500 mt-1">Held stock can be disposed of or returned to the supplier from Inventory and Accounts Payable.</p>
          </div>

          <div>
            <div className="flex items-center justify-between mb-2">
              <p className="font-medium">
                Sold: {recall.sold.units} {recall.sold.units === 1 ? 'unit' : 'units'} in {recall.sold.sales} {recall.sold.sales === 1 ? 'sale' : 'sales'}, {recall.sold.customers} known {recall.sold.customers === 1 ? 'customer' : 'customers'}
              </p>
              {buyers.rows.length > 0 && (
                <ExportButton
                  fetchRows={buyers.fetchAll}
                  columns={[
                    { key: 'sale_date', header: 'Sold' },
                    { key: 'sale_number', header: 'Receipt' },
                    { key: 'branch_name', header: 'Branch' },
                    { key: 'quantity', header: 'Quantity' },
                    { key: 'customer_name', header: 'Customer' },
                    { key: 'customer_phone', header: 'Phone' },
                  ]}
                  filename={`recall-${recall.recall_number}-buyers`}
                  sheetName="Buyers"
                />
              )}
            </div>
            {buyers.rows.length === 0 ? (
              <p className="text-sm text-slate-500">No sales of this batch.</p>
            ) : (
              <>
                <Table columns={buyerColumns} data={buyers.rows} />
                <Pager {...buyers.pagerProps} />
              </>
            )}
          </div>

          {canManage && recall.status === 'open' && (
            <div className="border-t border-slate-200 dark:border-slate-700 pt-4 space-y-3">
              <Input label="What was done (to close the recall)" name="recall-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Stock returned to the supplier, customers called" />
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={release} onChange={(e) => setRelease(e.target.checked)} />
                <span>Release the stock still on hold (for a recall withdrawn or found not to affect this stock)</span>
              </label>
              <div className="flex justify-end">
                <Button variant="primary" onClick={close} disabled={busy || locked}>{busy ? 'Closing...' : 'Close Recall'}</Button>
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

export default Recalls;
