import Knex from 'knex';
import knexConfig from '../../knexfile.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const environment = process.env.NODE_ENV || 'development';
const config = knexConfig[environment];

// Create the Knex instance
const db = Knex(config);

// Ensure data directory exists for SQLite
export async function initializeDatabase() {
  if (environment === 'development') {
    const dataDir = path.join(__dirname, '..', '..', 'data');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
  }

  // Run migrations
  try {
    await db.migrate.latest();
    console.log('Migrations completed successfully');
  } catch (error) {
    console.error('Migration failed:', error);
    throw error;
  }

  return db;
}

export default db;
