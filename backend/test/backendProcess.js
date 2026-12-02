/**
 * The real backend in a child process, started the way electron/main.js
 * starts it: src/index.js with NODE_ENV=development, any free loopback port,
 * a client token, an IPC channel, and its data in a folder of its own. For
 * tests of what only the whole process does: the IPC messages, shutting
 * down, and starting again after being stopped part-way.
 *
 * Not a test file itself (node --test runs test/*.test.js only).
 */
import { spawn } from 'child_process';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import knex from 'knex';
import { buildPharmacyDatabase, deviceIdOf, setBackupLicence } from './backupFixtures.js';
import { TEST_KEY_ENV } from './licenceSigning.js';

const BACKEND_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// The migrations buildPharmacyDatabase runs in the test process log through
// the backend's logger; the spawned backend gets its own LOG_LEVEL
process.env.LOG_LEVEL = 'silent';

/**
 * A pharmacy database whose plan includes backups (as buildPharmacyDatabase,
 * plus a licence signed for the PC of the data folder the file is in)
 */
export async function buildLicensedPharmacy(file, options = {}) {
  const owner = await buildPharmacyDatabase(file, options);
  const connection = knex({ client: 'better-sqlite3', connection: { filename: file }, useNullAsDefault: true });
  try {
    await setBackupLicence(connection, owner.organizationId, true, { deviceId: deviceIdOf(path.dirname(file)) });
  } finally {
    await connection.destroy();
  }
  return owner;
}

/**
 * Start the backend with its data in dataDir. Returns at once; await
 * backend.ready for { port }.
 */
export function spawnBackend(dataDir, { logLevel = 'info', env: extraEnv = {} } = {}) {
  const clientToken = crypto.randomBytes(16).toString('hex');
  const env = {
    ...process.env,
    NODE_ENV: 'development',
    DB_CLIENT: 'sqlite',
    HOST: '127.0.0.1',
    PORT: '0',
    BACKEND_CLIENT_TOKEN: clientToken,
    DB_PATH: path.join(dataDir, 'pharmacy.db'),
    DATA_DIR: dataDir,
    LOG_LEVEL: logLevel,
    // Trust this test process's licence signing key (the preload below)
    ...TEST_KEY_ENV,
    ...extraEnv,
  };
  // Set by node --test for this process: the backend would refuse to start
  // with NODE_ENV=development (src/config/database.js)
  delete env.NODE_TEST_CONTEXT;
  delete env.TEST_DB_PATH;
  // No licence server: no network calls from the test
  delete env.LICENSE_API_URL;

  const preload = pathToFileURL(path.join(BACKEND_DIR, 'test', 'trustTestLicenceKey.js')).href;
  const child = spawn(process.execPath, ['--import', preload, path.join('src', 'index.js')], {
    cwd: BACKEND_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  });

  let output = '';
  child.stdout.on('data', (data) => { output += data; });
  child.stderr.on('data', (data) => { output += data; });

  const messages = [];
  const waiters = new Set();
  child.on('message', (message) => {
    messages.push(message);
    for (const waiter of [...waiters]) waiter(message);
  });

  let exitInfo = null;
  const exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      exitInfo = { code, signal, at: Date.now() };
      for (const waiter of [...waiters]) waiter(null);
      resolve(exitInfo);
    });
  });

  /**
   * The first message (already received or still to come) for which
   * predicate is true. Rejects if the backend exits first or after timeoutMs.
   */
  function waitForMessage(predicate, { timeoutMs = 30000, fromIndex = 0 } = {}) {
    const earlier = messages.slice(fromIndex).find(predicate);
    if (earlier) return Promise.resolve(earlier);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => done(reject, new Error(`No matching message from the backend within ${timeoutMs} ms\n${output}`)), timeoutMs);
      function done(settle, value) {
        clearTimeout(timer);
        waiters.delete(waiter);
        settle(value);
      }
      function waiter(message) {
        if (message === null) {
          done(reject, new Error(`The backend exited (${JSON.stringify(exitInfo)}) before sending the message\n${output}`));
        } else if (predicate(message)) {
          done(resolve, message);
        }
      }
      waiters.add(waiter);
    });
  }

  const ready = waitForMessage((message) => message.type === 'ready' || message.type === 'error', { timeoutMs: 60000 }).then((message) => {
    if (message.type === 'error') throw new Error(`The backend failed to start: ${message.message}`);
    return { port: message.port };
  });

  async function request(method, route, { body, token } = {}) {
    const { port } = await ready;
    const response = await fetch(`http://127.0.0.1:${port}/api/v1${route}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-client-token': clientToken,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  async function signIn(username, password) {
    const { status, body } = await request('POST', '/auth/login', { body: { username, password } });
    if (status !== 200) throw new Error(`Sign-in failed: ${JSON.stringify(body)}`);
    return body.data.token;
  }

  let nextId = 0;
  /**
   * Send a request message and resolve with its {type: '<x>-result', id} answer
   */
  function ask(message, { timeoutMs = 60000 } = {}) {
    nextId += 1;
    const id = `test-${nextId}`;
    const fromIndex = messages.length;
    child.send({ ...message, id });
    return waitForMessage((answer) => answer.id === id && String(answer.type).endsWith('-result'), { timeoutMs, fromIndex });
  }

  function send(message) {
    child.send(message);
  }

  /**
   * Send {type: 'shutdown'}; resolves with how long the backend took to exit
   */
  async function shutdown() {
    const started = Date.now();
    send({ type: 'shutdown' });
    const info = await exited;
    return { ...info, ms: info.at - started };
  }

  async function kill() {
    if (!exitInfo) child.kill('SIGKILL');
    return exited;
  }

  return {
    child,
    ready,
    messages,
    exited,
    output: () => output,
    waitForMessage,
    request,
    signIn,
    ask,
    send,
    shutdown,
    kill,
  };
}
