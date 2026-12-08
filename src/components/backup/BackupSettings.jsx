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
  Lock,
  RefreshCw,
  ShieldCheck,
  Undo2,
  Usb,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { Card, Button, Badge, Alert, Select, Input } from '@/components/common';
import RestoreBackupDialog from './RestoreBackupDialog';
import BackupPasswordCard from './BackupPasswordCard';
import AttachmentBackupCard from './AttachmentBackupCard';
import {
  getBackupStatus,
  runBackupNow,
  updateBackupSettings,
  chooseFolder,
  openFolder,
  canPickFiles,
  describeBackupError,
  describeLastClose,
  formatBytes,
  BACKUP_KIND_LABELS,
  SAFETY_COPY_DESCRIPTIONS,
  BACKUP_HEALTH_EVENT,
} from '@/services/backup';

const KIND_BADGES = { auto: 'primary', manual: 'success', 'pre-update': 'gray', 'pre-restore': 'warning' };
const CLOSE_LINE_COLOURS = {
  success: 'text-green-700 dark:text-green-300',
  info: 'text-slate-600 dark:text-slate-300',
  warning: 'text-amber-700 dark:text-amber-300',
  error: 'text-red-700 dark:text-red-300',
};
const KEEP_DAY_CHOICES = [7, 14, 30, 60, 90];
const LIST_LIMIT = 8;
const UNDO_DAYS = 7;

function when(value) {
  if (!value) return '';
  const date = new Date(value);
  return `${date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} (${formatDistanceToNow(date, { addSuffix: true })})`;
}

function intervalLabel(hours) {
  return hours === 24 ? 'Once a day (when Adurofie opens)' : `Every ${hours} hours`;
}

// Restores are refused on a PC that joined the cloud (owner's decision 2026-12-08)
function CloudJoinedNote() {
  return (
    <Alert
      type="info"
      title="Backups can't be restored on this PC"
      message="This PC sends its data to the Adurofie cloud, which has newer data than any backup: restoring one would put this PC behind the cloud. Backups are still made. If this PC's data is damaged, contact Adurofie support."
    />
  );
}

