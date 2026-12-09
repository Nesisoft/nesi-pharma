import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Pencil, Monitor, KeyRound } from 'lucide-react';
import toast from 'react-hot-toast';
import { Card, Button, Badge, Alert, Input, Modal } from '@/components/common';
import { getBranch, listAllBranches, listBranchPcs, createBranch, updateBranch, makeBranchPcCode } from '@/services/branches';
import { branchCodeProblem, normalizeBranchCode, suggestBranchCode } from '@/utils/branchCodes';

const formatDate = (value) => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
};

const isActive = (branch) => Number(branch.is_active) !== 0;

// A branch's PC column: who makes its sales, stock and cash
function BranchPcs({ branch, info, onSetUp, busy }) {
  const pcs = info?.pcs || [];
  if (pcs.length) {
    return (
      <div className="space-y-1">
        {pcs.map((pc) => (
          <div key={pc.id} className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
            <Monitor className="h-4 w-4 text-slate-400" />
            <span>{pc.name || 'A PC'}</span>
            {pc.branchCount > 1 && <Badge variant="gray" size="sm">Main PC</Badge>}
            <span className="text-xs text-slate-500">{pc.lastSeenAt ? `last seen ${formatDate(pc.lastSeenAt)}` : 'not seen yet'}</span>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <p className="text-sm text-slate-500 dark:text-slate-400">No PC: works here on the cloud</p>
      {info?.codeExpiresAt && <p className="text-xs text-amber-700 dark:text-amber-400">A code for its PC runs out {formatDate(info.codeExpiresAt)}</p>}
      {isActive(branch) && (
        <Button size="sm" variant="secondary" icon={KeyRound} onClick={() => onSetUp(branch)} disabled={busy || !branch.code}>
          {info?.codeExpiresAt ? 'Make a New Code' : 'Set Up a PC'}
        </Button>
      )}
      {isActive(branch) && !branch.code && <p className="text-xs text-slate-500">Give it a code first (Edit)</p>}
    </div>
  );
}

// Adding or changing a branch
function BranchForm({ branch, takenCodes, onClose, onSaved }) {
  const adding = !branch;
  const [fields, setFields] = useState(() => ({
    name: branch?.name || '',
    code: branch?.code || '',
    address: branch?.address || '',
    phone: branch?.phone || '',
    is_active: branch ? isActive(branch) : true,
  }));
  const [codeTouched, setCodeTouched] = useState(Boolean(branch?.code));
  const [saving, setSaving] = useState(false);
  const codeFixed = Boolean(branch?.code_fixed);
  const code = normalizeBranchCode(fields.code);
  const problem = codeFixed ? null : branchCodeProblem(code);
  const set = (name) => (event) => {
    const value = event.target.type === 'checkbox' ? event.target.checked : event.target.value;
    setFields((current) => {
      const next = { ...current, [name]: value };
      // A code suggested from the name until one is typed
      if (name === 'name' && !codeTouched && !codeFixed) next.code = suggestBranchCode(value, takenCodes) || '';
      return next;
    });
    if (name === 'code') setCodeTouched(true);
  };

  const save = async () => {
    setSaving(true);
    try {
      const body = { name: fields.name.trim(), address: fields.address.trim() || null, phone: fields.phone.trim() || null };
      if (!codeFixed) body.code = code;
      if (!adding) body.is_active = fields.is_active;
      const saved = adding ? await createBranch(body) : await updateBranch(branch.id, body);
      toast.success(adding ? `${saved.name} added` : `${saved.name} saved`);
      onSaved();
    } catch (error) {
      toast.error(error.message || 'Could not save the branch');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={adding ? 'Add a Branch' : `Edit ${branch.name}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={save} disabled={saving || !fields.name.trim() || Boolean(problem)}>
            {saving ? 'Saving...' : adding ? 'Add Branch' : 'Save'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Input label="Name" value={fields.name} onChange={set('name')} placeholder="Accra Central" required />
        <Input
          label="Branch code"
          value={fields.code}
          onChange={set('code')}
          disabled={codeFixed}
          error={problem || undefined}
          placeholder="ACC"
        />
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {codeFixed
            ? "Its document numbers carry this code, so it can't change: printed numbers never change."
            : 'Its document numbers carry it (SL-ACC-2026-0001). A branch needs one before it gets its own PC.'}
        </p>
        <Input label="Address" value={fields.address} onChange={set('address')} />
        <Input label="Phone" value={fields.phone} onChange={set('phone')} />
        {!adding && (
          <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
            <input type="checkbox" checked={fields.is_active} onChange={set('is_active')} />
            Active (switched off, it can't be chosen for users and gets no PC)
          </label>
        )}
      </div>
    </Modal>
  );
}

// The code just made, shown once
function PcCodeShown({ made, onClose }) {
  return (
    <Modal
      isOpen
      onClose={onClose}
      title={`Set up ${made.branch.name}'s PC`}
      footer={<Button onClick={onClose}>Done</Button>}
    >
      <div className="space-y-4 text-sm text-slate-700 dark:text-slate-200">
        <div className="space-y-2 rounded-lg border border-slate-200 p-4 dark:border-slate-700">
          <div className="flex flex-wrap gap-x-3">
            <span className="w-32 text-slate-500">Pharmacy code</span>
            <span data-testid="pc-pharmacy-code" className="font-mono text-base">{made.pharmacyCode}</span>
          </div>
          <div className="flex flex-wrap gap-x-3">
            <span className="w-32 text-slate-500">Branch PC code</span>
            <span data-testid="pc-branch-code" className="font-mono text-base">{made.code}</span>
          </div>
          <div className="flex flex-wrap gap-x-3">
            <span className="w-32 text-slate-500">Runs out</span>
            <span>{formatDate(made.expiresAt)}</span>
          </div>
        </div>
        <ol className="list-decimal space-y-1 pl-5">
          <li>Install Adurofie PMS on the PC at {made.branch.name}.</li>
          <li>In its first-run wizard, choose &quot;Join your pharmacy&apos;s cloud&quot; and type these two codes.</li>
          <li>Sign in with your usual account, then activate the pharmacy&apos;s licence key in Settings &gt; License.</li>
        </ol>
        <Alert
          type="info"
          message="Write the code down now: it is shown once, works once, and runs out after 24 hours. From the moment that PC joins, this branch's sales, stock and cash are made there, and the cloud keeps a copy."
        />
      </div>
    </Modal>
  );
}

/**
 * The cloud's Settings > Branches (cloud phase 3 step 5; owner's decisions of
 * 2026-12-08): the pharmacy's branches, added and changed here (administrators),
 * and for each branch without a PC a code its new PC joins with, in the desktop
 * app's first-run wizard (backend services/branchJoin.js). A branch the main
 * PC writes for keeps it: moving a branch to another PC isn't possible yet.
 */
export function BranchesSettings() {
  const [branches, setBranches] = useState(null);
  const [pcs, setPcs] = useState(new Map());
  const [loadError, setLoadError] = useState('');
  const [editing, setEditing] = useState(null); // null, 'new' or a branch
  const [made, setMade] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [rows, list] = await Promise.all([listAllBranches(), listBranchPcs()]);
      setBranches(rows);
      setPcs(new Map(list.map((info) => [info.branchId, info])));
      setLoadError('');
    } catch (error) {
      setLoadError(error.message || 'Could not load the branches');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // With code_fixed, so a code numbers carry can't be typed over
  const edit = async (branch) => {
    try {
      setEditing(await getBranch(branch.id));
    } catch {
      setEditing(branch);
    }
  };

  const setUp = async (branch) => {
    setBusy(true);
    try {
      setMade(await makeBranchPcCode(branch.id));
      await load();
    } catch (error) {
      toast.error(error.message || "Could not make a code for the branch's PC");
    } finally {
      setBusy(false);
    }
  };

  if (loadError) {
    return (
      <Card title="Branches">
        <Alert type="error" title="Could not load" message={loadError} />
      </Card>
    );
  }
  if (!branches) {
    return (
      <Card title="Branches">
        <p className="text-sm text-slate-500">Loading the branches...</p>
      </Card>
    );
  }

  const takenCodes = (except) => branches.filter((branch) => branch.id !== except?.id && branch.code).map((branch) => branch.code);

  return (
    <Card
      title="Branches"
      subtitle="A branch with its own PC keeps selling offline and syncs with the cloud"
      action={
        <Button size="sm" icon={Plus} onClick={() => setEditing('new')}>
          Add Branch
        </Button>
      }
    >
      <div className="divide-y divide-slate-200 dark:divide-slate-700">
        {branches.map((branch) => (
          <div key={branch.id} data-testid={`branch-${branch.id}`} className="flex flex-wrap items-start justify-between gap-4 py-4">
            <div className="min-w-[12rem] space-y-1">
              <div className="flex items-center gap-2">
                <span className="font-medium text-slate-900 dark:text-white">{branch.name}</span>
                {branch.code && <span className="font-mono text-xs text-slate-500">{branch.code}</span>}
                {!isActive(branch) && <Badge variant="warning" size="sm">Switched off</Badge>}
              </div>
              {(branch.address || branch.phone) && (
                <p className="text-xs text-slate-500">{[branch.address, branch.phone].filter(Boolean).join(' · ')}</p>
              )}
            </div>
            <div className="flex-1 min-w-[14rem]">
              <BranchPcs branch={branch} info={pcs.get(branch.id)} onSetUp={setUp} busy={busy} />
            </div>
            <Button size="sm" variant="secondary" icon={Pencil} onClick={() => edit(branch)}>
              Edit
            </Button>
          </div>
        ))}
      </div>
      {editing && (
        <BranchForm
          branch={editing === 'new' ? null : editing}
          takenCodes={takenCodes(editing === 'new' ? null : editing)}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
      {made && <PcCodeShown made={made} onClose={() => setMade(null)} />}
    </Card>
  );
}
