/**
 * Download Node.js for bundling with the Electron app
 * This script downloads a portable Node.js binary for the target platform
 */

import https from 'https';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createGunzip } from 'zlib';
import { pipeline } from 'stream/promises';
import { execSync } from 'child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Node.js version to bundle (LTS)
const NODE_VERSION = '20.18.1';

// Platform-specific download URLs
const DOWNLOAD_URLS = {
  win32: {
    x64: `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-win-x64.zip`,
  },
  darwin: {
    x64: `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-darwin-x64.tar.gz`,
    arm64: `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-darwin-arm64.tar.gz`,
  },
  linux: {
    x64: `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.gz`,
  },
};

const platform = process.platform;
const arch = process.arch;

async function downloadFile(url, destPath) {
  return new Promise((resolve, reject) => {
    console.log(`Downloading from: ${url}`);

    const file = fs.createWriteStream(destPath);

    https.get(url, (response) => {
      if (response.statusCode === 302 || response.statusCode === 301) {
        // Follow redirect
        file.close();
        fs.unlinkSync(destPath);
        downloadFile(response.headers.location, destPath).then(resolve).catch(reject);
        return;
      }

      if (response.statusCode !== 200) {
        reject(new Error(`Failed to download: ${response.statusCode}`));
        return;
      }

      const totalSize = parseInt(response.headers['content-length'], 10);
      let downloadedSize = 0;

      response.on('data', (chunk) => {
        downloadedSize += chunk.length;
        const percent = ((downloadedSize / totalSize) * 100).toFixed(1);
        process.stdout.write(`\rDownloading: ${percent}%`);
      });

      response.pipe(file);

      file.on('finish', () => {
        file.close();
        console.log('\nDownload complete');
        resolve();
      });
    }).on('error', (err) => {
      fs.unlink(destPath, () => {});
      reject(err);
    });
  });
}

async function extractZip(zipPath, destDir) {
  console.log(`Extracting ${zipPath} to ${destDir}`);

  // Use PowerShell on Windows
  if (platform === 'win32') {
    execSync(`powershell -command "Expand-Archive -Path '${zipPath}' -DestinationPath '${destDir}' -Force"`, {
      stdio: 'inherit'
    });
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

  const platformUrls = DOWNLOAD_URLS[platform];
  if (!platformUrls) {
    console.error(`Unsupported platform: ${platform}`);
    process.exit(1);
  }

  const url = platformUrls[arch];
  if (!url) {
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

  // Download Node.js
  const isZip = url.endsWith('.zip');
  const downloadPath = path.join(resourcesDir, isZip ? 'node.zip' : 'node.tar.gz');

  await downloadFile(url, downloadPath);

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
