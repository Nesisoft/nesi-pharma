# PharmacyPMS Migration Guide: IndexedDB to SQLite

## Overview

This guide provides a step-by-step approach to migrating PharmacyPMS from a client-side IndexedDB (Dexie.js) architecture to a server-side SQLite architecture with API communication and IndexedDB caching.

### Current Architecture
```
┌─────────────────────────────────────────────┐
│              React Frontend                  │
│  ┌─────────────────────────────────────┐    │
│  │         Dexie.js Services           │    │
│  │  (Direct IndexedDB Operations)      │    │
│  └─────────────────────────────────────┘    │
│                    │                         │
│                    ▼                         │
│  ┌─────────────────────────────────────┐    │
│  │           IndexedDB                  │    │
│  │     (PharmacyPMS Database)          │    │
│  └─────────────────────────────────────┘    │
└─────────────────────────────────────────────┘
```

### Target Architecture
```
┌─────────────────────────────────────────────────────────────────┐
│                        React Frontend                            │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │                  API Client Layer                         │   │
│  │   (fetch/axios with caching, retry, offline support)     │   │
│  └──────────────────────────────────────────────────────────┘   │
│                    │                    │                        │
│                    ▼                    ▼                        │
│  ┌────────────────────────┐   ┌────────────────────────────┐   │
│  │    IndexedDB Cache     │   │    Sync Queue (Offline)    │   │
│  │  (Read-through cache)  │   │   (Write-behind queue)     │   │
│  └────────────────────────┘   └────────────────────────────┘   │
└─────────────────────────────────│────────────────────────────────┘
                                  │ HTTP/HTTPS
                                  ▼
┌─────────────────────────────────────────────────────────────────┐
│                        Node.js Backend                           │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │                    Express.js API                         │   │
│  │   (REST endpoints + Authentication + Validation)         │   │
│  └──────────────────────────────────────────────────────────┘   │
│                    │                                             │
│                    ▼                                             │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │               better-sqlite3 ORM Layer                    │   │
│  │         (Transactions, Prepared Statements)               │   │
│  └──────────────────────────────────────────────────────────┘   │
│                    │                                             │
│                    ▼                                             │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │                SQLite Database File                       │   │
│  │              (pharmacy_pms.db)                            │   │
│  └──────────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────┘
```

---

## Migration Phases

### Phase 1: Setup Backend Infrastructure (Week 1-2)
### Phase 2: Create API Layer (Week 2-3)
### Phase 3: Create Frontend API Client (Week 3-4)
### Phase 4: Implement Caching Strategy (Week 4)
### Phase 5: Data Migration (Week 5)
### Phase 6: Testing & Rollout (Week 5-6)

---

## Phase 1: Setup Backend Infrastructure

### Step 1.1: Create Backend Directory Structure

```
nesi-pharma/
├── server/                    # NEW: Backend directory
│   ├── src/
│   │   ├── config/
│   │   │   ├── database.js    # SQLite connection
│   │   │   └── env.js         # Environment variables
│   │   ├── middleware/
│   │   │   ├── auth.js        # JWT authentication
│   │   │   ├── validation.js  # Request validation
│   │   │   └── errorHandler.js
│   │   ├── routes/
│   │   │   ├── index.js       # Route aggregator
│   │   │   ├── auth.routes.js
│   │   │   ├── products.routes.js
│   │   │   ├── inventory.routes.js
│   │   │   ├── sales.routes.js
│   │   │   ├── customers.routes.js
│   │   │   ├── suppliers.routes.js
│   │   │   ├── purchaseOrders.routes.js
│   │   │   ├── goodsReceiving.routes.js
│   │   │   └── supplierInvoices.routes.js
│   │   ├── services/
│   │   │   ├── auth.service.js
│   │   │   ├── products.service.js
│   │   │   ├── inventory.service.js
│   │   │   └── ... (mirror current services)
│   │   ├── repositories/
│   │   │   ├── base.repository.js
│   │   │   ├── products.repository.js
│   │   │   └── ... (data access layer)
│   │   └── app.js             # Express app setup
│   ├── database/
│   │   ├── schema.sql         # Database schema
│   │   ├── migrations/        # Future migrations
│   │   └── seeds/             # Seed data
│   └── package.json
├── src/                       # Existing frontend
└── database/                  # Schema files
```

