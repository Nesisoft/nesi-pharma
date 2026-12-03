/**
 * The page's backend on a PC that uses the main PC (LAN part 3): instead of
 * starting its own backend, Electron runs this small server on 127.0.0.1 and
 * hands its address to the page, as it would its own backend's. The page and
 * its Content Security Policy stay as they are (connections to 127.0.0.1
 * only); this forwards /api/v1 to the main PC over HTTPS pinned to its
 * certificate (electron/tillClient.js), with this PC's device token.
 *
 * It keeps the rules of the PC's own backend: only this PC (a loopback Host
 * header, so a web page can't reach it by DNS rebinding) and only the app's
 * page (the per-launch client token, which never leaves this PC).
 *
 * A request that finds a problem (no answer, another certificate, this PC
 * removed, the plan without Multi-PC, another version) is answered with the
 * main PC's refusal, or 503 MAIN_PC_UNREACHABLE / CERTIFICATE_CHANGED, and
 * reported to onProblem, so the window says so at once.
 */
import crypto from 'crypto';
import http from 'http';
import https from 'https';
import { stateOfRefusal, stateOfConnectionError, closedWhileReused } from './tillClient.js';

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);
// Never sent on: this PC's own headers, and what the main PC must not take
// from the page (the device token and version are this PC's, set below)
const NOT_FORWARDED = new Set([
  ...HOP_BY_HOP,
  'host',
  'origin',
  'referer',
  'cookie',
  'x-client-token',
  'x-device-token',
  'x-app-version',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'forwarded',
  // Answers come back as they are, so a refusal can be read
  'accept-encoding',
]);
const PAGE_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const SNIFFED_STATUSES = new Set([401, 403, 409]);
const MAX_SNIFFED_BYTES = 64 * 1024;

export const REQUEST_TIMEOUT_MS = 2 * 60 * 1000;

