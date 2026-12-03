/**
 * The knex configuration to open: databaseConfig()'s, with PostgreSQL's
 * client that answers as SQLite's (postgres/client.js) and its migrations
 * (the baseline, then the migrations written for both: postgres/migrationSource.js).
 */
import { DATABASE_CLIENTS } from '../config/databaseConfig.js';
import { PostgresClient, postgresTypes } from './postgres/client.js';
import { PostgresMigrationSource } from './postgres/migrationSource.js';

export function knexConfig(config) {
  if (config.client !== DATABASE_CLIENTS.postgres) return config;
  return {
    ...config,
    client: PostgresClient,
    connection: { ...config.connection, types: postgresTypes },
    migrations: { migrationSource: new PostgresMigrationSource(config.migrations.directory) },
  };
}