### Step 1.2: Initialize Backend Package

```bash
mkdir -p server/src/{config,middleware,routes,services,repositories}
cd server
npm init -y
npm install express better-sqlite3 jsonwebtoken bcryptjs cors helmet dotenv uuid
npm install -D nodemon
```

### Step 1.3: Create Database Connection

**server/src/config/database.js**
```javascript
import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = process.env.DB_PATH || path.join(__dirname, '../../database/pharmacy_pms.db');

// Create database connection with options
const db = new Database(dbPath, {
  verbose: process.env.NODE_ENV === 'development' ? console.log : null
});

// Enable foreign keys and WAL mode for better concurrency
db.pragma('foreign_keys = ON');
db.pragma('journal_mode = WAL');

// Graceful shutdown
process.on('exit', () => db.close());
process.on('SIGHUP', () => process.exit(128 + 1));
process.on('SIGINT', () => process.exit(128 + 2));
process.on('SIGTERM', () => process.exit(128 + 15));

export default db;
```

### Step 1.4: Create Base Repository Pattern

**server/src/repositories/base.repository.js**
```javascript
import db from '../config/database.js';
import { v4 as uuidv4 } from 'uuid';

export class BaseRepository {
  constructor(tableName) {
    this.tableName = tableName;
    this.db = db;
  }

  // Find by ID
  findById(id) {
    const stmt = this.db.prepare(`SELECT * FROM ${this.tableName} WHERE id = ?`);
    return stmt.get(id);
  }

  // Find all with optional filters
  findAll(filters = {}, options = {}) {
    let query = `SELECT * FROM ${this.tableName} WHERE 1=1`;
    const params = [];

    // Add filter conditions
    Object.entries(filters).forEach(([key, value]) => {
      if (value !== undefined && value !== null) {
        query += ` AND ${key} = ?`;
        params.push(value);
      }
    });

    // Add ordering
    if (options.orderBy) {
      query += ` ORDER BY ${options.orderBy} ${options.order || 'ASC'}`;
    }

    // Add pagination
    if (options.limit) {
      query += ` LIMIT ?`;
      params.push(options.limit);
      if (options.offset) {
        query += ` OFFSET ?`;
        params.push(options.offset);
      }
    }

    const stmt = this.db.prepare(query);
    return stmt.all(...params);
  }

  // Create new record
  create(data) {
    const id = data.id || uuidv4();
    const now = new Date().toISOString();

    const record = {
      ...data,
      id,
      created_at: now,
      updated_at: now
    };

    const columns = Object.keys(record);
    const placeholders = columns.map(() => '?').join(', ');
    const values = Object.values(record);

    const stmt = this.db.prepare(
      `INSERT INTO ${this.tableName} (${columns.join(', ')}) VALUES (${placeholders})`
    );

    stmt.run(...values);
    return this.findById(id);
  }

  // Update record
  update(id, data) {
    const now = new Date().toISOString();
    const updates = { ...data, updated_at: now };
    delete updates.id; // Don't update ID
    delete updates.created_at; // Don't update created_at

    const setClause = Object.keys(updates).map(key => `${key} = ?`).join(', ');
    const values = [...Object.values(updates), id];

    const stmt = this.db.prepare(
      `UPDATE ${this.tableName} SET ${setClause} WHERE id = ?`
    );

    stmt.run(...values);
    return this.findById(id);
  }

  // Soft delete (set is_active = 0)
  softDelete(id) {
    return this.update(id, { is_active: 0 });
  }

  // Hard delete
  delete(id) {
    const stmt = this.db.prepare(`DELETE FROM ${this.tableName} WHERE id = ?`);
    return stmt.run(id);
  }

  // Count records
  count(filters = {}) {
    let query = `SELECT COUNT(*) as count FROM ${this.tableName} WHERE 1=1`;
    const params = [];

    Object.entries(filters).forEach(([key, value]) => {
      if (value !== undefined && value !== null) {
        query += ` AND ${key} = ?`;
        params.push(value);
      }
    });

    const stmt = this.db.prepare(query);
    return stmt.get(...params).count;
  }

  // Transaction helper
  transaction(fn) {
    return this.db.transaction(fn)();
  }
}
```

