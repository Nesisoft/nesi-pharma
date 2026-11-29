import React, { useState, useEffect } from 'react';
import { ShieldCheck } from 'lucide-react';
import { Modal } from './Modal';
import { Button } from './Button';
import { Input } from './Input';
import { formatCurrency } from '@/utils/money';
import { requestApproval, APPROVAL_LABELS, APPROVER_TITLES } from '@/services/approvals';

/**
 * A supervisor approves a discount or refund on this screen (1.5.0): they
 * type their own username and password. The password is checked by the
 * server and never kept here.
 *
 * request: { action: 'discount' | 'refund', amount (cedis), message } or null
 * onApproved(approval): the approval to send with the sale or refund
 */
export function SupervisorApproval({ request, onApproved, onClose }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (request) {
      setUsername('');
      setPassword('');
      setError('');
    }
  }, [request]);

  const approve = async (event) => {
    event.preventDefault();
    if (!username.trim() || !password) {
      setError(`Enter the ${(request && APPROVER_TITLES[request.action]) || 'supervisor'}'s username and password`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const approval = await requestApproval({ action: request.action, username, password, amount: request.amount });
      setPassword('');
      onApproved(approval);
    } catch (approvalError) {
      setPassword('');
      setError(approvalError.message || 'The approval was not given');
    } finally {
      setBusy(false);
    }
  };

  const label = request ? APPROVAL_LABELS[request.action] || request.action : '';
  const approver = (request && APPROVER_TITLES[request.action]) || 'supervisor';
  const Approver = approver.charAt(0).toUpperCase() + approver.slice(1);
  return (
    <Modal isOpen={Boolean(request)} onClose={busy ? () => {} : onClose} title={`${Approver} Approval`} size="sm">
      {request && (
        <form onSubmit={approve} className="space-y-4" data-testid="supervisor-approval" autoComplete="off">
          <div className="flex items-start gap-3 rounded-lg bg-orange-50 dark:bg-orange-900/20 p-3">
            <ShieldCheck className="w-5 h-5 text-orange-600 mt-0.5" />
            <p className="text-sm text-slate-700 dark:text-slate-200">
              {request.message || `This ${label} needs a ${approver}'s approval.`} A {approver} enters their own username and
              password to approve{' '}
              {request.action === 'pharmacist' ? 'this sale' : `a ${label}`} of up to <strong>{formatCurrency(request.amount)}</strong>.
            </p>
          </div>
          <Input label={`${Approver}'s username`} name="approver-username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
          <Input
            label={`${Approver}'s password`}
            name="approver-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
          />
          {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
          <div className="flex justify-end gap-3">
            <Button variant="secondary" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" icon={ShieldCheck} disabled={busy}>
              {busy ? 'Checking...' : 'Approve'}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

export default SupervisorApproval;
