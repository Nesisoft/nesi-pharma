import React, { useEffect, useState } from 'react';
import { AlertTriangle, Loader2, RefreshCw, Link2, Download, Unplug } from 'lucide-react';
import { Button, Alert } from '@/components/common';
import MainPcPairForm from './MainPcPairForm';
import {
  isTill,
  getTillInfo,
  getTillStatus,
  onTillStatus,
  retryMainPc,
  disconnectFromMainPc,
  mainPcProblem,
} from '@/services/mainPc';
import appIcon from '/icon.png';

/**
 * What a PC using the main PC's data shows while it can't use it (LAN part
 * 3): why, Try Again, and pairing again or updating when that is the fix.
 * The desktop app checks the main PC every few seconds and the screen goes
 * away by itself once it works.
 */
export function MainPcProblemCard({ status, address, onStatus }) {
  const [view, setView] = useState('problem'); // problem | pair | disconnect
  const [retrying, setRetrying] = useState(false);
  const [updateNote, setUpdateNote] = useState(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const problem = mainPcProblem(status, { address });
  if (!problem) return null;

  const retry = async () => {
    setRetrying(true);
    try {
      const next = await retryMainPc();
      if (next) onStatus?.(next);
    } finally {
      setRetrying(false);
    }
  };

  const checkForUpdates = async () => {
    const result = await window.electronAPI?.checkForUpdates?.();
    setUpdateNote(result?.success === false ? result.message : 'Checking for updates. Adurofie asks before downloading one.');
  };

  const disconnect = async () => {
    setDisconnecting(true);
    try {
      // The window reloads on this PC's own data
      await disconnectFromMainPc();
    } catch {
      setDisconnecting(false);
    }
  };

  if (view === 'pair') {
    return (
      <div className="space-y-4">
        <h2 className="text-xl font-semibold text-slate-900 dark:text-white">Pair with the main PC again</h2>
        <MainPcPairForm onCancel={() => setView('problem')} />
      </div>
    );
  }

  if (view === 'disconnect') {
    return (
      <div className="space-y-4">
        <h2 className="text-xl font-semibold text-slate-900 dark:text-white">Stop using the main PC on this PC?</h2>
        <p className="text-slate-600 dark:text-slate-300">
          This PC will start on its own, with no data: the first-run setup, where you can set up a pharmacy on this PC alone or pair it
          with a main PC again. Nothing on the main PC changes.
        </p>
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={() => setView('problem')} disabled={disconnecting}>
            Cancel
          </Button>
          <Button variant="danger" icon={disconnecting ? Loader2 : Unplug} onClick={disconnect} disabled={disconnecting}>
            Stop Using the Main PC
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5" data-testid="main-pc-problem" data-state={status.state}>
      <div className="flex items-start gap-4">
        <div className="w-12 h-12 rounded-full bg-red-100 dark:bg-red-900/40 flex items-center justify-center flex-shrink-0">
          <AlertTriangle className="w-6 h-6 text-red-600 dark:text-red-400" />
        </div>
        <div>
          <h2 className="text-xl font-semibold text-slate-900 dark:text-white">{problem.title}</h2>
          <p className="text-slate-600 dark:text-slate-300 mt-2">{problem.message}</p>
          {status.state === 'unreachable' && (
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-2 flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Trying again every few seconds
            </p>
          )}
        </div>
      </div>
      {updateNote && <Alert type="info" message={updateNote} />}
      <div className="flex flex-wrap justify-end gap-3">
        {problem.update && (
          <Button variant="secondary" icon={Download} onClick={checkForUpdates}>
            Check for Updates
          </Button>
        )}
        <Button variant={problem.pairAgain ? 'secondary' : 'primary'} icon={retrying ? Loader2 : RefreshCw} onClick={retry} disabled={retrying}>
          Try Again
        </Button>
        <Button variant={problem.pairAgain ? 'primary' : 'secondary'} icon={Link2} onClick={() => setView('pair')}>
          Pair Again
        </Button>
      </div>
      <div className="text-right">
        <button
          type="button"
          onClick={() => setView('disconnect')}
          className="text-sm text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 underline"
        >
          Use this PC on its own instead
        </button>
      </div>
    </div>
  );
}

function Screen({ children }) {
  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 to-slate-100 dark:from-slate-900 dark:to-slate-800 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-xl p-8 w-full max-w-xl">
        <div className="flex justify-center mb-6">
          <div className="w-14 h-14 bg-blue-600 rounded-xl flex items-center justify-center overflow-hidden">
            <img src={appIcon} alt="Adurofie PMS" className="w-10 h-10 object-contain" />
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}

/**
 * Around the whole app. On a PC using the main PC's data, nothing opens
 * until the main PC answers; a problem later covers the window (the page
 * underneath, a cart for example, stays as it was) until it's fixed. On any
 * other PC it renders the app as it is.
 */
export default function MainPcGate({ children }) {
  const till = isTill();
  const [status, setStatus] = useState(null);
  const [address, setAddress] = useState(null);
  const [everConnected, setEverConnected] = useState(false);

  useEffect(() => {
    if (!till) return undefined;
    let current = true;
    const stop = onTillStatus((next) => {
      if (current) setStatus(next);
    });
    Promise.all([getTillInfo(), getTillStatus()])
      .then(([info, last]) => {
        if (!current) return;
        setAddress(info?.mainPc?.address || null);
        setStatus((seen) => seen || last || { state: 'unreachable', message: null });
      })
      .catch(() => {
        if (current) setStatus((seen) => seen || { state: 'unreachable', message: null });
      });
    return () => {
      current = false;
      stop();
    };
  }, [till]);

  // Once it has worked, the app stays underneath any later problem
  if (status?.state === 'connected' && !everConnected) setEverConnected(true);

  if (!till) return children;

  const hasProblem = Boolean(mainPcProblem(status));
  if (!everConnected && status?.state !== 'connected') {
    return (
      <Screen>
        {status ? (
          <MainPcProblemCard status={status} address={address} onStatus={setStatus} />
        ) : (
          <p className="text-center text-slate-600 dark:text-slate-300 flex items-center justify-center gap-2">
            <Loader2 className="w-5 h-5 animate-spin text-blue-600" /> Connecting to the main PC...
          </p>
        )}
      </Screen>
    );
  }

  return (
    <>
      {children}
      {hasProblem && (
        <div className="fixed inset-0 z-[1000] bg-slate-900/60 flex items-center justify-center p-4" role="alertdialog" aria-modal="true">
          <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-xl p-8 w-full max-w-xl">
            <MainPcProblemCard status={status} address={address} onStatus={setStatus} />
          </div>
        </div>
      )}
    </>
  );
}