---

## Phase 2: Create API Layer

### Step 2.1: Create Express App

**server/src/app.js**
```javascript
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import routes from './routes/index.js';
import { errorHandler } from './middleware/errorHandler.js';

const app = express();

// Security middleware
app.use(helmet());
app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:5173',
  credentials: true
}));

// Body parsing
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// API routes
app.use('/api', routes);

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Error handling
app.use(errorHandler);

const PORT = process.env.PORT || 3001;

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

export default app;
```

### Step 2.2: Create Authentication Middleware

**server/src/middleware/auth.js**
```javascript
import jwt from 'jsonwebtoken';
import db from '../config/database.js';

const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production';

export const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Access token required' });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);

    // Verify user still exists and is active
    const user = db.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').get(decoded.userId);

    if (!user) {
      return res.status(401).json({ error: 'User not found or inactive' });
    }

    req.user = user;
    req.organizationId = user.organization_id;
    req.branchId = user.branch_id;
    next();
  } catch (err) {
    return res.status(403).json({ error: 'Invalid or expired token' });
  }
};

export const generateToken = (user) => {
  return jwt.sign(
    {
      userId: user.id,
      organizationId: user.organization_id,
      role: user.role
    },
    JWT_SECRET,
    { expiresIn: '24h' }
  );
};

export const requireRole = (...roles) => {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    next();
  };
};
```

### Step 2.3: Create API Routes

**server/src/routes/products.routes.js** (Example)
```javascript
import { Router } from 'express';
import { authenticateToken } from '../middleware/auth.js';
import { ProductsService } from '../services/products.service.js';

const router = Router();
const productsService = new ProductsService();

// Get all products (with pagination, search, filters)
router.get('/', authenticateToken, async (req, res, next) => {
  try {
    const { page = 1, limit = 50, search, category_id, is_active } = req.query;

    const result = await productsService.findAll({
      organizationId: req.organizationId,
      page: parseInt(page),
      limit: parseInt(limit),
      search,
      categoryId: category_id,
      isActive: is_active !== undefined ? parseInt(is_active) : undefined
    });

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// Get single product
router.get('/:id', authenticateToken, async (req, res, next) => {
  try {
    const product = await productsService.findById(req.params.id, req.organizationId);

    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    res.json(product);
  } catch (error) {
    next(error);
  }
});

// Create product
router.post('/', authenticateToken, async (req, res, next) => {
  try {
    const product = await productsService.create({
      ...req.body,
      organization_id: req.organizationId
    });

    res.status(201).json(product);
  } catch (error) {
    next(error);
  }
});

// Update product
router.put('/:id', authenticateToken, async (req, res, next) => {
  try {
    const product = await productsService.update(req.params.id, req.body, req.organizationId);
    res.json(product);
  } catch (error) {
    next(error);
  }
});

// Delete product
router.delete('/:id', authenticateToken, async (req, res, next) => {
  try {
    await productsService.delete(req.params.id, req.organizationId);
    res.status(204).send();
  } catch (error) {
    next(error);
  }
});

export default router;
```

### Step 2.4: API Endpoint Summary

