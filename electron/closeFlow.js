/**
 * What happens when Adurofie closes.
 *
 * electron/main.js sends every way of closing here: the window's X, Alt+F4,
 * Ctrl+W, File > Exit, an update's "Restart Now", Windows shutting down. This
 * decides, from what the backend reports, whether to back up first or wait
 * for a restore. It uses no Electron API itself (main.js passes in what it
 * needs), so Vitest can drive it: src/config/__tests__/closeFlow.test.js.
 *
 * - The window closed (X, Alt+F4, Ctrl+W) while this PC is the main PC of the
 *   shop network (electron/mainPc.js): the window hides and Adurofie keeps
 *   running in the tray, so the other PCs keep working. Quitting (the tray's
 *   Quit, File > Exit) still closes, and so does Windows shutting down.
 * - Installing an update, Windows shutting down or logging off, or no
 *   backend running: close at once, without a backup. The update's installer
 *   stops the app about a second later anyway, and Windows shutdown is never
 *   held up.
 * - The backend still starting: close at once, except while it takes the
 *   safety copy before an update (the next start would update the data
 *   without one): wait for it, with "Close now".
 * - A restore checking its backup: ask "Keep Adurofie open" (the default) or
 *   "Cancel the restore and close" - nothing has been changed yet.
 * - A restore replacing the data: wait and close once it's done; "Close
 *   anyway" only after 2 minutes.
 * - Otherwise: hide the main window and ask the backend for the backup at
 *   closing (backend/src/services/backups.js runCloseBackup). A small window
 *   shows only if there is something to wait for, with "Close now" from the
 *   start; after 90 seconds Adurofie closes anyway. A backup cut off is
 *   harmless: the next start removes the unfinished file and backs up a few
 *   minutes later.
 */

// The longest closing waits for a backup (or a safety copy) to finish
export const CLOSE_BACKUP_LIMIT_MS = 90 * 1000;
// How long closing waits for a restore before it offers "Close anyway"
export const CLOSE_ANYWAY_AFTER_MS = 2 * 60 * 1000;
// Windows asked whether the session may end ('query-session-end'): for this
// long, closing counts as part of the shutdown. Another program can still
// cancel the shutdown; after that, closing backs up again.
export const SESSION_QUERY_GRACE_MS = 60 * 1000;

const NEXT_START_BACKS_UP = 'If you close now, a backup is made a few minutes after Adurofie next opens.';

// What closing waits for when another job was already running
function waitingDetail(job) {
  switch (job) {
    case 'mirror':
      return 'A backup is being copied to your extra copy folder. Adurofie closes as soon as it is finished.';
    case 'setup':
      return 'Adurofie is finishing setting up the pharmacy, and closes as soon as it is done.';
    case 'cloud':
      return 'Adurofie is copying the pharmacy\'s data for the cloud, and closes as soon as it is done.';
    default:
      return 'A backup was already running. Adurofie closes as soon as it is finished.';
  }
}

/**
 * The texts of the closing window for a view from the flow:
 * { stage: 'closing' | 'waiting' | 'backup' | 'mirror' | 'safety-copy' |
 *   'restore', job?, folder?, canCloseAnyway? }
 */
