/**
 * Developer tools are for development runs only. An installed app offers no
 * way to open them: every window gets webPreferences.devTools false (so the
 * View menu role, its Ctrl+Shift+I shortcut and openDevTools() do nothing)
 * and the View menu has no Toggle Developer Tools item. With them, anyone at
 * the PC could call the local API with the page's client token and, for
 * instance, store a made-up licence key.
 *
 * Decided by app.isPackaged alone, never by an environment variable (one
 * set on a pharmacy's PC must not turn them back on).
 *
 * Plain module (no Electron imports), so tests can load it.
 */

/** May this run open developer tools? */
export function devToolsAllowed({ isPackaged }) {
  return !isPackaged;
}

/** A window's webPreferences with developer tools allowed or not */
export function withDevTools(webPreferences, { isPackaged }) {
  return { ...webPreferences, devTools: devToolsAllowed({ isPackaged }) };
}
