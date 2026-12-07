/**
 * The cloud server's connections to each pharmacy's own database (roadmap
 * section 8: a database per pharmacy). A pharmacy's knex is opened the first
 * time one of its requests comes, with a small pool (PHARMACY_POOL_SIZE,
 * config/databaseConfig.js) whose idle connections close by themselves, and is
 * closed altogether once nothing has used it for IDLE_MS. So the server holds
 * connections only for the pharmacies working now.
 */
import Knex from 'knex';
import { cloudConfig } from '../config/databaseConfig.js';
import { knexConfig } from './knexConfig.js';

const IDLE_MS = 10 * 60 * 1000;
const SWEEP_MS = 60 * 1000;

const open = new Map(); // database name -> { database, inUse, lastUsed }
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
