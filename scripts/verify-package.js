/**
 * Smoke-test a packaged app with the Node.js runtime it ships:
 * 1. the backend's native modules (better-sqlite3) load;
 * 2. the backend starts on a fresh database and answers its health check;
 * 3. backups and restore work: a pharmacy is set up, makes a backup (SQLite's
 *    backup API, checked in a worker thread), backs up what it saved next
 *    when the app closes (the IPC message electron/closeFlow.js sends), and a
 *    second fresh install restores the first backup in the first-run wizard
 *    and signs in to it.
 *
 * Runs as electron-builder's afterPack hook, so a broken package fails the
 * build before an installer is made. To check an existing build:
 *   npm run verify:package [-- <unpacked app dir>]   (default: release/win-unpacked etc.)
 * The same checks on the source tree (this Node.js and backend/):
 *   npm run verify:package -- --source
 *
 * Backups are a paid feature, and from 1.4.0 the app trusts only licences the
 * licence server signed (backend/src/services/licenceToken.js). So the check
 * signs its test licence (for an hour, for the check's own PC id) with the
 * licence signing key: ADUROFIE_LICENCE_SIGNING_KEY_FILE, by default
 * %USERPROFILE%\.adurofie\licence-signing-key.pem (made by
 * `npm run licence:keygen` in nesi-pharma-admin/server). Without it the check
 * stops and says so: build installers on the PC that has the key.
 */

import { execFileSync, spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);

const SIGNING_KEY_FILE =
  process.env.ADUROFIE_LICENCE_SIGNING_KEY_FILE || path.join(os.homedir(), '.adurofie', 'licence-signing-key.pem');

/**
 * A licence token for the check's licence, as the licence server signs one
 * (admin platform: server/src/utils/licenceToken.ts), valid for an hour
 */
