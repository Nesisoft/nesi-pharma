/**
 * The backend's requests to the licence server, sent by the desktop app.
 *
 * The backend asks over IPC ({ type: 'licence-fetch', id, url, method,
 * headers, body, timeoutMs }: backend/src/services/licenceTransport.js) and
 * gets { type: 'licence-fetch-result', id, status, date, text } or { ...,
 * error } back. main.js sends it with Electron's net.fetch, which uses
 * Windows' proxy settings and PAC files as the app's screens do; Node's own
 * fetch in the backend ignores them, so behind a proxy the backend could
 * never reach the licence server.
 *
 * Only requests to the licence server's public licence API are sent: the
 * backend can't use the app to reach anything else.
 *
 * Plain module (fetch is passed in), so tests can load it.
 */
export const LICENCE_API_PATH = '/api/public/license/';
export const MAX_TIMEOUT_MS = 180 * 1000;

/** Is url a request to the licence server's public licence API? */
export function isLicenceServerRequest(url, licenceServer) {
  try {
    const target = new URL(url);
    const server = new URL(licenceServer);
    return target.origin === server.origin && target.pathname.startsWith(LICENCE_API_PATH);
  } catch {
    return false;
  }
}

/**
 * Send one relayed request; resolves to the message for the backend (never
 * rejects). fetchImpl: Electron's net.fetch (or a test's fake).
 */
export async function relayLicenceRequest(message, { licenceServer, fetchImpl }) {
  const reply = (fields) => ({ type: 'licence-fetch-result', id: message?.id, ...fields });
  if (!message?.id || !isLicenceServerRequest(message.url, licenceServer)) {
    return reply({ error: { name: 'Error', message: 'Only the licence server can be reached this way' } });
  }
  const timeoutMs = Math.min(Math.max(Number(message.timeoutMs) || 120 * 1000, 1000), MAX_TIMEOUT_MS);
  try {
    const response = await fetchImpl(message.url, {
      method: message.method === 'POST' ? 'POST' : 'GET',
      headers: message.headers || {},
      body: message.method === 'POST' ? message.body : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    return reply({ status: response.status, date: response.headers.get('date'), text });
  } catch (error) {
    return reply({ error: { name: error?.name || 'Error', message: error?.message || 'Request failed', code: error?.code || null } });
  }
}
