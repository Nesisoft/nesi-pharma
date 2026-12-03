/**
 * The main PC of the shop network (LAN, the multiPc plan feature; roadmap
 * section 8): the app itself serves the other PCs, so while this PC shares
 * it keeps running in the tray when its window is closed, and starts with
 * Windows (hidden, in the tray). Owner's decision: no Windows service, the
 * installer and updater stay as they are.
 *
 * The backend tells main.js the sharing state after each change
 * ({ type: 'network', enabled, running, port, error, inPlan }); the
 * decisions are here, without Electron, so Vitest tests them
 * (src/config/__tests__/mainPc.test.js).
 */
import fs from 'fs';
import path from 'path';

// The login item starts the app with this, so it starts in the tray
export const HIDDEN_START_ARG = '--hidden';
export const LOGIN_ITEM_ARGS = [HIDDEN_START_ARG];
// The backend's setting (backend/src/services/networkSharing.js)
export const SHARING_FILE = 'network-sharing.json';

/**
 * This PC serves the other PCs: sharing is on and the plan includes it (a
 * port another program holds still counts: the pharmacy means to share, and
 * Settings shows the problem)
 */
export function servesOtherPcs(state) {
  return Boolean(state?.enabled && state?.inPlan);
}

/** { enabled } from the backend's setting, read before the backend starts */
export function readSavedSharing(dataDir) {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, SHARING_FILE), 'utf8'));
    return { enabled: saved?.enabled === true };
  } catch {
    return { enabled: false };
  }
}

/**
 * Start in the tray, without the splash screen or the window: only when
 * Windows started the app (the login item's argument) and this PC shares.
 * Anyone else starting it sees it open.
 */
export function startsHidden({ argv = [], saved = { enabled: false } } = {}) {
  return argv.includes(HIDDEN_START_ARG) && saved.enabled === true;
}

/**
 * May this copy start with Windows? Only an installed copy with its normal
 * data folder: a development run or a test copy (ADUROFIE_USER_DATA_DIR)
 * would put itself in Windows' start list under the installed app's name,
 * in place of the installed app.
 */
export function canStartWithWindows({ isPackaged, userDataOverride }) {
  return Boolean(isPackaged) && !userDataOverride;
}

/**
 * The login item to set, or null when nothing changes: on while this PC
 * serves the other PCs, off otherwise. `current` is
 * app.getLoginItemSettings({ args: LOGIN_ITEM_ARGS }).openAtLogin.
 */
export function loginItemChange({ allowed, serving, current }) {
  if (!allowed) return null;
  const openAtLogin = Boolean(serving);
  if (Boolean(current) === openAtLogin) return null;
  return { openAtLogin, args: LOGIN_ITEM_ARGS };
}

/**
 * The tray's tooltip and status line (null: no status line, sharing is off)
 */
export function trayStatus(state) {
  if (!state?.enabled) return { tooltip: 'Adurofie PMS', line: null };
  if (!state.inPlan) {
    return { tooltip: 'Adurofie PMS', line: 'Not sharing: your plan doesn\'t include Multi-PC (LAN)' };
  }
  if (state.running) {
    return {
      tooltip: 'Adurofie PMS - sharing with the other PCs',
      line: `Sharing with the other PCs (port ${state.port})`,
    };
  }
  return {
    tooltip: 'Adurofie PMS - not sharing, see Settings',
    line: state.error ? `Not sharing: ${state.error}` : 'Not sharing yet',
  };
}

// Shown once a run, the first time closing the window leaves it in the tray
export const STILL_RUNNING_BALLOON = {
  iconType: 'info',
  title: 'Adurofie PMS is still running',
  content: 'The other PCs use this PC, so Adurofie keeps running here. Click this icon to open it.',
};

/**
 * Quitting while this PC serves the other PCs: dialog.showMessageBox options.
 * Button 1 quits.
 */
export function quitWhileServingQuestion() {
  return {
    type: 'warning',
    title: 'Adurofie PMS',
    message: 'The other PCs stop working if you quit Adurofie here.',
    detail:
      'This PC is the main PC: the other PCs on the shop network use its data. They can\'t sell or look anything up until Adurofie is opened again on this PC.\n\nTo close the window only, click the X: Adurofie keeps running in the tray.',
    buttons: ['Keep Adurofie running', 'Quit anyway'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
}
