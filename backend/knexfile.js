// For the knex command line (npm run migrate, migrate:rollback, seed). The
// backend itself reads the same settings through src/config/database.js:
// DB_CLIENT (sqlite or postgres), DB_PATH or DATABASE_URL.
import { databaseConfig } from './src/config/databaseConfig.js';

export default databaseConfig();
