/**
 * Another PC on the shop network (LAN part 3, roadmap section 8): this PC uses
 * the main PC's data instead of its own. Plain Node (no Electron), so the
 * backend's tests can pair and talk to a real main PC with it
 * (backend/test/network.test.js) and Vitest can test the rest.
 *
 * - Pairing (the main PC's side is backend/src/services/networkPairing.js):
 *   this PC sends a nonce, reads the certificate the main PC shows, checks the
 *   main PC's proof that it knows the code, and only then sends its own proof,
 *   to the same certificate. The code itself is never sent. The proofs are
 *   duplicated here (the backend isn't inside app.asar); a backend test checks
 *   both give the same.
 * - Every later connection is pinned to that certificate (pinnedAgent): the
 *   fingerprint is checked once the TLS handshake ends, before anything is
 *   sent, so the device token and sign-ins only ever go to the main PC.
 * - main-pc.json in the data folder says this PC uses a main PC. The device
 *   token in it is encrypted with Windows' DPAPI when Electron can
 *   (electron/main.js passes safeStorage).
 */
import crypto from 'crypto';
import fs from 'fs';
import https from 'https';
import path from 'path';
import tls from 'tls';

export const DEFAULT_NETWORK_PORT = 47821;
export const MAIN_PC_FILE = 'main-pc.json';
/** How long reaching the main PC may take before it counts as unreachable */
export const CONNECT_TIMEOUT_MS = 5000;
const REQUEST_TIMEOUT_MS = 15000;

const PROTOCOL = 'adurofie-pair-v1';
const CODE_LENGTH = 10;
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const FINGERPRINT = /^[0-9a-f]{64}$/;

// --- The pairing code and proofs (same as services/networkPairing.js) ---

