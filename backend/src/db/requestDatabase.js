/**
 * Which pharmacy's database a piece of work uses on the cloud server (roadmap
 * section 8: a database per pharmacy). The desktop app and the LAN have one
 * database and never use this.
 *
 * middleware/pharmacyContext.js runs each request inside its pharmacy
 * (runWithPharmacy), and config/database.js gives the cloud server's code a
 * stand-in `db` (pharmacyDatabaseProxy) that is that pharmacy's database
 * wherever the request goes, across awaits, so the routes and services don't
 * change. Work outside a request runs inside runWithPharmacy itself. A query
 * made outside any pharmacy throws: it never falls back to some database.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const storage = new AsyncLocalStorage();

/** Run fn with this pharmacy's database ({ pharmacy, database }) as `db` */
export function runWithPharmacy(context, fn) {
  if (!context?.database) throw new Error('runWithPharmacy needs the pharmacy\'s database');
  return storage.run(context, fn);
}

/** The pharmacy the current work is for ({ pharmacy, database }), or null */
export function currentPharmacy() {
  return storage.getStore() || null;
}

/** The current pharmacy's database; throws outside a pharmacy */
export function currentDatabase() {
  const context = storage.getStore();
  if (!context) {
    throw new Error(
      'No pharmacy chosen for this database query: on the cloud server every query runs inside a pharmacy (middleware/pharmacyContext.js or runWithPharmacy)'
    );
  }
  return context.database;
}

/**
 * The cloud server's `db`: called as db('table') or used as db.transaction,
 * db.raw, db.client and the rest, it is the current pharmacy's knex
 */
export function pharmacyDatabaseProxy() {
  return new Proxy(() => {}, {
    apply(_target, _this, args) {
      return currentDatabase()(...args);
    },
    get(_target, property) {
      const database = currentDatabase();
      const value = Reflect.get(database, property, database);
      return typeof value === 'function' ? value.bind(database) : value;
    },
    has(_target, property) {
      return property in currentDatabase();
    },
  });
}
