import React, { useState } from 'react';
import { CloudDownload, KeyRound, Loader2, Search, Store } from 'lucide-react';
import { Input, Button, Alert } from '@/components/common';
import { checkCloudJoin, joinCloud, stopCloudJoin, getCloudJoin } from '@/services/setup';

/**
 * A new branch's PC joining its pharmacy on the cloud, in the first-run
 * wizard (cloud phase 3 step 5; backend/src/services/branchPcSetup.js): the
 * pharmacy code and the PC's code an administrator makes on the cloud's
 * Settings > Branches, checked with the cloud first; then joining copies the
 * pharmacy's data to this PC. A join whose data didn't arrive (pending) can
 * fetch it again or be given up. onStateChange gets what GET /setup/cloud
 * would say after either.
 */
export default function CloudJoinForm({ pending: pendingAtStart = null, onCancel, onJoined, onStateChange }) {
  const [pharmacyCode, setPharmacyCode] = useState('');
  const [code, setCode] = useState('');
  const [checked, setChecked] = useState(null);
  const [pending, setPending] = useState(pendingAtStart);
  const [state, setState] = useState('idle'); // idle | checking | joining | stopping
  const [confirmStop, setConfirmStop] = useState(false);
  const [error, setError] = useState(null);

  const busy = state !== 'idle';
  const codes = { pharmacyCode: pharmacyCode.trim(), code: code.trim() };

  const check = async (event) => {
    event.preventDefault();
    if (busy || !codes.pharmacyCode || !codes.code) return;
    setState('checking');
    setError(null);
    try {
      setChecked(await checkCloudJoin(codes));
    } catch (failure) {
      setError(failure.message);
    } finally {
      setState('idle');
    }
  };

  const join = async () => {
    setState('joining');
    setError(null);
    try {
      const joined = await joinCloud(pending ? {} : codes);
      onJoined?.(joined);
    } catch (failure) {
      setError(failure.message);
      // A join that has its token but not its data waits here: fetch it again
      const now = await getCloudJoin().catch(() => null);
      if (now?.pending) {
        setPending(now.pending);
        onStateChange?.(now);
      }
      setState('idle');
    }
  };

  const stop = async () => {
    setState('stopping');
    setError(null);
    try {
      onStateChange?.(await stopCloudJoin());
      setPending(null);
      setChecked(null);
      setConfirmStop(false);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setState('idle');
    }
  };

  const joining = state === 'joining' && (
    <Alert type="info" message="Joining and copying the pharmacy's data to this PC. This can take a few minutes: keep Adurofie open." />
  );

  if (pending) {
    const branch = pending.branch?.name || 'its branch';
    return (
      <div className="space-y-4">
        <p className="text-sm text-slate-600 dark:text-slate-300">
          This PC joined {pending.pharmacy?.name || pending.pharmacy?.code} on the cloud as {branch}&apos;s PC, but the pharmacy&apos;s
          data hasn&apos;t been copied to it yet.
        </p>
        {error && <Alert type="error" title="Not copied" message={error} />}
        {joining}
        {confirmStop && (
          <Alert
            type="warning"
            title="Stop joining?"
            message={`The cloud still counts this PC as ${branch}'s PC: contact Adurofie support to free the branch before another PC joins for it.`}
          />
        )}
        <div className="flex justify-between gap-3">
          {confirmStop ? (
            <>
              <Button variant="secondary" onClick={() => setConfirmStop(false)} disabled={busy}>
                Keep Joining
              </Button>
              <Button variant="danger" icon={state === 'stopping' ? Loader2 : undefined} onClick={stop} disabled={busy}>
                Stop Joining
              </Button>
            </>
          ) : (
            <>
              <Button variant="secondary" onClick={() => setConfirmStop(true)} disabled={busy}>
                Stop Joining
              </Button>
              <Button variant="primary" icon={busy ? Loader2 : CloudDownload} onClick={join} disabled={busy}>
                {state === 'joining' ? 'Copying...' : 'Copy the Data'}
              </Button>
            </>
          )}
        </div>
      </div>
    );
  }

  if (checked) {
    const branch = checked.branch?.name || 'the branch';
    return (
      <div className="space-y-4">
        <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-4 text-sm text-slate-700 dark:text-slate-200 space-y-1">
          <p>
            <strong>Pharmacy:</strong> {checked.pharmacy?.name} ({checked.pharmacy?.code})
          </p>
          <p>
            <strong>Branch:</strong> {branch}
            {checked.branch?.code ? ` (${checked.branch.code})` : ''}
          </p>
        </div>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          This PC will make {branch}&apos;s sales, stock and cash, whoever signs in here. The pharmacy&apos;s products, customers,
          suppliers and staff are copied from the cloud, with {branch}&apos;s own stock and sales. After joining, sign in with your
          usual user name and password; an administrator then activates the pharmacy&apos;s licence in Settings &gt; License.
        </p>
        {error && <Alert type="error" title="Not joined" message={error} />}
        {joining}
        <div className="flex justify-between gap-3">
          <Button variant="secondary" onClick={() => setChecked(null)} disabled={busy}>
            Back
          </Button>
          <Button variant="primary" icon={busy ? Loader2 : CloudDownload} onClick={join} disabled={busy}>
            {state === 'joining' ? 'Joining...' : 'Join and Copy the Data'}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={check} className="space-y-4">
      <p className="text-sm text-slate-600 dark:text-slate-300">
        For a new branch&apos;s PC when the pharmacy already uses the Adurofie cloud. An administrator opens Settings &gt; Branches on
        the cloud and chooses Set Up a PC for the branch: type the pharmacy code and the PC code it shows. A PC code works once,
        for 24 hours.
      </p>
      {error && <Alert type="error" title="Not checked" message={error} />}
      <Input
        label="Pharmacy code"
        placeholder="agnes-pharmacy"
        icon={Store}
        value={pharmacyCode}
        onChange={(e) => setPharmacyCode(e.target.value)}
        disabled={busy}
        autoFocus
        autoComplete="off"
      />
      <Input
        label="PC code"
        placeholder="ABCD-EFGH-JKMN-PQRS"
        icon={KeyRound}
        value={code}
        onChange={(e) => setCode(e.target.value.toUpperCase())}
        disabled={busy}
        autoComplete="off"
        className="font-mono tracking-widest"
      />
      <div className="flex justify-between gap-3">
        {onCancel ? (
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            Back
          </Button>
        ) : (
          <span />
        )}
        <Button type="submit" variant="primary" icon={busy ? Loader2 : Search} disabled={busy || !codes.pharmacyCode || !codes.code}>
          {state === 'checking' ? 'Checking...' : 'Check Codes'}
        </Button>
      </div>
    </form>
  );
}