| Resource | Method | Endpoint | Description |
|----------|--------|----------|-------------|
| **Auth** | POST | /api/auth/login | User login |
| | POST | /api/auth/logout | User logout |
| | GET | /api/auth/me | Current user |
| **Products** | GET | /api/products | List products |
| | GET | /api/products/:id | Get product |
| | POST | /api/products | Create product |
| | PUT | /api/products/:id | Update product |
| | DELETE | /api/products/:id | Delete product |
| **Inventory** | GET | /api/inventory | List inventory |
| | GET | /api/inventory/branch/:branchId | Branch inventory |
| | GET | /api/inventory/low-stock | Low stock alerts |
| | GET | /api/inventory/expiring | Expiring items |
| **Sales** | GET | /api/sales | List sales |
| | POST | /api/sales | Create sale |
| | GET | /api/sales/:id | Get sale details |
| | POST | /api/sales/:id/void | Void sale |
| **Purchase Orders** | GET | /api/purchase-orders | List POs |
| | POST | /api/purchase-orders | Create PO |
| | PUT | /api/purchase-orders/:id | Update PO |
| | POST | /api/purchase-orders/:id/approve | Approve PO |
| **Goods Receiving** | GET | /api/goods-receipts | List GRNs |
| | POST | /api/goods-receipts | Create GRN |
| | POST | /api/goods-receipts/:id/post | Post GRN |
| **Supplier Invoices** | GET | /api/supplier-invoices | List invoices |
| | POST | /api/supplier-invoices | Create invoice |
| | POST | /api/supplier-invoices/:id/pay | Record payment |

---

## Phase 3: Create Frontend API Client

### Step 3.1: Create API Client

**src/services/api/client.js**
```javascript
const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001/api';

class ApiClient {
  constructor() {
    this.baseUrl = API_BASE_URL;
    this.token = localStorage.getItem('auth_token');
  }

  setToken(token) {
    this.token = token;
    if (token) {
      localStorage.setItem('auth_token', token);
    } else {
      localStorage.removeItem('auth_token');
    }
  }

  async request(endpoint, options = {}) {
    const url = `${this.baseUrl}${endpoint}`;

    const headers = {
      'Content-Type': 'application/json',
      ...options.headers
    };

    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }

    const config = {
      ...options,
      headers
    };

    if (options.body && typeof options.body === 'object') {
      config.body = JSON.stringify(options.body);
    }

    try {
      const response = await fetch(url, config);

      if (response.status === 401) {
        this.setToken(null);
        window.location.href = '/login';
        throw new Error('Session expired');
      }

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || 'API request failed');
      }

      if (response.status === 204) {
        return null;
      }

      return await response.json();
    } catch (error) {
      // Check if offline
      if (!navigator.onLine) {
        // Queue for sync later
        await this.queueOfflineRequest(endpoint, options);
        throw new Error('Offline - request queued');
      }
      throw error;
    }
  }

  // HTTP method shortcuts
  get(endpoint, params = {}) {
    const queryString = new URLSearchParams(params).toString();
    const url = queryString ? `${endpoint}?${queryString}` : endpoint;
    return this.request(url, { method: 'GET' });
  }

  post(endpoint, data) {
    return this.request(endpoint, { method: 'POST', body: data });
  }

  put(endpoint, data) {
    return this.request(endpoint, { method: 'PUT', body: data });
  }

  delete(endpoint) {
    return this.request(endpoint, { method: 'DELETE' });
  }

  // Offline queue
  async queueOfflineRequest(endpoint, options) {
    const queue = JSON.parse(localStorage.getItem('offline_queue') || '[]');
    queue.push({
      endpoint,
      options,
      timestamp: new Date().toISOString()
    });
    localStorage.setItem('offline_queue', JSON.stringify(queue));
  }
}

export const apiClient = new ApiClient();
```

### Step 3.2: Create Resource Services