/** A code as typed (any case, spaces, dashes, O for 0, I or L for 1), or null */
export function normalizeCode(input) {
  const code = String(input ?? '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (code.length !== CODE_LENGTH || [...code].some((character) => !CODE_ALPHABET.includes(character))) return null;
  return code;
}

function proof(role, { code, fingerprint, tillNonce, serverNonce }) {
  const key = normalizeCode(code);
  if (!key) throw new Error('Not a pairing code');
  return crypto
    .createHmac('sha256', key)
    .update([PROTOCOL, role, String(fingerprint).toLowerCase(), tillNonce, serverNonce].join('\n'))
    .digest('hex');
}

/** The main PC's proof that it knows the code (checked here) */
export const serverProof = (values) => proof('main-pc', values);
/** This PC's proof that it knows the code (checked by the main PC) */
export const tillProof = (values) => proof('pc', values);
const makeNonce = () => crypto.randomBytes(16).toString('hex');

function sameText(a, b) {
  const left = Buffer.from(String(a), 'utf8');
  const right = Buffer.from(String(b), 'utf8');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/** SHA-256 of a certificate (DER), as hex */
export const certificateFingerprint = (raw) => crypto.createHash('sha256').update(raw).digest('hex');

/** AB:CD:... in groups, as the main PC's Settings shows it */
export const formatFingerprint = (fingerprint) =>
  String(fingerprint || '')
    .toUpperCase()
    .match(/.{1,2}/g)
    ?.join(':') || '';

// --- The main PC's address ---

const HOST_NAME = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

/**
 * The address typed on this PC ("192.168.1.20:47821", "192.168.1.20",
 * "FRONT-DESK", "https://192.168.1.20:47821/") as { host, port }, or null.
 * The port is the main PC's sharing port, 47821 unless it was changed.
 */
export function parseMainPcAddress(text) {
  let value = String(text ?? '').trim();
  value = value.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (!value || /[\s/?#@]/.test(value)) return null;
  let host;
  let portText = null;
  const bracketed = value.match(/^\[([0-9A-Fa-f:.]+)\](?::(\d+))?$/);
  if (bracketed) {
    [, host, portText = null] = bracketed;
  } else {
    const parts = value.split(':');
    if (parts.length > 2) return null;
    [host, portText = null] = parts;
  }
  if (portText !== null && !/^\d{1,5}$/.test(portText)) return null;
  const port = portText === null ? DEFAULT_NETWORK_PORT : Number(portText);
  if (port < 1024 || port > 65535) return null;
  const isIpv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  if (isIpv4 && host.split('.').some((part) => Number(part) > 255)) return null;
  if (!bracketed && !isIpv4 && !HOST_NAME.test(host)) return null;
  return { host, port };
}

/** "192.168.1.20:47821" ([..] around an IPv6 address) */
export const addressText = ({ host, port }) => `${host.includes(':') ? `[${host}]` : host}:${port}`;

// --- Connections pinned to the main PC's certificate ---

function errorWithCode(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Opens TLS to the main PC (its certificate is self-signed, so Node's checks
 * are off) and calls back with the socket only once the certificate is the
 * pinned one (or onPeer, when pairing, has seen it). Nothing is written to
 * the socket before that.
 */
function connectChecked(options, { fingerprint, onPeer }, callback) {
  const socket = tls.connect({ ...options, rejectUnauthorized: false, session: undefined });
  let settled = false;
  const fail = (error) => {
    if (settled) return;
    settled = true;
    socket.destroy();
    callback(error);
  };
  socket.setTimeout(CONNECT_TIMEOUT_MS, () =>
    fail(errorWithCode('ETIMEDOUT', `The main PC didn't answer within ${CONNECT_TIMEOUT_MS / 1000} seconds`))
  );
  socket.once('error', fail);
  socket.once('secureConnect', () => {
    const certificate = socket.getPeerCertificate();
    const seen = certificate?.raw ? certificateFingerprint(certificate.raw) : null;
    if (!seen) return fail(errorWithCode('CERTIFICATE_CHANGED', 'The main PC showed no certificate'));
    if (fingerprint && !sameText(seen, String(fingerprint).toLowerCase())) {
      return fail(errorWithCode('CERTIFICATE_CHANGED', 'The main PC showed a different certificate from the one it was paired with'));
    }
    onPeer?.(seen);
    settled = true;
    socket.setTimeout(0);
    socket.removeListener('error', fail);
    callback(null, socket);
  });
}

/**
 * An https.Agent whose connections only reach the PC with this certificate
 * (SHA-256 hex). Errors: CERTIFICATE_CHANGED, or the connection's own
 * (ECONNREFUSED, ETIMEDOUT, EHOSTUNREACH, ENOTFOUND ...).
 */
export class PinnedAgent extends https.Agent {
  constructor(fingerprint, { onPeer, ...options } = {}) {
    // timeout: an idle connection is dropped after 30 s, or a second before
    // the main PC's own Keep-Alive timeout (Node reads its hint only when
    // the agent has a timeout), so a connection it closed is rarely reused
    super({ keepAlive: true, maxSockets: 16, timeout: 30000, ...options });
    if (fingerprint !== null && !FINGERPRINT.test(String(fingerprint).toLowerCase())) {
      throw new Error('Not a certificate fingerprint');
    }
    this.fingerprint = fingerprint === null ? null : String(fingerprint).toLowerCase();
    this.onPeer = onPeer;
  }

  createConnection(options, callback) {
    connectChecked(options, { fingerprint: this.fingerprint, onPeer: this.onPeer }, callback);
    // The socket is handed over through the callback, once checked
    return undefined;
  }
}

/** The main PC's error answer: { code, message }, or null */
function apiError(body) {
  return body && typeof body === 'object' && body.error && typeof body.error.code === 'string'
    ? { code: body.error.code, message: String(body.error.message || '') }
    : null;
}

/**
 * A kept-alive connection the main PC closed just as it was reused: a read
 * can safely be sent again on a new one
 */
export const closedWhileReused = (request, error) => Boolean(request?.reusedSocket) && error?.code === 'ECONNRESET';

/** One JSON request to the main PC: { status, body } (body null if not JSON) */
export async function requestMainPc(options) {
  try {
    return await requestOnce(options);
  } catch (error) {
    if ((options.method || 'GET') !== 'GET' || !error.retryable) throw error;
    return requestOnce(options);
  }
}

function requestOnce({ host, port, agent, method = 'GET', apiPath, body, headers = {}, timeoutMs = REQUEST_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const sent = { Accept: 'application/json', ...headers };
    if (payload) {
      sent['Content-Type'] = 'application/json';
      sent['Content-Length'] = Buffer.byteLength(payload);
    }
    const request = https.request({ host, port, method, path: `/api/v1${apiPath}`, headers: sent, agent, timeout: timeoutMs }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        text += chunk;
        if (text.length > 1024 * 1024) request.destroy(errorWithCode('NOT_MAIN_PC', 'The answer was too long'));
      });
      response.on('end', () => {
        let parsed = null;
        try {
          parsed = JSON.parse(text);
        } catch {
          // not JSON: not an Adurofie main PC
        }
        resolve({ status: response.statusCode, body: parsed });
      });
      response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(errorWithCode('ETIMEDOUT', 'The main PC took too long to answer')));
    request.on('error', (error) => {
      if (closedWhileReused(request, error)) error.retryable = true;
      reject(error);
    });
    if (payload) request.write(payload);
    request.end();
  });
}

// --- Pairing ---

/** Do two app versions agree on major.minor (as middleware/network.js)? Either unknown: yes */
export function sameAppRelease(a, b) {
  const release = (version) => String(version).trim().split('.').slice(0, 2).join('.');
  if (!a || !b) return true;
  return release(a) === release(b);
}

const UNREACHABLE = new Set(['ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'EPIPE']);

/** What to tell the person pairing when the main PC can't be reached */
function unreachableText(error, where) {
  if (error.code === 'ENOTFOUND' || error.code === 'EAI_AGAIN') {
    return `No PC called "${where.host}" was found on the network. Type the address the main PC's Settings > Other PCs shows.`;
  }
  if (error.code === 'ECONNREFUSED') {
    return `Nothing answered at ${addressText(where)}. Check the address and port, and that sharing is on in the main PC's Settings > Other PCs.`;
  }
  return `Could not reach ${addressText(where)}. Check that the main PC is on, Adurofie is running there with sharing on, and both PCs are on the same network.`;
}

/**
 * Pairs this PC with the main PC: { host, port, fingerprint, device: { id,
 * name }, token, version }. Errors carry a code and a message to show:
 * NOT_AN_ADDRESS, NOT_A_CODE, MAIN_PC_UNREACHABLE, NOT_MAIN_PC, WRONG_CODE
 * (the main PC's proof didn't match: the code is wrong, or this isn't the PC
 * that showed it), APP_VERSION_DIFFERS, or the main PC's own (NO_PAIRING_CODE,
 * PAIRING_FAILED, PLAN_LIMIT_REACHED, FEATURE_NOT_IN_PLAN ...).
 */
export async function pairWithMainPc({ address, code, name, version }) {
  const where = typeof address === 'string' ? parseMainPcAddress(address) : address;
  if (!where) {
    throw errorWithCode('NOT_AN_ADDRESS', 'Type the main PC\'s address as its Settings > Other PCs shows it, for example 192.168.1.20:47821.');
  }
  if (!normalizeCode(code)) {
    throw errorWithCode('NOT_A_CODE', 'Type the 10-character code the main PC shows, for example AB1CD-EF0GH.');
  }

  let seen = null;
  const firstAgent = new PinnedAgent(null, { keepAlive: false, onPeer: (fingerprint) => (seen = fingerprint) });
  const tillNonce = makeNonce();
  const call = async (agent, options) => {
    try {
      return await requestMainPc({ ...where, agent, ...options });
    } catch (error) {
      if (UNREACHABLE.has(error.code)) throw errorWithCode('MAIN_PC_UNREACHABLE', unreachableText(error, where));
      if (error.code === 'CERTIFICATE_CHANGED') {
        throw errorWithCode('CERTIFICATE_CHANGED', 'The main PC\'s certificate changed while pairing. Try again.');
      }
      throw errorWithCode('NOT_MAIN_PC', `${addressText(where)} isn't an Adurofie main PC (${error.message}).`);
    } finally {
      agent.destroy();
    }
  };
  const notMainPc = () => errorWithCode('NOT_MAIN_PC', `${addressText(where)} isn't an Adurofie main PC. Check the address and port.`);

  const start = await call(firstAgent, { method: 'POST', apiPath: '/network/pair/start', body: { tillNonce } });
  if (!start.body) throw notMainPc();
  if (start.status !== 200) {
    const refusal = apiError(start.body);
    if (!refusal) throw notMainPc();
    throw errorWithCode(refusal.code, refusal.message);
  }
  const { serverNonce, serverProof: sentProof, version: mainPcVersion } = start.body.data || {};
  if (!seen || typeof serverNonce !== 'string' || typeof sentProof !== 'string') throw notMainPc();
  const values = { code, fingerprint: seen, tillNonce, serverNonce };
  if (!sameText(sentProof.toLowerCase(), serverProof(values))) {
    throw errorWithCode(
      'WRONG_CODE',
      'That code doesn\'t match the one the main PC shows (or this address isn\'t the main PC). Check the code and try again.'
    );
  }
  if (!sameAppRelease(version, mainPcVersion)) {
    throw errorWithCode(
      'APP_VERSION_DIFFERS',
      `This PC has Adurofie PMS ${version} and the main PC has ${mainPcVersion}. Update the older one so both have the same version, then pair.`
    );
  }

  // Only to the certificate the main PC proved itself with
  const pinned = new PinnedAgent(seen, { keepAlive: false });
  const finish = await call(pinned, {
    method: 'POST',
    apiPath: '/network/pair/finish',
    body: { serverNonce, tillProof: tillProof(values), name },
    headers: version ? { 'X-App-Version': version } : {},
  });
  if (finish.status !== 201) {
    const refusal = apiError(finish.body);
    if (!refusal) throw notMainPc();
    throw errorWithCode(refusal.code, refusal.message);
  }
  const { device, token } = finish.body.data || {};
  if (!device?.id || typeof token !== 'string') throw notMainPc();
  return { ...where, fingerprint: seen, device: { id: device.id, name: device.name }, token, version: mainPcVersion || null };
}

// --- Is the main PC still there? ---

/**
 * What this PC can do with the main PC now. state:
 * - connected: paired, in the plan, same version
 * - unreachable: no answer (off, Adurofie closed, sharing off, network)
 * - certificate-changed: something else answers at its address, or the main
 *   PC made a new certificate: pair again
 * - removed: the main PC no longer knows this PC: pair again
 * - not-in-plan: the plan no longer includes Multi-PC (LAN)
 * - version-differs: update the older PC
 */
export const TILL_STATES = ['connected', 'unreachable', 'certificate-changed', 'removed', 'not-in-plan', 'version-differs'];

const STATE_OF_CODE = {
  DEVICE_NOT_PAIRED: 'removed',
  NETWORK_NOT_IN_PLAN: 'not-in-plan',
  APP_VERSION_DIFFERS: 'version-differs',
};

/** The state for one of the main PC's refusals, or null if it isn't about this PC */
export const stateOfRefusal = (code) => STATE_OF_CODE[code] || null;

/** The state for a connection that failed */
export function stateOfConnectionError(error) {
  if (error?.code === 'CERTIFICATE_CHANGED') {
    return {
      state: 'certificate-changed',
      message: 'Another certificate answers at the main PC\'s address. If the main PC was set up again, pair this PC again.',
    };
  }
  return { state: 'unreachable', message: error?.message || 'No answer' };
}

/**
 * Asks the main PC whether this PC still works with it (GET
 * /network/device): { state, message, device?, pharmacy?, version?, checkedAt }
 */
export async function checkMainPc({ host, port, agent, token, version }) {
  const checkedAt = new Date().toISOString();
  try {
    const headers = { 'X-Device-Token': token || '' };
    if (version) headers['X-App-Version'] = version;
    const answer = await requestMainPc({ host, port, agent, apiPath: '/network/device', headers, timeoutMs: CONNECT_TIMEOUT_MS * 2 });
    if (answer.status === 200 && answer.body?.data?.device) {
      const { device, pharmacy = null, version: mainPcVersion = null } = answer.body.data;
      return { state: 'connected', message: null, device, pharmacy, version: mainPcVersion, checkedAt };
    }
    const refusal = apiError(answer.body);
    const state = refusal && stateOfRefusal(refusal.code);
    if (state) return { state, message: refusal.message, checkedAt };
    // Restoring a backup (503) or something else: it can't serve this PC now
    return {
      state: 'unreachable',
      message: refusal?.message || `The main PC answered ${answer.status}`,
      checkedAt,
    };
  } catch (error) {
    return { ...stateOfConnectionError(error), checkedAt };
  }
}

/**
 * Checks the main PC every everyMs while connected, every problemMs while
 * not, and tells onChange each time the state or message changes. check()
 * resolves to checkMainPc()'s answer. { now(): check at once, stop(), last() }
 */
export function createMainPcMonitor({ check, onChange, everyMs = 15000, problemMs = 3000, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let timer = null;
  let stopped = false;
  let current = null;
  let running = null;

  const schedule = () => {
    if (stopped) return;
    clearTimer(timer);
    timer = setTimer(() => {
      run();
    }, current?.state === 'connected' ? everyMs : problemMs);
  };

  const note = (status) => {
    const changed = !current || current.state !== status.state || current.message !== status.message;
    current = status;
    if (changed) onChange?.(status);
  };

  async function run() {
    if (running) return running;
    running = (async () => {
      try {
        note(await check());
      } catch (error) {
        note({ ...stateOfConnectionError(error), checkedAt: new Date().toISOString() });
      } finally {
        running = null;
        schedule();
      }
      return current;
    })();
    return running;
  }

  return {
    now: run,
    /** A request through the proxy found a problem: tell at once, check again soon */
    report(status) {
      if (stopped) return;
      note({ checkedAt: new Date().toISOString(), message: null, ...status });
      schedule();
    },
    last: () => current,
    stop() {
      stopped = true;
      clearTimer(timer);
    },
  };
}

// --- main-pc.json ---

/**
 * The main PC this PC uses, or null if it uses its own data. A file that
 * can't be read, or a token that can't be decrypted (the data folder copied
 * to another Windows user), still means "uses a main PC": token is then null
 * and the PC must pair again.
 * decrypt(base64) -> text, for a token saved as protection 'dpapi'.
 */
export function readMainPc(dataDir, { decrypt } = {}) {
  const file = path.join(dataDir, MAIN_PC_FILE);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    return { host: null, port: null, fingerprint: null, token: null, problem: 'unreadable' };
  }
  let saved;
  try {
    saved = JSON.parse(text);
  } catch {
    return { host: null, port: null, fingerprint: null, token: null, problem: 'unreadable' };
  }
  const where =
    (typeof saved?.host === 'string' && Number.isInteger(saved?.port) && parseMainPcAddress(addressText({ host: saved.host, port: saved.port }))) ||
    { host: null, port: null };
  const fingerprint = FINGERPRINT.test(String(saved?.fingerprint || '')) ? saved.fingerprint : null;
  let token = null;
  try {
    if (saved?.token?.protection === 'dpapi' && decrypt) token = decrypt(saved.token.value);
    else if (saved?.token?.protection === 'none') token = saved.token.value;
  } catch {
    token = null;
  }
  const result = {
    host: where.host,
    port: where.port,
    fingerprint,
    token: typeof token === 'string' && token ? token : null,
    device: saved?.device?.id ? { id: String(saved.device.id), name: String(saved.device.name || '') } : null,
    pharmacy: typeof saved?.pharmacy === 'string' ? saved.pharmacy : null,
    pairedAt: typeof saved?.pairedAt === 'string' ? saved.pairedAt : null,
  };
  if (!result.host || !result.fingerprint || !result.token) result.problem = 'unreadable';
  return result;
}

/**
 * Saves the main PC this PC was paired with (written to a temporary file and
 * renamed, so a crash leaves the old file or the new one).
 * encrypt(text) -> base64, or null when Windows' encryption isn't available.
 */
export function writeMainPc(dataDir, { host, port, fingerprint, device, token, pharmacy = null }, { encrypt } = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const encrypted = encrypt ? encrypt(token) : null;
  const saved = {
    version: 1,
    host,
    port,
    fingerprint,
    device: device ? { id: device.id, name: device.name } : null,
    pharmacy,
    token: encrypted ? { protection: 'dpapi', value: encrypted } : { protection: 'none', value: token },
    pairedAt: new Date().toISOString(),
  };
  const file = path.join(dataDir, MAIN_PC_FILE);
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(saved, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
  return file;
}

/** This PC uses its own data again */
export function forgetMainPc(dataDir) {
  fs.rmSync(path.join(dataDir, MAIN_PC_FILE), { force: true });
}
