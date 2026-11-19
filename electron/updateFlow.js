/**
 * The steps of an update after a check finds one: ask to download, download
 * once, ask to restart. No Electron API here, so Vitest can test it
 * (src/config/__tests__/updateFlow.test.js); electron/updater.js wires it to
 * electron-updater and the dialogs.
 *
 * One update at a time. In 1.1.0 every check opened another "Download"
 * question, and a second download empties electron-updater's pending folder
 * under the first: its "Restart Now" then failed with "The specified path
 * does not exist". Now:
 * - a check while the update downloads says so (for a check the user asked
 *   for) instead of offering it again;
 * - a check after it downloaded asks "Restart Now" again, with no new download;
 * - only one question is open at a time;
 * - a download that failed can be started again.
 *
 * deps:
 * - askDownload(version) -> Promise<boolean>: "Download" was chosen
 * - askInstall(version) -> Promise<boolean>: "Restart Now" was chosen
 * - download(): electron-updater's downloadUpdate()
 * - install(): install the downloaded update (installUpdateWhenSafe)
 * - tell(message): an information message
 * - notify(state): the state changed ({ phase, version, percent, message }),
 *   for the window's update bar
 */
export function createUpdateFlow({ askDownload, askInstall, download, install, tell = () => {}, notify = () => {} }) {
  // phase: 'idle' | 'downloading' | 'downloaded' | 'failed'
  let state = { phase: 'idle', version: null, percent: 0, message: null };
  let asking = false;

  function set(patch) {
    state = { ...state, ...patch };
    notify({ ...state });
  }

  // One question at a time: resolves false without asking while one is open
  async function ask(question, version) {
    if (asking) return false;
    asking = true;
    try {
      return Boolean(await question(version));
    } catch {
      return false;
    } finally {
      asking = false;
    }
  }

  function startDownload(version = state.version) {
    if (state.phase === 'downloading' || state.phase === 'downloaded') return false;
    set({ phase: 'downloading', version, percent: 0, message: null });
    try {
      const pending = download();
      // electron-updater also emits 'error'; this only keeps a rejection quiet
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch (error) {
      set({ phase: 'failed', message: error?.message || String(error) });
      return false;
    }
    return true;
  }

  async function offerInstall(version) {
    if (await ask(askInstall, version)) {
      await install();
      return true;
    }
    return false;
  }

  return {
    getState: () => ({ ...state }),

    /**
     * A check found `version` ('update-available'). manual: the user asked
     * for the check (Help > Check for Updates). ask: false while the app
     * closes (no questions then).
     */
    async available(version, { manual = false, ask: mayAsk = true } = {}) {
      if (state.phase === 'downloading') {
        if (manual) {
          tell(`Version ${state.version} is already downloading (${Math.round(state.percent)}%). Adurofie tells you when it is ready to install.`);
        }
        return 'downloading';
      }
      if (state.phase === 'downloaded') {
        if (mayAsk) await offerInstall(state.version);
        return 'downloaded';
      }
      if (!mayAsk) return 'later';
      if (await ask(askDownload, version)) {
        startDownload(version);
        return 'download';
      }
      return 'later';
    },

    // The window's "Download" / "Try again" (renderer)
    startDownload,

    progress(percent) {
      if (state.phase === 'downloading') set({ percent: Number(percent) || 0 });
    },

    // 'update-downloaded'. ask: false while the app closes (it installs on quit)
    async downloaded(version, { ask: mayAsk = true } = {}) {
      set({ phase: 'downloaded', version: version || state.version, percent: 100, message: null });
      if (mayAsk) return offerInstall(state.version);
      return false;
    },

    // 'error': only a download that was running changes the state
    failed(message) {
      if (state.phase === 'downloading') set({ phase: 'failed', percent: 0, message: message || null });
    },
  };
}
