import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArchiveRestore, CheckCircle, FileUp, Info, Loader2, Lock, User } from 'lucide-react';
import toast from 'react-hot-toast';
import { Modal, Button, Input, Alert } from '@/components/common';
import {
  canPickFiles,
  chooseBackupFile,
  inspectBackup,
  inspectSetupBackup,
  restoreBackup,
  needsBackupPassword,
  restoreSetupBackup,
  describeBackupError,
  formatBytes,
  BACKUP_KIND_LABELS,
  SAFETY_COPY_DESCRIPTIONS,
} from '@/services/backup';

function formatDateTime(value) {
  if (!value) return null;
  const date = new Date(value);
  // (dateStyle can't be combined with weekday)
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function adminNames(preview) {
  return (preview?.admins || []).map((a) => (a.fullName ? `${a.username} (${a.fullName})` : a.username)).join(', ');
}

/**
 * Restore a backup: choose the file, see what it contains, confirm.
 *
 * mode 'settings': a signed-in user replaces this PC's data (confirms with
 * their password; a safety copy is kept and the restore can be undone).
 * mode 'setup': first run on a new PC (signs in with an administrator
 * account from the backup).
 * Takes everything by props: the setup screen has no auth or router context.
 */
export function RestoreBackupDialog({ isOpen, onClose, onRestored, mode = 'settings', initialPath = null, defaultFolder }) {
  const [step, setStep] = useState('choose'); // choose | checking | unlock | preview | restoring | done
  // An encrypted copy from another PC: its backup password or recovery key (1.5.0)
  const [backupPassword, setBackupPassword] = useState('');
  const [path, setPath] = useState('');
  const [preview, setPreview] = useState(null);
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState('');
  const [error, setError] = useState('');
  const pickers = canPickFiles();
  const isSetup = mode === 'setup';
  const isUndo = preview?.file.kind === 'pre-restore';
  // A menu shortcut or idle logout can unmount the dialog while a restore
  // runs; the outcome must still be handled
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setPreview(null);
    setPassword('');
    setUsername('');
    setBackupPassword('');
    setError('');
    if (initialPath) {
      setPath(initialPath);
      check(initialPath);
    } else {
      setPath('');
      setStep('choose');
    }
    // check is stable enough for this one-shot effect
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialPath]);

  async function check(filePath, secret = '') {
    setError('');
    setStep('checking');
    try {
      const result = isSetup ? await inspectSetupBackup(filePath, secret || null) : await inspectBackup(filePath, secret || null);
      setPreview(result);
      setStep('preview');
    } catch (err) {
      // An encrypted copy this PC didn't make: ask for its backup password
      if (needsBackupPassword(err)) {
        setError(err.code === 'BACKUP_PASSWORD_WRONG' ? describeBackupError(err) : '');
        setStep('unlock');
        return;
      }
      setError(describeBackupError(err));
      setStep('choose');
    }
  }

  async function pickFile() {
    const chosen = await chooseBackupFile({ defaultPath: defaultFolder });
    if (chosen) {
      setPath(chosen);
      check(chosen);
    }
  }

  async function restore() {
    setError('');
    setStep('restoring');
    try {
      if (isSetup) {
        await restoreSetupBackup(preview.file.path, username.trim(), password, backupPassword || null);
      } else {
        await restoreBackup(preview.file.path, password, backupPassword || null);
        // Everyone was signed out by the restore
        localStorage.removeItem('auth_token');
        if (!mounted.current) {
          window.location.reload();
          return;
        }
      }
      setStep('done');
    } catch (err) {
      const message = describeBackupError(err, 'The restore failed.', { duringRestore: true });
      if (!mounted.current) {
        toast.error(message, { duration: 15000 });
        return;
      }
      setError(message);
      setStep('preview');
    }
  }

  const busy = step === 'checking' || step === 'restoring';
  // Nothing may close the dialog mid-restore, or skip the "done" message
  const close = busy || step === 'done' ? () => {} : onClose;
  const dataAsOf = formatDateTime(preview?.dataAsOf || preview?.file.createdAt || preview?.file.modifiedAt);
  const fileMade = formatDateTime(preview?.file.createdAt || preview?.file.modifiedAt);
  const lastSale = formatDateTime(preview?.lastSaleAt);
  const canConfirm = isSetup ? Boolean(username.trim() && password) : Boolean(password);
  const you = preview?.you;

  return (
    <Modal isOpen={isOpen} onClose={close} title={isUndo ? 'Undo a restore' : 'Restore a backup'} size="md">
      <div className="space-y-4">
        {error && <Alert type="error" message={error} />}

        {step === 'choose' && (
          <div className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Choose a backup file (its name ends in <strong>.db</strong>, or <strong>.db.enc</strong> for an encrypted copy), for example from a USB drive or a OneDrive folder.
            </p>
            {pickers ? (
              <Button variant="primary" icon={FileUp} onClick={pickFile}>
                Choose backup file…
              </Button>
            ) : (
              <div className="flex gap-2 items-end">
                <div className="flex-1">
                  <Input
                    label="Backup file (full path)"
                    placeholder={'E:\\Backups\\adurofie-20261105-180000-auto-1a2b3c.db'}
                    value={path}
                    onChange={(e) => setPath(e.target.value)}
                  />
                </div>
                <Button variant="primary" onClick={() => check(path)} disabled={!path.trim()}>
                  Check
                </Button>
              </div>
            )}
            <div className="flex justify-end">
              <Button variant="secondary" onClick={onClose}>Cancel</Button>
            </div>
          </div>
        )}

        {step === 'unlock' && (
          <form
            className="space-y-4"
            data-testid="unlock-backup"
            onSubmit={(e) => {
              e.preventDefault();
              if (backupPassword) check(path, backupPassword);
            }}
          >
            <p className="text-sm text-slate-600 dark:text-slate-300">
              This backup is encrypted. Enter the backup password, or the recovery key, of the pharmacy that made it.
            </p>
            <Input
              label="Backup password or recovery key"
              type="password"
              name="backup-unlock"
              value={backupPassword}
              onChange={(e) => setBackupPassword(e.target.value)}
              autoComplete="off"
            />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={onClose}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={!backupPassword}>Open Backup</Button>
            </div>
          </form>
        )}

        {step === 'checking' && (
          <div className="flex items-center gap-3 py-6 text-slate-600 dark:text-slate-300">
            <Loader2 className="w-5 h-5 animate-spin" />
            Checking the backup… (large backups can take a minute)
          </div>
        )}

        {step === 'done' && preview && (
          <div className="space-y-4">
            <div className="flex gap-3 rounded-lg bg-green-50 dark:bg-green-900/20 p-4">
              <CheckCircle className="w-6 h-6 text-green-600 flex-shrink-0" />
              <div className="text-sm text-green-900 dark:text-green-100 space-y-2">
                {isSetup ? (
                  <>
                    <p className="font-medium">Your pharmacy&apos;s data is back on this PC.</p>
                    <p>Sign in with your usual user name and password from the old PC (administrators: {adminNames(preview)}).</p>
                    <p>
                      Then, in Settings, set up the receipt printer again, and under Backup &amp; Restore choose a USB drive or
                      OneDrive folder so this PC&apos;s backups are also kept somewhere else.
                    </p>
                  </>
                ) : (
                  <>
                    <p className="font-medium">Restore complete. Your data is now as it was on {dataAsOf || 'the backup date'}.</p>
                    <p>
                      Everyone has been signed out. Sign in with the user name and password that were in use then
                      (administrators: {adminNames(preview)}).
                    </p>
                    {!isUndo && (
                      <p>If this was the wrong backup, open Settings &gt; Backup &amp; Restore and choose &quot;Undo this restore&quot;.</p>
                    )}
                  </>
                )}
              </div>
            </div>
            <div className="flex justify-end">
              <Button variant="primary" onClick={() => onRestored?.(preview)}>
                {isSetup ? 'Continue to sign in' : 'Go to sign in'}
              </Button>
            </div>
          </div>
        )}

        {(step === 'preview' || step === 'restoring') && preview && (
          <div className="space-y-4">
            <div className="rounded-lg bg-slate-50 dark:bg-slate-900/40 p-4 text-sm">
              <dl className="grid grid-cols-3 gap-x-3 gap-y-2">
                <dt className="text-slate-500 dark:text-slate-400">Pharmacy</dt>
                <dd className="col-span-2 font-medium text-slate-900 dark:text-white">{preview.organization?.name || 'Unknown'}</dd>
                <dt className="text-slate-500 dark:text-slate-400">Data up to</dt>
                <dd className="col-span-2 text-slate-900 dark:text-white">
                  {dataAsOf || 'Unknown'}
                  {preview.file.kind && (
                    <span className="text-slate-500">
                      {' · '}
                      {SAFETY_COPY_DESCRIPTIONS[preview.file.kind] || `${BACKUP_KIND_LABELS[preview.file.kind] || preview.file.kind} backup`}
                    </span>
                  )}
                </dd>
                <dt className="text-slate-500 dark:text-slate-400">Last sale in it</dt>
                <dd className="col-span-2 text-slate-900 dark:text-white">{lastSale || 'No sales'}</dd>
                <dt className="text-slate-500 dark:text-slate-400">Contains</dt>
                <dd className="col-span-2 text-slate-900 dark:text-white">
                  {preview.counts.products.toLocaleString()} products, {preview.counts.customers.toLocaleString()} customers,{' '}
                  {preview.counts.sales.toLocaleString()} sales, {preview.counts.users.toLocaleString()} active users
                </dd>
                <dt className="text-slate-500 dark:text-slate-400">Can sign in</dt>
                <dd className="col-span-2 text-slate-900 dark:text-white">{adminNames(preview)}</dd>
                <dt className="text-slate-500 dark:text-slate-400">File</dt>
                <dd className="col-span-2 text-slate-600 dark:text-slate-300 break-all">
                  {preview.file.name} ({formatBytes(preview.file.sizeBytes)}{fileMade ? `, made ${fileMade}` : ''})
                </dd>
              </dl>
            </div>

            {preview.schema === 'older' && (
              <div className="flex gap-2 text-sm text-slate-600 dark:text-slate-300">
                <Info className="w-4 h-4 mt-0.5 flex-shrink-0" />
                This backup was made by an earlier version of Adurofie PMS. It will be updated after it is restored.
              </div>
            )}

            {!preview.plan?.backupsIncluded && (
              <Alert
                type="warning"
                message="The plan saved in this backup doesn't include backups. After restoring, automatic backups stop until a licence with backups is activated again."
              />
            )}

            {!isSetup && preview.sameOrganization === false && (
              <Alert
                type="warning"
                title="This backup is from a different pharmacy"
                message={`It belongs to ${preview.organization?.name || 'another pharmacy'}. All data for ${preview.current?.organizationName || 'this pharmacy'} on this PC will be replaced by it.`}
              />
            )}

            {!isSetup && you && !you.inBackup && (
              <Alert type="warning" message={`Your account isn't in this backup. After restoring, sign in as one of: ${adminNames(preview)}.`} />
            )}
            {!isSetup && you?.inBackup && !you.isActiveAdmin && (
              <Alert type="warning" message="In this backup your account isn't an active administrator, so you won't be able to undo this restore yourself." />
            )}
            {!isSetup && you?.isActiveAdmin && !you.samePassword && (
              <Alert type="info" message="Your password was different when this backup was made. After restoring, sign in with the password you used then." />
            )}

            {isSetup ? (
              <div className="space-y-3">
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  To restore, sign in with an administrator account from this backup: the same user name and password you used on the
                  old PC. Once restored, this PC can&apos;t go back to setup.
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <Input label="User name" icon={User} value={username} autoComplete="username" onChange={(e) => setUsername(e.target.value)} />
                  <Input
                    label="Password"
                    type="password"
                    icon={Lock}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && canConfirm && step === 'preview') restore();
                    }}
                  />
                </div>
              </div>
            ) : (
              <>
                <div className="flex gap-3 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-900/20 p-4">
                  <AlertTriangle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
                  <div className="text-sm text-red-800 dark:text-red-200 space-y-1">
                    <p className="font-medium">All data on this PC will be replaced by this backup.</p>
                    {preview.current?.salesAfterBackup > 0 && (
                      <p>
                        This PC has {preview.current.salesAfterBackup.toLocaleString()} sale
                        {preview.current.salesAfterBackup === 1 ? '' : 's'} made after this backup (the newest{' '}
                        {formatDateTime(preview.current.newestSaleAfterBackup)}). They will be removed.
                      </p>
                    )}
                    {preview.current?.openCashSessions > 0 && <p>Open cash sessions will be removed.</p>}
                    <p>
                      Receipt numbers and other document numbers given out after this backup was made will be given out again, so the
                      same number can end up on two printed receipts or orders.
                    </p>
                    <p>A safety copy of the current data is kept first, so this can be undone. Everyone will need to sign in again.</p>
                  </div>
                </div>
                <Input
                  label="Your password, to confirm"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && canConfirm && step === 'preview') restore();
                  }}
                />
              </>
            )}

            <div className="flex justify-between gap-3">
              <Button
                variant="ghost"
                onClick={() => {
                  setStep('choose');
                  setPreview(null);
                }}
                disabled={busy}
              >
                Choose another backup
              </Button>
              <div className="flex gap-3">
                <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
                <Button
                  variant={isSetup ? 'primary' : 'danger'}
                  icon={step === 'restoring' ? Loader2 : ArchiveRestore}
                  onClick={restore}
                  disabled={busy || !canConfirm}
                >
                  {step === 'restoring' ? 'Restoring…' : isSetup ? 'Restore this backup' : isUndo ? 'Undo the restore' : 'Replace all data'}
                </Button>
              </div>
            </div>
            {step === 'restoring' && (
              <p className="text-xs text-slate-500 text-right">Don&apos;t close Adurofie PMS until this finishes.</p>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

export default RestoreBackupDialog;
