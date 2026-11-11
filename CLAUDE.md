# CLAUDE.md - Adurofie PMS desktop (nesi-pharma)

Electron desktop app for pharmacies. Sister repo: `../nesi-pharma-admin` (licence/tenant
admin web app). Planned work and known defects: `docs/ROADMAP.md`.

## Commands

```bash
npm install && npm run backend:install   # root deps + backend/ deps
npm run electron:dev                     # Vite (5173) + Electron; Electron spawns the backend
npm run test:run                         # Vitest (frontend services, mocked API)
cd backend && npm test                   # API tests: node:test, real migrations, in-memory SQLite (Node 22+)
npm run lint                             # ESLint (Node globals for electron/, backend/, scripts/)
npm run build                            # Vite build -> dist/
npm run electron:dist:win                # installer -> release/ (needs Node 22, see Gotchas)
cd backend && npm run dev                # backend alone (node --watch), 127.0.0.1:3001
```

CI (`.github/workflows/ci.yml`, GitHub Actions on Ubuntu) runs the backend tests, the Vitest
suite and `npm run build` on every pull request and push to `main`. Lint is not in CI yet.
CI doesn't run on Windows, so run `cd backend && npm test` on a Windows PC before merging
changes to backups/restore (they rely on Windows file locking).

## Architecture

- `electron/main.js` - main process. Single-instance lock; spawns `backend/src/index.js`
  with the bundled `node.exe` (`resources/node`, from `scripts/download-node.js`) or
  system `node` in dev; IPC handlers; splash, tray, menu (`menu.js`), auto-update
  (`updater.js`, GitHub provider), window state (`windowState.js`).
- `electron/preload.js` - the only bridge to the renderer (`window.electronAPI`).
- `src/` - React 19 + Vite 7 + Tailwind 4 + react-router 7 (**HashRouter**, because the
  packaged app loads `dist/index.html` over `file://`; `vite.config.js` uses `base: './'`).
  Pages in `src/pages`, API access through `src/api/client.js` -> `src/services/<entity>.js`.
- `backend/` - separate npm package: Express + Knex + better-sqlite3. Routes in
  `backend/src/routes`, migrations in `backend/src/db/migrations` (`NNN_description.js`,
  run automatically at startup by `initializeDatabase()`).
- Data: `%APPDATA%\Adurofie PMS\data\pharmacy.db`; backend log: `...\logs\backend.log`.
  Development runs (`npm run electron:dev`, anything not packaged) use
  `%APPDATA%\Adurofie PMS (dev)` instead, so testing can't touch an installed copy's data;
  `ADUROFIE_USER_DATA_DIR` overrides both (`configureUserDataPath()` in `electron/main.js`,
  which must run before anything reads userData). A copy started with that variable is a
  test copy and never checks for updates (`updatesEnabled`): its updater would install
  over the real installation and close the pharmacy's running app.

## Backend connection (do not reintroduce fixed ports)

- The backend binds `127.0.0.1` on a port the OS picks at each launch (`PORT=0`), reports
  it to Electron over the IPC channel (`{type:'ready', port}`), and exits when Electron
  disconnects (no orphaned `node.exe`).
- The renderer gets the URL and a per-launch client token via
  `ipcRenderer.sendSync('backend:getConnection')` in the preload; `src/api/client.js`
  sends `X-Client-Token` on every request. The backend rejects requests without it
  (except `/api/v1/health`) and non-loopback `Host` headers.
- `BACKEND_URL=http://127.0.0.1:3001` (dev only) makes Electron use a backend you started.
- `HOST=0.0.0.0` on the backend is the hook for a future LAN server mode.

## Permissions (single source of truth)

- Catalogue and role defaults: `backend/src/constants/permissions.js`. The frontend
  imports this file (`src/services/permissions.js` re-exports it and adds UI labels and
  groups). Never copy keys into the frontend.
- Backend routes guard with `requirePermission('key', ...)` (any-of; admin bypasses).
  Inside handlers use `hasPermission(req, 'key')` for scoping (e.g. `sales.view_all`).
  Avoid `requireRole` for new code.
- Frontend: `useAuth().hasPermission(...)`; page access lives in `src/config/routeAccess.js`
  and drives both the sidebar and the route guard in `src/router.jsx`.
- Adding a key: add it to the catalogue + role defaults, label/group in
  `src/services/permissions.js`, guard the route, and map the page in `routeAccess.js`.
- Roles: admin, pharmacist, technician, cashier, accountant, inventory_manager. The setup
  owner account (`is_deletable = 0`) cannot be demoted or deactivated.

## Conventions

- API responses: `successResponse(data)` -> `{ success: true, data }`;
  `errorResponse(code, message)` -> `{ success: false, error: { code, message } }`
  (`backend/src/utils/helpers.js`). Lists use `parsePagination` / `paginatedResponse`
  (default page size 50 - pages must page or search server-side).
