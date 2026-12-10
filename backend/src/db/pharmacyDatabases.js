/**
 * The cloud server's connections to each pharmacy's own database (roadmap
 * section 8: a database per pharmacy). A pharmacy's knex is opened the first
 * time one of its requests comes, with a small pool (PHARMACY_POOL_SIZE,
 * config/databaseConfig.js) whose idle connections close by themselves, and is
 * closed altogether once nothing has used it for IDLE_MS. So the server holds
 * connections only for the pharmacies working now.
 *
 * Before a pharmacy's first request in this process, its database is brought
 * up to this version and checked (preparePharmacyDatabase), as the desktop
 * app does at each start: the cloud server's start does every pharmacy one
 * after another (services/cloudPharmacies.js), and a request that comes first
 * does its own.
 */
import Knex from 'knex';
import { cloudConfig } from '../config/databaseConfig.js';
import { knexConfig } from './knexConfig.js';
import { checkMoneyStorage } from '../utils/moneyDb.js';
import { ensureDocumentNumberIndexes } from '../utils/helpers.js';
import { pauseCapture, ensureChangeCapture } from '../sync/changeCapture.js';

const IDLE_MS = 10 * 60 * 1000;
const SWEEP_MS = 60 * 1000;

const open = new Map(); // database name -> { database, inUse, lastUsed }
const prepared = new Map(); // database name -> the preparation (in progress, or done)
const outcomes = new Map(); // database name -> { ok, at, error } of its last preparation
let sweeper = null;

function entryFor(pharmacy) {
  const name = pharmacy?.database_name;
  let entry = open.get(name);
  if (!entry) {
    const cloud = cloudConfig();
    if (!cloud) throw new Error("This is not the cloud server: there are no pharmacies' databases (PHARMACY_DIRECTORY_URL)");
    entry = { database: Knex(knexConfig(cloud.pharmacy(name))), inUse: 0, lastUsed: Date.now() };
    open.set(name, entry);
    if (!sweeper) {
      sweeper = setInterval(() => {
        closeIdleDatabases().catch(() => {});
      }, SWEEP_MS);
      sweeper.unref();
    }
  }
  return entry;
}

/** A pharmacy's database (its directory row), opened if it isn't yet */
export function databaseFor(pharmacy) {
  const entry = entryFor(pharmacy);
  entry.lastUsed = Date.now();
  return entry.database;
}

/**
 * The database for a piece of work (a request): it stays open until release()
 * is called, however long the work takes
 */
export function borrowDatabase(pharmacy) {
  const entry = entryFor(pharmacy);
  entry.inUse += 1;
  entry.lastUsed = Date.now();
  let released = false;
  return {
    database: entry.database,
    release() {
      if (released) return;
      released = true;
      entry.inUse -= 1;
      entry.lastUsed = Date.now();
    },
  };
}

/** Close the databases nothing has used for IDLE_MS (the sweeper runs it every minute) */
export async function closeIdleDatabases({ at = Date.now(), idleMs = IDLE_MS } = {}) {
  const closing = [];
  for (const [name, entry] of open) {
    if (entry.inUse === 0 && at - entry.lastUsed >= idleMs) {
      open.delete(name);
      closing.push(entry.database.destroy());
    }
  }
  await Promise.all(closing);
  return closing.length;
}

/**
 * Bring a pharmacy's database (its directory row) up to this version and
 * check it, once per process: the migrations, then the checks the desktop app
 * runs at each start (money in whole pesewas, the document number indexes),
 * then sync's triggers, recording every change (sync/changeCapture.js).
 * Requests that come while it runs wait for the same preparation. One that
 * failed is tried again next time (DATABASE_TOO_NEW: the database was updated
 * by a newer version of the server).
 */
export function preparePharmacyDatabase(pharmacy) {
  const name = pharmacy?.database_name;
  let preparation = prepared.get(name);
  if (!preparation) {
    preparation = (async () => {
      const borrowed = borrowDatabase(pharmacy);
      try {
        // The migrations' changes aren't sync's: each PC runs them itself
        await pauseCapture(borrowed.database);
        try {
          await borrowed.database.migrate.latest();
        } catch (error) {
          if (String(error.message).includes('migration directory is corrupt')) {
            const tooNew = new Error(`The database ${name} was updated by a newer version of the server`);
            tooNew.code = 'DATABASE_TOO_NEW';
            throw tooNew;
          }
          throw error;
        }
        await checkMoneyStorage(borrowed.database);
        await ensureDocumentNumberIndexes(borrowed.database);
        // Every change on the cloud is recorded, for the pharmacy's PCs to
        // fetch (cloud phase 3)
        await ensureChangeCapture(borrowed.database, { capture: true });
      } finally {
        borrowed.release();
      }
    })();
    prepared.set(name, preparation);
    preparation.then(
      () => outcomes.set(name, { ok: true, at: new Date().toISOString(), error: null }),
      (error) => {
        outcomes.set(name, { ok: false, at: new Date().toISOString(), error: { code: error.code || 'ERROR', message: error.message } });
        if (prepared.get(name) === preparation) prepared.delete(name);
      }
    );
  }
  return preparation;
}

/**
 * How a pharmacy's database was last brought up to this version by this
 * server: { ok, at, error } (the admin platform shows those that failed), or
 * null when it hasn't been yet
 */
export function preparationOutcome(databaseName) {
  return outcomes.get(databaseName) || null;
}

/** Prepare every pharmacy's database again (tests: a database changed under the server) */
export function forgetPreparedDatabases() {
  prepared.clear();
  outcomes.clear();
}

/** Close a pharmacy's database now if no request is using it */
export async function closeDatabaseIfUnused(databaseName) {
  const entry = open.get(databaseName);
  if (!entry || entry.inUse > 0) return false;
  open.delete(databaseName);
  await entry.database.destroy();
  return true;
}

/** The names of the databases open now */
export function openDatabaseNames() {
  return [...open.keys()];
}

/** Close every pharmacy's database (the cloud server stopping, tests) */
export async function closePharmacyDatabases() {
  if (sweeper) {
    clearInterval(sweeper);
    sweeper = null;
  }
  const entries = [...open.values()];
  open.clear();
  await Promise.all(entries.map((entry) => entry.database.destroy()));
}
