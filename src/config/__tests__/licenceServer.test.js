import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  PACKAGED_LICENSE_API_URL,
  DEV_LICENSE_API_URL,
  licenceServerUrl,
} from '../../../electron/licenceServer.js';

// The backend checks the licence with the address electron/main.js gives it;
// the renderer activates with the one baked into the build. They must match.
function envProductionValue(name) {
  // Vitest runs from the repository root (vitest.config.js)
  const file = fs.readFileSync(path.resolve('.env.production'), 'utf8');
  const line = file.split(/\r?\n/).find((entry) => entry.trim().startsWith(`${name}=`));
  return line ? line.slice(line.indexOf('=') + 1).trim() : null;
}

describe('Licence server address for the backend', () => {
  it('is the address installed apps are built with (.env.production)', () => {
    expect(PACKAGED_LICENSE_API_URL).toBe(envProductionValue('VITE_LICENSE_API_URL'));
  });

  it('is always the built-in address in an installed app', () => {
    expect(licenceServerUrl({ isPackaged: true, env: { LICENSE_API_URL: 'http://elsewhere.test' } })).toBe(PACKAGED_LICENSE_API_URL);
  });

  it('can be set for a development run, else uses the local admin server', () => {
    expect(licenceServerUrl({ isPackaged: false, env: { LICENSE_API_URL: 'http://127.0.0.1:4000' } })).toBe('http://127.0.0.1:4000');
    expect(licenceServerUrl({ isPackaged: false, env: {} })).toBe(DEV_LICENSE_API_URL);
    expect(DEV_LICENSE_API_URL).toBe('http://localhost:3300');
  });
});