- IDs are UUID strings (`generateId()`); timestamps via `now()`; write audit entries with
  `createAuditLog(db, {...})`.
- Logging: backend `createLogger(module)` (pino); frontend `src/utils/logger.js`.
- In-app links must use the router (`<Link>`, `navigate()`), never `href="/..."` - under
  `file://` that leaves the app (main.js now blocks it, so the link just does nothing).
- Branch names describe the change: `feat/...`, `fix/...`, `chore/...`, `docs/...`,
  `refactor/...`, `test/...` (not `claude/...`).

## Working agreements (the owner's rules - follow them on every machine)

- Every change goes through a pull request from a descriptive branch; never commit to
  `main` directly.
- **Ask the owner before merging any PR and before deleting any branch or worktree.**
  Merge with merge commits (`gh pr merge --merge`) only after CI passes.
- Stacked PRs: merge them all first, re-pointing each to `main`, and delete branches last.
  Deleting a base branch makes GitHub close the PRs stacked on it. Only delete branches
  already merged into `main`.
- Commits are authored as `Anlimah <y.m.ratty7@gmail.com>`; set it with
  `git config user.name` / `user.email` on a new PC.
- Keep this file and `docs/ROADMAP.md` current: remove roadmap items when they ship and
  record new gotchas here, so work can continue from any PC.

## Gotchas

- The backend is always started with `NODE_ENV=development`: knexfile selects the SQLite
  profile by NODE_ENV (the `staging`/`production` profiles are unused MySQL configs).
- Native module ABI: `backend/node_modules/better-sqlite3` is compiled by the Node that
  runs `npm run electron:prepare` (clean `npm ci` in `backend/`), but runs under the
  bundled Node (`NODE_VERSION` in `scripts/download-node.js`, Node 22 LTS). Build with the
  same Node major: `download-node.js` refuses to run otherwise (and checks the download
  against nodejs.org SHASUMS256). `scripts/verify-package.js` runs as electron-builder's
  `afterPack` hook - with the bundled Node it loads better-sqlite3, starts the packaged
  backend, sets up a pharmacy through the API, makes a backup and restores it on a second
  fresh install (first-run restore), so an ABI mismatch or a backup worker that can't run
  fails the build instead of every customer PC (`npm run verify:package` re-checks
  `release/win-unpacked`). To move to a newer Node, change `NODE_VERSION` and build with
  that major.
- If `npm run electron:dev` says "Electron failed to install correctly", the Electron
  binary was never unpacked (for example after `npm ci --ignore-scripts`, or with
  `ELECTRON_SKIP_BINARY_DOWNLOAD` set, as CI does). Clear that variable and run
  `node node_modules/electron/install.js`; with it set, the script silently does nothing.
  It downloads Electron (about 140 MB) unless an earlier npm install left the zip in
  `%LOCALAPPDATA%\electron\Cache\<hash>\` - it doesn't use the zip electron-builder caches.
- electron-builder never copies the top-level `node_modules` of an `extraResources`
  folder, so `backend/node_modules` has its own entry in `build.extraResources` - keep it.
- Keep electron-builder at 26.12.0 or newer. Older versions' per-user NSIS template
  (`multiUser.nsh`) over-reads a string and crashes the installer (`System.dll`,
  0xC0000005) on a PC's first install, silent or interactive (5 of 5 fresh installs on a
  Windows 11 25H2 PC; intermittent elsewhere). Test a new installer with a fresh install,
  not only an upgrade: upgrades skip that code path.
- `VITE_LICENSE_API_URL` is baked in at build time: `.env.production` sets
  `https://pharma.nesisoft.com` (the admin platform's site, which forwards `/api` to its
  server) for every `vite build`; `npm run dev` uses `.env` (default
  `http://localhost:3300`). Installed apps keep the address they were built with, so it
  must stay stable.
- Releases go to the public `Nesisoft/adurofie-pms-releases` repository
  (`build.publish`, drafts; `npm run release:win` with `GH_TOKEN`), not this private one.
  The admin platform's landing page and the app's auto-update read its latest published
  release. Installers outside that repository get no updates.