function signCheckLicence({ licenseKey, deviceId, features }) {
  if (!fs.existsSync(SIGNING_KEY_FILE)) {
    throw new Error(
      `The licence signing key is not on this PC (${SIGNING_KEY_FILE}). The packaging check signs its test licence with it, since the app trusts only signed licences. Build on the PC that has the key, or set ADUROFIE_LICENCE_SIGNING_KEY_FILE.`
    );
  }
  const privateKey = crypto.createPrivateKey(fs.readFileSync(SIGNING_KEY_FILE, 'utf8'));
  const publicDer = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
  const now = new Date();
  const claims = {
    typ: 'licence',
    kid: crypto.createHash('sha256').update(publicDer).digest('hex').slice(0, 16),
    lid: 'package-check',
    khash: crypto.createHash('sha256').update(licenseKey.trim().toUpperCase()).digest('hex'),
    aid: 'package-check',
    dev: deviceId,
    plan: 'standard',
    tier: 'STANDARD',
    features,
    exp: null,
    iat: now.toISOString(),
    until: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signature = crypto.sign(null, Buffer.from(`v1.${payload}`), privateKey).toString('base64url');
  return `v1.${payload}.${signature}`;
}
const __dirname = path.dirname(__filename);

const BACKEND_START_TIMEOUT_MS = 60000;
const BACKEND_STOP_TIMEOUT_MS = 10000;
const REQUEST_TIMEOUT_MS = 120000;
const CHECK_PHARMACY_NAME = 'Package Check Pharmacy';

// electron-builder's unpacked output folder per build machine platform
const DEFAULT_APP_OUT_DIRS = {
  win32: 'win-unpacked',
  linux: 'linux-unpacked',
  darwin: process.arch === 'arm64' ? 'mac-arm64' : 'mac',
};

function getResourcesDir(appOutDir, platform) {
  if (platform !== 'darwin') {
    return path.join(appOutDir, 'resources');
  }
  const appBundle = fs.readdirSync(appOutDir).find((name) => name.endsWith('.app'));
  if (!appBundle) {
    throw new Error(`No .app bundle found in ${appOutDir}`);
  }
  return path.join(appOutDir, appBundle, 'Contents', 'Resources');
}

/**
 * Load better-sqlite3 the way the backend does - fails with a
 * NODE_MODULE_VERSION error if it was compiled for another Node.js major
 */
function checkNativeModules(nodeExecutable, backendDir) {
  const betterSqlite3 = path.join(backendDir, 'node_modules', 'better-sqlite3');
  const script =
    `const db = require(${JSON.stringify(betterSqlite3)})(':memory:');` +
    "const { version } = db.prepare('select sqlite_version() as version').get();" +
    "console.log(`better-sqlite3 OK (Node.js ${process.version}, SQLite ${version})`);";
  execFileSync(nodeExecutable, ['-e', script], { stdio: 'inherit' });
}

/**
 * Run a read-only query on a database file with the backend's better-sqlite3
 * (and the Node.js that runs the backend)
 */
function queryFile(nodeExecutable, backendDir, file, sql, params = []) {
  const betterSqlite3 = path.join(backendDir, 'node_modules', 'better-sqlite3');
  const script =
    `const db = require(${JSON.stringify(betterSqlite3)})(${JSON.stringify(file)}, { readonly: true, fileMustExist: true });` +
    `console.log(JSON.stringify(db.prepare(${JSON.stringify(sql)}).all(...${JSON.stringify(params)})));` +
    'db.close();';
  return JSON.parse(execFileSync(nodeExecutable, ['-e', script], { encoding: 'utf8' }));
}

/**
 * Start the backend the way electron/main.js does (IPC "ready" message, any
 * free loopback port, a client token), with its data in dataDir. Resolves
 * once /api/v1/health answers, with { port, request(), ask(), stop() }.
 */
function startBackend(nodeExecutable, backendDir, dataDir) {
  const clientToken = crypto.randomBytes(32).toString('hex');
  let output = '';
  let exited = false;
  let exitInfo = null;
  let onExit = null;
  // ask(): questions over IPC awaiting their {type: '<x>-result', id} answer
  const pendingAnswers = new Map();
  let nextAnswerId = 0;

  return new Promise((resolve, reject) => {
    let settled = false;

    const child = spawn(nodeExecutable, [path.join('src', 'index.js')], {
      cwd: backendDir,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        DB_CLIENT: 'sqlite',
        HOST: '127.0.0.1',
        PORT: '0',
        BACKEND_CLIENT_TOKEN: clientToken,
        DB_PATH: path.join(dataDir, 'pharmacy.db'),
        DATA_DIR: dataDir,
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    });
    // 'close' comes after the last output, so a dying backend's final words arrive
    const closed = new Promise((resolveClosed) => child.once('close', resolveClosed));

    const withOutput = (error) => {
      error.message += `\n--- backend output ---\n${output.trim()}`;
      return error;
    };

    const timer = setTimeout(() => {
      fail(new Error(`The backend did not start within ${BACKEND_START_TIMEOUT_MS / 1000} seconds.`));
    }, BACKEND_START_TIMEOUT_MS);

    function fail(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // SIGKILL: on Linux/macOS the backend traps SIGTERM, which a stuck backend never handles
      child.kill('SIGKILL');
      reject(withOutput(error));
    }

    child.stdout.on('data', (data) => { output += data; });
    child.stderr.on('data', (data) => { output += data; });
    child.on('error', fail);
    child.on('exit', (code, signal) => {
      exited = true;
      exitInfo = { code, signal };
      onExit?.();
      for (const pending of pendingAnswers.values()) {
        pending.reject(withOutput(new Error(`The backend exited (code: ${code}, signal: ${signal}) before answering.`)));
      }
      pendingAnswers.clear();
      fail(new Error(`The backend exited (code: ${code}, signal: ${signal}) before it was ready.`));
    });
    child.on('message', (message) => {
      const pending = message?.id !== undefined ? pendingAnswers.get(message.id) : null;
      if (pending && String(message.type).endsWith('-result')) {
        pendingAnswers.delete(message.id);
        pending.resolve(message);
      }
    });

    child.on('message', async (message) => {
      if (message?.type === 'error') {
        fail(new Error(`The backend failed to start: ${message.message}`));
        return;
      }
      if (message?.type !== 'ready' || settled) return;

      const baseUrl = `http://127.0.0.1:${message.port}/api/v1`;

      /**
       * Call the API as the app does; resolves with the response's data and
       * throws with the backend's error code and message otherwise
       */
      async function request(method, route, { body, token } = {}) {
        let response;
        let text;
        try {
          response = await fetch(`${baseUrl}${route}`, {
            method,
            headers: {
              'Content-Type': 'application/json',
              'X-Client-Token': clientToken,
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          });
          text = await response.text();
        } catch (error) {
          // The backend crashed (e.g. natively, in SQLite or the backup worker)
          // or hung: say which step, how it ended, and what it printed
          await Promise.race([closed, new Promise((resolveWait) => setTimeout(resolveWait, 1000))]);
          const ended = exitInfo ? ` The backend exited (code: ${exitInfo.code}, signal: ${exitInfo.signal}).` : '';
          throw withOutput(new Error(`${method} ${route} failed: ${error.cause?.message ?? error.message}.${ended}`, { cause: error }));
        }
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          // reported below
        }
        if (!response.ok || !json?.success) {
          const reason = json?.error ? `${json.error.code}: ${json.error.message}` : text.slice(0, 500);
          throw withOutput(new Error(`${method} ${route} failed with HTTP ${response.status} (${reason})`));
        }
        return json.data;
      }

      /**
       * Send a message over IPC as the desktop app does and resolve with the
       * backend's answer to it
       */
      function ask(question) {
        nextAnswerId += 1;
        const id = `verify-${nextAnswerId}`;
        return new Promise((resolveAnswer, rejectAnswer) => {
          const timer = setTimeout(() => {
            pendingAnswers.delete(id);
            rejectAnswer(withOutput(new Error(`No answer to ${question.type} within ${REQUEST_TIMEOUT_MS / 1000} seconds.`)));
          }, REQUEST_TIMEOUT_MS);
          pendingAnswers.set(id, {
            resolve: (answer) => {
              clearTimeout(timer);
              resolveAnswer(answer);
            },
            reject: (error) => {
              clearTimeout(timer);
              rejectAnswer(error);
            },
          });
          child.send({ ...question, id });
        });
      }

      /** GET a file (a photo) as the app does: its bytes */
      async function fetchBytes(route, { token } = {}) {
        const response = await fetch(`${baseUrl}${route}`, {
          headers: { 'X-Client-Token': clientToken, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!response.ok) {
          throw withOutput(new Error(`GET ${route} failed with HTTP ${response.status} (${(await response.text()).slice(0, 300)})`));
        }
        return Buffer.from(await response.arrayBuffer());
      }

      function stop() {
        return new Promise((resolveStop) => {
          if (exited) {
            resolveStop();
            return;
          }
          // SIGKILL: a stuck backend handles neither 'shutdown' nor SIGTERM
          const killTimer = setTimeout(() => child.kill('SIGKILL'), BACKEND_STOP_TIMEOUT_MS);
          onExit = () => {
            clearTimeout(killTimer);
            resolveStop();
          };
          child.send({ type: 'shutdown' });
        });
      }

      try {
        const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        const body = await response.json();
        if (!response.ok || !body.success) {
          throw new Error(`Health check failed: HTTP ${response.status} ${JSON.stringify(body)}`);
        }
      } catch (error) {
        fail(error);
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({ port: message.port, request, fetchBytes, ask, stop });
    });
  });
}

/**
 * Backups and restore with the bundled runtime: the parts most likely to break
 * only in a package are SQLite's backup API in the packaged better-sqlite3 and
 * the worker thread (backend/src/services/backupWorker.js) that checks copies.
 */
async function checkBackupAndRestore(nodeExecutable, backendDir) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adurofie-verify-'));
  const admin = {
    username: 'package-check',
    password: `Check-${crypto.randomBytes(12).toString('hex')}`,
    full_name: 'Package Check',
  };
  const signIn = async (backend) =>
    (await backend.request('POST', '/auth/login', { body: { username: admin.username, password: admin.password } })).token;

  // A photo kept beside the data (the receipt logo, services/attachments.js):
  // a restore on a new PC brings it back from the old PC's data folder
  const logo = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(256)]);
  let organizationId;

  try {
    // A pharmacy whose plan includes backups makes a backup
    let backupFile;
    const pharmacy = await startBackend(nodeExecutable, backendDir, path.join(workDir, 'pharmacy'));
    try {
      console.log(`Backend OK (started on port ${pharmacy.port}, migrations ran, health check passed)`);
      await pharmacy.request('POST', '/setup/initialize', {
        body: { organization: { name: CHECK_PHARMACY_NAME }, branch: { name: 'Main' }, admin },
      });
      const token = await signIn(pharmacy);
      // A licence whose plan includes backups, stored as activation stores it
      // (it switches the plan's features on). Settings can't switch on what
      // the plan doesn't include, so the free plan's pharmacy can't back up.
      // Signed for this backend's PC id, as the licence server would.
      const { deviceId } = await pharmacy.request('GET', '/licenses/device', { token });
      const licenseKey = 'PACK-AGE0-CHEC-K000-0001';
      await pharmacy.request('POST', '/licenses/store', {
        token,
        body: {
          license_key: licenseKey,
          licence_token: signCheckLicence({
            licenseKey,
            deviceId,
            features: { backupRestore: true, maxUsers: -1, maxBranches: -1, maxProducts: -1 },
          }),
        },
      });
      organizationId = (await pharmacy.request('GET', '/auth/me', { token })).organization?.id;
      await pharmacy.request('POST', '/attachments', {
        token,
        body: { entity_type: 'organization', entity_id: organizationId, data: logo.toString('base64') },
      });
      const { backup } = await pharmacy.request('POST', '/backups', { token });
      backupFile = backup.path;
      if (!fs.existsSync(backupFile)) {
        throw new Error(`The backup was reported as made, but ${backupFile} doesn't exist.`);
      }
      console.log(`Backup OK (${backup.name}, ${backup.sizeBytes} bytes, checked in a worker thread)`);

      // Closing the app (electron/closeFlow.js asks over IPC): what was saved
      // since that backup is backed up, and a second close has nothing to do
      const product = await pharmacy.request('POST', '/products', { token, body: { name: 'Saved before closing' } });
      const closing = await pharmacy.ask({ type: 'close-backup' });
      if (!closing.ran || !closing.ok || !closing.path) {
        throw new Error(`Closing made no backup: ${JSON.stringify(closing)}`);
      }
      const saved = queryFile(nodeExecutable, backendDir, closing.path, 'SELECT count(*) AS n FROM products WHERE id = ?', [product.id]);
      if (saved[0]?.n !== 1) {
        throw new Error(`The backup made when closing (${closing.path}) doesn't hold the product saved just before.`);
      }
      const again = await pharmacy.ask({ type: 'close-backup' });
      if (again.ran || again.reason !== 'no-changes') {
        throw new Error(`Closing again with nothing new should make no backup, but answered ${JSON.stringify(again)}`);
      }
      console.log(`Backup at closing OK (${closing.name}; nothing to back up the second time)`);
    } finally {
      await pharmacy.stop();
    }

    // A new PC restores it in the first-run wizard, then signs in to it
    const newPc = await startBackend(nodeExecutable, backendDir, path.join(workDir, 'new-pc'));
    try {
      const preview = await newPc.request('POST', '/setup/restore/inspect', { body: { path: backupFile } });
      if (preview.organization?.name !== CHECK_PHARMACY_NAME) {
        throw new Error(`Inspecting the backup found "${preview.organization?.name}", not "${CHECK_PHARMACY_NAME}".`);
      }
      await newPc.request('POST', '/setup/restore', {
        body: { path: backupFile, username: admin.username, password: admin.password },
      });
      const status = await newPc.request('GET', '/setup/status');
      const me = await newPc.request('GET', '/auth/me', { token: await signIn(newPc) });
      if (!status.initialized || me.organization?.name !== CHECK_PHARMACY_NAME) {
        throw new Error(
          `After the restore the new install shows "${me.organization?.name}" (set up: ${status.initialized}), ` +
          `not "${CHECK_PHARMACY_NAME}".`
        );
      }
      console.log('Restore OK (first-run restore on a fresh install, signed in to the restored pharmacy)');

      // The photo comes back after the restore, in the background
      const token = await signIn(newPc);
      let attachments = null;
      for (let attempt = 0; attempt < 50; attempt += 1) {
        attachments = (await newPc.request('GET', '/backups/status', { token })).attachments;
        if (!attachments.bringingBack && attachments.missingOnThisPc === 0) break;
        await new Promise((resolveWait) => setTimeout(resolveWait, 200));
      }
      const [stored] = await newPc.request('GET', `/attachments?entity_type=organization&entity_id=${organizationId}`, { token });
      const bytes = stored ? await newPc.fetchBytes(`/attachments/${stored.id}/file`, { token }) : null;
      if (!bytes || !bytes.equals(logo)) {
        throw new Error(`The photo saved before the backup didn't come back with the restore: ${JSON.stringify(attachments)}`);
      }
      console.log('Attachments OK (a photo kept beside the data came back with the restore)');
    } finally {
      await newPc.stop();
    }
  } finally {
    // Retries: Windows can hold the database files for a moment after exit
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

async function verifyPackage(resourcesDir) {
  const nodeExecutable = path.join(resourcesDir, 'node', process.platform === 'win32' ? 'node.exe' : 'node');
  const backendDir = path.join(resourcesDir, 'backend');
  if (!fs.existsSync(nodeExecutable)) {
    throw new Error(`Bundled Node.js not found at ${nodeExecutable} (run npm run download:node)`);
  }
  // The real-app test's CI build trusts a throwaway licence key
  // (e2e/ci-test-licence-key.js); a release never may
  const trustedKeys = fs.readFileSync(path.join(backendDir, 'src', 'constants', 'licencePublicKeys.js'), 'utf8');
  if (trustedKeys.includes('E2E-TEST-KEY')) {
    throw new Error(
      'backend/src/constants/licencePublicKeys.js trusts a real-app test key (E2E-TEST-KEY). ' +
        'Remove that line (git checkout the file) before building a release.'
    );
  }

  console.log(`Verifying packaged backend in ${resourcesDir}`);
  await verifyBackend(nodeExecutable, backendDir);
}

async function verifyBackend(nodeExecutable, backendDir) {
  checkNativeModules(nodeExecutable, backendDir);
  await checkBackupAndRestore(nodeExecutable, backendDir);
}

/**
 * electron-builder afterPack hook (configured in package.json "build")
 */
export default async function afterPack(context) {
  const platform = context.electronPlatformName;
  if (platform !== process.platform) {
    throw new Error(
      `Cannot package for ${platform} on ${process.platform}: the bundled Node.js and the backend's ` +
      'native modules are for the build machine, so build each platform on its own OS.'
    );
  }
  await verifyPackage(getResourcesDir(context.appOutDir, platform));
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const fromSource = process.argv[2] === '--source';
  const appOutDir = process.argv[2] && !fromSource
    ? path.resolve(process.argv[2])
    : path.join(__dirname, '..', 'release', DEFAULT_APP_OUT_DIRS[process.platform] ?? '');

  try {
    if (fromSource) {
      // backend/ with this Node.js (no package needed)
      const backendDir = path.join(__dirname, '..', 'backend');
      console.log(`Verifying the backend in ${backendDir} with Node.js ${process.version}`);
      await verifyBackend(process.execPath, backendDir);
      console.log('Backend verified');
    } else {
      await verifyPackage(getResourcesDir(appOutDir, process.platform));
      console.log('Package verified');
    }
  } catch (error) {
    console.error(`Package verification failed: ${error.message}`);
    process.exit(1);
  }
}
