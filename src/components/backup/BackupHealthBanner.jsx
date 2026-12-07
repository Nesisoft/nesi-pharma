import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, X } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { getBackupStatus, BACKUP_HEALTH_EVENT } from '@/services/backup';
import { isTill } from '@/services/mainPc';
import { isCloud } from '@/api/cloud';

const CHECK_EVERY_MS = 30 * 60 * 1000;
const DISMISS_KEY = 'backup_banner_dismissed_on';

function today() {
  return new Date().toISOString().slice(0, 10);
}

function message(health) {
  const first = health.reasons[0];
  switch (health.state) {
    case 'damaged':
      return 'Adurofie found a problem in its database while making a backup. Don\'t delete anything, and contact Adurofie support.';
    case 'failed':
      return `Backups need attention: the last backup failed. ${first?.message || ''}`;
    case 'off':
      return 'Automatic backups are turned off.';
    case 'warning':
      return first?.message || 'Backups need attention.';
    default:
      return null;
  }
}

/**
 * A slim banner above every page, for people who manage backups, when
 * backups have stopped working. Otherwise a failure would only show inside
 * Settings > Backup & Restore, where nobody looks.
 */
export function BackupHealthBanner() {
  const { hasPermission } = useAuth();
  const navigate = useNavigate();
  const [health, setHealth] = useState(null);
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(DISMISS_KEY) === today();
    } catch {
      return false;
    }
  });
  // A PC using the main PC's data, and the cloud, have no backups: they are
  // the main PC's
  const allowed = hasPermission('settings.manage_backups') && !isTill() && !isCloud();

  useEffect(() => {
    if (!allowed) return undefined;
    let cancelled = false;
    const check = async () => {
      try {
        const status = await getBackupStatus();
        if (!cancelled) setHealth(status.health);
      } catch {
        // The banner is a hint; the Settings page shows errors
      }
    };
    check();
    const timer = setInterval(check, CHECK_EVERY_MS);
    const onFreshStatus = (event) => setHealth(event.detail);
    window.addEventListener(BACKUP_HEALTH_EVENT, onFreshStatus);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener(BACKUP_HEALTH_EVENT, onFreshStatus);
    };
  }, [allowed]);

  const text = health ? message(health) : null;
  // A damaged database can't be dismissed
  if (!allowed || !text || (dismissed && health.state !== 'damaged')) {
    return null;
  }
  const severe = health.state === 'damaged' || health.state === 'failed';

  return (
    <div
      role="alert"
      className={`flex items-center gap-3 px-6 py-2 text-sm border-b ${
        severe
          ? 'bg-red-50 border-red-200 text-red-900 dark:bg-red-900/30 dark:border-red-800 dark:text-red-100'
          : 'bg-amber-50 border-amber-200 text-amber-900 dark:bg-amber-900/30 dark:border-amber-800 dark:text-amber-100'
      }`}
    >
      <AlertTriangle className="w-4 h-4 flex-shrink-0" />
      <p className="flex-1">{text}</p>
      <button type="button" className="font-medium underline whitespace-nowrap" onClick={() => navigate('/settings?tab=backup')}>
        Open backup settings
      </button>
      {health.state !== 'damaged' && (
        <button
          type="button"
          aria-label="Hide until tomorrow"
          className="p-1 rounded hover:bg-black/5"
          onClick={() => {
            try {
              localStorage.setItem(DISMISS_KEY, today());
            } catch {
              // ignore
            }
            setDismissed(true);
          }}
        >
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}

export default BackupHealthBanner;