function sameToken(sent, expected) {
  const left = Buffer.from(String(sent || ''));
  const right = Buffer.from(String(expected));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function sendError(res, status, code, message, headers = {}) {
  const body = JSON.stringify({ success: false, error: { code, message } });
  res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

const UNREACHABLE_TEXT =
  'This PC can\'t reach the main PC. Check that the main PC is on and Adurofie is running there with sharing on.';

/**
 * Starts the proxy: { port, url, close() }.
 * - getTarget() -> { host, port, agent, token } (agent: a PinnedAgent), or
 *   null while this PC isn't paired
 * - clientToken: the page's per-launch token
 * - version: this app's version (the main PC refuses another major.minor)
 * - onProblem({ state, message }): a request found a problem (tillClient's states)
 */
export function startTillProxy({ getTarget, clientToken, version, onProblem, timeoutMs = REQUEST_TIMEOUT_MS, listenHost = '127.0.0.1' }) {
  if (!clientToken) throw new Error('The proxy needs the page\'s client token');
  let ownHosts = new Set();

  const server = http.createServer((req, res) => {
    const origin = req.headers.origin;
    // The packaged page (file://) sends "null"; a development run the Vite server's address
    if (origin !== undefined && origin !== 'null' && !PAGE_ORIGIN.test(origin)) {
      return sendError(res, 403, 'FORBIDDEN_ORIGIN', 'Requests must come from the Adurofie PMS app');
    }
    const cors = origin === undefined ? {} : { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
    if (!ownHosts.has(String(req.headers.host || '').toLowerCase())) {
      return sendError(res, 403, 'FORBIDDEN_HOST', 'This service only accepts requests from this computer', cors);
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        ...cors,
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': String(req.headers['access-control-request-headers'] || 'Content-Type, Authorization, X-Client-Token'),
        'Access-Control-Max-Age': '600',
      });
      return res.end();
    }
    const url = String(req.url || '');
    if (!url.startsWith('/api/v1/')) {
      return sendError(res, 404, 'NOT_FOUND', `Route ${req.method} ${url} not found`, cors);
    }
    const isHealth = req.method === 'GET' && url.split('?')[0] === '/api/v1/health';
    if (!isHealth && !sameToken(req.headers['x-client-token'], clientToken)) {
      return sendError(res, 403, 'FORBIDDEN_CLIENT', 'Requests must come from the Adurofie PMS app', cors);
    }
    const target = getTarget();
    if (!target?.host || !target.agent) {
      return sendError(res, 503, 'MAIN_PC_UNREACHABLE', UNREACHABLE_TEXT, cors);
    }

    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (!NOT_FORWARDED.has(name)) headers[name] = value;
    }
    headers['x-device-token'] = target.token || '';
    if (version) headers['x-app-version'] = version;

    let pageGone = false;
    let upstream = null;
    // A read (no body) may go again once on a new connection if the main PC
    // closed the kept-alive one just as it was reused
    const canRetry = req.method === 'GET' || req.method === 'HEAD';
    res.on('close', () => {
      if (!res.writableFinished) {
        pageGone = true;
        upstream?.destroy();
      }
    });

    const send = (retried) => {
      upstream = https.request(
        { host: target.host, port: target.port, method: req.method, path: url, headers, agent: target.agent, timeout: timeoutMs },
        (answer) => {
          const status = answer.statusCode;
          const answerHeaders = { ...cors };
          for (const [name, value] of Object.entries(answer.headers)) {
            if (!HOP_BY_HOP.has(name) && !name.startsWith('access-control-')) answerHeaders[name] = value;
          }
          const sniff = SNIFFED_STATUSES.has(status) && /json/i.test(String(answer.headers['content-type'] || ''));
          if (!sniff) {
            res.writeHead(status, answerHeaders);
            answer.pipe(res);
            return;
          }
          // A refusal about this PC (removed, plan, version): tell the window
          const chunks = [];
          let size = 0;
          answer.on('data', (chunk) => {
            size += chunk.length;
            if (size <= MAX_SNIFFED_BYTES) chunks.push(chunk);
          });
          answer.on('end', () => {
            const body = Buffer.concat(chunks);
            if (size <= MAX_SNIFFED_BYTES) {
              try {
                const refusal = JSON.parse(body.toString('utf8'))?.error;
                const state = stateOfRefusal(refusal?.code);
                if (state) onProblem?.({ state, message: String(refusal.message || '') });
              } catch {
                // not JSON after all
              }
            }
            res.writeHead(status, answerHeaders);
            res.end(size <= MAX_SNIFFED_BYTES ? body : undefined);
          });
          answer.on('error', () => res.destroy());
        }
      );
      const request = upstream;
      request.on('timeout', () => {
        const error = new Error('The main PC took too long to answer');
        error.code = 'REQUEST_TIMEOUT';
        request.destroy(error);
      });
      request.on('error', (error) => {
        if (pageGone) return;
        if (res.headersSent) {
          res.destroy();
          return;
        }
        if (canRetry && !retried && closedWhileReused(request, error)) {
          send(true);
          return;
        }
        if (error.code === 'REQUEST_TIMEOUT') {
          // Slow, not gone (a long report): the status checks decide
          return sendError(res, 504, 'MAIN_PC_SLOW', 'The main PC took too long to answer. Try again.', cors);
        }
        const problem = stateOfConnectionError(error);
        onProblem?.(problem);
        if (problem.state === 'certificate-changed') {
          return sendError(res, 503, 'CERTIFICATE_CHANGED', problem.message, cors);
        }
        return sendError(res, 503, 'MAIN_PC_UNREACHABLE', UNREACHABLE_TEXT, cors);
      });
      if (canRetry) request.end();
      else req.pipe(request);
    };
    send(false);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, listenHost, () => {
      server.removeListener('error', reject);
      const { port } = server.address();
      ownHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
      resolve({
        port,
        url: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            server.closeAllConnections?.();
          }),
      });
    });
  });
}