- Plans are data in the admin platform (Tier Configs). Settings > License shows them from
  `GET /api/public/license/plans` (`src/services/plans.js`), keeps the last answer in
  localStorage (`pms_plan_comparison`) for offline use, and falls back to the built-in
  rows in `src/config/builtinPlans.js` only if the PC never reached the server. The table
  lists only features this app implements (`APP_FEATURE_KEYS` in `src/config/features.js`).
  What a pharmacy can actually use comes from its licence: activation stores the plan's
  features in `system_settings.feature_config`, which the UI and the backend read.
  - A licence has a legacy `tier` and its real plan `plan_code` (the admin's `tierCode`,
    lowercased; custom plans such as GOLD_TIER have the tier `basic`). Show and compare
    plans by `planCode` from `getCurrentLicense()`, never by `tier`.
  - The licence server sends a plan's limits inside `features` (`maxUsers`, `maxBranches`,
    `maxProducts`; -1 = unlimited); activation stores them as `limits`.
  - The free plan is the admin's `BASIC` plan (`getFreePlan()`). At each sign-in a PC
    without a licence key or active licence row applies changes to it
    (`applyFreePlanIfUnlicensed()` in `src/services/license.js`). Only features whose
    setting in BASIC changed are applied, so switches set in Settings > Features stay.
    The last applied BASIC features are in localStorage (`pms_free_plan_applied`); never
    let this code touch a licensed PC.
  - Because the free plan can change `feature_config` while Settings is open, Settings
    saves only what each tab edits: the System tab posts only its own keys, and the
    Features tab posts only the switches changed, over the latest saved features. Never
    write back a whole settings object loaded earlier.
  - Settings > Features switches a feature on only if the plan includes it
    (`getCurrentLicense().features`: the licence's, or the free plan's without one);
    any feature can be switched off. Don't use `feature_config` as the entitlement: it
    is the plan's features plus the pharmacy's own switches.
- Multi-step writes run in one `db.transaction(async (trx) => ...)` (sales, returns, goods
  receipts, supplier invoices/payments, stock changes). Use `trx` for every query and
  helper inside (`generateReferenceNumber(trx, ...)`, `createAuditLog(trx, ...)`): the
  SQLite pool has one connection, so a stray `db(...)` waits for its own transaction and
  hangs the request. Throw `ApiError` to roll back and answer with an error (catch with
  `handleRouteError`). Change stock with guarded updates (`where quantity_in_stock >= n`)
  and statuses with conditional ones (`where status = 'draft'`), then check the row count.
- `POST /sales` prices lines from the selected batch (client prices are ignored), rejects
  expired batches, and checks the client's `total_amount` and `payments[]` (`method`,
  `amount`, `reference`; one `sale_payments` row each) against its own total. Discounts
  need `pos.apply_discount`; `idempotency_key` makes a repeated checkout return the first
  sale.
- Products have no price: price, cost, batch and expiry live on `inventory` rows (stock
  batches), and the till sells from a batch. Products > Import CSV (`POST /products/bulk`,
  rules in `backend/src/services/productImport.js`, file mapping in `src/utils/productCsv.js`)
  creates products and, for rows with a quantity, opening-stock batches with an
  `opening_stock` stock movement. It is all or nothing, `dryRun: true` is the screen's
  check step, and batches already in stock are skipped so a file can be imported twice.
  Dates are day first (31/03/2027).
- Money is still stored as floats (REAL): round amounts the server computes with
  `roundMoney()` and read request numbers with `parseNumber()` (`backend/src/utils/helpers.js`).
- Backups (`backend/src/services/backups.js`, routes `/api/v1/backups`, first-run restore
  under `/api/v1/setup/restore`): complete `.db` copies made with better-sqlite3
  `backup()` on the app's own connection, checked (quick_check + row counts) and rotated.
  Per-PC files under the data folder, outside pharmacy.db so a restore never rewrites
  them: `backups/`, `safety-copies/`, `restore-staging/`, `backup-settings.json`,
  `backup-status.json`, and `restore-pending.json` while a restore runs.
  - A snapshot holds the single pooled connection (`db.client.acquireConnection()`); never
    run `db(...)` while holding it (it waits for itself).
  - Never run a whole-file better-sqlite3 read (integrity_check, counts of a big file) on
    the API thread: it freezes the till. Use `readDatabaseFile()` (worker thread,
    `backupWorker.js`).
  - Restore copies a staged copy INTO the live file with the same API: one SQLite
    transaction, so a crash leaves the old data (`backend/test/crashSafety.test.js` kills a
    real restore to prove it). Any failure after the copy committed puts the pre-restore
    safety copy back. Never rename or replace pharmacy.db while the backend runs (Windows
    locks open files). `maintenanceGate` turns other requests away with 503 meanwhile.
  - `initializeDatabase()` frees a stale knex migration lock, finishes or undoes a restore
    cut off by a crash (restore-pending.json), and takes a safety copy before migrations
    change an existing database (skipped if the previous start was killed while copying,
    so a slow PC can't be locked out by Electron's 60 s ready timeout).
  - Paid tier only: the backend reads `system_settings.feature_config.backupRestore`, the
    same flag as the UI; restoring a file in `safety-copies/` (the undo) is exempt. The
    pre-update safety copy runs on every tier.
  - Tests needing a real file: `startTestServer({ dbFile, dataDir })` (the knex test profile
    uses `TEST_DB_PATH`); see `backend/test/backupFixtures.js`. `database.js` refuses to
    load under `node --test` unless NODE_ENV is "test", so import `test/harness.js` first.
- `src/main.jsx` still initialises the legacy Dexie/IndexedDB database
  (`src/services/database/db.js`); the backend is the real data store.
- `/api/v1/sync/*` is admin-only raw table access kept for the one-off IndexedDB
  migration; don't build features on it.
