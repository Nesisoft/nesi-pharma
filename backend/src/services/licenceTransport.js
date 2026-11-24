/**
 * How the backend talks to the licence server.
 *
 * Under the desktop app the request is relayed to Electron, which sends it
 * with net.fetch: that uses Windows' proxy settings (and PAC files), as the
 * app's screens do. Node's own fetch ignores them, so behind a proxy the
 * backend could never reach the licence server: it would never hear about a
 * renewal, and offline expiry would downgrade a paying pharmacy. Electron
 * only relays requests to the licence server's own address
 * (electron/main.js).
 *
 * Started alone (tests, development) it uses fetch directly.
 *
 * A request resolves to { status, date, body } (date: the server's Date
 * header as an ISO time, or null; body: the parsed JSON, or null when it
 * wasn't JSON), or { error } when no answer came. It never rejects.
 */
import { randomUUID } from 'crypto';

const pending = new Map();
let listening = false;

/** Is the backend running under the desktop app, which relays requests? */
export function relayAvailable() {
  return Boolean(process.send && process.connected && process.env.ADUROFIE_NET_RELAY === '1');
}

function listen() {
  if (listening) return;
  listening = true;
  process.on('message', (message) => {
    if (message?.type !== 'licence-fetch-result' || !pending.has(message.id)) return;
    const { resolve, timer } = pending.get(message.id);
    pending.delete(message.id);
    clearTimeout(timer);
    resolve(message);
  });
}

function parseBody(text) {
  try {
    return JSON.parse(text);
  } catch {
    // An HTML error page from a proxy or captive portal, say
    return null;
  }
}

function headerDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function errorOf(message) {
  const error = new Error(message?.message || 'Request failed');
  error.name = message?.name || 'Error';
  if (message?.code) error.code = message.code;
  return error;
}

/** Send the request through Electron (see above) */
function relay(url, { method, headers, body, timeoutMs }) {
  listen();
  return new Promise((resolve) => {
    const id = randomUUID();
    const timer = setTimeout(() => {
      pending.delete(id);
      const error = new Error('The licence server took too long to answer');
      error.name = 'TimeoutError';
      resolve({ error });
    }, timeoutMs + 5000);
    timer.unref?.();
    pending.set(id, {
      timer,
      resolve: (message) => {
        if (message.error) resolve({ error: errorOf(message.error) });
        else resolve({ status: message.status, date: headerDate(message.date), body: parseBody(message.text ?? '') });
      },
    });
    process.send({ type: 'licence-fetch', id, url, method, headers, body, timeoutMs }, (sendError) => {
      if (!sendError || !pending.has(id)) return;
      pending.delete(id);
      clearTimeout(timer);
      resolve({ error: sendError });
    });
  });
}

/** Send the request with fetch (fetchImpl: the global fetch, or a test's) */
async function direct(url, { method, headers, body, timeoutMs }, fetchImpl) {
  try {
    const response = await fetchImpl(url, { method, headers, body, signal: AbortSignal.timeout(timeoutMs) });
    const text = await response.text();
    return { status: response.status, date: headerDate(response.headers?.get?.('date')), body: parseBody(text) };
  } catch (error) {
    return { error };
  }
}

/**
 * A request to the licence server. options: { method, json (sent as the
 * JSON body), timeoutMs }; fetchImpl: fetch to use when not relayed (tests
 * pass their fake licence server, which is never relayed)
 */
export function licenceRequest(url, { method = 'GET', json, timeoutMs = 120 * 1000 } = {}, { fetchImpl = null } = {}) {
  const headers = { accept: 'application/json' };
  let body;
  if (json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(json);
  }
  const request = { method, headers, body, timeoutMs };
  if (!fetchImpl && relayAvailable()) return relay(url, request);
  return direct(url, request, fetchImpl || ((...args) => globalThis.fetch(...args)));
}
