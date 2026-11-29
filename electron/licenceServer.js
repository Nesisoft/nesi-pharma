/**
 * The licence server (the admin platform) the backend checks the licence
 * with. It must be the address the renderer was built with
 * (VITE_LICENSE_API_URL in .env.production, baked in by `vite build`):
 * src/config/__tests__/licenceServer.test.js checks they match.
 *
 * Plain module (no Electron imports), so tests can load it.
 */

// Installed apps: the same address as .env.production. Installed apps keep
// it for good, so it must stay stable. (Before 1.5.0: pharma.nesisoft.com,
// retired on 2026-11-29: those apps must be updated to reach the server.)
export const PACKAGED_LICENSE_API_URL = 'https://adurofie.nesisoft.com';

// Development runs: the admin platform's local server (as .env.example)
export const DEV_LICENSE_API_URL = 'http://localhost:3300';

/**
 * The address for the backend. An installed app always uses the built-in one
 * (an environment variable left set on a PC must not move it elsewhere);
 * a development run can set LICENSE_API_URL.
 */
export function licenceServerUrl({ isPackaged, env = {} }) {
  if (isPackaged) return PACKAGED_LICENSE_API_URL;
  return env.LICENSE_API_URL || DEV_LICENSE_API_URL;
}