**src/services/api/products.api.js**
```javascript
import { apiClient } from './client.js';
import { cacheService } from './cache.js';

const CACHE_KEY = 'products';
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

export const productsApi = {
  async getAll(params = {}) {
    // Try cache first for list queries
    const cacheKey = `${CACHE_KEY}:list:${JSON.stringify(params)}`;
    const cached = await cacheService.get(cacheKey);

    if (cached && !params.forceRefresh) {
      return cached;
    }

    const result = await apiClient.get('/products', params);

    // Cache the result
    await cacheService.set(cacheKey, result, CACHE_TTL);

    // Also cache individual products
    for (const product of result.data) {
      await cacheService.set(`${CACHE_KEY}:${product.id}`, product, CACHE_TTL);
    }

    return result;
  },

  async getById(id) {
    const cacheKey = `${CACHE_KEY}:${id}`;
    const cached = await cacheService.get(cacheKey);

    if (cached) {
      return cached;
    }

    const result = await apiClient.get(`/products/${id}`);
    await cacheService.set(cacheKey, result, CACHE_TTL);
    return result;
  },

  async create(data) {
    const result = await apiClient.post('/products', data);
    await cacheService.invalidate(CACHE_KEY);
    return result;
  },

  async update(id, data) {
    const result = await apiClient.put(`/products/${id}`, data);
    await cacheService.invalidate(CACHE_KEY);
    return result;
  },

  async delete(id) {
    await apiClient.delete(`/products/${id}`);
    await cacheService.invalidate(CACHE_KEY);
  }
};
```

---

## Phase 4: Implement Caching Strategy

### Step 4.1: Create IndexedDB Cache Service

**src/services/api/cache.js**
```javascript
import Dexie from 'dexie';

const cacheDb = new Dexie('PharmacyPMS_Cache');

cacheDb.version(1).stores({
  cache: 'key, expires_at',
  sync_queue: '++id, status, created_at'
});

export const cacheService = {
  // Get cached value
  async get(key) {
    const record = await cacheDb.cache.get(key);

    if (!record) {
      return null;
    }

    // Check if expired
    if (new Date(record.expires_at) < new Date()) {
      await cacheDb.cache.delete(key);
      return null;
    }

    return record.value;
  },

  // Set cache value with TTL
  async set(key, value, ttlMs = 300000) { // Default 5 min
    const expires_at = new Date(Date.now() + ttlMs).toISOString();

    await cacheDb.cache.put({
      key,
      value,
      expires_at,
      updated_at: new Date().toISOString()
    });
  },

  // Invalidate cache by prefix
  async invalidate(prefix) {
    const keys = await cacheDb.cache
      .where('key')
      .startsWith(prefix)
      .primaryKeys();

    await cacheDb.cache.bulkDelete(keys);
  },

  // Clear all cache
  async clear() {
    await cacheDb.cache.clear();
  },

  // Queue offline write
  async queueWrite(operation, data) {
    await cacheDb.sync_queue.add({
      operation,
      data,
      status: 'pending',
      created_at: new Date().toISOString(),
      retry_count: 0
    });
  },

  // Get pending sync items
  async getPendingSyncs() {
    return cacheDb.sync_queue
      .where('status')
      .equals('pending')
      .toArray();
  },

  // Mark sync as complete
  async markSynced(id) {
    await cacheDb.sync_queue.update(id, { status: 'completed' });
  },

  // Clean up old cache entries
  async cleanup() {
    const now = new Date().toISOString();
    await cacheDb.cache
      .where('expires_at')
      .below(now)
      .delete();

    // Clean up old sync records
    const oneWeekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    await cacheDb.sync_queue
      .where('created_at')
      .below(oneWeekAgo)
      .delete();
  }
};

// Run cleanup periodically
setInterval(() => cacheService.cleanup(), 60 * 60 * 1000); // Every hour
```

### Step 4.2: Sync Manager for Offline Support

