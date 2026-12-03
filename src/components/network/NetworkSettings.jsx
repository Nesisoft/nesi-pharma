import React, { useCallback, useEffect, useRef, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { Monitor, Pencil, Trash2, RefreshCw, Lock, Link2, Power, Check, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { Card, Button, Badge, Alert, Input, Modal } from '@/components/common';
import { FeatureLockedHint } from '@/components/common/FeatureLockedHint';
import { FEATURES } from '@/config/features';
import {
  getNetworkOverview,
  setSharing,
  createPairingCode,
  cancelPairingCode,
  renamePc,
  removePc,
  pcCountText,
  hasRoomForPc,
  countdownText,
  addressText,
  addressesToShow,
  parsePort,
} from '@/services/network';

// While a pairing code waits: how often to look whether a PC used it
const PAIRING_POLL_MS = 3000;

const formatDate = (value) => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
};

const ago = (value) => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? formatDistanceToNow(date, { addSuffix: true }) : '';
};

function SharingBadge({ sharing }) {
  if (!sharing.enabled) return <Badge variant="gray">Off</Badge>;
  if (sharing.running) return <Badge variant="success">Sharing</Badge>;
  return <Badge variant="danger">Not sharing</Badge>;
}

/**
 * Settings > Other PCs (LAN): on the main PC, share this PC's data with the
 * other PCs of the pharmacy, pair them with a code, and rename or remove
 * them (services/network.js; the multiPc plan feature).
 * pollMs: how often to look whether a PC used the code (tests: shorter)
 */
