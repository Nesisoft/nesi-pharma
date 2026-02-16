/**
 * Window State Persistence
 *
 * Saves and restores window position, size, and maximized state
 * between application sessions.
 */

import { app } from 'electron';
import fs from 'fs';
import path from 'path';

const STATE_FILE = 'window-state.json';

const DEFAULT_STATE = {
  width: 1400,
  height: 900,
  x: undefined,
  y: undefined,
  isMaximized: false,
};

/**
 * Get the path to the state file
 */
function getStatePath() {
  return path.join(app.getPath('userData'), STATE_FILE);
}

/**
 * Load saved window state from disk
 */
export function loadWindowState() {
  try {
    const statePath = getStatePath();
    if (fs.existsSync(statePath)) {
      const data = fs.readFileSync(statePath, 'utf8');
      const state = JSON.parse(data);

      // Validate the loaded state has reasonable values
      if (state.width && state.width > 0 && state.height && state.height > 0) {
        return { ...DEFAULT_STATE, ...state };
      }
    }
  } catch (error) {
    console.warn('Failed to load window state:', error.message);
  }
  return { ...DEFAULT_STATE };
}

/**
 * Save window state to disk
 */
export function saveWindowState(window) {
  if (!window) return;

  try {
    const state = {};

    // Check if maximized before getting bounds
    // (bounds when maximized aren't useful for restore)
    state.isMaximized = window.isMaximized();

    if (!state.isMaximized) {
      const bounds = window.getBounds();
      state.x = bounds.x;
      state.y = bounds.y;
      state.width = bounds.width;
      state.height = bounds.height;
    }

    const statePath = getStatePath();
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
  } catch (error) {
    console.warn('Failed to save window state:', error.message);
  }
}

/**
 * Attach state tracking to a window.
 * Saves state on move, resize, and close.
 */
export function trackWindowState(window) {
  // Debounce save to avoid excessive writes during resize/move
  let saveTimeout = null;
  const debouncedSave = () => {
    if (saveTimeout) clearTimeout(saveTimeout);
    saveTimeout = setTimeout(() => saveWindowState(window), 500);
  };

  window.on('resize', debouncedSave);
  window.on('move', debouncedSave);
  window.on('close', () => {
    if (saveTimeout) clearTimeout(saveTimeout);
    saveWindowState(window);
  });
}