export function closingWindowText(view = {}) {
  switch (view.stage) {
    case 'closing':
      // Adurofie was opened again while closing still asks the backend
      return {
        windowTitle: 'Adurofie PMS - closing',
        title: 'Adurofie is closing',
        detail: 'Adurofie is checking whether today\'s work needs a backup, and closes in a moment. Open it again once it has closed.',
        button: 'Close now',
        note: NEXT_START_BACKS_UP,
      };
    case 'mirror':
      return {
        windowTitle: 'Adurofie PMS - copying the backup before closing',
        title: 'Copying the backup',
        detail: view.folder
          ? `Your backup is saved on this PC. Copying it to ${view.folder}...`
          : 'Your backup is saved on this PC. Copying it to your extra copy folder...',
        button: 'Close now',
        note: 'If you close now, only the copy to this folder is skipped. A later backup is copied there.',
      };
    case 'safety-copy':
      return {
        windowTitle: 'Adurofie PMS - finishing a safety copy',
        title: 'Finishing a safety copy',
        detail: 'Adurofie is saving a copy of your data before updating it, and closes as soon as the copy is done.',
        button: 'Close now',
        note: 'If you close now, your data is updated without this safety copy when Adurofie next opens.',
      };
    case 'restore':
      return {
        windowTitle: 'Adurofie PMS - finishing a restore',
        title: 'Finishing the restore',
        detail: 'Adurofie is replacing your data with the backup, and closes as soon as the restore is done. Don\'t switch off the PC.',
        button: view.canCloseAnyway ? 'Close anyway' : null,
        note: view.canCloseAnyway
          ? 'If you close anyway, Adurofie checks the restore when it next opens and tells you whether it was finished or cancelled.'
          : 'This can take a few minutes for a pharmacy with a lot of data.',
      };
    case 'waiting':
      return {
        windowTitle: view.job === 'setup' || view.job === 'cloud' ? 'Adurofie PMS - closing' : 'Adurofie PMS - backing up before closing',
        title: view.job === 'setup' || view.job === 'cloud' ? 'Finishing before closing' : 'Backing up before closing',
        detail: waitingDetail(view.job),
        button: 'Close now',
        note: NEXT_START_BACKS_UP,
      };
    case 'backup':
    default:
      return {
        windowTitle: 'Adurofie PMS - backing up before closing',
        title: 'Backing up before closing',
        detail: 'Saving a copy of today\'s work on this PC. This usually takes a few seconds.',
        button: 'Close now',
        note: NEXT_START_BACKS_UP,
      };
  }
}

// A restore that hasn't started replacing the data (phase null: it is just
// starting, and checking comes first)
function isChecking(phase) {
  return phase !== 'replacing' && phase !== 'finishing';
}

/**
 * deps (all functions; main.js wires them to Electron):
 * - getBackend() -> { running, ready }: the backend process exists / has
 *   reported it is ready
 * - getJob() -> { job, phase }: the backend's job, from its 'job' messages
 * - requestCloseBackup({ onStage }) -> Promise of the backend's answer to
 *   {type: 'close-backup'}; onStage(stage, details) for its stage messages.
 *   Must resolve (not reject) when the backend exits: { reason: 'backend-exited' }
 * - showClosingWindow(view), hideClosingWindow(), focusClosingWindow() -> boolean
 * - hideMainWindow(), showMainWindow()
 * - askAboutRestoreCheck() -> Promise of 'keep-open' | 'cancel-and-close'
 * - stopBackend() -> Promise (it kills the backend if it doesn't stop in 2 s)
 * - keepRunningInTray() -> boolean: this PC serves the other PCs, so closing
 *   the window only hides it (hideToTray())
 * - onApprove(): the app is about to close for good (main.js sets isQuitting)
 * - quit(): quit the app (app.quit(); this flow then lets it through)
 * - log(message)
 * - now() -> milliseconds (Date.now)
 */