function BackupRow({ backup, onRestore, disabled }) {
  return (
    <li className="flex items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-medium text-slate-900 dark:text-white">
            {new Date(backup.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
          </span>
          <Badge variant={KIND_BADGES[backup.kind] || 'gray'} size="sm">
            {BACKUP_KIND_LABELS[backup.kind] || backup.kind}
          </Badge>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400 truncate" title={backup.path}>
          {SAFETY_COPY_DESCRIPTIONS[backup.kind] ? `${SAFETY_COPY_DESCRIPTIONS[backup.kind]} · ` : ''}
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
 * Settings > Backup & Restore. The backend decides whether the plan includes
 * backups (status.licensed); without it this shows what the plan is missing,
 * and still offers to undo a recent restore.
 */
export function BackupSettings({ onShowPlans }) {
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
      // Keep the banner above every page in step with what this tab shows
      window.dispatchEvent(new CustomEvent(BACKUP_HEALTH_EVENT, { detail: overview.health }));
    } catch (error) {
      setLoadError(describeBackupError(error, 'Could not load the backup status.'));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // While a backup runs in the background, check again until it finishes
  const backgroundJob = status?.running || status?.attachments?.bringingBack;
  useEffect(() => {
    if (!backgroundJob) return undefined;
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [backgroundJob, load]);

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
      toast.error(describeBackupError(error, 'The backup failed.'), { duration: 8000 });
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
      toast.error(describeBackupError(error, 'Could not save the backup settings.'), { duration: 8000 });
    } finally {
      setSaving(false);
      load();
    }
  }

  function changeKeepDays(days) {
    if (days < status.settings.keepDays) {
      const ok = window.confirm(`Daily backups on this PC older than ${days} days will be deleted now. Continue?`);
      if (!ok) return;
    }
    save({ keepDays: days });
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
    // The restore signed everyone out; start the app again from the login page
    localStorage.removeItem('auth_token');
    window.location.reload();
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

  const { settings, backups, safetyCopies, licensed, health, storage, lastRestore, mirror } = status;
  const newest = backups[0] || null;
  const running = Boolean(status.running) || backingUp;
  // A PC that joined the cloud never goes back to a backup (the backend refuses it)
  const cloudJoined = Boolean(status.cloudJoined);
  const restoreOff = running || cloudJoined;
  const nextDue = status.nextDueAt ? new Date(status.nextDueAt) : null;
  const visibleBackups = showAll ? backups : backups.slice(0, LIST_LIMIT);
  const recentRestore =
    lastRestore && Date.now() - new Date(lastRestore.at).getTime() < UNDO_DAYS * 24 * 3600 * 1000 && lastRestore.safetyCopy
      ? lastRestore
      : null;
  const undoAvailable = recentRestore && safetyCopies.some((c) => c.path === recentRestore.safetyCopy.path);
  // "Also back up when Adurofie closes" works only with automatic backups on
  const backsUpOnClose = settings.automatic && settings.onClose !== false;
  const lastCloseLine = backsUpOnClose ? describeLastClose(status.lastClose, when) : null;

  const restoreDialog = (
    <RestoreBackupDialog
      isOpen={restoreOpen}
      mode="settings"
      initialPath={restorePath}
      defaultFolder={settings.mirrorFolder || status.folders.backups}
      onClose={() => setRestoreOpen(false)}
      onRestored={handleRestored}
    />
  );

  const undoBanner = undoAvailable && (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <Undo2 className="w-5 h-5 text-amber-600 mt-0.5 flex-shrink-0" />
          <p className="text-sm text-slate-700 dark:text-slate-200">
            A backup ({recentRestore.from.name}) was restored {when(recentRestore.at)}
            {recentRestore.by ? ` by ${recentRestore.by}` : ''}. If it was the wrong one, you can put back the data from just before.
          </p>
        </div>
        <Button variant="secondary" icon={Undo2} onClick={() => startRestore(recentRestore.safetyCopy.path)} disabled={restoreOff}>
          Undo this restore
        </Button>
      </div>
    </Card>
  );

  if (!licensed) {
    return (
      <div className="space-y-6">
        {undoBanner}
        <Card>
          <div className="bg-gradient-to-r from-teal-50 to-cyan-50 dark:from-slate-800 dark:to-slate-700 rounded-lg p-8 text-center">
            <div className="w-16 h-16 bg-teal-100 dark:bg-teal-900 rounded-full flex items-center justify-center mx-auto mb-4">
              <Lock className="w-8 h-8 text-teal-600 dark:text-teal-400" />
            </div>
            <h3 className="text-xl font-semibold text-slate-900 dark:text-white mb-2">Backups aren&apos;t included in your plan</h3>
            <p className="text-slate-600 dark:text-slate-300 mb-3 max-w-xl mx-auto">
              With backups, Adurofie saves a checked copy of all your data every few hours while it is open, can keep a second
              copy on a USB drive, network folder or OneDrive/Google Drive folder, and lets you restore it on this PC or a new one.
            </p>
            <p className="text-sm text-slate-500 dark:text-slate-400 mb-6 max-w-xl mx-auto">
              Right now nothing is backed up. If this PC&apos;s disk fails, or the PC is lost or stolen, your sales, stock and
              customer records can&apos;t be recovered.
              {backups.length > 0 && ` ${backups.length} backup${backups.length === 1 ? '' : 's'} made earlier ${backups.length === 1 ? 'is' : 'are'} still on this PC.`}
            </p>
            <Button variant="primary" onClick={onShowPlans}>See plans</Button>
          </div>
        </Card>
        {restoreDialog}
      </div>
    );
  }

  const healthBox =
    health.state === 'damaged' ? (
      <Alert
        type="error"
        title="Adurofie found a problem in its database"
        message={`Don't delete anything, and contact Adurofie support.${health.newestBackupAt ? ` Your newest good backup is from ${when(health.newestBackupAt)}.` : ''}`}
      />
    ) : health.state === 'failed' ? (
      <Alert type="error" title="The last backup failed" message={`${health.reasons[0]?.message || ''} Use "Back up now" to try again.`} />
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
    );
  const otherReasons = health.reasons.filter(
    (r) => !['AUTOMATIC_OFF'].includes(r.code) && !(['failed', 'damaged'].includes(health.state) && r === health.reasons[0]) && !(r.code === 'STALE' && !newest)
  );

  return (
    <div className="space-y-6">
      {undoBanner}

      {/* Status */}
      <Card title="Backups" subtitle="Complete copies of this PC's data, checked after every backup">
        <div className="space-y-4">
          {healthBox}
          {otherReasons.map((reason) => (
            <Alert key={reason.code} type="warning" message={reason.message} />
          ))}
          {(status.notices || []).slice(0, 2).map((notice) => (
            <Alert key={`${notice.code}-${notice.at}`} type="info" message={`${notice.message} (${when(notice.at)})`} />
          ))}

          {settings.automatic && nextDue && (
            <p className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
              <Clock className="w-4 h-4" />
              Next automatic backup: {nextDue <= new Date() ? 'in the next few minutes' : when(nextDue)}
            </p>
          )}

          <div className="flex flex-wrap gap-3">
            <Button variant="primary" icon={running ? Loader2 : DatabaseBackup} onClick={backUpNow} disabled={running}>
              {running ? 'Backing up…' : 'Back up now'}
            </Button>
            {pickers && (
              <Button variant="secondary" icon={FolderOpen} onClick={() => openFolder(status.folders.backups)}>
                Open backups folder
              </Button>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 break-all">
            Saved in {status.folders.backups}. Backups on this PC use {formatBytes(storage.backupsBytes)}
            {storage.freeBytes !== null ? `; the drive has ${formatBytes(storage.freeBytes)} free` : ''}.
          </p>
        </div>
      </Card>

      {/* Schedule */}
      <Card
        title="Automatic backups"
        subtitle={backsUpOnClose ? 'Made in the background while Adurofie PMS is open, and when it closes' : 'Made in the background while Adurofie PMS is open'}
      >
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
              disabled={saving}
              onChange={(e) => save({ automatic: e.target.checked }, e.target.checked ? 'Automatic backups turned on' : 'Automatic backups turned off')}
            />
          </label>
          <label
            className={`flex items-center justify-between gap-4 p-4 bg-slate-50 dark:bg-slate-800 rounded-lg ${settings.automatic ? 'cursor-pointer' : 'opacity-60'}`}
          >
            <div>
              <p className="font-medium text-slate-900 dark:text-white">Also back up when Adurofie closes</p>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                {settings.automatic
                  ? 'Skipped if nothing was saved since the last backup. Close Adurofie before you switch off the PC, so the day\'s last sales are backed up.'
                  : 'Turn on automatic backups to use this.'}
              </p>
              {lastCloseLine && (
                <p className={`text-sm mt-1 ${CLOSE_LINE_COLOURS[lastCloseLine.tone]}`}>{lastCloseLine.text}</p>
              )}
            </div>
            <input
              type="checkbox"
              className="w-5 h-5 text-blue-600 rounded"
              aria-label="Also back up when Adurofie closes"
              checked={backsUpOnClose}
              disabled={saving || !settings.automatic}
              onChange={(e) =>
                save({ onClose: e.target.checked }, e.target.checked ? 'Adurofie will back up when it closes' : 'Adurofie won\'t back up when it closes')
              }
            />
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Select
              label="How often (while Adurofie is open)"
              value={String(settings.intervalHours)}
              onChange={(e) => save({ intervalHours: Number(e.target.value) })}
              options={status.choices.intervalHours.map((hours) => ({ value: String(hours), label: intervalLabel(hours) }))}
            />
            <Select
              label="Keep one backup a day for"
              value={String(settings.keepDays)}
              onChange={(e) => changeKeepDays(Number(e.target.value))}
              options={[...new Set([...KEEP_DAY_CHOICES, settings.keepDays])]
                .sort((a, b) => a - b)
                .map((days) => ({ value: String(days), label: `${days} days` }))}
            />
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Every automatic backup from the last day is kept, then one a day. The last 10 manual backups are kept. Older backups
            are deleted automatically, here and in the extra copy folder.
          </p>
        </div>
      </Card>

      {/* Backup password: copies on another drive are encrypted with it */}
      <BackupPasswordCard encryption={status.encryption} onChanged={load} />

      {/* Extra copy */}
      <Card title="Copy to another drive" subtitle="Protects your data if this PC is stolen or its disk fails">
        <div className="space-y-4">
          {!status.encryption?.passwordSet && (
            <div className="flex gap-3 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 p-4 text-sm text-amber-900 dark:text-amber-100" data-testid="mirror-needs-password">
              <Lock className="w-5 h-5 flex-shrink-0" />
              <p>Set a backup password above first: copies on another drive are encrypted with it, and none is made until then.</p>
            </div>
          )}
          {settings.mirrorFolder ? (
            <div className="flex items-start gap-3 p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
              <Usb className="w-5 h-5 text-slate-500 mt-0.5 flex-shrink-0" />
              <div className="min-w-0 text-sm space-y-1">
                <p className="font-medium text-slate-900 dark:text-white break-all">{settings.mirrorFolder}</p>
                {status.lastMirror && status.lastMirror.folder === settings.mirrorFolder && !status.lastMirror.ok ? (
                  <p className="text-red-700 dark:text-red-300">
                    Last copy failed {when(status.lastMirror.at)}: {status.lastMirror.error}
                  </p>
                ) : mirror?.newestCopyAt ? (
                  <p className="text-green-700 dark:text-green-300">Newest copy there: {when(mirror.newestCopyAt)}</p>
                ) : (
                  <p className="text-slate-600 dark:text-slate-300">The next backup will be copied here.</p>
                )}
                <p className="text-slate-500 dark:text-slate-400">
                  Every &quot;Back up now&quot; is copied here, an automatic backup at most every 6 hours, and the backup when
                  Adurofie closes if the newest copy here is over an hour old. The newest backups and one a day for a week are
                  kept. A USB drive is brought up to date within 10 minutes of plugging it in.
                </p>
                {mirror?.sameDrive && (
                  <p className="text-amber-700 dark:text-amber-300">
                    This folder is on the same drive as Adurofie&apos;s data. If that drive fails, both copies are lost. Choose a USB
                    drive, a network folder, or a OneDrive or Google Drive folder.
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div className="flex gap-3 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 p-4 text-sm text-amber-900 dark:text-amber-100">
              <AlertTriangle className="w-5 h-5 flex-shrink-0" />
              <p>
                Backups are only on this PC. Choose a USB drive, a network folder, or a OneDrive or Google Drive folder, and backups
                will also be copied there.
              </p>
            </div>
          )}

          {pickers ? (
            <div className="flex flex-wrap gap-3">
              <Button variant="secondary" icon={HardDrive} onClick={pickMirrorFolder} disabled={saving || !status.encryption?.passwordSet}>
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
              <Button variant="secondary" onClick={() => save({ mirrorFolder: typedFolder.trim() || null }, 'Saved')} disabled={saving || !status.encryption?.passwordSet}>
                Save
              </Button>
            </div>
          )}
        </div>
      </Card>

      {/* Photos and scans: their own backup track */}
      <AttachmentBackupCard
        attachments={status.attachments}
        mirrorFolder={settings.mirrorFolder}
        defaultFolder={settings.mirrorFolder || status.folders.backups}
        onChanged={load}
      />

      {/* Restore */}
      <Card title="Restore" subtitle="Replace all data on this PC with a backup">
        <div className="space-y-2">
          {cloudJoined && <CloudJoinedNote />}
          {backups.length ? (
            <ul className="divide-y divide-slate-200 dark:divide-slate-700">
              {visibleBackups.map((backup) => (
                <BackupRow key={backup.path} backup={backup} onRestore={startRestore} disabled={restoreOff} />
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
            <Button variant="secondary" icon={FileUp} onClick={() => startRestore(null)} disabled={restoreOff}>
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
                <BackupRow key={backup.path} backup={backup} onRestore={startRestore} disabled={restoreOff} />
              ))}
            </ul>
          )}
        </Card>
      )}

      {restoreDialog}
    </div>
  );
}

export default BackupSettings;
