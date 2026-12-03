import React, { useEffect, useState } from 'react';
import { CheckCircle, AlertTriangle, RefreshCw, Link2, Unplug, Loader2 } from 'lucide-react';
import { Card, Button, Alert, Modal } from '@/components/common';
import MainPcPairForm from './MainPcPairForm';
import { getTillInfo, onTillStatus, retryMainPc, disconnectFromMainPc, mainPcProblem } from '@/services/mainPc';

const when = (value) => {
  const date = new Date(value || '');
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
};

function Row({ label, children }) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-start gap-1 sm:gap-4 py-2 border-b border-slate-100 dark:border-slate-700 last:border-0">
      <dt className="sm:w-56 text-sm text-slate-500 dark:text-slate-400">{label}</dt>
      <dd className="text-sm text-slate-900 dark:text-slate-100 break-all">{children}</dd>
    </div>
  );
}

/**
 * Settings > Main PC (LAN) on a PC that uses the main PC's data (LAN part 3):
 * which main PC, this PC's name there, whether it works, pairing again and
 * stopping. Sharing and pairing other PCs happen on the main PC itself.
 */
export default function TillConnectionSettings() {
  const [info, setInfo] = useState(null);
  const [status, setStatus] = useState(null);
  const [pairing, setPairing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    let current = true;
    const stop = onTillStatus((next) => {
      if (current) setStatus(next);
    });
    getTillInfo()
      .then((loaded) => {
        if (!current) return;
        setInfo(loaded);
        setStatus((seen) => seen || loaded.status);
      })
      .catch((failure) => {
        if (current) setError(failure.message);
      });
    return () => {
      current = false;
      stop();
    };
  }, []);

  const checkNow = async () => {
    setChecking(true);
    try {
      const next = await retryMainPc();
      if (next) setStatus(next);
    } finally {
      setChecking(false);
    }
  };

  const stopUsing = async () => {
    setStopping(true);
    try {
      // The window reloads on this PC's own data
      await disconnectFromMainPc();
    } catch (failure) {
      setError(failure.message);
      setStopping(false);
    }
  };

  const mainPc = info?.mainPc;
  const problem = mainPcProblem(status, { address: mainPc?.address });

  return (
    <div className="space-y-6">
      <Card title="Main PC" subtitle="This PC uses the main PC's data and keeps none of its own">
        {error && (
          <div className="mb-4">
            <Alert type="error" message={error} />
          </div>
        )}
        {!info ? (
          <p className="text-slate-500 flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" /> Loading...
          </p>
        ) : (
          <div className="space-y-4">
            {problem ? (
              <Alert type="warning" title={problem.title} message={problem.message} />
            ) : (
              <div className="flex items-center gap-2 text-green-700 dark:text-green-400" data-testid="main-pc-connected">
                <CheckCircle className="w-5 h-5" /> Connected to the main PC
                {status?.checkedAt && <span className="text-sm text-slate-500">(checked {when(status.checkedAt)})</span>}
              </div>
            )}
            <dl>
              <Row label="Main PC's address">{mainPc?.address || 'Not known'}</Row>
              {mainPc?.pharmacy && <Row label="Pharmacy">{mainPc.pharmacy}</Row>}
              <Row label="This PC's name on the main PC">{mainPc?.device?.name || 'Not known'}</Row>
              <Row label="Main PC's certificate">
                <span className="font-mono text-xs">{mainPc?.fingerprint || 'Not known'}</span>
              </Row>
              {mainPc?.pairedAt && <Row label="Paired">{when(mainPc.pairedAt)}</Row>}
            </dl>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              The main PC&apos;s Settings &gt; Other PCs (LAN) shows the same certificate. The backups and the licence are the main PC&apos;s,
              and when the main PC can&apos;t be reached this PC stops until it&apos;s back.
            </p>
            <div className="flex flex-wrap gap-3">
              <Button variant="secondary" icon={checking ? Loader2 : RefreshCw} onClick={checkNow} disabled={checking}>
                Check Now
              </Button>
              <Button variant="secondary" icon={Link2} onClick={() => setPairing(true)}>
                Pair Again
              </Button>
              <Button variant="ghost" icon={Unplug} onClick={() => setConfirmStop(true)} className="text-red-600 hover:text-red-700 hover:bg-red-50">
                Stop Using the Main PC
              </Button>
            </div>
          </div>
        )}
      </Card>

      <Modal isOpen={pairing} onClose={() => setPairing(false)} title="Pair with the main PC again" size="sm">
        <MainPcPairForm onCancel={() => setPairing(false)} cancelLabel="Cancel" />
      </Modal>

      <Modal isOpen={confirmStop} onClose={() => !stopping && setConfirmStop(false)} title="Stop using the main PC" size="sm">
        <div className="space-y-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
            <p className="text-slate-700 dark:text-slate-300">
              This PC will start on its own, with no data: the first-run setup, where you can set up a pharmacy on this PC alone or pair it
              with a main PC again. Nothing on the main PC changes; remove this PC there too (Settings &gt; Other PCs (LAN)) so it no
              longer counts towards your plan&apos;s PCs.
            </p>
          </div>
          <div className="flex justify-end gap-3">
            <Button variant="secondary" onClick={() => setConfirmStop(false)} disabled={stopping}>
              Cancel
            </Button>
            <Button variant="danger" icon={stopping ? Loader2 : Unplug} onClick={stopUsing} disabled={stopping}>
              Stop Using the Main PC
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
