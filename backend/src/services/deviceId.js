/**
 * This PC's id for the licence server: a random id kept in the data folder
 * (device-id.json), made the first time it is needed and never changed.
 *
 * It is outside pharmacy.db on purpose: restoring a backup taken on another
 * PC brings that PC's data, not its id, so the licence server can tell the
 * two PCs apart. Activation sends it as the PC's device id, and the licence
 * check sends it with every check.
 */
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { getDatabaseFile } from '../config/database.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('device-id');
const FILE_NAME = 'device-id.json';
const VALID = /^[0-9a-f-]{36}$/i;

let cached = null;

function dataFolder() {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  const file = getDatabaseFile();
  return file ? path.dirname(file) : null;
}

/** This PC's device id (a UUID) */
export function getDeviceId() {
  if (cached) return cached;
  const folder = dataFolder();
  if (!folder) {
    // An in-memory database (tests): an id for this run
    cached = randomUUID();
    return cached;
  }
  const file = path.join(folder, FILE_NAME);
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof saved?.id === 'string' && VALID.test(saved.id)) {
      cached = saved.id;
      return cached;
    }
  } catch {
    // Not made yet (or unreadable): make it
  }
  const id = randomUUID();
  try {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ id, createdAt: new Date().toISOString() }, null, 2));
  } catch (error) {
    log.warn({ err: error }, 'Could not save the device id; using one for this run');
  }
  cached = id;
  return cached;
}

// For tests
export function resetDeviceIdCache() {
  cached = null;
}