export function createCloseFlow(deps) {
  const {
    getBackend,
    getJob,
    requestCloseBackup,
    showClosingWindow,
    hideClosingWindow = () => {},
    focusClosingWindow = () => false,
    hideMainWindow = () => {},
    showMainWindow = () => {},
    askAboutRestoreCheck,
    stopBackend,
    keepRunningInTray = () => false,
    hideToTray = () => {},
    onApprove = () => {},
    quit,
    log = () => {},
    now = () => Date.now(),
    backupLimitMs = CLOSE_BACKUP_LIMIT_MS,
    closeAnywayAfterMs = CLOSE_ANYWAY_AFTER_MS,
    sessionQueryGraceMs = SESSION_QUERY_GRACE_MS,
  } = deps;

  // 'open', 'closing' (deciding, backing up or waiting) or 'approved' (the
  // app is closing for good: every close and quit event is let through)
  let state = 'open';
  // Windows is ending the session ('session-end'), or asked whether it may
  // ('query-session-end', at sessionQueryAt)
  let sessionEnded = false;
  let sessionQueryAt = null;
  // "Close now" / "Close anyway" counts only while the window offers it
  let closeNowOffered = false;
  // The main window is hidden by this flow (backing up)
  let mainHidden = false;
  // The closing window has been shown
  let windowShown = false;

  function sessionIsEnding() {
    return sessionEnded || (sessionQueryAt !== null && now() - sessionQueryAt < sessionQueryGraceMs);
  }

  // Events for the waits below: { type: 'close-now' | 'session-end' | 'job' }
  const waiters = new Set();
  function emit(event) {
    for (const waiter of [...waiters]) waiter(event);
  }

  /**
   * The first event for which match(event) is true, or { type: 'timeout' }
   * after timeoutMs. cancel() stops waiting.
   */
  function waitFor(match, timeoutMs = null) {
    let cancel = () => {};
    const promise = new Promise((resolve) => {
      const timer = timeoutMs === null ? null : setTimeout(() => done({ type: 'timeout' }), timeoutMs);
      function waiter(event) {
        if (match(event)) done(event);
      }
      function done(event) {
        if (timer) clearTimeout(timer);
        waiters.delete(waiter);
        resolve(event);
      }
      waiters.add(waiter);
      cancel = () => done({ type: 'cancelled' });
    });
    return { promise, cancel };
  }

  const stopsWaiting = (event) => event.type === 'close-now' || event.type === 'session-end';

  function approve() {
    state = 'approved';
    closeNowOffered = false;
    onApprove();
  }

  async function finish(why) {
    if (state === 'approved') return;
    approve();
    log(`Closing: ${why}`);
    try {
      await stopBackend();
    } catch (error) {
      log(`Closing: stopping the backend failed: ${error?.message || error}`);
    }
    quit();
  }

  function stayOpen() {
    state = 'open';
    closeNowOffered = false;
    windowShown = false;
    hideClosingWindow();
    revealMainWindow();
    log('Closing: cancelled, Adurofie stays open');
  }

  function revealMainWindow() {
    mainHidden = false;
    showMainWindow();
  }

  function show(view) {
    if (state !== 'closing') return;
    windowShown = true;
    showClosingWindow(view);
  }

  // Adurofie opened again, or closed again, while closing: bring up what
  // closing is showing. With the main window hidden and nothing shown yet
  // (the backend hasn't answered), show the closing window, so opening
  // Adurofie again doesn't seem to do nothing.
  function bringUp() {
    if (windowShown && focusClosingWindow()) return;
    if (mainHidden && closeNowOffered) {
      show({ stage: 'closing' });
      focusClosingWindow();
    } else if (!mainHidden) {
      showMainWindow();
    }
  }

  // The safety copy before an update, at startup: wait for it to end
  async function waitForSafetyCopy() {
    closeNowOffered = true;
    show({ stage: 'safety-copy' });
    const { promise } = waitFor(
      (event) => stopsWaiting(event) || (event.type === 'job' && event.job !== 'pre-update'),
      backupLimitMs
    );
    const event = await promise;
    closeNowOffered = false;
    return event.type;
  }

  // A restore replacing the data: wait until it ends; "Close anyway" later
  async function waitForRestore() {
    closeNowOffered = false;
    show({ stage: 'restore', canCloseAnyway: false });
    const offerTimer = setTimeout(() => {
      closeNowOffered = true;
      show({ stage: 'restore', canCloseAnyway: true });
    }, closeAnywayAfterMs);
    const { promise } = waitFor((event) => stopsWaiting(event) || (event.type === 'job' && event.job !== 'restore'));
    const event = await promise;
    clearTimeout(offerTimer);
    closeNowOffered = false;
    return event.type === 'job' ? 'done' : event.type;
  }

  // The backup at closing: resolves with the backend's answer, or with
  // { reason: 'close-now' | 'session-end' | 'time-limit' }
  async function backUp() {
    mainHidden = true;
    hideMainWindow();
    closeNowOffered = true;
    const started = Date.now();
    const stop = waitFor(stopsWaiting, backupLimitMs);
    const answer = Promise.resolve()
      .then(() =>
        requestCloseBackup({
          onStage: (stage, details = {}) => show({ stage, ...details }),
        })
      )
      .catch((error) => ({ ran: false, reason: 'failed', message: error?.message || String(error) }));
    const result = await Promise.race([
      answer,
      stop.promise.then((event) => ({ ran: false, reason: event.type === 'timeout' ? 'time-limit' : event.type })),
    ]);
    stop.cancel();
    closeNowOffered = false;
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    log(`Closing: backup at closing ${result.ran ? (result.ok ? 'made' : 'failed') : `not made (${result.reason})`} after ${seconds} s`);
    return result;
  }

  /**
   * Everything before the app may close. Resolves with true to keep it open.
   */
  async function beforeClosing() {
    for (;;) {
      if (state !== 'closing' || sessionIsEnding() || !getBackend().running) {
        return false;
      }
      const { job, phase } = getJob() || {};

      if (!getBackend().ready) {
        if (job === 'pre-update') {
          await waitForSafetyCopy();
        }
        return false;
      }

      if (job === 'restore' && isChecking(phase)) {
        const { promise: sessionEnd, cancel } = waitFor((event) => event.type === 'session-end');
        const answer = await Promise.race([askAboutRestoreCheck(), sessionEnd.then(() => 'session-end')]);
        cancel();
        if (answer === 'session-end' || sessionIsEnding()) return false;
        // The backend stopped meanwhile (and the restore with it): there is
        // nothing to keep Adurofie open for
        if (!getBackend().running) return false;
        if (answer !== 'cancel-and-close') return true;
        const current = getJob() || {};
        if (current.job === 'restore' && isChecking(current.phase)) {
          // Stopping the backend now cancels the restore; the next start says so
          log('Closing: the restore is cancelled (its backup was still being checked)');
          return false;
        }
        // It started replacing the data meanwhile, or ended: look again
        continue;
      }

      if (job === 'restore') {
        const outcome = await waitForRestore();
        if (outcome !== 'done') {
          log(`Closing: not waiting for the restore any longer (${outcome})`);
          return false;
        }
        continue;
      }

      const result = await backUp();
      if (result.reason === 'restore-running') {
        // A restore started just before closing: show the app again and deal with it
        revealMainWindow();
        continue;
      }
      return false;
    }
  }

  async function run(source) {
    let keepOpen = false;
    if (source !== 'update') {
      try {
        keepOpen = await beforeClosing();
      } catch (error) {
        log(`Closing: ${error?.message || error}`);
      }
    }
    if (keepOpen && state === 'closing') {
      stayOpen();
      return;
    }
    await finish(source === 'update' ? 'installing an update' : 'done');
  }

  return {
    /**
     * A close or quit was asked for (source: 'window', 'quit' or 'update').
     * Returns true to let it go ahead now, false to prevent it (the flow
     * then quits the app itself when it's done, or keeps it open).
     */
    request(source) {
      if (state === 'approved') return true;
      if (state === 'closing') {
        bringUp();
        return false;
      }
      if (!getBackend().running) {
        approve();
        return true;
      }
      if (sessionIsEnding()) {
        // Windows is ending the session: never hold it up
        approve();
        stopBackend().catch(() => {});
        return true;
      }
      if (source === 'window' && keepRunningInTray()) {
        // The main PC: the other PCs keep working while the window is closed
        hideToTray();
        return false;
      }
      state = 'closing';
      log(`Closing (${source})`);
      run(source);
      return false;
    },

    // "Close now" or "Close anyway" in the closing window
    closeNow() {
      if (state === 'closing' && closeNowOffered) {
        emit({ type: 'close-now' });
      }
    },

    // The backend reported a job starting, changing phase or ending
    jobChanged(jobState = {}) {
      emit({ type: 'job', job: jobState.job ?? null, phase: jobState.phase ?? null });
    },

    /**
     * Windows is shutting down, restarting or logging off: never hold it up.
     * final: the session is ending ('session-end'). Otherwise Windows asked
     * whether it may ('query-session-end'); another program can still cancel
     * that, so it counts for SESSION_QUERY_GRACE_MS only.
     */
    sessionEnding({ final = false } = {}) {
      if (!sessionIsEnding()) log(`Closing: Windows is ending the session${final ? '' : ' (asked)'}`);
      if (final) {
        sessionEnded = true;
      } else {
        sessionQueryAt = now();
      }
      emit({ type: 'session-end' });
    },

    // Launching Adurofie again while it closes: show the closing window (or
    // the question about a restore), never a main window hidden on purpose.
    // Returns false if not closing.
    focus() {
      if (state === 'open') return false;
      if (state === 'closing') bringUp();
      return true;
    },

    isClosing() {
      return state !== 'open';
    },

    isApproved() {
      return state === 'approved';
    },
  };
}
