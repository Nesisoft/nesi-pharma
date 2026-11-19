import React, { useEffect, useState } from 'react';
import { Download, RefreshCw, AlertTriangle } from 'lucide-react';

/**
 * Where an app update is, at the top of the window: downloading (with how
 * far it has got), ready to install, or failed. The download runs in the
 * background after the "Update Available" question; before, only the
 * taskbar button showed it, so people thought nothing was happening and
 * checked again. The state comes from electron/updateFlow.js through the
 * preload (onUpdaterEvent / getUpdateState). Nothing is shown outside the
 * desktop app or while no update is under way.
 */
export const UpdateBar = () => {
  const [update, setUpdate] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.electronAPI : null;
    if (!api?.onUpdaterEvent) return undefined;
    let active = true;
    // The window may have (re)loaded while a download was running
    api.getUpdateState?.()
      .then((state) => {
        if (active && state) setUpdate(state);
      })
      .catch(() => {});
    const stop = api.onUpdaterEvent((event) => {
      if (event?.type === 'state') {
        const { type: _type, ...state } = event;
        setUpdate(state);
      }
    });
    return () => {
      active = false;
      if (typeof stop === 'function') stop();
    };
  }, []);

  if (!update || update.phase === 'idle') return null;

  const run = async (action) => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  if (update.phase === 'downloading') {
    const percent = Math.max(0, Math.min(100, Math.round(update.percent || 0)));
    return (
      <div role="status" className="bg-blue-50 dark:bg-blue-900/30 border-b border-blue-200 dark:border-blue-800 px-6 py-2 text-sm text-blue-900 dark:text-blue-100">
        <div className="flex items-center gap-2">
          <Download className="w-4 h-4 flex-shrink-0" />
          <span>
            Downloading Adurofie {update.version}: {percent}%. You can keep working; Adurofie tells you when it is ready to install.
          </span>
        </div>
        <div className="mt-1.5 h-1.5 rounded bg-blue-100 dark:bg-blue-950 overflow-hidden" aria-hidden="true">
          <div className="h-full bg-blue-600 transition-all" style={{ width: `${percent}%` }} />
        </div>
      </div>
    );
  }

  if (update.phase === 'downloaded') {
    return (
      <div role="status" className="flex items-center gap-3 bg-green-50 dark:bg-green-900/30 border-b border-green-200 dark:border-green-800 px-6 py-2 text-sm text-green-900 dark:text-green-100">
        <RefreshCw className="w-4 h-4 flex-shrink-0" />
        <span className="flex-1">Adurofie {update.version} is ready to install. It restarts to apply the update.</span>
        <button
          type="button"
          disabled={busy}
          onClick={() => run(() => window.electronAPI.installUpdate())}
          className="px-3 py-1 rounded-md bg-green-600 text-white text-sm font-medium hover:bg-green-700 disabled:opacity-50"
        >
          Restart now
        </button>
      </div>
    );
  }

  // failed
  return (
    <div role="alert" className="flex items-center gap-3 bg-amber-50 dark:bg-amber-900/30 border-b border-amber-200 dark:border-amber-800 px-6 py-2 text-sm text-amber-900 dark:text-amber-100">
      <AlertTriangle className="w-4 h-4 flex-shrink-0" />
      <span className="flex-1">
        The update to Adurofie {update.version} could not be downloaded{update.message ? `: ${update.message}` : '.'}
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={() => run(() => window.electronAPI.downloadUpdate())}
        className="px-3 py-1 rounded-md bg-amber-600 text-white text-sm font-medium hover:bg-amber-700 disabled:opacity-50"
      >
        Try again
      </button>
    </div>
  );
};

export default UpdateBar;
