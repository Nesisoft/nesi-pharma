import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  HIDDEN_START_ARG,
  LOGIN_ITEM_ARGS,
  SHARING_FILE,
  servesOtherPcs,
  readSavedSharing,
  startsHidden,
  canStartWithWindows,
  loginItemChange,
  trayStatus,
  quitWhileServingQuestion,
} from '../../../electron/mainPc.js';

// The main PC of the shop network (electron/mainPc.js; main.js wires it to
// the tray, the login item and the window). Closing the window to the tray
// is tested with the close flow (closeFlow.test.js).

const sharing = (overrides = {}) => ({ enabled: true, running: true, port: 47821, error: null, inPlan: true, ...overrides });

describe('Serving the other PCs', () => {
  it('needs sharing on and the plan\'s Multi-PC', () => {
    expect(servesOtherPcs(sharing())).toBe(true);
    // A port another program holds: still meant to share (Settings shows why it doesn't)
    expect(servesOtherPcs(sharing({ running: false, error: 'Port 47821 is already used' }))).toBe(true);
    expect(servesOtherPcs(sharing({ enabled: false }))).toBe(false);
    expect(servesOtherPcs(sharing({ inPlan: false }))).toBe(false);
    expect(servesOtherPcs(null)).toBe(false);
  });
});

describe('Starting with Windows', () => {
  let dataDir;
  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-main-pc-'));
  });
  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('reads the backend\'s own sharing setting', () => {
    // The same file as backend/src/services/networkSharing.js (not imported: it opens the database)
    const backendSource = fs.readFileSync(path.resolve('backend/src/services/networkSharing.js'), 'utf8');
    expect(backendSource).toContain(`export const SHARING_FILE = '${SHARING_FILE}';`);
    expect(readSavedSharing(dataDir)).toEqual({ enabled: false });
    fs.writeFileSync(path.join(dataDir, SHARING_FILE), JSON.stringify({ enabled: true, port: 47821 }));
    expect(readSavedSharing(dataDir)).toEqual({ enabled: true });
    fs.writeFileSync(path.join(dataDir, SHARING_FILE), '{ not json');
    expect(readSavedSharing(dataDir)).toEqual({ enabled: false });
  });

  it('starts in the tray only when Windows started it and this PC shares', () => {
    expect(LOGIN_ITEM_ARGS).toEqual([HIDDEN_START_ARG]);
    expect(startsHidden({ argv: ['Adurofie PMS.exe', HIDDEN_START_ARG], saved: { enabled: true } })).toBe(true);
    // Someone opened it: it opens
    expect(startsHidden({ argv: ['Adurofie PMS.exe'], saved: { enabled: true } })).toBe(false);
    // Sharing switched off since: it opens, and the backend's state removes the login item
    expect(startsHidden({ argv: ['Adurofie PMS.exe', HIDDEN_START_ARG], saved: { enabled: false } })).toBe(false);
    expect(startsHidden()).toBe(false);
  });

  it('is only for an installed copy with its own data folder', () => {
    expect(canStartWithWindows({ isPackaged: true, userDataOverride: null })).toBe(true);
    // A test copy would replace the installed app's entry in Windows' start list
    expect(canStartWithWindows({ isPackaged: true, userDataOverride: 'C:\\test-copy' })).toBe(false);
    expect(canStartWithWindows({ isPackaged: false, userDataOverride: null })).toBe(false);
  });

  it('follows serving the other PCs, and changes nothing otherwise', () => {
    expect(loginItemChange({ allowed: true, serving: true, current: false })).toEqual({ openAtLogin: true, args: LOGIN_ITEM_ARGS });
    expect(loginItemChange({ allowed: true, serving: false, current: true })).toEqual({ openAtLogin: false, args: LOGIN_ITEM_ARGS });
    // Already right: no write to Windows' start list (a pharmacy without the LAN never gets one)
    expect(loginItemChange({ allowed: true, serving: true, current: true })).toBeNull();
    expect(loginItemChange({ allowed: true, serving: false, current: false })).toBeNull();
    expect(loginItemChange({ allowed: false, serving: true, current: false })).toBeNull();
  });
});

describe('The tray', () => {
  it('says whether this PC is sharing', () => {
    expect(trayStatus(null)).toEqual({ tooltip: 'Adurofie PMS', line: null });
    expect(trayStatus(sharing({ enabled: false }))).toEqual({ tooltip: 'Adurofie PMS', line: null });
    expect(trayStatus(sharing())).toEqual({
      tooltip: 'Adurofie PMS - sharing with the other PCs',
      line: 'Sharing with the other PCs (port 47821)',
    });
    expect(trayStatus(sharing({ running: false, port: 47821, error: 'Port 47821 is already used by another program on this PC. Choose another port.' })).line).toBe(
      'Not sharing: Port 47821 is already used by another program on this PC. Choose another port.'
    );
    expect(trayStatus(sharing({ running: false })).line).toBe('Not sharing yet');
    expect(trayStatus(sharing({ inPlan: false })).line).toMatch(/plan doesn't include Multi-PC/);
  });

  it('warns before quitting that the other PCs stop, keeping it running by default', () => {
    const question = quitWhileServingQuestion();
    expect(question.message).toMatch(/other PCs stop working/);
    expect(question.buttons[1]).toBe('Quit anyway');
    expect(question.defaultId).toBe(0);
    expect(question.cancelId).toBe(0);
  });
});
