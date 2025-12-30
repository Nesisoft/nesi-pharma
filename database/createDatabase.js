#!/usr/bin/env node
/**
 * Script to create SQLite database from schema
 * Run: node database/createDatabase.js
 */

import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const schemaPath = path.join(__dirname, 'schema.sql');
const dbPath = path.join(__dirname, 'pharmacy_pms.db');

// Remove existing database if it exists
if (fs.existsSync(dbPath)) {
    fs.unlinkSync(dbPath);
    console.log('Removed existing database');
}

// Create new database
const db = new Database(dbPath);
console.log('Created new SQLite database:', dbPath);

// Enable foreign keys
db.pragma('foreign_keys = ON');

// Read and execute schema
const schema = fs.readFileSync(schemaPath, 'utf-8');

// Execute entire schema at once - better-sqlite3 can handle multi-statement scripts
let successCount = 0;
let errorCount = 0;

try {
    db.exec(schema);
    successCount = 1;
    console.log('Schema executed successfully');
} catch (err) {
    console.error('Error executing schema:', err.message);
    errorCount = 1;
}

console.log(`\nSchema execution complete:`);
console.log(`  - Successful statements: ${successCount}`);
console.log(`  - Failed statements: ${errorCount}`);

// Verify tables were created
const tables = db.prepare(`
    SELECT name FROM sqlite_master
    WHERE type='table'
    ORDER BY name
`).all();

console.log(`\nCreated ${tables.length} tables:`);
tables.forEach(t => console.log(`  - ${t.name}`));

// Get view count
const views = db.prepare(`
    SELECT name FROM sqlite_master
    WHERE type='view'
    ORDER BY name
`).all();

console.log(`\nCreated ${views.length} views:`);
views.forEach(v => console.log(`  - ${v.name}`));

// Get trigger count
const triggers = db.prepare(`
    SELECT name FROM sqlite_master
    WHERE type='trigger'
    ORDER BY name
`).all();

console.log(`\nCreated ${triggers.length} triggers:`);
triggers.forEach(t => console.log(`  - ${t.name}`));

// Close database
db.close();

console.log('\n✓ Database created successfully at:', dbPath);
console.log('\nDatabase file size:', (fs.statSync(dbPath).size / 1024).toFixed(2), 'KB');