**src/services/api/syncManager.js**
```javascript
import { cacheService } from './cache.js';
import { apiClient } from './client.js';

class SyncManager {
  constructor() {
    this.syncing = false;
    this.setupEventListeners();
  }

  setupEventListeners() {
    // Sync when coming back online
    window.addEventListener('online', () => {
      console.log('Back online, syncing...');
      this.sync();
    });

    // Periodic sync
    setInterval(() => {
      if (navigator.onLine && !this.syncing) {
        this.sync();
      }
    }, 30000); // Every 30 seconds
  }

  async sync() {
    if (this.syncing) return;
    this.syncing = true;

    try {
      const pending = await cacheService.getPendingSyncs();

      for (const item of pending) {
        try {
          await this.processSync(item);
          await cacheService.markSynced(item.id);
        } catch (error) {
          console.error('Sync failed for item:', item.id, error);
          // Increment retry count
          await cacheDb.sync_queue.update(item.id, {
            retry_count: item.retry_count + 1,
            last_error: error.message
          });
        }
      }
    } finally {
      this.syncing = false;
    }
  }

  async processSync(item) {
    const { operation, data } = item;

    switch (operation) {
      case 'CREATE_SALE':
        return apiClient.post('/sales', data);
      case 'UPDATE_INVENTORY':
        return apiClient.put(`/inventory/${data.id}`, data);
      // Add more operations as needed
      default:
        console.warn('Unknown sync operation:', operation);
    }
  }
}

export const syncManager = new SyncManager();
```

---

## Phase 5: Data Migration

### Step 5.1: Create Migration Script

**src/services/migration/migrateToDB.js**
```javascript
import { db as indexedDb } from '../database/db.js';
import { apiClient } from '../api/client.js';

export async function migrateToSQLite(onProgress) {
  const tables = [
    'organizations',
    'branches',
    'users',
    'product_categories',
    'products',
    'suppliers',
    'customers',
    'inventory',
    'sales',
    'sale_items',
    'sale_payments',
    'purchase_orders',
    'purchase_order_items',
    'goods_receipts',
    'goods_receipt_items',
    'supplier_invoices',
    'supplier_invoice_items',
    'supplier_payments',
    'audit_logs',
    'system_settings'
  ];

  const results = {
    success: [],
    failed: [],
    skipped: []
  };

  for (let i = 0; i < tables.length; i++) {
    const table = tables[i];
    onProgress?.({
      table,
      current: i + 1,
      total: tables.length,
      percent: Math.round(((i + 1) / tables.length) * 100)
    });

    try {
      // Get all records from IndexedDB
      const records = await indexedDb[table].toArray();

      if (records.length === 0) {
        results.skipped.push({ table, reason: 'No records' });
        continue;
      }

      // Batch upload to API (in chunks of 100)
      const CHUNK_SIZE = 100;
      for (let j = 0; j < records.length; j += CHUNK_SIZE) {
        const chunk = records.slice(j, j + CHUNK_SIZE);
        await apiClient.post(`/migration/import/${table}`, { records: chunk });
      }

      results.success.push({ table, count: records.length });
    } catch (error) {
      results.failed.push({ table, error: error.message });
    }
  }

  return results;
}
```

### Step 5.2: Migration UI Component

**src/pages/admin/DataMigration.jsx**
```jsx
import { useState } from 'react';
import { migrateToSQLite } from '../../services/migration/migrateToDB';

export function DataMigration() {
  const [status, setStatus] = useState('idle');
  const [progress, setProgress] = useState(null);
  const [results, setResults] = useState(null);

  const handleMigrate = async () => {
    if (!confirm('This will migrate all data to the new database. Continue?')) {
      return;
    }

    setStatus('migrating');

    try {
      const results = await migrateToSQLite((progress) => {
        setProgress(progress);
      });

      setResults(results);
      setStatus('completed');
    } catch (error) {
      setStatus('error');
      setResults({ error: error.message });
    }
  };

  return (
    <div className="p-6">
      <h1 className="text-2xl font-bold mb-4">Data Migration</h1>

      {status === 'idle' && (
        <button
          onClick={handleMigrate}
          className="bg-blue-600 text-white px-4 py-2 rounded"
        >
          Start Migration
        </button>
      )}

      {status === 'migrating' && progress && (
        <div className="space-y-4">
          <p>Migrating: {progress.table}</p>
          <div className="w-full bg-gray-200 rounded">
            <div
              className="bg-blue-600 h-4 rounded"
              style={{ width: `${progress.percent}%` }}
            />
          </div>
          <p>{progress.current} / {progress.total} tables</p>
        </div>
      )}

      {status === 'completed' && results && (
        <div className="space-y-4">
          <h2 className="text-lg font-semibold text-green-600">Migration Complete!</h2>

          <div>
            <h3>Successful ({results.success.length})</h3>
            <ul>
              {results.success.map(r => (
                <li key={r.table}>{r.table}: {r.count} records</li>
              ))}
            </ul>
          </div>

          {results.failed.length > 0 && (
            <div>
              <h3 className="text-red-600">Failed ({results.failed.length})</h3>
              <ul>
                {results.failed.map(r => (
                  <li key={r.table}>{r.table}: {r.error}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
```

