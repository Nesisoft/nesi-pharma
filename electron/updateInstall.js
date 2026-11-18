/**
 * Installing a downloaded update ("Restart Now"), and the window the updater
 * talks to. No Electron API here, so Vitest can test it
 * (src/config/__tests__/updateInstall.test.js); electron/updater.js uses it.
 */

export const UPDATE_POSTPONED_FOR_RESTORE = {
  title: 'Update postponed',
  message: 'The update will be installed the next time Adurofie closes.',
  detail:
    'A backup is being restored. Installing the update now would stop the restore, so Adurofie installs the update ' +
    'when it next closes instead.',
};

/**
 * Install now unless a restore is running: the installer stops Adurofie and
 * its backend about a second after it starts, which would cut the restore
 * off. autoInstallOnAppQuit installs it at the next close instead.
 *
 * - getJob() -> { job, phase }: the backend's job (electron/main.js)
 * - postpone(notice): tell the user (a message box)
 * - markUpdateQuit(): the quit that follows is the update's, so closing
 *   doesn't start a backup the installer would cut off
 * - quitAndInstall(): electron-updater's
 *
 * Resolves with { installed, reason?, message? }.
 */
export async function installUpdateWhenSafe({ getJob, postpone, markUpdateQuit, quitAndInstall }) {
  const { job } = getJob?.() || {};
  if (job === 'restore') {
    await postpone(UPDATE_POSTPONED_FOR_RESTORE);
    return { installed: false, reason: 'restore-running', message: UPDATE_POSTPONED_FOR_RESTORE.message };
  }
  markUpdateQuit();
  quitAndInstall();
  return { installed: true };
}

/**
 * The window from getWindow(), or null once it has been closed. The updater
 * outlives the main window: a download can still be running while the app
 * closes.
 */
export function liveWindow(getWindow) {
  const win = typeof getWindow === 'function' ? getWindow() : null;
  return win && !win.isDestroyed() ? win : null;
}
