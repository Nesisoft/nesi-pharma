// An installed app is never a development run, whatever its environment
// (electron/runMode.js, used by electron/main.js)
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { isDevelopmentRun, externalBackendUrl } from '../../../electron/runMode.js';

describe('Development runs', () => {
  it('are decided by whether the app is installed, not by NODE_ENV', () => {
    expect(isDevelopmentRun({ isPackaged: false })).toBe(true);
    expect(isDevelopmentRun({ isPackaged: true })).toBe(false);
  });

  it('use BACKEND_URL, which an installed app ignores', () => {
    const env = { NODE_ENV: 'development', BACKEND_URL: 'http://127.0.0.1:3001' };
    expect(externalBackendUrl({ isPackaged: false, env })).toBe('http://127.0.0.1:3001');
    expect(externalBackendUrl({ isPackaged: true, env })).toBeUndefined();
    expect(externalBackendUrl({ isPackaged: false, env: { BACKEND_URL: '  ' } })).toBeUndefined();
    expect(externalBackendUrl({ isPackaged: false, env: {} })).toBeUndefined();
  });

  it('main.js uses them, and reads NODE_ENV only to pass it on to the backend', () => {
    const main = fs.readFileSync(path.resolve('electron/main.js'), 'utf8');
    expect(main).toMatch(/const isDev = isDevelopmentRun\(\{ isPackaged: app\.isPackaged \}\);/);
    expect(main).toMatch(/const EXTERNAL_BACKEND_URL = externalBackendUrl\(/);
    // NODE_ENV only appears where the backend is started with 'development'
    const reads = main.split('\n').filter((line) => /process\.env\.NODE_ENV/.test(line));
    expect(reads).toEqual([]);
  });

  it('the preload no longer exposes the environment to the pages', () => {
    const preload = fs.readFileSync(path.resolve('electron/preload.js'), 'utf8');
    expect(preload).not.toMatch(/nodeEnv/);
  });
});
