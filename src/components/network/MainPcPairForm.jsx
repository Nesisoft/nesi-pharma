import React, { useEffect, useState } from 'react';
import { Link2, Loader2, Monitor, KeyRound, Tag } from 'lucide-react';
import { Input, Button, Alert } from '@/components/common';
import { pairWithMainPc, getTillInfo, codeAsTyped, canSendPairing } from '@/services/mainPc';

/**
 * Pairing this PC with the main PC (LAN part 3): the address and the code the
 * main PC's Settings > Other PCs (LAN) shows, and this PC's name there. The
 * desktop app checks the main PC's certificate and proof before sending
 * anything (electron/tillClient.js), then reloads the window on its data.
 * Used by the first-run wizard, the "can't reach the main PC" screen and
 * Settings on a PC that already uses a main PC.
 */
export default function MainPcPairForm({ onCancel, cancelLabel = 'Back' }) {
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [state, setState] = useState('idle'); // idle | pairing | paired
  const [error, setError] = useState(null);

  // Windows' name for this PC, until someone types another
  useEffect(() => {
    let current = true;
    getTillInfo()
      .then((info) => {
        if (current && info?.computerName) setName((typed) => typed || info.computerName);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, []);

  const busy = state !== 'idle';
  const ready = canSendPairing({ address, code });

  const submit = async (event) => {
    event.preventDefault();
    if (!ready || busy) return;
    setState('pairing');
    setError(null);
    try {
      await pairWithMainPc({ address: address.trim(), code, name: name.trim() });
      // The desktop app reloads the window on the main PC's data
      setState('paired');
    } catch (failure) {
      setError(failure.message);
      setState('idle');
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <p className="text-sm text-slate-600 dark:text-slate-300">
        On the main PC, open Settings &gt; Other PCs (LAN), turn on sharing if it&apos;s off, and choose Pair a PC. Type its address
        and the code it shows here. A code works for 10 minutes, for one PC. This PC then uses the main PC&apos;s data and keeps
        none of its own.
      </p>
      {error && <Alert type="error" title="Not paired" message={error} />}
      {state === 'paired' && <Alert type="success" message="Paired. Opening the main PC's data..." />}
      <Input
        label="Main PC's address"
        placeholder="192.168.1.20:47821"
        icon={Monitor}
        value={address}
        onChange={(e) => setAddress(e.target.value)}
        disabled={busy}
        autoFocus
        autoComplete="off"
      />
      <Input
        label="Pairing code"
        placeholder="AB1CD-EF0GH"
        icon={KeyRound}
        value={code}
        onChange={(e) => setCode(codeAsTyped(e.target.value))}
        disabled={busy}
        autoComplete="off"
        className="font-mono tracking-widest"
      />
      <Input
        label="This PC's name"
        placeholder="Front counter"
        icon={Tag}
        value={name}
        onChange={(e) => setName(e.target.value)}
        disabled={busy}
        helperText="How the main PC lists this PC"
      />
      <div className="flex justify-between gap-3">
        {onCancel ? (
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </Button>
        ) : (
          <span />
        )}
        <Button type="submit" variant="primary" icon={busy ? Loader2 : Link2} disabled={busy || !ready}>
          {state === 'pairing' ? 'Pairing...' : 'Pair with the Main PC'}
        </Button>
      </div>
    </form>
  );
}
