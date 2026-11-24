/**
 * Is this a development run (`npm run electron:dev`, `electron .`) or an
 * installed app? Decided by app.isPackaged only, never by an environment
 * variable: an installed app started with NODE_ENV=development used to think
 * it was a development run, and then took BACKEND_URL (a backend someone else
 * started, which gets around licences) and loaded its screens from a dev
 * server. Development runs load the screens from Vite, use the repo's
 * backend/, log to the console, open DevTools and never check for updates.
 */
export function isDevelopmentRun({ isPackaged }) {
  return !isPackaged;
}

/**
 * BACKEND_URL: a backend you started yourself (e.g. `npm run dev` in
 * backend/), for development runs only
 */
export function externalBackendUrl({ isPackaged, env = {} }) {
  if (!isDevelopmentRun({ isPackaged })) return undefined;
  const url = typeof env.BACKEND_URL === 'string' ? env.BACKEND_URL.trim() : '';
  return url || undefined;
}
