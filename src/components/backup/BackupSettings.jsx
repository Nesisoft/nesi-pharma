import React, { useCallback, useEffect, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import {
  AlertTriangle,
  ArchiveRestore,
  CheckCircle,
  ChevronDown,
  ChevronRight,
  Clock,
  DatabaseBackup,
  FileUp,
  FolderOpen,
  HardDrive,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Usb,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { Card, Button, Badge, Alert, Select, Input } from '@/components/common';
import RestoreBackupDialog from './RestoreBackupDialog';
import {
  getBackupStatus,
  runBackupNow,
  updateBackupSettings,
  chooseFolder,
  openFolder,
  canPickFiles,
  describeBackupError,
  formatBytes,
  BACKUP_KIND_LABELS,
} from '@/services/backup';

const KIND_BADGES = { auto: 'primary', manual: 'success', 'pre-update': 'gray', 'pre-restore': 'warning' };
const KEEP_DAY_CHOICES = [7, 14, 30, 60, 90];
const LIST_LIMIT = 8;

function when(value) {
  if (!value) return '';
  const date = new Date(value);
  return `${date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} (${formatDistanceToNow(date, { addSuffix: true })})`;
}

function BackupRow({ backup, onRestore, disabled }) {
  return (
    <li className="flex items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="font-medium text-slate-900 dark:text-white">
            {new Date(backup.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
          </span>
          <Badge variant={KIND_BADGES[backup.kind] || 'gray'} size="sm">
            {BACKUP_KIND_LABELS[backup.kind] || backup.kind}
          </Badge>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400 truncate" title={backup.path}>
          {backup.name} · {formatBytes(backup.sizeBytes)}
        </p>
      </div>
      <Button variant="secondary" size="sm" icon={ArchiveRestore} onClick={() => onRestore(backup.path)} disabled={disabled}>
        Restore
      </Button>
    </li>
  );
}

/**
 * Settings > Backup & Restore (paid tiers; Settings shows the upgrade card
 * otherwise)
 */
export function BackupSettings() {
  const [status, setStatus] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [backingUp, setBackingUp] = useState(false);
  const [saving, setSaving] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [restorePath, setRestorePath] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const [showSafety, setShowSafety] = useState(false);
  const [typedFolder, setTypedFolder] = useState('');
  const pickers = canPickFiles();

  const load = useCallback(async () => {
    try {
      const overview = await getBackupStatus();
      setStatus(overview);
      setTypedFolder(overview.settings.mirrorFolder || '');
      setLoadError('');
    } catch (error) {
      setLoadError(describeBackupError(error, 'Could not load the backup status.'));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function backUpNow() {
    setBackingUp(true);
    try {
      const result = await runBackupNow();
      if (result.mirror && !result.mirror.ok) {
        toast.error(`Backup saved on this PC, but the extra copy failed: ${result.mirror.error}`, { duration: 8000 });
      } else {
        toast.success('Backup created');
      }
    } catch (error) {
      toast.error(describeBackupError(error, 'The backup failed.'));
    } finally {
      setBackingUp(false);
      load();
    }
  }

  async function save(changes, message) {
    setSaving(true);
    try {
      await updateBackupSettings(changes);
      if (message) toast.success(message);
    } catch (error) {
      toast.error(describeBackupError(error, 'Could not save the backup settings.'));
    } finally {
      setSaving(false);
      load();
    }
  }

  async function pickMirrorFolder() {
    const folder = await chooseFolder({ title: 'Choose where to copy backups', defaultPath: status?.settings.mirrorFolder || undefined });
    if (folder) {
      await save({ mirrorFolder: folder }, 'Backups will also be copied to that folder');
    }
  }

  function startRestore(path = null) {
    setRestorePath(path);
    setRestoreOpen(true);
  }

  function handleRestored() {
    setRestoreOpen(false);
    toast.success('Backup restored. Please sign in again.', { duration: 6000 });
    // The restore signed everyone out; start the app again from the login page
    localStorage.removeItem('auth_token');
    setTimeout(() => window.location.reload(), 1200);
  }

  if (loadError) {
    return (
      <Card title="Backup & Restore">
        <div className="space-y-4">
          <Alert type="error" message={loadError} />
          <Button variant="secondary" icon={RefreshCw} onClick={load}>Try again</Button>
        </div>
      </Card>
    );
  }

  if (!status) {
    return (
      <Card title="Backup & Restore">
        <div className="flex items-center gap-3 text-slate-600 dark:text-slate-300">
          <Loader2 className="w-5 h-5 animate-spin" /> Loading…
        </div>
      </Card>
    );
  }

  const { settings, backups, safetyCopies, lastFailure, lastMirror, licensed } = status;
  const newest = backups[0] || null;
  const failedSinceLastBackup = lastFailure && (!newest || new Date(lastFailure.at) > new Date(newest.createdAt));
  const running = Boolean(status.running) || backingUp;
  const mirrorResult = lastMirror && lastMirror.folder === settings.mirrorFolder ? lastMirror : null;
  const nextDue = status.nextDueAt ? new Date(status.nextDueAt) : null;
  const visibleBackups = showAll ? backups : backups.slice(0, LIST_LIMIT);

  return (
    <div className="space-y-6">
      {!licensed && (
        <Alert
          type="warning"
          message="Your licence doesn't include backups, so no new backups are being made. Activate a Standard, Professional or Enterprise licence to turn them on."
        />
      )}

      {/* Status */}
      <Card title="Backups" subtitle="Complete copies of this PC's data, checked after every backup">
        <div className="space-y-4">
          {failedSinceLastBackup ? (
            <Alert
              type="error"
              title="The last backup failed"
              message={`${lastFailure.message} (${when(lastFailure.at)}). Use "Back up now" to try again.`}
            />
          ) : newest ? (
            <div className="flex items-start gap-3 rounded-lg bg-green-50 dark:bg-green-900/20 p-4">
              <CheckCircle className="w-5 h-5 text-green-600 mt-0.5 flex-shrink-0" />
              <div className="text-sm">
                <p className="font-medium text-green-900 dark:text-green-100">Last backup: {when(newest.createdAt)}</p>
                <p className="text-green-800 dark:text-green-200">
                  {BACKUP_KIND_LABELS[newest.kind]} backup, {formatBytes(newest.sizeBytes)}
                </p>
              </div>
            </div>
          ) : (
            <Alert type="warning" message={'No backup has been made on this PC yet. Use "Back up now" to make the first one.'} />
          )}

          {settings.automatic && licensed && nextDue && (
            <p className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
              <Clock className="w-4 h-4" />
              Next automatic backup:{' '}
              {nextDue <= new Date() ? 'in the next few minutes' : when(nextDue)}
            </p>
          )}

          <div className="flex flex-wrap gap-3">
            <Button
              variant="primary"
              icon={running ? Loader2 : DatabaseBackup}
              onClick={backUpNow}
              disabled={running || !licensed}
            >
              {running ? 'Backing up…' : 'Back up now'}
            </Button>
            {pickers && (
              <Button variant="secondary" icon={FolderOpen} onClick={() => openFolder(status.folders.backups)}>
                Open backups folder
              </Button>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 break-all">Saved in {status.folders.backups}</p>
        </div>
      </Card>

      {/* Schedule */}
      <Card title="Automatic backups" subtitle="Made in the background while Adurofie PMS is open">
        <div className="space-y-4">
          <label className="flex items-center justify-between gap-4 p-4 bg-slate-50 dark:bg-slate-800 rounded-lg cursor-pointer">
            <div>
              <p className="font-medium text-slate-900 dark:text-white">Back up automatically</p>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                If the PC was switched off, a backup is made a few minutes after the app opens.
              </p>
            </div>
            <input
              type="checkbox"
              className="w-5 h-5 text-blue-600 rounded"
              checked={settings.automatic}
              disabled={saving || !licensed}
              onChange={(e) => save({ automatic: e.target.checked }, e.target.checked ? 'Automatic backups turned on' : 'Automatic backups turned off')}
            />
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Select
              label="Back up every"
              value={String(settings.intervalHours)}
              onChange={(e) => save({ intervalHours: Number(e.target.value) })}
              options={status.choices.intervalHours.map((hours) => ({ value: String(hours), label: `${hours} hours` }))}
            />
            <Select
              label="Keep one backup a day for"
              value={String(settings.keepDays)}
              onChange={(e) => save({ keepDays: Number(e.target.value) })}
              options={[...new Set([...KEEP_DAY_CHOICES, settings.keepDays])]
                .sort((a, b) => a - b)
                .map((days) => ({ value: String(days), label: `${days} days` }))}
            />
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Every automatic backup from the last two days is kept, then one a day. Manual backups: the last 10 are kept.
          </p>
        </div>
      </Card>

      {/* Extra copy */}
      <Card title="Copy to another drive" subtitle="Protects your data if this PC is stolen or its disk fails">
        <div className="space-y-4">
          {settings.mirrorFolder ? (
            <div className="flex items-start gap-3 p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
              <Usb className="w-5 h-5 text-slate-500 mt-0.5 flex-shrink-0" />
              <div className="min-w-0 text-sm">
                <p className="font-medium text-slate-900 dark:text-white break-all">{settings.mirrorFolder}</p>
                {mirrorResult ? (
                  mirrorResult.ok ? (
                    <p className="text-green-700 dark:text-green-300">Last copy: {when(mirrorResult.at)}</p>
                  ) : (
                    <p className="text-red-700 dark:text-red-300">
                      Last copy failed {when(mirrorResult.at)}: {mirrorResult.error}
                    </p>
                  )
                ) : (
                  <p className="text-slate-600 dark:text-slate-300">The next backup will be copied here.</p>
                )}
              </div>
            </div>
          ) : (
            <div className="flex gap-3 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 p-4 text-sm text-amber-900 dark:text-amber-100">
              <AlertTriangle className="w-5 h-5 flex-shrink-0" />
              <p>
                Backups are only on this PC. Choose a USB drive, a network folder, or a OneDrive or Google Drive folder, and each
                backup will also be copied there.
              </p>
            </div>
          )}

          {pickers ? (
            <div className="flex flex-wrap gap-3">
              <Button variant="secondary" icon={HardDrive} onClick={pickMirrorFolder} disabled={saving || !licensed}>
                {settings.mirrorFolder ? 'Change folder…' : 'Choose folder…'}
              </Button>
              {settings.mirrorFolder && (
                <Button variant="ghost" onClick={() => save({ mirrorFolder: null }, 'Backups are no longer copied to that folder')} disabled={saving}>
                  Stop copying
                </Button>
              )}
            </div>
          ) : (
            <div className="flex gap-2 items-end">
              <div className="flex-1">
                <Input label="Folder (full path)" value={typedFolder} onChange={(e) => setTypedFolder(e.target.value)} />
              </div>
              <Button variant="secondary" onClick={() => save({ mirrorFolder: typedFolder.trim() || null }, 'Saved')} disabled={saving || !licensed}>
                Save
              </Button>
            </div>
          )}
        </div>
      </Card>

      {/* Restore */}
      <Card title="Restore" subtitle="Replace all data on this PC with a backup">
        <div className="space-y-2">
          {backups.length ? (
            <ul className="divide-y divide-slate-200 dark:divide-slate-700">
              {visibleBackups.map((backup) => (
                <BackupRow key={backup.path} backup={backup} onRestore={startRestore} disabled={running || !licensed} />
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-600 dark:text-slate-300">There are no backups on this PC yet.</p>
          )}
          {backups.length > LIST_LIMIT && (
            <button type="button" className="text-sm text-blue-600 hover:underline" onClick={() => setShowAll(!showAll)}>
              {showAll ? 'Show fewer' : `Show all ${backups.length} backups`}
            </button>
          )}
          <div className="pt-2">
            <Button variant="secondary" icon={FileUp} onClick={() => startRestore(null)} disabled={running || !licensed}>
              Restore from another file…
            </Button>
          </div>
        </div>
      </Card>

      {/* Safety copies */}
      {safetyCopies.length > 0 && (
        <Card>
          <button type="button" className="w-full flex items-center justify-between text-left" onClick={() => setShowSafety(!showSafety)}>
            <span className="flex items-center gap-3">
              <ShieldCheck className="w-5 h-5 text-slate-500" />
              <span>
                <span className="block font-medium text-slate-900 dark:text-white">Safety copies ({safetyCopies.length})</span>
                <span className="block text-sm text-slate-600 dark:text-slate-300">
                  Made automatically before an update or a restore, to undo it if needed
                </span>
              </span>
            </span>
            {showSafety ? <ChevronDown className="w-5 h-5" /> : <ChevronRight className="w-5 h-5" />}
          </button>
          {showSafety && (
            <ul className="mt-2 divide-y divide-slate-200 dark:divide-slate-700">
              {safetyCopies.map((backup) => (
                <BackupRow key={backup.path} backup={backup} onRestore={startRestore} disabled={running || !licensed} />
              ))}
            </ul>
          )}
        </Card>
      )}

      <RestoreBackupDialog
        isOpen={restoreOpen}
        mode="settings"
        initialPath={restorePath}
        defaultFolder={settings.mirrorFolder || status.folders.backups}
        onClose={() => setRestoreOpen(false)}
        onRestored={handleRestored}
      />
    </div>
  );
}

export default BackupSettings;
