// No developer tools in an installed app (electron/devTools.js, electron/menu.js)
import { describe, it, expect, vi, beforeEach } from 'vitest';

const electron = vi.hoisted(() => ({
  app: { name: 'Adurofie PMS', isPackaged: true },
  Menu: { buildFromTemplate: vi.fn((template) => ({ template })), setApplicationMenu: vi.fn() },
  shell: { openExternal: vi.fn() },
}));
vi.mock('electron', () => ({ ...electron, default: electron }));

import { devToolsAllowed, withDevTools } from '../../../electron/devTools.js';
import { createMenu } from '../../../electron/menu.js';

// Every menu item, submenus included
const items = (template) => template.flatMap((item) => [item, ...items(item.submenu || [])]);
const fakeWindow = { webContents: { send: vi.fn(), print: vi.fn() } };

describe('Developer tools', () => {
  beforeEach(() => {
    electron.Menu.buildFromTemplate.mockClear();
    electron.app.isPackaged = true;
  });

  it('are switched off in every window of an installed app, and allowed in development runs', () => {
    expect(devToolsAllowed({ isPackaged: true })).toBe(false);
    expect(devToolsAllowed({ isPackaged: false })).toBe(true);

    const preferences = { preload: 'preload.js', contextIsolation: true, sandbox: true };
    expect(withDevTools(preferences, { isPackaged: true })).toEqual({ ...preferences, devTools: false });
    expect(withDevTools(preferences, { isPackaged: false })).toEqual({ ...preferences, devTools: true });
    // The window's own preferences are left as they were
    expect(preferences).not.toHaveProperty('devTools');
  });

  it('are not in an installed app\'s menu', () => {
    const { template } = createMenu(fakeWindow);

    const roles = items(template).map((item) => item.role);
    expect(roles).not.toContain('toggleDevTools');
    // The rest of the View menu stays
    expect(roles).toEqual(expect.arrayContaining(['reload', 'resetZoom', 'zoomIn', 'zoomOut', 'togglefullscreen']));
  });

  it('are in the menu of a development run', () => {
    electron.app.isPackaged = false;

    expect(items(createMenu(fakeWindow).template).map((item) => item.role)).toContain('toggleDevTools');
    expect(items(createMenu(fakeWindow, { isPackaged: true }).template).map((item) => item.role)).not.toContain('toggleDevTools');
  });

  it('are never turned on by the environment of an installed app', () => {
    vi.stubEnv('NODE_ENV', 'development');
    try {
      expect(devToolsAllowed({ isPackaged: true })).toBe(false);
      expect(items(createMenu(fakeWindow).template).map((item) => item.role)).not.toContain('toggleDevTools');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('File > Exit', () => {
  it('goes through main.js when it asks to (the main PC warns that the other PCs stop)', () => {
    const onQuit = vi.fn();
    const exit = items(createMenu(fakeWindow, { onQuit }).template).find((item) => item.label === 'Exit');
    exit.click();
    expect(onQuit).toHaveBeenCalledTimes(1);
    // Without it, Exit just quits
    expect(items(createMenu(fakeWindow).template).map((item) => item.role)).toContain('quit');
  });
});
