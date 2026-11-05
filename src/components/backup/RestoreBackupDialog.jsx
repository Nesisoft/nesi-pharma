import React, { useEffect, useState } from 'react';
import { AlertTriangle, ArchiveRestore, FileUp, Info, Loader2 } from 'lucide-react';
import { Modal, Button, Input, Alert } from '@/components/common';
import {
  canPickFiles,
  chooseBackupFile,
  inspectBackup,
  inspectSetupBackup,
  restoreBackup,
  restoreSetupBackup,
  describeBackupError,
  formatBytes,
  BACKUP_KIND_LABELS,
} from '@/services/backup';

function formatDateTime(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/**
 * Restore a backup: choose the file, see what it contains, confirm.
 *
 * mode 'settings': a signed-in user replaces this PC's data (asks for their
 * password; a safety copy is kept). mode 'setup': first run on a new PC.
 */
export function RestoreBackupDialog({ isOpen, onClose, onRestored, mode = 'settings', initialPath = null, defaultFolder }) {
  const [step, setStep] = useState('choose'); // choose | checking | preview | restoring
  const [path, setPath] = useState('');
  const [preview, setPreview] = useState(null);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const pickers = canPickFiles();
  const isSetup = mode === 'setup';

  useEffect(() => {
    if (!isOpen) return;
    setPreview(null);
    setPassword('');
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

  async function check(filePath) {
    setError('');
    setStep('checking');
    try {
      const result = isSetup ? await inspectSetupBackup(filePath) : await inspectBackup(filePath);
      setPreview(result);
      setStep('preview');
    } catch (err) {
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
      const result = isSetup ? await restoreSetupBackup(preview.file.path) : await restoreBackup(preview.file.path, password);
      onRestored?.(result);
    } catch (err) {
      setError(describeBackupError(err));
      setStep('preview');
    }
  }

  const busy = step === 'checking' || step === 'restoring';
  const close = busy ? () => {} : onClose;
  const takenAt = formatDateTime(preview?.file.createdAt || preview?.file.modifiedAt);
  const lastSale = formatDateTime(preview?.lastSaleAt);

  return (
    <Modal isOpen={isOpen} onClose={close} title="Restore a backup" size="md">
      <div className="space-y-4">
        {error && <Alert type="error" message={error} />}

        {step === 'choose' && (
          <div className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Choose a backup file (it ends in <strong>.db</strong>), for example from a USB drive or a OneDrive folder.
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

        {step === 'checking' && (
          <div className="flex items-center gap-3 py-6 text-slate-600 dark:text-slate-300">
            <Loader2 className="w-5 h-5 animate-spin" />
            Checking the backup…
          </div>
        )}

        {(step === 'preview' || step === 'restoring') && preview && (
          <div className="space-y-4">
            <div className="rounded-lg bg-slate-50 dark:bg-slate-900/40 p-4 text-sm">
              <dl className="grid grid-cols-3 gap-x-3 gap-y-2">
                <dt className="text-slate-500 dark:text-slate-400">Pharmacy</dt>
                <dd className="col-span-2 font-medium text-slate-900 dark:text-white">
                  {preview.organization?.name || 'Unknown'}
                </dd>
                <dt className="text-slate-500 dark:text-slate-400">Backup taken</dt>
                <dd className="col-span-2 text-slate-900 dark:text-white">
                  {takenAt || 'Unknown'}
                  {preview.file.kind && (
                    <span className="text-slate-500"> · {BACKUP_KIND_LABELS[preview.file.kind] || preview.file.kind}</span>
                  )}
                </dd>
                <dt className="text-slate-500 dark:text-slate-400">Last sale in it</dt>
                <dd className="col-span-2 text-slate-900 dark:text-white">{lastSale || 'No sales'}</dd>
                <dt className="text-slate-500 dark:text-slate-400">Contains</dt>
                <dd className="col-span-2 text-slate-900 dark:text-white">
                  {preview.counts.products.toLocaleString()} products, {preview.counts.customers.toLocaleString()} customers,{' '}
                  {preview.counts.sales.toLocaleString()} sales, {preview.counts.users.toLocaleString()} active users
                </dd>
                <dt className="text-slate-500 dark:text-slate-400">File</dt>
                <dd className="col-span-2 text-slate-600 dark:text-slate-300 break-all">
                  {preview.file.name} ({formatBytes(preview.file.sizeBytes)})
                </dd>
              </dl>
            </div>

            {preview.schema === 'older' && (
              <div className="flex gap-2 text-sm text-slate-600 dark:text-slate-300">
                <Info className="w-4 h-4 mt-0.5 flex-shrink-0" />
                This backup was made by an earlier version of Adurofie PMS. It will be updated after it is restored.
              </div>
            )}

            {!isSetup && preview.sameOrganization === false && (
              <Alert
                type="warning"
                title="This backup is from a different pharmacy"
                message={`It belongs to ${preview.organization?.name || 'another pharmacy'}. All data for ${preview.current?.organizationName || 'this pharmacy'} on this PC will be replaced by it.`}
              />
            )}

            {isSetup ? (
              <p className="text-sm text-slate-600 dark:text-slate-300">
                After restoring, sign in with a user name and password from the backup — the same ones you used on the old PC.
              </p>
            ) : (
              <>
                <div className="flex gap-3 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-900/20 p-4">
                  <AlertTriangle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
                  <div className="text-sm text-red-800 dark:text-red-200 space-y-1">
                    <p className="font-medium">All data on this PC will be replaced by this backup.</p>
                    <p>
                      Sales, stock changes and everything else recorded after {takenAt || 'the backup was taken'} will be removed.
                      A safety copy of the current data is kept first, so this can be undone. Everyone will need to sign in again.
                    </p>
                  </div>
                </div>
                <Input
                  label="Your password, to confirm"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && password && step === 'preview') restore();
                  }}
                />
              </>
            )}

            <div className="flex justify-between gap-3">
              <Button variant="ghost" onClick={() => { setStep('choose'); setPreview(null); }} disabled={busy}>
                Choose another backup
              </Button>
              <div className="flex gap-3">
                <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
                <Button
                  variant={isSetup ? 'primary' : 'danger'}
                  icon={step === 'restoring' ? Loader2 : ArchiveRestore}
                  onClick={restore}
                  disabled={busy || (!isSetup && !password)}
                >
                  {step === 'restoring' ? 'Restoring…' : isSetup ? 'Restore this backup' : 'Replace all data'}
                </Button>
              </div>
            </div>
            {step === 'restoring' && (
              <p className="text-xs text-slate-500 text-right">Don't close Adurofie PMS until this finishes.</p>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

export default RestoreBackupDialog;
