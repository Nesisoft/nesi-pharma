/**
 * The secret this PC signs sign-in tokens with (1.5.0): random, made the
 * first time it is needed and kept in the data folder (session-secret.json),
 * like device-id.json.
 *
 * Before, every install signed with the same secret written in the code.
 * A token is also checked against the sessions table, so the secret alone
 * never let anyone in; still, no two PCs share one now. It is outside
 * pharmacy.db, so a backup carries no secret (a restore signs everyone out
 * anyway). A new secret only means everyone signs in again.
 *
 * Never read it from an environment variable: whoever can set one could sign
 * tokens.
 */
import fs from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';
import { getDatabaseFile } from '../config/database.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('session-secret');
const FILE_NAME = 'session-secret.json';
// 48 random bytes, base64: 64 characters
const MIN_LENGTH = 64;

let cached = null;

function dataFolder() {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  const file = getDatabaseFile();
  return file ? path.dirname(file) : null;
}

const makeSecret = () => randomBytes(48).toString('base64');

/** The secret sign-in tokens are signed with on this PC */
export function getSessionSecret() {
  if (cached) return cached;
  const folder = dataFolder();
  if (!folder) {
    // An in-memory database (tests): a secret for this run
    cached = makeSecret();
    return cached;
  }
  const file = path.join(folder, FILE_NAME);
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof saved?.secret === 'string' && saved.secret.length >= MIN_LENGTH) {
      cached = saved.secret;
      return cached;
    }
  } catch {
    // Not made yet (or unreadable): make it
  }
  const secret = makeSecret();
  try {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ secret, createdAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
  } catch (error) {
    log.warn({ err: error }, 'Could not save the session secret; using one for this run (everyone signs in again next time)');
  }
  cached = secret;
  return cached;
}

// For tests
export function resetSessionSecretCache() {
  cached = null;
}
