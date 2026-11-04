/**
 * Smoke-test a packaged app: the bundled Node.js must load the backend's
 * native modules (better-sqlite3) and start the backend on a fresh database.
 *
 * Runs as electron-builder's afterPack hook, so a broken package fails the
 * build before an installer is made. To check an existing build:
 *   npm run verify:package [-- <unpacked app dir>]   (default: release/win-unpacked etc.)
 */

import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BACKEND_START_TIMEOUT_MS = 60000;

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
 * Start the backend the way electron/main.js does (IPC "ready" message,
 * any free loopback port), check /api/v1/health, then shut it down
 */
async function checkBackendStarts(nodeExecutable, backendDir) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adurofie-verify-'));
  try {
    await new Promise((resolve, reject) => {
      let output = '';
      let settled = false;

      const child = spawn(nodeExecutable, [path.join('src', 'index.js')], {
        cwd: backendDir,
        env: {
          ...process.env,
          NODE_ENV: 'development',
          HOST: '127.0.0.1',
          PORT: '0',
          DB_PATH: path.join(dataDir, 'pharmacy.db'),
          DATA_DIR: dataDir,
        },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true,
      });

      const timer = setTimeout(() => {
        fail(new Error(`The backend did not start within ${BACKEND_START_TIMEOUT_MS / 1000} seconds.`));
      }, BACKEND_START_TIMEOUT_MS);

      function fail(error) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.kill();
        error.message += `\n--- backend output ---\n${output.trim()}`;
        reject(error);
      }

      child.stdout.on('data', (data) => { output += data; });
      child.stderr.on('data', (data) => { output += data; });
      child.on('error', fail);

      child.on('message', async (message) => {
        if (message?.type === 'error') {
          fail(new Error(`The backend failed to start: ${message.message}`));
          return;
        }
        if (message?.type !== 'ready') return;

        try {
          const response = await fetch(`http://127.0.0.1:${message.port}/api/v1/health`);
          const body = await response.json();
          if (!response.ok || !body.success) {
            throw new Error(`Health check failed: HTTP ${response.status} ${JSON.stringify(body)}`);
          }
        } catch (error) {
          fail(error);
          return;
        }
        console.log(`Backend OK (started on port ${message.port}, migrations ran, health check passed)`);
        settled = true;
        clearTimeout(timer);
        child.send({ type: 'shutdown' });
      });

      child.on('exit', (code, signal) => {
        if (settled) {
          resolve();
        } else {
          fail(new Error(`The backend exited (code: ${code}, signal: ${signal}) before it was ready.`));
        }
      });
    });
  } finally {
    // Retries: Windows can hold the database file for a moment after exit
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function verifyPackage(resourcesDir) {
  const nodeExecutable = path.join(resourcesDir, 'node', process.platform === 'win32' ? 'node.exe' : 'node');
  const backendDir = path.join(resourcesDir, 'backend');
  if (!fs.existsSync(nodeExecutable)) {
    throw new Error(`Bundled Node.js not found at ${nodeExecutable} (run npm run download:node)`);
  }

  console.log(`Verifying packaged backend in ${resourcesDir}`);
  checkNativeModules(nodeExecutable, backendDir);
  await checkBackendStarts(nodeExecutable, backendDir);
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
  const appOutDir = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(__dirname, '..', 'release', DEFAULT_APP_OUT_DIRS[process.platform] ?? '');

  try {
    await verifyPackage(getResourcesDir(appOutDir, process.platform));
    console.log('Package verified');
  } catch (error) {
    console.error(`Package verification failed: ${error.message}`);
    process.exit(1);
  }
}