---

## Phase 6: Step-by-Step Migration Checklist

### Pre-Migration Checklist

- [ ] Backup existing IndexedDB data (export to JSON)
- [ ] Set up backend server environment
- [ ] Deploy backend to staging/production server
- [ ] Configure CORS for frontend domain
- [ ] Set up SSL certificates (HTTPS required for production)
- [ ] Configure environment variables

### Migration Steps

1. **Deploy Backend**
   ```bash
   cd server
   npm install
   npm run build
   npm start
   ```

2. **Update Frontend Environment**
   ```
   # .env.production
   VITE_API_URL=https://api.yourpharmacy.com/api
   ```

3. **Deploy Frontend with API Client**
   - Replace Dexie service calls with API calls
   - Test each feature thoroughly

4. **Run Data Migration**
   - Use admin migration page
   - Verify data integrity
   - Compare record counts

5. **Switch DNS/Routing**
   - Point frontend to new API
   - Monitor for errors

6. **Post-Migration**
   - Clear old IndexedDB data
   - Monitor performance
   - Check sync queue for failures

### Rollback Plan

If issues occur:
1. Keep IndexedDB data intact during transition
2. Maintain ability to switch back via feature flag
3. Have database backups ready

---

## Benefits of This Architecture

| Aspect | IndexedDB (Current) | SQLite + API (New) |
|--------|--------------------|--------------------|
| **Data Location** | Browser only | Server (centralized) |
| **Multi-device** | No sync | Full sync |
| **Data Safety** | Lost if browser cleared | Persistent backup |
| **Concurrent Users** | Not supported | Full support |
| **Reporting** | Limited | Full SQL queries |
| **Offline Support** | Full | Partial (with cache) |
| **Data Size** | Browser limits (~50MB) | Unlimited |
| **Backup/Restore** | Manual export | Automated |

---

## Recommended Tools & Libraries

### Backend
- **Express.js** - Web framework
- **better-sqlite3** - SQLite driver (sync, fast)
- **jsonwebtoken** - JWT auth
- **bcryptjs** - Password hashing
- **zod** or **joi** - Request validation
- **pino** - Logging

### Frontend
- **Dexie.js** - IndexedDB cache (keep existing)
- **TanStack Query** - Data fetching + caching
- **axios** or **fetch** - HTTP client

---

## Estimated Timeline

| Phase | Duration | Effort |
|-------|----------|--------|
| Phase 1: Backend Setup | 1-2 weeks | Backend dev |
| Phase 2: API Layer | 1-2 weeks | Backend dev |
| Phase 3: Frontend API Client | 1 week | Frontend dev |
| Phase 4: Caching Strategy | 1 week | Both |
| Phase 5: Data Migration | 1 week | Both |
| Phase 6: Testing & Rollout | 1 week | QA + Both |
| **Total** | **6-8 weeks** | |

---

## Questions to Consider

1. **Hosting**: Where will you host the backend? (VPS, Cloud, On-premise)
2. **Scale**: Expected number of concurrent users?
3. **Offline**: How important is offline capability?
4. **Budget**: Self-hosted vs managed services?
5. **Team**: Do you have backend development resources?

---

*Document Version: 1.0*
*Last Updated: December 2024*
