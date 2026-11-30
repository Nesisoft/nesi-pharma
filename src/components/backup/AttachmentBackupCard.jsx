import React, { useState } from 'react';
import { Image, FolderOpen, Loader2, RotateCcw } from 'lucide-react';
import toast from 'react-hot-toast';
import { Card, Button, Alert, Input } from '@/components/common';
import {
  bringBackAttachments,
  chooseFolder,
  canPickFiles,
  describeAttachments,
  describeBackupError,
  needsBackupPassword,
} from '@/services/backup';

/**
 * Settings > Backup & Restore: the photos and scans (1.5.0), kept as files
 * beside the data with a backup track of their own. Shows how many there
 * are, whether the extra folder has them all, and brings back the ones this
 * PC is missing (after a restore on a new PC) from a backup folder.
 */
export default function AttachmentBackupCard({ attachments, mirrorFolder, defaultFolder, onChanged }) {
  const [folder, setFolder] = useState('');
  const [backupPassword, setBackupPassword] = useState('');
  const [askPassword, setAskPassword] = useState(false);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState('');
  const pickers = canPickFiles();

  if (!attachments || (attachments.files === 0 && attachments.missingOnThisPc === 0)) return null;
  const lines = describeAttachments(attachments, mirrorFolder);
  const busy = working || attachments.bringingBack;

  async function pickFolder() {
    const chosen = await chooseFolder({ title: 'Choose the folder with the backups', defaultPath: folder || defaultFolder || undefined });
    if (chosen) setFolder(chosen);
  }

  async function bringBack() {
    setWorking(true);
    setProblem('');
    try {
      const result = await bringBackAttachments({ folder: folder.trim() || null, backupPassword: backupPassword || null });
      if (needsBackupPassword(result)) {
        setAskPassword(true);
        setProblem(result.message);
      } else if (result.missing > 0) {
        setProblem(`${result.restored} brought back; ${result.missing} still missing. Choose the folder that has them (the USB drive, or the old PC's data folder).`);
      } else {
        toast.success(result.restored === 1 ? '1 photo brought back' : `${result.restored} photos brought back`);
        setBackupPassword('');
        setAskPassword(false);
      }
    } catch (error) {
      setProblem(describeBackupError(error, 'Could not bring the photos back.'));
    } finally {
      setWorking(false);
      onChanged?.();
    }
  }

  return (
    <Card title="Photos and scans" subtitle="Prescription scans, product photos and the receipt logo: kept beside the data, with backups of their own">
      <div className="space-y-3 text-sm" data-testid="attachment-backups">
        {lines.stored && (
          <p className="flex items-center gap-2 text-slate-700 dark:text-slate-200">
            <Image className="w-4 h-4 flex-shrink-0" /> {lines.stored}
          </p>
        )}
        {lines.copies && <p className="text-slate-600 dark:text-slate-300 break-all">{lines.copies}</p>}
        {attachments.bringingBack && (
          <p className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
            <Loader2 className="w-4 h-4 animate-spin" /> Bringing photos back from the backup folder…
          </p>
        )}
        {lines.missing && (
          <div className="space-y-3 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 p-4">
            <p className="text-amber-900 dark:text-amber-100">{lines.missing}</p>
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex-1 min-w-[16rem]">
                <Input
                  label="Backup folder (blank: the extra folder, or where the restore came from)"
                  value={folder}
                  onChange={(e) => setFolder(e.target.value)}
                  placeholder={'E:\\Adurofie backups'}
                />
              </div>
              {pickers && (
                <Button variant="secondary" icon={FolderOpen} onClick={pickFolder} disabled={busy}>
                  Choose…
                </Button>
              )}
            </div>
            {askPassword && (
              <Input
                label="Backup password or recovery key (of the PC that made the copies)"
                type="password"
                autoComplete="off"
                value={backupPassword}
                onChange={(e) => setBackupPassword(e.target.value)}
              />
            )}
            {problem && <Alert type="warning" message={problem} />}
            <Button variant="primary" icon={busy ? Loader2 : RotateCcw} onClick={bringBack} disabled={busy}>
              {busy ? 'Bringing back…' : 'Bring Back Photos'}
            </Button>
          </div>
        )}
        {attachments.lastBringBack?.restored > 0 && !lines.missing && (
          <p className="text-green-700 dark:text-green-300">
            {attachments.lastBringBack.restored} photo(s) brought back on {new Date(attachments.lastBringBack.at).toLocaleString()}.
          </p>
        )}
      </div>
    </Card>
  );
}
