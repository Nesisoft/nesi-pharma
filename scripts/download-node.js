/**
 * Download Node.js for bundling with the Electron app
 * This script downloads a portable Node.js binary for the target platform
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFileSync, execSync } from 'child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Node.js version to bundle (LTS). It runs the backend on customer PCs, and
// backend/node_modules/better-sqlite3 is compiled by the Node.js that runs
// `npm run electron:prepare` - so the build machine must use the same major
// version (checked in main() before anything is downloaded).
const NODE_VERSION = '22.23.4';

const DIST_URL = `https://nodejs.org/dist/v${NODE_VERSION}`;

// Platform-specific archive names (as listed in SHASUMS256.txt)
const ARCHIVES = {
  win32: {
    x64: `node-v${NODE_VERSION}-win-x64.zip`,
  },
  darwin: {
    x64: `node-v${NODE_VERSION}-darwin-x64.tar.gz`,
    arm64: `node-v${NODE_VERSION}-darwin-arm64.tar.gz`,
  },
  linux: {
    x64: `node-v${NODE_VERSION}-linux-x64.tar.gz`,
  },
};

const platform = process.platform;
const arch = process.arch;

/**
 * Stop before building an app whose backend can't load its native modules
 */
function checkBuildNodeVersion() {
  const bundledMajor = NODE_VERSION.split('.')[0];
  const buildMajor = process.versions.node.split('.')[0];
  if (buildMajor === bundledMajor) {
    return;
  }

  console.error(
    `\nThis build bundles Node.js ${NODE_VERSION}, but it is running on Node.js ${process.versions.node}.\n` +
    'backend/node_modules/better-sqlite3 is compiled for the Node.js that installs it, so the\n' +
    "installed app's backend would fail to start (NODE_MODULE_VERSION mismatch).\n" +
    `Build with Node.js ${bundledMajor}.x, or change NODE_VERSION in scripts/download-node.js.\n`
  );
  process.exit(1);
}

async function download(url) {
  console.log(`Downloading from: ${url}`);
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to download ${url}: ${response.status} ${response.statusText}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

/**
 * Compare the archive with the checksum nodejs.org publishes for the release
 */
async function verifyChecksum(archive, fileName) {
  const shasums = (await download(`${DIST_URL}/SHASUMS256.txt`)).toString('utf8');
  const expected = shasums
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .find(([, name]) => name === fileName)?.[0];
  if (!expected) {
    throw new Error(`${fileName} is not listed in ${DIST_URL}/SHASUMS256.txt`);
  }

  const actual = crypto.createHash('sha256').update(archive).digest('hex');
  if (actual !== expected) {
    throw new Error(`Checksum mismatch for ${fileName}: expected ${expected}, got ${actual}`);
  }
  console.log(`Checksum OK (sha256 ${actual})`);
}

async function extractZip(zipPath, destDir) {
  console.log(`Extracting ${zipPath} to ${destDir}`);

  if (platform === 'win32') {
    // Windows' own tar (bsdtar, in System32 since Windows 10) reads zip files.
    // Not PowerShell's Expand-Archive: started from PowerShell 7 (a CI step,
    // a PowerShell 7 terminal), Windows PowerShell inherits PSModulePath and
    // loads PowerShell 7's Archive module, which fails ("Cannot find an
    // overload for ExtractToDirectory"). Not plain `tar` either: Git Bash's
    // GNU tar can't read zip files.
    const windowsTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    if (fs.existsSync(windowsTar)) {
      execFileSync(windowsTar, ['-xf', zipPath, '-C', destDir], { stdio: 'inherit' });
    } else {
      // Older Windows: Windows PowerShell with its own modules only
      const env = { ...process.env };
      delete env.PSModulePath;
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${destDir}' -Force`], { stdio: 'inherit', env });
    }
  } else {
    execSync(`unzip -o "${zipPath}" -d "${destDir}"`, { stdio: 'inherit' });
  }
}

async function extractTarGz(tarPath, destDir) {
  console.log(`Extracting ${tarPath} to ${destDir}`);
  execSync(`tar -xzf "${tarPath}" -C "${destDir}"`, { stdio: 'inherit' });
}

async function main() {
  console.log(`Platform: ${platform}, Arch: ${arch}`);
  checkBuildNodeVersion();

  const platformArchives = ARCHIVES[platform];
  if (!platformArchives) {
    console.error(`Unsupported platform: ${platform}`);
    process.exit(1);
  }

  const fileName = platformArchives[arch];
  if (!fileName) {
    console.error(`Unsupported architecture: ${arch} for platform ${platform}`);
    process.exit(1);
  }

  // Create resources directory
  const resourcesDir = path.join(__dirname, '..', 'resources');
  const nodeDir = path.join(resourcesDir, 'node');

  if (!fs.existsSync(resourcesDir)) {
    fs.mkdirSync(resourcesDir, { recursive: true });
  }

  // Clean up existing node directory
  if (fs.existsSync(nodeDir)) {
    fs.rmSync(nodeDir, { recursive: true });
  }
  fs.mkdirSync(nodeDir, { recursive: true });

  // Download and verify Node.js
  const archive = await download(`${DIST_URL}/${fileName}`);
  await verifyChecksum(archive, fileName);

  const isZip = fileName.endsWith('.zip');
  const downloadPath = path.join(resourcesDir, isZip ? 'node.zip' : 'node.tar.gz');
  fs.writeFileSync(downloadPath, archive);

  // Extract
  const extractDir = path.join(resourcesDir, 'temp-extract');
  if (fs.existsSync(extractDir)) {
    fs.rmSync(extractDir, { recursive: true });
  }
  fs.mkdirSync(extractDir, { recursive: true });

  if (isZip) {
    await extractZip(downloadPath, extractDir);
  } else {
    await extractTarGz(downloadPath, extractDir);
  }

  // Move the node executable to the right place
  const extractedFolder = fs.readdirSync(extractDir).find(f => f.startsWith('node-'));
  if (!extractedFolder) {
    throw new Error(`Nothing was extracted from ${downloadPath} (no node-* folder in ${extractDir})`);
  }
  const extractedPath = path.join(extractDir, extractedFolder);

  if (platform === 'win32') {
    // Copy just node.exe for Windows
    fs.copyFileSync(
      path.join(extractedPath, 'node.exe'),
      path.join(nodeDir, 'node.exe')
    );
  } else {
    // Copy the node binary for Unix
    fs.copyFileSync(
      path.join(extractedPath, 'bin', 'node'),
      path.join(nodeDir, 'node')
    );
    // Make executable
    fs.chmodSync(path.join(nodeDir, 'node'), 0o755);
  }

  // Cleanup
  fs.unlinkSync(downloadPath);
  fs.rmSync(extractDir, { recursive: true });

  console.log(`Node.js ${NODE_VERSION} extracted to ${nodeDir}`);
  console.log('Files:', fs.readdirSync(nodeDir));
}

main().catch((err) => {
  console.error('Error:', err);
  process.exit(1);
});
