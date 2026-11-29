import React, { useState } from 'react';
import { KeyRound, Copy, ShieldCheck } from 'lucide-react';
import toast from 'react-hot-toast';
import { Card, Button, Input, Alert } from '@/components/common';
import { setBackupPassword, changeBackupPassword, newBackupRecoveryKey, describeBackupError } from '@/services/backup';

const when = (value) => (value ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '-');

/**
 * The backup password (1.5.0, backend services/backupEncryption.js): copies
 * in the extra folder are encrypted with it, and none is made there until
 * it is set. Another PC restores them with it or with the recovery key,
 * which is shown once.
 * encryption: { passwordSet, passwordSetAt, recoveryKeyAt } from the backup status
 */
export function BackupPasswordCard({ encryption, onChanged }) {
  const [mode, setMode] = useState(null); // null | 'change' | 'renew'
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [recoveryKey, setRecoveryKey] = useState(null);
  const passwordSet = Boolean(encryption?.passwordSet);

  const reset = () => {
    setMode(null);
    setCurrent('');
    setPassword('');
    setConfirm('');
    setError('');
  };

  const run = async (action) => {
    setError('');
    setBusy(true);
    try {
      await action();
      onChanged?.();
    } catch (err) {
      setError(describeBackupError(err));
    } finally {
      setBusy(false);
    }
  };

  const submitNew = (event) => {
    event.preventDefault();
    if (password !== confirm) {
      setError('The two passwords are different');
      return;
    }
    run(async () => {
      if (passwordSet) {
        await changeBackupPassword(current, password);
        toast.success('Backup password changed. Copies made before still open with the old one.');
        reset();
      } else {
        const { recovery_key: key } = await setBackupPassword(password);
        reset();
        setRecoveryKey(key);
      }
    });
  };

  const submitRenew = (event) => {
    event.preventDefault();
    run(async () => {
      const { recovery_key: key } = await newBackupRecoveryKey(current);
      reset();
      setRecoveryKey(key);
    });
  };

  const copyKey = async () => {
    try {
      await navigator.clipboard.writeText(recoveryKey);
      toast.success('Recovery key copied');
    } catch {
      toast.error('Could not copy it: write it down instead');
    }
  };

  return (
    <Card title="Backup password" subtitle="Copies on another drive are encrypted, so a lost USB drive or a shared folder doesn't expose your data">
      <div className="space-y-4" data-testid="backup-password">
        {error && <Alert type="error" message={error} />}

        {recoveryKey ? (
          <div className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-900/20 p-4" data-testid="recovery-key">
            <p className="text-sm font-medium text-amber-900 dark:text-amber-100">
              Your recovery key. It is shown only now: write it down or print it, and keep it somewhere safe away from this PC.
            </p>
            <p className="font-mono text-lg tracking-wider text-slate-900 dark:text-white break-all select-all">{recoveryKey}</p>
            <p className="text-sm text-amber-900 dark:text-amber-100">
              If this PC is lost, another PC can restore the copies on your other drive with the backup password or with this key.
              Without either, those copies can&apos;t be opened, not even by Adurofie.
            </p>
            <div className="flex gap-2">
              <Button variant="secondary" icon={Copy} onClick={copyKey}>Copy</Button>
              <Button variant="primary" onClick={() => setRecoveryKey(null)}>I have kept it safe</Button>
            </div>
          </div>
        ) : passwordSet && !mode ? (
          <div className="space-y-3">
            <div className="flex items-start gap-3 text-sm text-slate-700 dark:text-slate-200">
              <ShieldCheck className="w-5 h-5 text-green-600 flex-shrink-0" />
              <div>
                <p>Copies on the other drive are encrypted. This PC opens them without asking; another PC needs the backup password or the recovery key.</p>
                <p className="text-slate-500 dark:text-slate-400 mt-1">
                  Password set {when(encryption.passwordSetAt)} · Recovery key made {when(encryption.recoveryKeyAt)}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" icon={KeyRound} onClick={() => setMode('change')}>Change Password</Button>
              <Button variant="ghost" onClick={() => setMode('renew')}>New Recovery Key</Button>
            </div>
          </div>
        ) : mode === 'renew' ? (
          <form onSubmit={submitRenew} className="space-y-3">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              A new recovery key for copies made from now on. The old key still opens copies made before.
            </p>
            <Input label="Backup password" type="password" name="backup-current" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="off" />
            <div className="flex gap-2">
              <Button type="submit" variant="primary" disabled={busy || !current}>{busy ? 'Please wait…' : 'Make New Recovery Key'}</Button>
              <Button variant="ghost" onClick={reset} disabled={busy}>Cancel</Button>
            </div>
          </form>
        ) : (
          <form onSubmit={submitNew} className="space-y-3">
            {!passwordSet && (
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Set a backup password to copy backups to another drive. Nothing is copied there until you do. You also get a
                recovery key, in case the password is forgotten.
              </p>
            )}
            {passwordSet && (
              <Input
                label="Current backup password or recovery key"
                type="password"
                name="backup-current"
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
                autoComplete="off"
              />
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Input label={passwordSet ? 'New backup password' : 'Backup password'} type="password" name="backup-password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" helperText="At least 8 characters, not your sign-in password" />
              <Input label="Type it again" type="password" name="backup-password-confirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
            </div>
            <div className="flex gap-2">
              <Button type="submit" variant="primary" icon={KeyRound} disabled={busy || !password || !confirm || (passwordSet && !current)}>
                {busy ? 'Please wait…' : passwordSet ? 'Change Password' : 'Set Backup Password'}
              </Button>
              {passwordSet && <Button variant="ghost" onClick={reset} disabled={busy}>Cancel</Button>}
            </div>
          </form>
        )}
      </div>
    </Card>
  );
}

export default BackupPasswordCard;
