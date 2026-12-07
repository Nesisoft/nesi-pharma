/**
 * The Adurofie cloud's address, for the backend's Settings > Cloud (roadmap
 * section 8, phase 3: the main PC joins with an invite code and syncs;
 * backend/src/services/cloudLink.js).
 *
 * Installed apps have none until the cloud is hosted (phase 5): Settings >
 * Cloud then says the cloud isn't open yet. A development run can point at a
 * local cloud server (`npm run cloud` in backend/) with ADUROFIE_CLOUD_URL.
 *
 * Plain module (no Electron imports), so tests can load it.
 */

// Installed apps: none yet (phase 5 sets the hosted address here)
export const PACKAGED_CLOUD_URL = null;

/**
 * The address for the backend, or null. An installed app always uses the
 * built-in one (an environment variable left set on a PC must not move it
 * elsewhere); a development run can set ADUROFIE_CLOUD_URL.
 */
export function cloudServerUrl({ isPackaged, env = {} }) {
  if (isPackaged) return PACKAGED_CLOUD_URL;
  return env.ADUROFIE_CLOUD_URL || null;
}