export function NetworkSettings({ pollMs = PAIRING_POLL_MS }) {
  const [overview, setOverview] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [portText, setPortText] = useState('');
  const [confirmOff, setConfirmOff] = useState(false);
  // The code on screen: { code, expiresAt, port, addresses, devicesBefore }
  const [pairing, setPairing] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const [renaming, setRenaming] = useState(null);
  const [removing, setRemoving] = useState(null);
  const portEdited = useRef(false);

  const show = useCallback((data) => {
    setOverview(data);
    setLoadError(null);
    if (!portEdited.current) setPortText(String(data.sharing.port));
    return data;
  }, []);

  const load = useCallback(async () => {
    try {
      return show(await getNetworkOverview());
    } catch (error) {
      setLoadError(error.message || 'Could not read the shop network settings');
      return null;
    }
  }, [show]);

  useEffect(() => {
    load();
  }, [load]);

  // While a code waits: the countdown, and whether a PC has paired with it
  useEffect(() => {
    if (!pairing) return undefined;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(async () => {
      const data = await load();
      if (!data || data.pairing.active) return;
      const newest = data.devices.length > pairing.devicesBefore ? data.devices.at(-1) : null;
      if (newest) {
        toast.success(`${newest.name} is paired`);
      } else if (Date.now() >= new Date(pairing.expiresAt).getTime()) {
        toast.error('The code ran out before a PC used it. Make a new one.');
      }
      setPairing(null);
    }, pollMs);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [pairing, load, pollMs]);

  const run = async (action, success) => {
    setBusy(true);
    try {
      const data = await action();
      if (data?.sharing) show(data);
      if (success) toast.success(success);
      return data;
    } catch (error) {
      toast.error(error.message || 'Something went wrong');
      return null;
    } finally {
      setBusy(false);
    }
  };

  if (!overview) {
    return (
      <Card title="Other PCs (LAN)">
        {loadError ? (
          <Alert type="error" title="Could not load" message={loadError} />
        ) : (
          <p className="text-sm text-slate-500 dark:text-slate-400">Loading...</p>
        )}
      </Card>
    );
  }

  const { sharing, certificate, pcs, devices, inPlan } = overview;
  const addresses = addressesToShow(overview.addresses);
  const port = parsePort(portText);
  const portChanged = port !== null && port !== sharing.port;

  const turnOn = () => {
    if (port === null) {
      toast.error('The port must be a whole number from 1024 to 65535');
      return;
    }
    portEdited.current = false;
    run(() => setSharing({ enabled: true, port }), null).then((data) => {
      if (data?.sharing?.running) toast.success('This PC now shares with the other PCs');
    });
  };

  const turnOff = async () => {
    setConfirmOff(false);
    setPairing(null);
    await run(() => setSharing({ enabled: false }), 'Sharing is off: the other PCs have stopped');
  };

  const makeCode = async () => {
    const code = await run(() => createPairingCode(), null);
    if (code) {
      // The countdown starts from now, not from the last tick
      setNow(Date.now());
      setPairing({ ...code, addresses: addressesToShow(code.addresses), devicesBefore: devices.length });
    }
  };

  const cancelCode = async () => {
    setPairing(null);
    await run(() => cancelPairingCode(), null);
  };

  const saveName = async () => {
    const name = renaming.name.trim();
    if (!name) return;
    const done = await run(() => renamePc(renaming.id, name), 'Renamed');
    if (done) setRenaming(null);
  };

  const confirmRemove = async () => {
    const device = removing;
    setRemoving(null);
    await run(() => removePc(device.id), `${device.name} is removed`);
  };

  // Not in the plan, and nothing to switch off or remove: only what it is
  if (!inPlan && !sharing.enabled && devices.length === 0) {
    return (
      <Card title="Other PCs (LAN)" subtitle="Use one pharmacy's data on several PCs in the shop">
        <div className="flex items-start gap-3">
          <Lock className="w-5 h-5 text-slate-400 mt-0.5 shrink-0" />
          <div>
            <p className="text-sm text-slate-600 dark:text-slate-300 mb-2">
              This PC becomes the main PC: it keeps the data, and the other PCs in the shop work on it over the shop&apos;s
              network (cable or Wi-Fi), each with its own sign-in.
            </p>
            <FeatureLockedHint feature={FEATURES.MODULES.MULTI_PC} subject="Other PCs on the shop network" />
          </div>
        </div>
      </Card>
    );
  }

  const secondsLeft = pairing ? new Date(pairing.expiresAt).getTime() - now : 0;
  const roomForPc = hasRoomForPc(pcs);

  return (
    <div className="space-y-6">
      {!inPlan && (
        <Card title="Not in your plan">
          <FeatureLockedHint feature={FEATURES.MODULES.MULTI_PC} subject="Other PCs on the shop network" />
        </Card>
      )}

      <Card
        title="Share with the other PCs"
        subtitle="This PC is the main PC: it keeps the data, and the other PCs in the shop work on it"
        action={<SharingBadge sharing={sharing} />}
      >
        <div className="space-y-4">
          {sharing.enabled && !sharing.running && sharing.error && (
            <Alert type="error" title="Sharing couldn't start" message={sharing.error} />
          )}

          <div className="flex flex-wrap items-end gap-3">
            <div className="w-40">
              <Input
                label="Port"
                type="number"
                min={1024}
                max={65535}
                value={portText}
                disabled={busy}
                onChange={(event) => {
                  portEdited.current = true;
                  setPortText(event.target.value);
                }}
              />
            </div>
            {!sharing.enabled && (
              <Button icon={Power} onClick={turnOn} disabled={busy || !inPlan}>
                Turn On Sharing
              </Button>
            )}
            {sharing.enabled && portChanged && inPlan && (
              <Button variant="secondary" onClick={turnOn} disabled={busy}>
                Use Port {port}
              </Button>
            )}
            {sharing.enabled && (
              <Button variant="danger" icon={Power} onClick={() => setConfirmOff(true)} disabled={busy}>
                Turn Off Sharing
              </Button>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            The other PCs connect to this port. Change it only if another program on this PC uses it.
          </p>

          {sharing.enabled && (
            <>
              <div>
                <p className="text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">The other PCs find this PC at</p>
                {addresses.length === 0 ? (
                  <p className="text-sm text-orange-700 dark:text-orange-300">
                    This PC isn&apos;t connected to a network. Connect it to the shop&apos;s network (cable or Wi-Fi).
                  </p>
                ) : (
                  <ul className="space-y-1">
                    {addresses.map((entry) => (
                      <li key={`${entry.network}-${entry.address}`} className="text-sm">
                        <span className="font-mono text-slate-900 dark:text-slate-100">{addressText(entry.address, sharing.port)}</span>
                        <span className="text-slate-500 dark:text-slate-400"> ({entry.network})</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <p className="text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">This PC&apos;s certificate</p>
                <p className="font-mono text-xs break-all text-slate-600 dark:text-slate-300">{certificate.fingerprint}</p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  The other PCs remember it when they pair, so another computer can&apos;t pretend to be this one.
                </p>
              </div>
            </>
          )}

          <Alert
            type="info"
            title="Keep this PC on"
            message="While sharing is on, Adurofie starts when Windows starts and keeps running in the tray when you close its window, so the other PCs keep working. They stop while this PC is off or Adurofie is quit (the tray icon's menu). The first time sharing starts, Windows may ask whether Adurofie PMS may use the network: choose Allow."
          />
        </div>
      </Card>

      <Card
        title="Paired PCs"
        subtitle={`${pcCountText(pcs)}, this PC included`}
        action={
          <Button variant="ghost" size="sm" icon={RefreshCw} onClick={load} disabled={busy} title="Refresh the list of PCs">
            Refresh
          </Button>
        }
      >
        <div className="space-y-4">
          {pairing ? (
            <div className="rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-900/30 p-4">
              <p className="text-sm text-blue-900 dark:text-blue-100 mb-2">
                On the other PC, choose to connect to a main PC and type this code. It works once, for {countdownText(secondsLeft)} more.
              </p>
              <p className="font-mono text-3xl font-bold tracking-widest text-blue-900 dark:text-blue-100 mb-3" data-testid="pairing-code">
                {pairing.code}
              </p>
              {pairing.addresses?.length > 0 && (
                <p className="text-sm text-blue-800 dark:text-blue-200 mb-3">
                  If it asks for this PC&apos;s address:{' '}
                  {pairing.addresses.map((entry) => addressText(entry.address, pairing.port)).join(' or ')}
                </p>
              )}
              <Button variant="secondary" size="sm" icon={X} onClick={cancelCode} disabled={busy}>
                Cancel Code
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <Button icon={Link2} onClick={makeCode} disabled={busy || !sharing.running || !roomForPc || !inPlan}>
                Pair a PC
              </Button>
              {!sharing.running && <span className="text-sm text-slate-500 dark:text-slate-400">Turn on sharing first.</span>}
              {sharing.running && !roomForPc && (
                <span className="text-sm text-orange-700 dark:text-orange-300">
                  Your plan allows {pcs.limit} PCs, this PC included. Remove a PC or move to a bigger plan to pair another.
                </span>
              )}
            </div>
          )}

          {devices.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400">No other PCs are paired yet.</p>
          ) : (
            <ul className="divide-y divide-slate-200 dark:divide-slate-700">
              {devices.map((device) => (
                <li key={device.id} className="py-3 flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <Monitor className="w-5 h-5 text-slate-400 mt-0.5 shrink-0" />
                    <div className="min-w-0">
                      {renaming?.id === device.id ? (
                        <div className="flex items-center gap-2">
                          <Input
                            value={renaming.name}
                            autoFocus
                            onChange={(event) => setRenaming({ ...renaming, name: event.target.value })}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') saveName();
                              if (event.key === 'Escape') setRenaming(null);
                            }}
                          />
                          <Button size="sm" icon={Check} onClick={saveName} disabled={busy || !renaming.name.trim()} title={`Save the name of ${device.name}`} />
                          <Button size="sm" variant="ghost" icon={X} onClick={() => setRenaming(null)} title="Keep the old name" />
                        </div>
                      ) : (
                        <p className="font-medium text-slate-900 dark:text-slate-100 flex items-center gap-2">
                          {device.name}
                          {device.needsPairing && <Badge variant="warning" size="sm">Pair again</Badge>}
                        </p>
                      )}
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Paired {formatDate(device.pairedAt)}
                        {device.pairedBy ? ` by ${device.pairedBy}` : ''}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {device.lastSeenAt
                          ? `Last used ${ago(device.lastSeenAt)}${device.lastSeenAddress ? ` from ${device.lastSeenAddress}` : ''}${device.appVersion ? `, Adurofie ${device.appVersion}` : ''}`
                          : 'Not used yet'}
                      </p>
                      {device.needsPairing && (
                        <p className="text-xs text-orange-700 dark:text-orange-300">
                          This PC&apos;s certificate changed since it paired: remove it and pair it again.
                        </p>
                      )}
                    </div>
                  </div>
                  {renaming?.id !== device.id && (
                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={Pencil}
                        onClick={() => setRenaming({ id: device.id, name: device.name })}
                        disabled={busy}
                        title={`Rename ${device.name}`}
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={Trash2}
                        onClick={() => setRemoving(device)}
                        disabled={busy}
                        title={`Remove ${device.name}`}
                      />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>

      <Modal
        isOpen={confirmOff}
        onClose={() => setConfirmOff(false)}
        title="Turn off sharing?"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmOff(false)}>
              Keep Sharing
            </Button>
            <Button variant="danger" onClick={turnOff} disabled={busy}>
              Turn Off
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-600 dark:text-slate-300">
          The other PCs stop working at once, until sharing is on again. They stay paired. Adurofie no longer starts with
          Windows, and closing its window closes it.
        </p>
      </Modal>

      <Modal
        isOpen={Boolean(removing)}
        onClose={() => setRemoving(null)}
        title={removing ? `Remove ${removing.name}?` : 'Remove this PC?'}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRemoving(null)}>
              Keep It
            </Button>
            <Button variant="danger" onClick={confirmRemove} disabled={busy}>
              Remove
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-600 dark:text-slate-300">
          It stops working at once. To use it again, pair it again with a new code.
        </p>
      </Modal>
    </div>
  );
}

export default NetworkSettings;
