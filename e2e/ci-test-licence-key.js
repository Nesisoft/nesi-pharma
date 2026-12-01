/**
 * CI only: a throwaway licence signing key for the real-app test.
 *
 * The real-app test checks each plan's features on that plan (owner's
 * decision), so it needs licences signed for the free, Standard, Professional
 * and Enterprise plans. The real signing key never goes to CI or GitHub, so
 * each CI run makes its own Ed25519 key pair here:
 * - the private key goes to a file in the runner's temp folder, named in
 *   ADUROFIE_LICENCE_SIGNING_KEY_FILE for the later steps (e2e/real-app.js
 *   signs its test licences with it);
 * - its public key is added to backend/src/constants/licencePublicKeys.js in
 *   the runner's checkout only, marked E2E-TEST-KEY, so that run's build (and
 *   nothing else) trusts it. It is never committed, and the runner is thrown
 *   away after the run.
 * scripts/verify-package.js refuses to package a build whose trusted keys
 * carry the mark, so a release can never trust a test key.
 *
 *   node e2e/ci-test-licence-key.js   (GitHub Actions only)
 */
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

export const E2E_KEY_MARK = 'E2E-TEST-KEY';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEYS_FILE = path.join(ROOT, 'backend', 'src', 'constants', 'licencePublicKeys.js');

if (process.env.GITHUB_ACTIONS !== 'true') {
  console.error(
    'This adds a test key to the licence keys the app trusts, so it runs only on a GitHub Actions runner. ' +
      'On the release PC the real-app test signs with the licence signing key instead.'
  );
  process.exit(1);
}

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const publicDer = publicKey.export({ type: 'spki', format: 'der' });
const kid = crypto.createHash('sha256').update(publicDer).digest('hex').slice(0, 16);

const keyFile = path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'e2e-licence-signing-key.pem');
fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });

const source = fs.readFileSync(KEYS_FILE, 'utf8');
const end = source.lastIndexOf('});');
if (end === -1) throw new Error(`No key list found in ${KEYS_FILE}`);
const line = `  '${kid}': '${publicDer.toString('base64')}', // ${E2E_KEY_MARK}: this CI run's build only, never committed\n`;
fs.writeFileSync(KEYS_FILE, `${source.slice(0, end)}${line}${source.slice(end)}`);

if (process.env.GITHUB_ENV) {
  fs.appendFileSync(process.env.GITHUB_ENV, `ADUROFIE_LICENCE_SIGNING_KEY_FILE=${keyFile}\n`);
}
console.log(`Test licence key ${kid} trusted by this run's build; its private key is in ${keyFile}`);
