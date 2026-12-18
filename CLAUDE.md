# CLAUDE.md - Adurofie PMS desktop (nesi-pharma)

Electron desktop app for pharmacies. Sister repo: `../nesi-pharma-admin` (licence/tenant
admin web app). Planned work and known defects: `docs/ROADMAP.md`.

## Commands

```bash
npm install && npm run backend:install   # root deps + backend/ deps
npm run electron:dev                     # Vite (5173) + Electron; Electron spawns the backend
npm run test:run                         # Vitest (frontend services, mocked API)
cd backend && npm test                   # API tests: node:test, real migrations, in-memory SQLite (Node 22+)
cd backend && npm run test:postgres      # the same tests on PostgreSQL (TEST_DATABASE_URL, see Gotchas)
cd backend && npm run pms-migrate -- --from <backup.db>   # desktop backup -> empty PostgreSQL (DATABASE_URL)
npm run lint                             # ESLint, 0 errors and 0 warnings (React rules for src/ only)
npm run build                            # Vite build -> dist/
npm run build:cloud                      # the cloud's web build -> dist-cloud/ (.env.cloud), served by npm run cloud
npm run electron:dist:win                # installer -> release/ (needs Node 22, see Gotchas)
cd backend && npm run dev                # backend alone (node --watch), 127.0.0.1:3001
cd backend && npm run cloud              # the cloud server (DB_CLIENT=postgres, PHARMACY_DIRECTORY_URL, DATA_DIR, TRUST_PROXY; see Gotchas)
cd backend && npm run cloud:pharmacy -- add --code <code> --from <backup.db>   # also list, suspend, activate, update
```

CI (`.github/workflows/ci.yml`, GitHub Actions on Ubuntu) runs lint, the backend tests (on
SQLite, and again on PostgreSQL 17 in a service container), the Vitest suite and
`npm run build` on every pull request and push to `main`. Lint must stay at
0 errors and 0 warnings (`npm run lint` is `eslint . --max-warnings 0`). The core
`no-unused-vars` rule can't see a component used only in JSX (`<Icon />`), so capitalised
names (variables and arguments) are ignored: never remove a capitalised "unused" name
without checking the JSX. Unused arguments and caught errors are named `_something`, or a
`catch {}` drops the binding; an effect meant to run only when some values change carries
`// eslint-disable-next-line react-hooks/exhaustive-deps -- <why>`.
Those jobs don't run on Windows, so run `cd backend && npm test` on a Windows PC before
merging changes to backups/restore (they rely on Windows file locking).
The real-app test (`e2e/real-app.js`, `.github/workflows/real-app.yml`, a Windows runner, on
pull requests that change more than `docs/` and `*.md`) builds `release/win-unpacked` as the
installer does but with `e2e/electron-builder.config.cjs` (package.json `build` without the
afterPack check, which needs the licence signing key), then drives the packaged app with
puppeteer-core over `--remote-debugging-port`. It checks the fuses and a changed `app.asar`,
then on one new data folder tests each feature on the plan that has it (owner's decision),
upgrading as a pharmacy does: Free (the first-run wizard, sign-in, the product import with a
pack size, a cash sale by name), Standard (a sale by barcode, a backup), Professional (a refund
on the Sales page, a prescription dispensed at the till, stock returned to a supplier on
Accounts Payable: purchasing joined Professional on 2026-12-02; the main PC of the shop network:
sharing on and a pairing code, closing the window leaves it in the tray still sharing, opening
it again shows it, sharing off, and a `--hidden` start (as Windows starts it) in the tray that
shows its window once sharing stops; a plan feature newer than the recorded plans goes into
`NOT_YET_RECORDED` in the test, which adds it to that plan's test licences until
`plans:snapshot` records it), Enterprise (nothing locked: it
adds Cloud Sync, which has no page of its own, and features this app doesn't have yet); on each plan every menu page opens (no error page) and exactly
the plan's locked pages (`LOCKED_PAGES`) show an upgrade page. Then closing as Windows closes
it, a restart that keeps the sales, stock and plan, and the Standard backup restored (through
the API: Settings' restore needs Windows' file chooser). Sales and stock are checked after each
step. It starts the app with `--host-resolver-rules` so it can't reach the licence server or
anything else online. The paid plans' test licences (2 hours, the test copy's PC id) are signed
with `ADUROFIE_LICENCE_SIGNING_KEY_FILE` or the release PC's key; in CI with a throwaway key
that `e2e/ci-test-licence-key.js` makes on the runner and adds (marked `E2E-TEST-KEY`) to that
checkout's `licencePublicKeys.js` only. It runs only on GitHub Actions, `signedLicences.test.js`
fails if the committed list has another key, and `scripts/verify-package.js` refuses to
package a marked list, so a release never trusts a test key. Without a key, outside CI, it tests
the free plan only and says so; `--plans=standard,professional` picks the paid plans. Run it
locally after `npx electron-builder --win --dir --config e2e/electron-builder.config.cjs`
(about 8 minutes); results, screenshots and logs go to `e2e-results/` (CI keeps them for 7 days
when it fails). Screens it drives by placeholder or button text: the setup wizard, the sign-in
page, the till's search, Proceed to Payment, Amount Tendered and Complete Sale, the Sales
page's All Time (it opens on Today, and a run can cross midnight: CI's clock is UTC) and search,
Process Refund, Qty to return and Refund Reason, the supplier return form, and
Settings > Other PCs' Turn On Sharing, Pair a PC (`data-testid="pairing-code"`), Cancel Code,
Turn Off Sharing and Turn Off, and on the other PC (a second test copy, `TILL_DATA`) the
wizard's Connect to the main PC, the pairing form's placeholders (`192.168.1.20:47821`,
`AB1CD-EF0GH`, `Front counter`) and Pair with the Main PC, "Connected to the main PC",
"Can't reach the main PC" and "isn't paired with the main PC any more". Renaming one of those
breaks the test. It starts the app with `NETWORK_HOST=127.0.0.1`, so Windows' firewall never asks.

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
- `BACKEND_URL=http://127.0.0.1:3001` (development runs only) makes Electron use a backend
  you started. Development runs are decided by `app.isPackaged` only (`electron/runMode.js`):
  an installed app ignores `NODE_ENV` and `BACKEND_URL`. Never decide it by an environment
  variable.
- `HOST=0.0.0.0` on the backend is a development hook only. The LAN edition (roadmap
  section 8, the `multiPc` plan feature) is the main PC sharing: a SECOND listener, HTTPS
  with the main PC's own self-signed certificate (`backend/src/services/networkCertificate.js`,
  `network-certificate.json` in the data folder), on a fixed port (`network-sharing.json`:
  `{ enabled, port }`, default 47821; `services/networkSharing.js`). Requests on it are
  `req.fromNetwork`: no client token or loopback `Host` check, but `middleware/network.js`
  lets through only paired PCs (`X-Device-Token`, `paired_devices`, migration 047), while the
  plan has `multiPc`, on the main PC's major.minor (`X-App-Version` vs `APP_VERSION`, which
  Electron passes). Health and pairing are open. Pairing (`services/networkPairing.js`): a
  10-character code from the main PC, never sent: both sides prove it with HMACs over the
  certificate fingerprint each sees, one PC per code. The plan's `maxPcs` counts the main PC.
  `mainPcOnly` keeps the main PC's own things there (backups, the licence's activation,
  sharing). Tests listen on `NETWORK_HOST=127.0.0.1` (the harness sets it): never on every
  network in a test, which asks Windows' firewall.
- The main PC (LAN part 2): Settings > Other PCs (LAN) (`src/components/network/NetworkSettings.jsx`,
  `src/services/network.js`, permission `settings.manage_network`). The backend tells Electron
  the sharing state at start and after each change (`onSharingChange` in networkSharing.js ->
  `{type: 'network', enabled, running, port, error, inPlan}` from `src/index.js`). While the PC
  serves (`servesOtherPcs`: on, and the plan has Multi-PC; `electron/mainPc.js` holds the
  decisions, tested in `src/config/__tests__/mainPc.test.js`): closing the window hides it to the
  tray (`keepRunningInTray` in `closeFlow.request('window')`; quitting and Windows shutting down
  still close), the tray's Quit and File > Exit (`quitAdurofie`) warn that the other PCs stop,
  and the login item starts it with `--hidden` (no splash or window: `startsHidden`, from the
  saved `network-sharing.json`; it shows the window if the backend then says it doesn't serve).
  `canStartWithWindows`: installed copies only. A development run or a test copy
  (`ADUROFIE_USER_DATA_DIR`) shares the installed app's name in Windows' start list and would
  replace its entry, so it never calls `setLoginItemSettings`. Started hidden, the update check
  waits until the window is first shown, and so do maximizing and saving the window's size.
  The app's icon is `APP_ICON` (main.js): `public/icon.png` in development, `dist/icon.png` in
  an installed app (no `public/` there; the tray needs it, and without a tray icon closing
  closes).
- The other PCs (LAN part 3, `electron/tillClient.js`, `tillProxy.js`, `tillMode.js`; tested in
  `src/config/__tests__/tillClient.test.js` and against a real main PC in
  `backend/test/network.test.js`): `main-pc.json` in the data folder (address, port, the main
  PC's certificate fingerprint, the device, the device token encrypted with `safeStorage`)
  makes a PC use the main PC's data. It starts NO backend: the page's `apiUrl` is a proxy on
  127.0.0.1 (a random port, the same client token and loopback Host checks as the backend)
  that forwards `/api/v1` to the main PC with `X-Device-Token` and `X-App-Version`, over an
  `https.Agent` whose `createConnection` checks the certificate's SHA-256 once the TLS
  handshake ends and before anything is written (Node's own checks are off: the certificate is
  self-signed). So the renderer and the CSP stay as they are; never let the page reach the
  main PC directly. The pairing proofs are duplicated in tillClient.js (the backend isn't in
  app.asar); `network.test.js` checks both copies agree, so change them together. The main PC
  is checked with `GET /network/device` (fromNetworkOnly, through the gate, no sign-in) every
  15 s, every 3 s while there's a problem; refusals the proxy sees (DEVICE_NOT_PAIRED,
  NETWORK_NOT_IN_PLAN, APP_VERSION_DIFFERS, no connection, CERTIFICATE_CHANGED) are reported at
  once. The preload's `tillMode` (fixed per page load) hides Backup & Restore, the backup
  banner and the licence's activation; `MainPcGate` (`src/components/network/`) at the app's
  root opens nothing until the main PC answers and later covers the window while it can't be
  used. Pairing (`till:pair`) or stopping (`till:disconnect`) switches over without restarting:
  the local backend is stopped (or started) and the window reloads. A PC whose own pharmacy is
  set up can't switch to the main PC (`localPharmacyIsSetUp`).
- Sign-in tokens are signed with this PC's own random secret (1.5.0,
  `backend/src/services/sessionSecret.js`, `session-secret.json` in the data folder, outside
  pharmacy.db) and must also match a `sessions` row. Never read the secret from an
  environment variable or put it back in the code.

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
- Staff accounts (`backend/src/routes/users.js`, `routes/auth.js`, migration 032):
  - Reset Password (`POST /users/:id/reset-password`, admins, never their own) answers a
    temporary password once (never stored or logged) and signs the user out. Activate and
    deactivate are `PUT /users/:id/activate | /deactivate`; a deactivated user is signed out.
  - `password_reset_required` (users created on the Users page, and resets) makes `MainLayout`
    show only the "Choose Your Password" form; `POST /auth/change-password` doesn't ask such
    a user for the current password. The API sends it as a boolean (`userForApp()`), but a
    raw SQLite row has 1: use `mustChangePassword()` (`src/services/auth.js`), never
    `=== true`.
  - 5 wrong passwords in a row lock a user for 5 minutes, then 10, 20, 40, 60
    (`services/signInLockout.js`, on the user row so a restart doesn't reset it); a good
    sign-in or a reset clears it.
  - Never write a password hash into an audit entry.
  - The password rule (1.5.0) is ONE module shared with the app,
    `backend/src/constants/passwordRules.js` (`passwordProblem`, no imports): at least 8
    characters, not a common password, not one character repeated, not containing the
    username. Every route that sets a password uses it (400 `WEAK_PASSWORD`); the app's
    forms show the same messages. Existing passwords keep working until changed.
  - Refused requests (a missing permission, role or plan feature) are logged with
    `logRefusal` (`backend/src/utils/refusals.js`: user id, role, method and path, never the
    query or body). A 403 never lists the user's permissions.
  - Customers' allergies and medical conditions (migration 037) are free text; changing
    them writes an audit entry that names who and when, never the details. The till's
    payment dialog shows the chosen customer's allergies.

## Conventions

- API responses: `successResponse(data)` -> `{ success: true, data }`;
  `errorResponse(code, message)` -> `{ success: false, error: { code, message } }`
  (`backend/src/utils/helpers.js`).
- Lists (`backend/src/utils/listQuery.js`): `parseListQuery` (page, limit 1-100, default
  50; `offset` still read), `whereSearch` (escaped LIKE), whitelisted sorts that end on a
  unique column (`applySort`, unknown sort = 400; names with `COLLATE NOCASE`),
  `parseDateWindow` / `whereInWindow` (local days, the reports' half-open windows), then
  `paginatedResponse` -> `{ success, data, total, page, limit }`. Reads use the reports'
  branch rule (`reportScope`). A page must page or search on the server, never load
  "everything" (it gets 100 rows): back-office lists use `useServerList`
  (`src/hooks/useServerList.js`: debounced search, filters back to page 1, stale answers
  ignored) with `<Pager />`, 50 rows a page. Cards count on the server (`/sales/summary`,
  `/customers/summary`, `/suppliers/summary`, `/users/summary`, `/alerts/stock/summary`,
  the statistics endpoints), never from the rows on screen. Migration 028 indexes the lists;
  `backend/test/listIndexes.test.js` checks their query plans.
- Pickers for long lists (products, suppliers, goods receipts) are `SearchSelect`
  (`src/components/common/SearchSelect.jsx`, settings in `pickers.js`): server search, 20
  at a time with "Load more", the label of a saved value read by id; it takes `<Select>`'s
  props and hands the chosen row back as `e.target.item`. Barcodes are looked up on the
  server (`findProductByBarcode`; `GET /products?barcode=` also matches
  `product_barcodes`). The till uses `GET /sales/pos-products`: `?search=`, `?barcode=`,
  `?ids=`, or nothing for the branch's 20 best sellers of the last 30 days. It never loads
  the whole catalogue.
- Exports export every matching row, not the page on screen: `<ExportButton fetchRows>`
  with `useServerList().fetchAll` / `fetchAllRows` (`src/services/export.js`) reads the same
  list with `?export=1` (pages of 1000; at most 100,000 rows; Excel at most 50,000, CSV
  above that). Sales and audit exports need a period of at most 366 days
  (`assertExportWindow`). CSV cells that would start a formula get a leading `'`
  (`safeCell`).
- Sales History (`backend/src/services/salesHistory.js`): every sale (status filter), search
  by receipt number or customer on the server, cards from `GET /sales/summary` (the reports
  rules, at most 92 days; users without `sales.view_all` get their own sales and refunds).
- IDs are UUID strings (`generateId()`); timestamps via `now()`; write audit entries with
  `createAuditLog(db, {...})`.
- Logging: backend `createLogger(module)` (pino); frontend `src/utils/logger.js`.
- In-app links must use the router (`<Link>`, `navigate()`), never `href="/..."` - under
  `file://` that leaves the app (main.js now blocks it, so the link just does nothing).
- `<Button>` (`src/components/common/Button.jsx`) takes no `aria-label`: an icon-only button
  gets its name and tooltip from `title`, so make the title specific ("View RX-2026-0001").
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

- The database comes from settings, never from `NODE_ENV`
  (`backend/src/config/databaseConfig.js`, also the knex command line's `knexfile.js`):
  `DB_CLIENT` is `sqlite` (default; the file in `DB_PATH`) or `postgres` (`DATABASE_URL`;
  the server and cloud editions, roadmap section 8). Electron, the
  packaging check and the tests' spawned backends pass `DB_CLIENT=sqlite`, so a setting left
  in a PC's environment can't change the desktop app's database. A test run
  (`NODE_ENV=test`) never opens `DB_PATH` or `DATABASE_URL`: `TEST_DB_PATH` or memory,
  `TEST_DATABASE_URL` for PostgreSQL. `NODE_ENV=development` is still passed to the backend
  for the log format and the Vite dev server's CORS.
- SQL that differs between SQLite and PostgreSQL goes through `backend/src/db/dialect.js`,
  never typed into a route: names sorted without regard to case are `nocase('p.name')` in a
  list's `sorts` (or `nocaseSql(db, column)` in an `orderByRaw`), which stays `COLLATE NOCASE`
  on SQLite so the list indexes keep being used; case-insensitive searches go through
  `whereSearch` (or `likeSql(db, column)`: LIKE on SQLite, ILIKE on PostgreSQL, with
  `escapeLike`), never knex's `'like'` (case-sensitive on PostgreSQL, and a `%` typed would
  match everything). Its header lists what is still SQLite-only.
- PostgreSQL's schema (roadmap section 8) is one baseline, `backend/src/db/postgres/baseline.sql`,
  generated from the SQLite migrations up to `BASELINE_LAST_MIGRATION`
  (`src/db/postgres/baselineInfo.js`) by `npm run db:postgres-baseline`, then every later
  migration (`src/db/postgres/migrationSource.js`), which must work on both databases. Never
  change a migration the baseline covers (`postgresBaseline.test.js` fails);
  `postgresSchema.test.js` checks a migrated PostgreSQL database has SQLite's tables, columns
  and indexes. It keeps SQLite's values: text dates, bigint money (pesewas; it refuses what the
  guard triggers refuse), double precision quantities, smallint 0/1 yes/no columns,
  `lower(name)` where SQLite indexes `COLLATE NOCASE`, and a real `rowid` column on the
  newest-first tables. Its client (`src/db/postgres/client.js`) gives back numbers for bigint
  and counts, 1/0 for booleans sent, and rows from `db.raw` (`{ changes }` without rows).
  On PostgreSQL the backend has no database file, so backups, restores and safety copies are
  skipped, as with an in-memory database.
- `pms-migrate` (`backend/src/db/postgres/pmsMigrate.js`, command line
  `scripts/pms-migrate.js`: `DATABASE_URL=... npm run pms-migrate -- --from <backup>`) copies a
  desktop backup into an EMPTY PostgreSQL database: it updates a copy of the backup with the
  migrations (never the file itself), migrates the target, copies every table and reads it
  back in ONE transaction (counts, a checksum of every row, money and stock totals), so the
  target is a checked copy or stays empty, and writes a manifest (never the database
  password). Addresses and secrets come from settings, never the command line
  (`DATABASE_URL`, `PMS_BACKUP_PASSWORD` for an encrypted copy). Values go into the target
  column's type (`toColumnType`); one that would change meaning stops it. `sessions` is not
  copied (the desktop PC's own secret signed them). Migrations after the baseline use knex's
  `text` for text and dates (`string` and `datetime` give PostgreSQL types the schema test
  refuses), `bigInteger` for whole numbers, and no `boolean`. A new table is copied as it is; a new
  table that must not be copied goes into `SKIPPED_TABLES`. Tests: `backend/test/pmsMigrate.test.js`
  (PostgreSQL only: `postgresOnly`, more empty databases from `createPostgresTestDatabase()`).
- Check-then-write: SQLite runs one transaction at a time, PostgreSQL several side by side. A
  route that reads a row, checks it and then writes (a balance, an open till, the units left
  to refund, a document counter) locks what it read with `lockForUpdate(query)`
  (`dialect.js`, FOR NO KEY UPDATE; nothing on SQLite). A unique index refusing a row is
  `isUniqueViolation(error, { name, columns })`, never an SQLite error code.
- Records a request names (2026-12-07, roadmap section 8, phase 2): a request sends only ids,
  so every lookup by id takes the organization, or the branch's. A database holds one pharmacy
  (on the cloud too: a database per pharmacy, owner's decision 2026-12-07), so this keeps a
  pharmacy's branches apart and is a second guard; never add a pharmacy column to tables for
  the cloud (migrations run on the desktop's SQLite too). A route that saves an id it was
  sent (a supplier, products, a customer, a category, a purchase order, a goods receipt)
  checks it first with
  `assertOwnRecords(conn, kind, ids, organizationId)` (`backend/src/services/ownRecords.js`),
  and a document's lines with `assertLinesOf` (an order line must be one of that order's).
  Another pharmacy's record is answered as one that doesn't exist: 400 "<What> not found".
  `backend/test/pharmacyScope.test.js` gives a second pharmacy a record of every kind and tries
  every route that takes an id with it. It reads the routes from the routers, so a new route
  must say there which record it takes. It also reads every list (also with the other branch
  asked for) and tries the writes that name other records: each must refuse, say nothing of the
  other pharmacy and change nothing. A new write that names another record goes into its list.
- The cloud server (2026-12-07, roadmap section 8, phase 2 step 2; `backend/src/cloud.js`,
  `npm run cloud`): `DB_CLIENT=postgres` with `PHARMACY_DIRECTORY_URL` (`cloudConfig()` in
  `databaseConfig.js`, ignored without `DB_CLIENT=postgres`, so the desktop app can't become
  one). The directory database (`backend/src/db/directory/`, its own migrations and
  `directory_migrations` table) lists each pharmacy: its code (`constants/pharmacyCodes.js`),
  organization, database name and status. Each pharmacy's database is on the same server, with
  the ordinary migrations. Each request sends its code in `X-Pharmacy-Code`
  (`middleware/pharmacyContext.js`: 400 `PHARMACY_REQUIRED`, 404 `PHARMACY_NOT_FOUND`, 403
  `PHARMACY_SUSPENDED`; health needs none) and runs inside that pharmacy
  (`db/requestDatabase.js`, AsyncLocalStorage): there `db` from `config/database.js` is a proxy
  for the current pharmacy's knex, so routes are unchanged, and a query outside a request
  throws ("No pharmacy chosen"). Work started inside a request keeps its pharmacy; a timer or
  job started at load has none, so it must open a pharmacy's database itself
  (`runWithPharmacy`). Sessions are checked in the pharmacy's own database, so another
  pharmacy's token is a 401. `db/pharmacyDatabases.js` opens a pharmacy's knex at its first
  request (pool `PHARMACY_POOL_SIZE`, default 5) and closes it after 10 minutes unused. The
  routes are `backend/src/apiRoutes.js`, mounted by both `src/index.js` and cloud.js: add a
  router there, not in index.js. The cloud leaves out `DESKTOP_ONLY_ROUTES` (backups, network);
  the setup routes and guard stay in index.js. Set `DATA_DIR` on the cloud (the session secret
  lives there, without it new at every start, and each pharmacy's photos and scans in
  `<DATA_DIR>/pharmacies/<code>/attachments`: `attachmentsDataDir()` takes the request's
  pharmacy, null outside one). The cloud never
  makes a device id of its own.
  The app on the cloud (phase 2 step 4): cloud.js serves the web build (`npm run build:cloud`,
  `dist-cloud/`, or `CLOUD_WEB_DIR`) at `/`, and answers `/api/v1/setup/status` without a code
  as `{ status: 'READY', cloud: true }` (every other `/setup` route: 404 `NOT_ON_CLOUD`). That
  answer sets `isCloud()` in `src/api/cloud.js`; the sign-in then asks for the pharmacy code,
  kept in localStorage (`pharmacy_code`), and `api/client.js` sends it on every request. Check
  `isCloud()` (beside `isTill()`) before showing anything that is one PC's: backups, the shop
  network, activating or checking the licence. Each pharmacy's plan is its main PC's licence:
  `licenceTrust` in `services/entitlement.js` takes `anyDevice` (default `isCloudServer`), so
  a licence signed for another PC counts there within its lease and for its key; `mainPcOnly`
  (`middleware/network.js`) refuses on the cloud (403 `MAIN_PC_ONLY`: licence store, clear,
  device), and `/licenses/check` answers at once with outcome `cloud` (never the PC's check).
  Pharmacies join from their desktop backups (phase 2 step 3, `services/cloudPharmacies.js`,
  command line `scripts/cloud-pharmacy.js`: `npm run cloud:pharmacy -- add | list | suspend |
  activate | update`): `addPharmacyFromBackup` makes the database (`databaseNameFor(code)`:
  `pharmacy_<code>`), copies the backup in with `migrateToPostgres`, checks it holds one
  pharmacy whose active branches all have codes, and lists it last; on any failure it drops the
  database it made (never one that was already there: 409 `DATABASE_EXISTS`). A pharmacy's
  database is brought up to this version once per process before its first request
  (`preparePharmacyDatabase` in `db/pharmacyDatabases.js`: the migrations, `checkMoneyStorage`,
  `ensureDocumentNumberIndexes`; 503 `PHARMACY_UNAVAILABLE` while it fails, tried again next
  request); the server's start does every pharmacy after it starts listening
  (`prepareEveryPharmacy`). A new migration therefore reaches every cloud pharmacy at the next
  start: it must work on PostgreSQL, as every migration after the baseline must anyway.
  Tests: `backend/test/cloudPharmacies.test.js` and `cloudAddPharmacy.test.js` (the server
  parts on PostgreSQL only; in a test run `TEST_PHARMACY_DIRECTORY_URL`, and pms_test_
  databases only: pharmacies' databases are named after the test's directory database).
- Sync's record of changes (cloud phase 3 step 1, roadmap section 8; `backend/src/sync/`):
  `syncTables.js` lists EVERY table and which way it syncs (`branch`: a branch's own records,
  up from its PC only; `anywhere`: customers, suppliers, staff, store credit, both ways, later
  change wins; `cloud`: products, packs, categories, the pharmacy's details and settings,
  changed online only; `local`: never), plus columns and settings keys that stay on each PC. A
  new table must be added there (`test/syncCapture.test.js` fails otherwise); think about which
  writer it is. `changeCapture.js` puts triggers on every synced table that add a row to
  `sync_outbox` (migration 050: seq, table, row key as a JSON array, upsert/delete, origin) in
  the same transaction as the change, while `sync_state.capture` is 1 and `applying` is 0.
  They are made again at each start from the columns then (`ensureChangeCapture`, after the
  migrations, which run without them: `pauseCapture` drops them first, since PostgreSQL won't
  drop a column a trigger lists), on the desktop (`initializeDatabase`, where a failure is
  logged and the app still starts) and for each cloud pharmacy (`preparePharmacyDatabase`,
  where capture is turned on). A PC records
  nothing until it joins the cloud (step 2). Save changes that came from elsewhere inside
  `withoutCapture`; on the cloud, a PC's changes inside `withOrigin`. The test harness turns
  capture on (`capture: false` to leave it off), so every test's writes go through the
  triggers. pms-migrate never copies `sync_outbox` or `sync_state`.
- Joining the cloud with an invite code (cloud phase 3 step 2): Adurofie makes the invite
  (`npm run cloud:pharmacy -- invite --code <pharmacy code>`; directory table `invites`, only
  the code's SHA-256, 7 days, used once, `src/db/directory/invites.js`). On the main PC,
  Settings > Cloud (`routes/cloud.js`, `services/cloudLink.js`, permission
  `settings.manage_cloud`, plan feature `cloudSync`) checks it with the cloud
  (`POST /join/invite`), then copies the database with `copyDatabaseForCloud` (backups.js, job
  lock `cloud`), turning capture on and emptying the outbox on the same held connection right
  before the copy, so nothing is missed, and sends it (`PUT /join`, `routes/cloudJoin.js`,
  `services/cloudJoin.js`: `addPharmacyFromBackup` with `beforeListing`/`alsoInDirectory`, so the
  plan check runs and the device token is made in the directory transaction that lists it). A
  4xx refusal = nothing added: the PC stops recording. No answer (or 5xx, or `JOIN_UNDER_WAY`)
  = unknown: the PC keeps recording and the invite (`cloud-link.json`, state `joining`); trying
  again either gets its token again (`POST /join/again`, only while none of that PC's tokens
  has been used) or sends a new copy. The cloud reads every upload to its end before refusing,
  so the PC always hears a refusal. The link and its token live in `<data>/cloud-link.json`,
  never pharmacy.db, and a PC with that file (joined or joining) always records: the start
  turns capture on whatever the data says (`recordsForCloud` in `sync/cloudLinkFile.js`; a
  backup from before it joined has it off), and `restoreBackup` refuses such a PC (409
  `CLOUD_JOINED`, step 3; tested in `test/cloudRecordingRestore.test.js`). Sync requests send
  the token (`Authorization: Bearer`, `middleware/deviceContext.js`, directory table `devices`
  with the branches the PC writes for): `GET /api/v1/sync/hello`, `POST /api/v1/sync/push`,
  `GET /api/v1/sync/pull` and `/api/v1/sync/act/...` (below). The cloud's address is
  `ADUROFIE_CLOUD_URL` (`electron/cloudServer.js`: none in an installed app until phase 5).
  `cloudSync` ("Cloud Sync") is an Enterprise-only plan feature in the admin platform's
  catalogue (category enterprise), recorded in the plans snapshot on 2026-12-08.
- Sending a PC's changes up (cloud phase 3 step 3, migration 051; owner's decisions
  2026-12-08, roadmap section 8): `services/cloudSync.js` on the PC (`startCloudSync` /
  `stopCloudSync` in index.js beside the licence scheduler; Settings > Cloud's Sync Now is
  `POST /cloud/sync`, which also fetches) reads up to 500 outbox rows after `sync_state.pushed_seq`, each row
  once as it is now (`readBatch`, one transaction; gone = delete; local columns and the
  `LOCAL_SETTING_KEYS` rows left out), and posts `{ fromSeq, toSeq, sentAt, schema:
  lastMigrationName(), licence: { token }, changes: [{ table, key, op, changedAt, row }] }`.
  Only rows up to the answer's `acked` (never past the batch's `toSeq`) leave the outbox, in
  the transaction that moves `pushed_seq`; then cloud-link.json's `pushedSeq` follows. It
  stops (`link.sync.stopped`) on `DATA_RESTORED` (`sync_state.join_id`, written with the copy
  at join, isn't the link's `joinId`, or `pushed_seq` is behind the link's: the startup
  restore) and on a 401; other failures keep the outbox and back off. The cloud
  (`services/syncPush.js`, route in `routes/cloudJoin.js`) renews its licence from a newer
  token (any PC's, the cloud's key), refuses the batch without the plan's Cloud Sync (403
  `CLOUD_NOT_IN_PLAN`) or with a migration it doesn't have (409 `CLOUD_NEEDS_UPDATE`,
  `sync/schemaVersion.js`), takes a batch once (`sync_devices.last_seq` per PC device id,
  locked), then checks and saves each change in its own savepoint inside
  `withOrigin(db, device_id)` with `setChangeTime` (the PC's time, its clock corrected): a
  branch's records only for the device's `branch_ids` (the row's branch, the replaced row's
  and a line's document's), values through pmsMigrate's `toColumnType`. A refused change goes
  into `sync_refusals` (reason, message, the row as sent) and the rest go in. Tables other
  than a branch's: an older change than the cloud's newest from elsewhere (its `sync_outbox`)
  is skipped (`older`; pruning keeps each row's newest entry, below). Supplier balances are worked out again (`services/supplierAccounts.js`). Tests:
  `test/syncPush.test.js` (PostgreSQL), `test/cloudSync.test.js` (a stand-in cloud), and the
  spawned main PC in `test/cloudJoin.test.js`.
- Fetching the cloud's changes (cloud phase 3 step 4, migration 052; roadmap section 8): after
  each send, `syncWithCloud` (services/cloudSync.js; `sendChanges` / `fetchChanges` do one
  half) asks `GET /api/v1/sync/pull?after=<sync_state.pull_cursor>&limit=500`. The cloud
  (`services/syncPull.js`) hands out the tables that come down (`comesDown` in syncTables.js:
  anywhere and cloud writers, never a branch's records), each row once as it is now, without
  the PC's own changes (origin), local columns or `LOCAL_SETTING_KEYS` rows. PostgreSQL saves
  side by side, so a lower seq can commit after a higher one: the capture trigger writes each
  outbox row's transaction id (`sync_outbox.tx`, 0 on a PC), and only rows with
  `tx < pg_snapshot_xmin(pg_current_snapshot())` (transactions that have all ended) are handed
  out, in (tx, seq) order, read in one REPEATABLE READ snapshot; the cursor is "tx:seq" and
  passes rows the PC doesn't get. That xmin is the whole server's, so any long transaction (a
  join's copy) delays every pharmacy's changes, never loses them; PostgreSQL tests that fetch
  must wait for what they expect (`pullUntil` in `test/syncPull.test.js`). The PC
  (`services/cloudFetch.js`, `applyCloudChanges`) saves the answer in ONE transaction with
  `applying = 1` (not recorded), each change in a savepoint, only the columns it has and never
  its local ones (`insert ... onConflict(key).merge(sent columns)`), skips a row it changed
  later and hasn't sent (its outbox's `changed_at` corrected by the cloud's `serverTime`),
  keeps what it can't save in its own `sync_refusals` (`device_id = 'cloud'`), moves
  `pull_cursor` (only if it is still the one it asked with, and the data's `join_id` is the
  link's), then with `applying = 0` (recorded, sent up) does what follows: an open recall holds
  its branches' batches of that batch number (`holdBatch`, the recall's `created_by` as the
  actor: batchHolds.js takes `{ userId, organizationId, ip, userAgent }`, `requestActor(req)`
  in routes), a closed one with `recalls.release_on_close = 1` releases them, a pack deleted
  takes its `branch_pack_prices`, and a user deactivated, deleted or with a new password loses
  their `sessions`. Settings > Cloud shows Last received, a fetch error (`link.sync.fetchError`)
  and `fetchRefusedTotal`. A join resets `pull_cursor` with the copy.
- The cloud leaves a branch's sales, stock and cash to the branch's PC (step 4): each
  pharmacy's `sync_devices.branch_ids` copies the directory's (written at join in
  `beforeListing`, and with each push and pull: `keepDeviceBranches` in
  `sync/branchPcs.js`). PostgreSQL guard triggers (`sync_guard_<table>`, made and dropped
  with the capture triggers, so migrations run without them) on every branch table but the
  `alsoOnCloud` ones (audit logs, approvals, feedback: what the cloud did, never sent down)
  refuse a write without an origin to a row of such a branch (as it was and as it becomes; a
  line by its document's branch): `handleRouteError` and the API's error handler answer 409
  `BRANCH_HAS_PC` (`branchHasPc` in utils/helpers.js). So code on the cloud that writes a
  branch's records for every branch must leave those branches out (`branchesWithPc(conn)`, []
  on a PC): recalls hold and release only the others' batches (each PC holds its own when the
  recall comes down), and removing a pack keeps their branch prices (their PCs remove them).
  A test on PostgreSQL that writes a PC's branch as if on the PC first empties
  `sync_devices` (`saleFromPc` in `test/syncPush.test.js`).
- Products, packs, categories, branches, recalls and the pharmacy's details and settings are
  saved on the cloud first from a joined PC (step 4, second part; owner's decision
  2026-12-08): their write routes (products, product-categories, system-settings,
  organizations, branches, recalls) take `throughCloud(options)` (services/cloudFirst.js)
  right after their permission check. On a joined PC (never the cloud, a joining PC or one not
  joined) it passes the request as it is to `<cloud>/api/v1/sync/act<path>` with the device
  token and `X-Acting-User` (the signed-in user's id); the cloud (`routes/pcChanges.js`,
  under the sync router) loads that active user of the pharmacy and runs the SAME routes as
  its own pages (`authenticate` takes `req.actingForPc` in place of a session), so the cloud
  checks barcodes, limits and permissions and numbers recalls; the change has no origin, so it
  comes down to the asking PC too. Its answer carries `X-Committed-Before`
  (`pg_snapshot_xmax`: every transaction of the request has a lower id) and the PC fetches
  until a pull that isn't full has `upTo` (its xmin) at least that
  (`waitForCloudChanges` in cloudSync.js, 10 s at most, one fetch at a time with the
  schedule), then answers with the cloud's status and body; still not here: the body gets a
  `notice` the frontend's api client shows as a toast. No answer: 503 `CLOUD_UNREACHABLE`;
  stopped: 409 `CLOUD_SYNC_STOPPED`; a cloud 401 becomes 409 `DEVICE_NOT_LINKED` (a 401 would
  sign the user out); other refusals pass through. `keepHere` keeps a request here (the
  `LOCAL_SETTING_KEYS` settings); `prepare` may keep it here (`{ here: true }`) or send
  another body with an `after(answer, { here })` hook. A branch's own records stay on the PC
  (services/cloudFirstProducts.js): the product form's packs go without `branch_price` and
  the PC saves its branch's prices once the product is back (matched by size, checked for
  `inventory.edit_prices` before sending); Import CSV is checked here first, its new products
  and categories go without the stock columns, then the same file is imported here, where
  they now exist, adding only the stock (a file whose products all exist, and "Check file",
  are done here, offline too). Recalls answer with the PC's copy once its batches are held.
  The audit entry of a change saved on the cloud is the cloud's. `GET /cloud/lock` (any
  signed-in user, before the main-PC-only cloud routes) gives `cloudFirstState()`: locked
  while stopped or the last sync couldn't reach the cloud (or lacked the plan); the Products,
  Recalls and Settings (Pharmacy Info, System) screens use `useCloudLock` and
  `CloudLockNotice`. Tests: `test/pcChanges.test.js` (PostgreSQL), `test/cloudFirst.test.js`
  (a stand-in cloud), and the spawned main PC in `test/cloudJoin.test.js`. A test that writes
  these routes on a joined PC needs the stand-in's act route, or makes the rows first.
- Pruning the cloud's record of changes (`services/outboxPruning.js`; `startCloudServer` starts
  it: every pharmacy 10 minutes after the start, then an hour after each run ends, stopped
  before the connections close): nothing else removes the cloud's `sync_outbox` entries. Of
  the tables that come down, each table, row and origin (null: the cloud's own pages) keeps its
  latest entry in (tx, seq) order (fetching hands a PC the rows with an entry after its cursor
  from anyone but that PC) and its newest by `changed_at` (a PC's change is compared with the
  newest from anyone else); every other entry goes, and every entry of a branch's records
  (never fetched, never compared). Only entries with `tx` below the snapshot's xmin are looked
  at, so one still being written neither goes nor counts as newer. Batches of 5000, each its
  own transaction under `pg_try_advisory_xact_lock(PRUNE_LOCK)` (held elsewhere: it stops,
  `busy`). A new reader of the cloud's outbox must still find what it needs after pruning:
  change the rule with it. A PC's own outbox isn't pruned (it removes what the cloud took).
  Tests: `test/outboxPruning.test.js` (PostgreSQL) and the schedule in
  `test/cloudPharmacies.test.js`.
- Photos and scans with sync (cloud phase 5; `services/cloudFiles.js` on a PC,
  `services/syncFiles.js` and the `/api/v1/sync/files` routes on the cloud): the
  `attachments` rows sync as any table (written anywhere), the files go apart, by name
  (`<sha256>.<ext>`). `sendOnce` sends the files its batch's rows name before the batch
  (`sendFiles`: `POST /sync/files/missing`, then `PUT /sync/files/:name` for those the cloud
  lacks); no answer fails the send (the outbox stays), a 400/413/415 refusal or a file not on
  the PC lets the rows go without it. After each fetch `moveFiles` (in `syncOnce`, at most 20
  files or about 10 MB each way, `files.more` asks for the next pass at once) sends the photos
  the PC had when it joined (name order, `link.files.sentAfter` until `sentAll`) and fetches
  (`GET /sync/files/:name`) the files of the records here that aren't: not removed, and a
  prescription's only while the prescription is on this PC. The cloud hands a file only when a
  row of the pharmacy names it, and a prescription's scan only to the PCs of its branch
  (device `branch_ids`; 404 `NOT_FOUND`); 404 `FILE_NOT_HERE_YET` is asked again after an hour
  (`link.files.waitingHere`). `link.files` (cloud-link.json) is for the link's `joinId`: a new
  join starts again. The cloud checks a file is a picture of its name's type, at most 5 MB,
  whose SHA-256 is the name. Its body is read before `deviceContext` (a stream's events don't
  carry the request's pharmacy). A missing file answers 404 `ATTACHMENT_NOT_HERE_YET` on the
  cloud and on a joined PC (`AttachmentImage`: "Not here yet"), `ATTACHMENT_FILE_MISSING`
  elsewhere. Settings > Cloud shows `overview.files` ({ sending, waitingHere, error }). Tests:
  `test/cloudFiles.test.js` (a stand-in cloud), `test/syncFiles.test.js` (PostgreSQL).
- The admin platform's commands on the cloud (cloud phase 5 step 2; owner's decisions
  2026-12-10, roadmap section 8; `routes/cloudAdmin.js`, `services/adminCommands.js`, directory
  migration 004): `/api/v1/admin`, for the admin platform's SERVER only, never a browser or a
  pharmacy. Each request carries `X-Admin-Command`: `v1.<payload>.<signature>`, payload
  base64url JSON `{ typ: 'cloud_command', kid, method, path (with its query), body (SHA-256 hex
  of the bytes), at, nonce, admin: { id, email } }`, Ed25519 over `v1.<payload>` with the admin
  platform's own command key (never the licence key). The cloud trusts the keys in
  `ADMIN_COMMAND_PUBLIC_KEYS` (base64 SPKI DER, commas or spaces; kid = first 16 hex of the
  SPKI's SHA-256, as the licence keys; a key it can't read stops `createCloudApp`); none: 503
  `ADMIN_LINK_OFF`. Refused (401): not signed by a key there, another method, path or body, or
  signed more than 5 minutes from the cloud's time (`COMMAND_TOO_OLD`); 409 `COMMAND_REPEATED`
  for a nonce in `admin_commands`, where every command is written before it runs (who, what,
  when, then the answer's status; `npm run cloud:pharmacy -- commands`). The body is read as
  bytes (`express.raw`, mounted in cloud.js before `express.json`, 64 KB) and parsed once
  checked. Answers never carry a database's name or a token's hash. Invites from it name the
  admin platform's pharmacy and licence (`admin_pharmacy_id`, `licence_id`): a PC sends its
  signed licence's id (`lid`) with `POST /join/invite` and the join checks the copy's licence
  (409 `INVITE_OTHER_LICENCE`); one cloud pharmacy per admin platform pharmacy (a unique
  index, 409 `ALREADY_ON_CLOUD`); another pharmacy's waiting invite keeps its code (409
  `CODE_INVITED`; the command line's invites still replace any). `preparationOutcome`
  (pharmacyDatabases.js) gives each database's last update. Tests: `test/cloudAdmin.test.js`
  (PostgreSQL; signs with its own key pair) and `test/cloudJoin.test.js`.
  Support's actions (phase 5 step 3, owner's decisions 2026-12-10): `POST
  /pharmacies/:code/pcs/:id/free` (`services/freePc.js`) stops every token of the PC
  (`devices.revoked_by`, directory migration 005), then removes its `sync_devices` row, so its
  branches have no PC. A sync route that writes a PC's `sync_devices` row uses
  `keepLinkedPcBranches` (`sync/branchPcs.js`: the PC's advisory lock, then its token checked
  again, 401 `DEVICE_NOT_LINKED`), never `keepDeviceBranches` (joins only), or a request under
  way when the PC was freed writes the row back. A PC stopped for its data says so (`POST
  /sync/stopped`, `devices.stopped_code`, hourly from `syncOnce` on the PC); a push clears it,
  and so does `{ code: null }` once it took the cloud's copy.
  Starting again on the PC (part 3, `services/cloudCopy.js`, Settings > Cloud's `StartAgain`):
  stopped with `DATA_RESTORED` or `COPY_NEEDED`, `POST /cloud/take-copy` fetches the first
  copy with the PC's token, makes a `pre-restore` safety copy under the `cloud` job lock
  (`withCloudCopySafety` in backups.js), then `replaceWithCloudCopy` (firstCopySave.js) in ONE
  transaction with `applying` = 1 empties each table named in the copy's `end.counts` and
  fills it (the copy's organization must be the PC's: 409 `OTHER_PHARMACY`), keeping
  `LOCAL_SETTING_KEYS` rows, the users' local columns and every table the copy doesn't name;
  `document_counters` are upserted and never lowered; supplier balances are worked out again;
  the outbox is emptied and its sequence raised to `seq` = max(the copy's `lastSeq`, the link's
  `pushedSeq`) (`sqlite_sequence`, or `setval` on PostgreSQL), since the cloud drops a batch
  at or below `sync_devices.last_seq` as sent twice. The link gets the new join id, `pushedSeq`
  and no stop (written as `takingCopy` first: `settleCloudCopy` at the start finishes a copy
  that went in without the link). Audit entries are written AFTER the copy (it replaces the
  audit log). Stopped with `DEVICE_NOT_LINKED`, `POST /cloud/join-again/check` and
  `/join-again` take a PC code from the cloud's Settings > Branches with the link's pharmacy
  code (`typedCodes` / `joinForToken` from branchPcSetup.js), write the link as that branch's
  PC with `COPY_NEEDED`, then take the copy. The cloud's `/join/branch/again` counts only the
  tokens that code gave (a freed PC had others). Tests: `test/cloudCopy.test.js` (a stand-in
  cloud, both databases).
- The whole cloud end to end (phase 5 step 4, `backend/test/cloudEndToEnd.test.js`, PostgreSQL
  only, so CI's PostgreSQL job runs it): the real cloud in the test process and two spawned PCs
  walk a pharmacy's use in steps that build on each other (once one fails, the rest are
  skipped, so read the first failure): the main PC joins with an invite, a branch added on the
  cloud gets its PC from the wizard, sales go up, a customer and a cloud product come down, a
  product renamed on a PC is saved on the cloud first, a photo crosses from PC to PC, the
  Branches report, a PC restored from a backup takes the cloud's copy, a freed PC joins again.
  The other cloud tests try each part alone, mostly against a stand-in; a change to joining,
  sync, files or copies must keep this one passing, and a new part of the cloud gets a step.
  It waits by syncing (`syncUntil`, at most 40 Sync Nows), never by sleeping for a fixed time.
- The cloud's proxy and limits on requests (phase 5, `backend/src/middleware/requestLimits.js`,
  `addRequestLimits`, the first thing `createCloudApp` adds, before the body parsers and the
  request log): `TRUST_PROXY` is the proxies in front (a number, `1` on Render, or their
  addresses, `loopback` behind Caddy; unset: none; `true` and an unreadable address stop the
  start), so `req.ip` (audit entries, the log, the limits) is the visitor's;
  `/api/v1/health` answers `ip` to check it, and a request with X-Forwarded-For while none is
  trusted logs one warning. Per address, in the process's memory (no Redis: one process; several
  would each count their own): every request `RATE_LIMIT_PER_MINUTE` (1200), failed sign-ins
  `SIGN_IN_FAILURES_PER_15_MIN` (20, `/api/v1/auth/login` answered 400+), failed joins with a
  code `JOIN_FAILURES_PER_15_MIN` (30, `/api/v1/join`): 429 `TOO_MANY_REQUESTS`,
  `TOO_MANY_SIGN_INS`, `TOO_MANY_JOIN_TRIES` with Retry-After, one warning per address and
  window. Only the every-request limit sends the RateLimit header. A PC takes a 429 as "not
  sure", never a refusal (`isLimited` / `isRefusal` in services/cloudLink.js): a join stays
  joining and recording. Tests (`test/requestLimits.test.js`) give `createCloudApp` small
  `limits` and `trustProxy`; a cloud test making more than 1200 requests a minute, or more than
  20 failed sign-ins or 30 failed joins, from 127.0.0.1 passes `limits` too.
- A new branch's PC joining from the cloud (cloud phase 3 step 5; owner's decisions
  2026-12-08, roadmap section 8). The cloud's side: on the cloud, Settings > Branches
  (`components/branches/BranchesSettings.jsx`, administrators, the cloud only) adds and edits
  branches and makes a code for a branch's new PC (`POST /branches/:id/pc-code`,
  `GET /branches/pcs`: 404 `CLOUD_ONLY` off the cloud; `services/branchJoin.js`; directory
  table `branch_codes`, migration 003, only the SHA-256 of `branch:<code>`, 24 hours, used
  once, a new code replaces the branch's open one). Only an active branch with a code, no PC
  (a branch the main PC writes for keeps it: moving a branch is later) and the plan's Cloud
  Sync. The PC sends the pharmacy code with it: `POST /join/branch/check`, `POST /join/branch`
  (its schema must be one the cloud knows: 409 `CLOUD_NEEDS_UPDATE`; the branch row locked,
  its `sync_devices` row written, so the cloud's guards leave its records to the PC from then
  on, then the device token with `branch_ids` [that branch]; a failure undoes both),
  `POST /join/branch/again` (a lost answer, until a token of that PC is used). With its token
  it fetches `GET /sync/first-copy` (`services/firstCopy.js`): gzipped JSON lines
  `start` (cursor for its fetching, schema, branchIds), `rows` per table (every row of the
  tables that come down, less `localKeys` settings and local columns, then its branches'
  own records, then `document_counters` of its branches and of the pharmacy's series carrying
  their codes: recalls are the cloud's), `end` (counts). It is read in one REPEATABLE READ
  snapshot once its xmin is past a transaction id taken at the start (a page that passed the
  guard before the join may still be saving the branch's records): up to 60 s, then 503
  `CLOUD_BUSY`. An error after the first line cuts the connection, so a copy without its
  `end` isn't whole. The PC's side (`services/branchPcSetup.js`, `firstCopySave.js`): the
  first-run wizard's "Join your pharmacy's cloud" (`components/setup/CloudJoinForm.jsx`, shown
  while `ADUROFIE_CLOUD_URL` is set) uses `GET /setup/cloud` ({ available, pending }),
  `POST /setup/cloud/check` and `/join` ({ pharmacyCode, code }) and `/stop`. The token is kept
  only once the cloud answered (a lost answer: joining again asks, and the cloud's check says
  `joined`, so `/join/branch/again`), in `<data>/branch-join.json`, NOT cloud-link.json, until
  the copy is saved, so nothing syncs before; meanwhile `/setup/initialize` and `/setup/restore`
  are refused (409 `BRANCH_JOIN_PENDING`), `/join` without codes fetches the copy again and
  `/stop` forgets the token (the cloud still counts the PC: support frees it). The copy
  (`downloadFirstCopy`) goes whole into a temporary file, checked line by line and against the
  end's counts (cut short: 502 `FIRST_COPY_CUT_SHORT`; a 401 becomes 409 `DEVICE_NOT_LINKED`, so
  the page isn't signed out), then `saveFirstCopy` saves it into the EMPTY database in one
  transaction (`applying` = 1; unknown tables and columns, `localKeys` and local columns left
  out; the schema has no foreign keys; `supplier_accounts` worked out) that ends with
  `sync_state` capture 1, the join id and `pull_cursor` = the copy's cursor. Then cloud-link.json
  is written joined with `kind: 'branch'` and `branch`, and branch-join.json goes; a start that
  finds the copy saved (`sync_state.join_id` = the pending join's) but no link finishes it
  (`settleBranchJoin` in index.js). On such a PC `branchOfThisPc()` (cloudLink.js, kept in
  memory, set by `writeLink`) is the branch: `authenticate` puts it in `req.user.branch_id`, sign-in
  and `/auth/me` answer it (the app's pages ask for that branch; the sign-in's audit entry is
  that branch's, or the cloud refuses it as another branch's), `tenantIsolation` sets
  `req.branchId` and `req.pcBranch`, and `writeBranch` / `assertBranchWritable` refuse any other
  branch, an admin's too (403 `BRANCH_FORBIDDEN`). Until an admin activates the licence there,
  the PC is on the free plan and sends nothing (fetching waits too). Tests:
  `test/branchJoin.test.js` (PostgreSQL), `test/branchPcSetup.test.js` (a stand-in cloud, both
  databases), `test/branchPcJoin.test.js` (a spawned PC joins the real cloud, PostgreSQL),
  `components/branches/__tests__/BranchesSettings.test.jsx`, `pages/__tests__/SetupCloudJoin.test.jsx`.
- Tests on PostgreSQL: `TEST_DATABASE_URL=postgres://user:password@host:5432/postgres npm run
  test:postgres` (in `backend/`), on a server kept for tests: each test file makes its own
  `pms_test_` database while the harness loads, synchronously, and drops it when it closes;
  a test run refuses any other database, so import the harness before any backend module.
  A local server: `docker run -d --name adurofie-pg-test -p 127.0.0.1:55432:5432 -e
  POSTGRES_USER=pms -e POSTGRES_PASSWORD=<any> --tmpfs /var/lib/postgresql/data
  postgres:17-alpine -c fsync=off -c max_connections=300`. A test that can only run on SQLite
  (backups and restores, query plans, older databases) gets `{ skip: sqliteOnly('why') }` from
  the harness; a test trigger goes through `t.addInsertTrigger` / `t.failInserts` (both
  databases); money the database refuses matches `NOT_WHOLE_PESEWAS`. A test of something
  that runs beside a request (a licence check) waits for it to finish instead of assuming
  SQLite's one connection already did.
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
  that major. The check signs its test licence with the licence signing key, so build
  installers on the PC that has `%USERPROFILE%\.adurofie\licence-signing-key.pem` (or set
  `ADUROFIE_LICENCE_SIGNING_KEY_FILE`); without it the check stops and says so.
- Electron (45) no longer downloads its binary when `npm install` runs (Electron 42+): the
  `electron` command fetches it the first time it runs (`npm run electron:dev`, `npx electron
  --version`), or run `npx install-electron --no`. It downloads about 140 MB unless the zip is
  already in `%LOCALAPPDATA%\electron\Cache\<hash>\` (not the zip electron-builder caches).
  Installer builds are unaffected: electron-builder fetches Electron itself. Since Electron 43,
  open/save dialogs start in Downloads unless the call passes a folder (`defaultPath`).
  Electron fuses (1.5.0, `build.electronFuses` in package.json, flipped by electron-builder
  after packing): the installed app can't run as Node (`ELECTRON_RUN_AS_NODE`), ignores
  `NODE_OPTIONS`/`NODE_EXTRA_CA_CERTS` and `--inspect`, loads its code only from `app.asar`
  and refuses a changed `app.asar` (integrity hash in the .exe), and encrypts its cookies.
  `GrantFileProtocolExtraPrivileges` stays on: the page is served from `file://`. So never use
  `process.fork` or `ELECTRON_RUN_AS_NODE` in the main process (the backend runs on the
  bundled node.exe), never pass the app's own options through `NODE_OPTIONS`, and check a
  packaged app with `--remote-debugging-port` (the page), not `--inspect` (the main process).
  Development runs use the plain Electron binary, without fuses. `npx electron-fuses read
  --app "release/win-unpacked/Adurofie PMS.exe"` shows them.
  Installed apps have no developer tools: every window gets `withDevTools()` (`electron/devTools.js`,
  `devTools: false` when `app.isPackaged`) and the View menu has no Toggle Developer Tools item.
  Give a new BrowserWindow the same, and never decide it by an environment variable.
  The page's bridge is kept narrow (1.5.0): `shell:openPath` opens existing folders only
  (`electron/openFolder.js`: a file would run its program), there is no `file:write` (files
  are saved through `file:save`, where the user picks the place in the Save dialog), and the
  silent receipt-print window is sandboxed with JavaScript off. The built page has a Content
  Security Policy (`src/config/contentSecurityPolicy.js`, added to dist/index.html by
  vite.config.js, not in `npm run dev`): the app's own scripts only (never add inline
  scripts or 'unsafe-eval'), connections to 127.0.0.1 (any port) and the licence server only;
  a new outside host the page must call goes into `connect-src` there.
  Sandboxed preloads (all three: `preload.js`, `splashPreload.js`, `closingPreload.js`) may
  `require('electron')` only, and have no `Buffer` or `setImmediate` (Electron 45).
- electron-builder never copies the top-level `node_modules` of an `extraResources`
  folder, so `backend/node_modules` has its own entry in `build.extraResources` - keep it.
- Keep `public/icon.png` (and `build/icons/*.png`) at the size their names say, 512 px for
  the app icon: it is every window's icon and the logo on every page. A 10804 px copy made
  each new window block the main process for ~5 s (closing took 8 s) and costs ~467 MB of
  memory when the page decodes it.
- Keep electron-builder at 26.12.0 or newer. Older versions' per-user NSIS template
  (`multiUser.nsh`) over-reads a string and crashes the installer (`System.dll`,
  0xC0000005) on a PC's first install, silent or interactive (5 of 5 fresh installs on a
  Windows 11 25H2 PC; intermittent elsewhere). Test a new installer with a fresh install,
  not only an upgrade: upgrades skip that code path.
- package.json `overrides` gives `semver@~7.7.3` 7.8.6 or newer (2026-12-18, GHSA-rfgr-cjwv-66j6,
  a ReDoS fixed in 7.8.6): electron-updater (in the installed app) and electron-builder's
  app-builder-lib pin `~7.7.3` in every version so far. The key's range keeps the override off
  the copies that ask for semver 5 or 6. Remove it once both allow 7.8.6 (`npm view
  electron-updater dependencies.semver`), then check `npm ls semver`.
- `VITE_LICENSE_API_URL` is baked in at build time: `.env.production` sets
  `https://adurofie.nesisoft.com` (the admin platform's site, which forwards `/api` to its
  server) for every `vite build`; `npm run dev` uses `.env` (default
  `http://localhost:3300`). Installed apps keep the address they were built with, so it
  must stay stable. Apps built before 1.5.0 used `https://pharma.nesisoft.com`, retired on
  2026-11-29 (owner's decision): they can't reach the licence server (checks count as
  unreachable, activation fails, and a signed licence falls to the free plan when its
  60-day lease ends), so they must be updated to a 1.5.0+ build.
- Releases go to the public `Nesisoft/adurofie-pms-releases` repository
  (`build.publish`, drafts; `npm run release:win` with `GH_TOKEN`), not this private one.
  The admin platform's landing page and the app's auto-update read its latest published
  release. Installers outside that repository get no updates.
- Updates (`electron/updater.js`): the steps after a check are `electron/updateFlow.js` (pure,
  tested in `src/config/__tests__/updateFlow.test.js`): one Download question, one download per
  update, and "Restart Now" again at a later check once downloaded. Never call
  `autoUpdater.downloadUpdate()` outside it: a second download empties electron-updater's
  `pending` folder under the first, and its Restart Now fails with "The specified path does not
  exist" (1.1.0 did this when someone checked again while it downloaded). The window shows the
  download in `UpdateBar` (the preload's `onUpdaterEvent` / `getUpdateState`). Apps up to 1.2.0
  still have the old updater, so their next update can show that error once; checking again
  installs it.
- Plans are data in the admin platform (Tier Configs). Settings > License shows them from
  `GET /api/public/license/plans` (`src/services/plans.js`), keeps the last answer in
  localStorage (`pms_plan_comparison`) for offline use, and falls back to the built-in
  rows in `src/config/builtinPlans.js` only if the PC never reached the server. Those rows
  are a recorded answer (`backend/src/constants/plansSnapshot.json`, also the backend's free
  plan until it first reaches the server): before each release run
  `npm run plans:check`, and `npm run plans:snapshot` if the live plans changed (never in
  CI, never by hand). A plan feature new in this app is missing from the recorded plans
  until the admin platform's feature catalogue and Tier Configs have it: list it in
  `NOT_YET_RECORDED` in `src/config/__tests__/builtinPlans.test.js` (`plans:check`
  reports it too); once the admin platform has it, run `plans:snapshot` and empty the list.
  The table
  lists only features this app implements (`APP_FEATURE_KEYS` in `src/config/features.js`).
  - Never type a plan name into a page ("Standard or higher"): a locked feature's message
    comes from `useUpgradeHint` / `FeatureLockedHint` / `FeatureUpgradePage`
    (`src/services/upgradeHints.js`). It names the cheapest plan that includes the feature,
    says "switched off in Settings > Features" when the plan has it, and names no plan while
    the pharmacy's plan is unknown. `noHardcodedPlanNames.test.js` fails on a typed-in name.
  What a pharmacy can actually use comes from its licence: activation stores the plan's
  features in `system_settings.feature_config`, which the UI and the backend read.
  - A licence has a legacy `tier` and its real plan `plan_code` (the admin's `tierCode`,
    lowercased; custom plans such as GOLD_TIER have the tier `basic`). Show and compare
    plans by `planCode` from `getCurrentLicense()`, never by `tier`.
  - The licence server sends a plan's limits inside `features` (`maxUsers`, `maxBranches`,
    `maxProducts`; -1 = unlimited); activation stores them as `limits`.
  - The free plan is the admin's `BASIC` plan (`getFreePlan()` in the app). The backend
    applies it (1.5.0, `applyFreePlanIfUnlicensed` in `services/licenceCheck.js`): every
    licence check on a PC without an active licence row (the timer, any role's sign-in,
    Check now) applies the free plan it keeps (`readFreePlan`: the server's signed copy,
    refreshed daily and on an admin's Check now, else the built-in one) with the plan rule
    below, and never touches a licensed PC (checked in the same transaction). The app no
    longer applies it (`POST /licenses/free-plan` is gone). The local database is the only
    record of whether a PC is licensed: `pms_license_key` is no longer used and is removed
    at sign-in.
  - Plan rule for `feature_config` (`mergePlanFeatures` in `backend/src/constants/features.js`,
    shared with the frontend like the permissions catalogue): features the plan doesn't
    include are switched off; features new in the plan (compared with
    `system_settings.plan_features_applied`) are switched on; the pharmacy's own switches for
    the rest stay. Features switched off are listed for admins in `licence_notice` until one
    clicks OK. Activation (`/licenses/store`) and deactivation (`/licenses/clear`) set
    `feature_config` to the plan in the same transaction as the licence row.
  - Licence re-check (`backend/src/services/licenceCheck.js`, migration 024): the backend asks
    `LICENSE_API_URL` (`POST /api/public/license/verify` with the key, the activation id and
    the PC's device id from `device-id.json` in the data folder, `services/deviceId.js`)
    about ~60 s after start if the last check is over 1 h old, then once it is 12 h old, at
    sign-in and on Settings > License > Check now (`POST /licenses/check`). Skipped during
    backups and restores; a last check dated in the future counts as due; off without
    `LICENSE_API_URL`. `electron/main.js` passes it (installed: `PACKAGED_LICENSE_API_URL` in
    `electron/licenceServer.js`, kept equal to `.env.production` by a test) with
    `NODE_USE_SYSTEM_CA=1`. The backend's licence requests go to Electron over IPC
    (`services/licenceTransport.js` -> `electron/licenceRelay.js`, only the licence server's
    `/api/public/license/`), which sends them with `net.fetch` (Windows proxy and PAC); Node's
    fetch is used only without the relay (backend alone, tests). Each check also refreshes the
    free plan (`services/freePlan.js`, `system_settings.free_plan`). Activation sends the
    same device id (`GET /licenses/device`), so the server gives that PC its seat back.
    - Signed licences (1.4.0, `services/licenceToken.js`, migration 033): anyone at the PC
      can edit pharmacy.db, so what a licence lets the pharmacy use comes only from the
      licence the admin platform signed for this PC (Ed25519, `licenses.licence_token`,
      public keys in `constants/licencePublicKeys.js`; the private key is the admin's
      `LICENSE_SIGNING_KEY`, kept on the build PC as
      `%USERPROFILE%\.adurofie\licence-signing-key.pem`). It is good for its licence key,
      this PC's device id and until its lease ends (`until`, 60 days; every valid check
      sends `tokenVersion: 1` and keeps the new one). `/licenses/store` takes only
      `license_key` + `licence_token` (plan, tier, expiry and activation come from it).
      `services/entitlement.js`: a licence without a good signed copy (`licenceTrust`:
      unsigned, other_device, lease_ended, invalid) is `unconfirmed`, the free plan plus
      backups if its stored plan had them; `GET /licenses/features` and `isBackupLicensed()`
      clamp `feature_config` to the entitlement (`effectiveFeatures`), so editing it switches
      nothing on. The free plan counts only as the server's signed copy (`freePlanToken` in
      /plans) or the built-in one. Never remove a public key while installed apps may hold
      licences signed with it. Verify answers `ACTIVATION_OTHER_DEVICE` when the activation
      belongs to another PC (a warning; the app says to activate it here). Tests sign with
      their own key (`test/licenceSigning.js`; `t.licenceToken()`, `t.storeBody()`;
      `setBackupLicence(..., { deviceId })`); spawned backends trust it through the preload
      `test/trustTestLicenceKey.js`. Never trust a key from an environment variable.
    - Plan limits (1.4.0, `services/planLimits.js`): `entitlement().limits` (the signed plan's,
      or the free plan's) cap active users, branches and products. `assertWithinLimit(trx, ...)`
      runs inside the transaction of every route that adds one or switches one back on
      (users create/activate/edit, branches create/edit, products create/edit, CSV import
      with its `productsToCreate`, also on "Check file"): 403 `PLAN_LIMIT_REACHED`. A pharmacy
      over a limit keeps what it has. `GET /licenses/limits` gives `{ users: { used, limit },
      branches, products, planCode }` (Settings > License, the Users page). Tests of
      pharmacies with several users or many products call `t.useFullPlan()` (the seeded
      pharmacy is on the free plan: 1 user, 1 branch, 50 products).
    - Results are on the licence row: `last_checked_at`, `last_verified_at`, `check_status`
      (the server's last answer), `check_error` (set only when the last attempt got no answer).
      `classifyVerifyAnswer` matches the admin platform's exact English error texts; keep them
      stable there. Unknown answers, 429, 5xx, network errors and HTML count as unreachable.
    - Licence enforcement (1.3.0, migration 031, `enforcementState` / `enforceIfDue` in
      `licenceCheck.js`): revoked, suspended, expired, pharmacy-suspended and
      pharmacy-deactivated answers are strikes, dated by the server's `Date` header. Two
      strikes at least 24 h apart and 14 days after the first put the PC on the free plan
      (`downgrade`: the switches are saved in `features_before_enforcement`, features outside
      the free plan go off with `mergePlanFeatures`, backups stay on, admins get a notice). A
      due downgrade waits for the first scheduler look after a start, or 22:00. A licence past
      its expiry that this PC can't check (at least 3 unreachable checks over 7 days) is
      downgraded 30 days after max(expiry, `database_info.licence_enforcement_since`). A valid
      answer clears the strikes and restores the saved switches within the plan.
      not_found, pharmacy-pending, pharmacy-inactive and activation-inactive answers are
      warnings only: a mixed-up key or server must never downgrade every pharmacy.
      `GET /licenses/current` adds `enforcement` ({ state: ok | warning | due | downgraded,
      kind, since, downgradeOn }) and `entitlement`; the app's `licenceWarnings()` turns it
      into the countdown (`LicenceNoticeBanner`: hidden until tomorrow except its last 3 days;
      other roles see one neutral line once downgraded), Settings > License shows the dates,
      and Cash Reconciliation lets open tills be closed while the feature is off.
      `/licenses/store` with the same key carries the enforcement columns over.
    - A valid answer updates the same row in place (no history row; `plan_code` from
      `tierCode`). Only a whole plan (`maxUsers`, `maxBranches`, `maxProducts`;
      `isCompletePlan`) changes features or limits: the admin platform answers valid with
      `features: {}` when it can't read the plan.
  - Read feature flags with `getFeatureConfig()` (`GET /licenses/features`, any signed-in
    role, so a cashier's till gets the real plan). When the backend changed them, call
    `refreshFeatureConfig()` (event `adurofie:features-changed`); open apps also poll every
    10 min.
  - Plan features on the server (1.5.0, `backend/src/middleware/features.js`): a route that
    belongs to a plan feature answers 403 `FEATURE_NOT_IN_PLAN` (naming the feature) when
    the ENTITLEMENT lacks it (the signed plan, else the free plan); the pharmacy's own
    switches in Settings > Features are not enforced, and editing `feature_config` switches
    nothing on. Whole routers: customers, prescriptions, purchase orders (read also with
    goodsReceiving), goods receipts (read also with supplierInvoicing), supplier invoices and
    payments (supplierInvoicing), audit logs, held carts (cartHolding), notifications;
    suppliers writes only (reads stay open: Inventory's Add Stock picks one). Single routes:
    `POST /returns` and `/returns/preview` (salesRefund), `POST /cash-sessions/open` and
    pay-ins/outs (cashReconciliation; closing a till stays open), `POST /inventory/adjust`
    (stockAdjustments), `/alerts/expiry*` (expiryAlerts), `/alerts/stock` and
    `/stock/reorder-list` (lowStockAlerts; `/stock/summary` stays open for Inventory's
    count), and each report by the tab that shows it (Sales Analytics, Inventory Reports,
    Period Comparison, Product Performance = advancedReporting, the Dashboard's charts =
    dashboardAnalytics, FEFO); `/reports/dashboard-stats` stays open. Parts of a request use
    `assertPlanIncludes(db, organizationId, feature)` before any transaction: a discounted
    sale needs `discounts` and a sale with more than one payment `multiPayment` (both plan
    features since 1.5.0, before only `pos.apply_discount` decided), and the exact `?barcode=`
    lookups (`GET /products`, `/sales/pos-products`) need `barcodeScanning` (a barcode typed
    into a search box still matches, like any text: a keyboard scanner can't be told apart).
    `effectiveFeatures` gives a feature newer than the saved `feature_config` the entitlement's
    value until the plan is next applied. A page must not ask for a feature the plan lacks
    (Reports loads only unlocked tabs; the till's customer picker, held carts, cart discount
    and Split Payment follow Customers, Cart Holding, Discounts and Multi-Payment; the
    scanners on the till, Add Stock and Goods Receiving follow Barcode Scanning). A page that
    belongs to one feature shows its upgrade page when the plan lacks it, also when opened
    without the menu: Customers, Prescriptions, Suppliers, Purchase Orders, Goods Receiving and
    Supplier Invoices are wrapped in `PlanFeaturePage` in `src/router.jsx` (nothing renders
    until the features are read); Accounts Payable, Expenses, Stock Take, Cash Reconciliation
    and the alert pages show `FeatureUpgradePage` themselves. A new page of a feature gets one
    of the two. A new route of a feature gets `requireFeature` too. Tests: `startTestServer()` stores a full plan (`plan: 'full'`);
    licence, plan and backup tests pass `plan: 'free'`; another organization in a test gets
    one with `t.fullPlanFor(organizationId)`.
  - The licence key is for admins only: activating and deactivating are admin only, and
    `GET /licenses/current`, `/history` and every response with the organizations row
    (login, `/auth/me`, `/organizations`, `/settings/organization`; `organizationForViewer()`
    in `backend/src/utils/licenceKey.js`) mask it for other roles.
  - Because the free plan can change `feature_config` while Settings is open, Settings
    saves only what each tab edits: the System tab posts only its own keys, and the
    Features tab posts only the switches changed, over the latest saved features. Never
    write back a whole settings object loaded earlier.
  - Settings > Features switches a feature on only if the plan includes it
    (`getCurrentLicense().features`: the licence's, or the free plan's without one);
    any feature can be switched off. Don't use `feature_config` as the entitlement: it
    is the plan's features plus the pharmacy's own switches. The entitlement is
    `services/entitlement.js` (the licence's plan, the free plan without one or while
    downgraded); `POST /settings` clamps `feature_config` to it, and refuses the keys the
    backend keeps (`plan_features_applied`, `licence_notice`, `free_plan`: 403
    RESERVED_SETTING).
- Multi-step writes run in one `db.transaction(async (trx) => ...)` (sales, returns, goods
  receipts, supplier invoices/payments, stock changes). Use `trx` for every query and
  helper inside (`nextDocumentNumber(trx, ...)`, `createAuditLog(trx, ...)`): the
  SQLite pool has one connection, so a stray `db(...)` waits for its own transaction and
  hangs the request. Throw `ApiError` to roll back and answer with an error (catch with
  `handleRouteError`). Change stock with guarded updates (`where quantity_in_stock >= n`)
  and statuses with conditional ones (`where status = 'draft'`), then check the row count.
- Document numbers (SL-, RET-, CS-, RX-, PO-, GRN-, SI-, PAY-, ST-, SR-, EXP-, RC-YYYY-NNNN, or
  PREFIX-CODE-YYYY-NNNN with a branch code, below) come only from
  `nextDocumentNumber(trx, type, scopeId)` (`backend/src/utils/helpers.js`, types in
  `DOCUMENT_TYPES`), called inside the transaction that inserts the document. It bumps
  `document_counters` (migration 023: one row per type, branch or organization, and year),
  skips numbers already used and throws outside a transaction. Sales, returns, cash
  sessions and stock takes are numbered per branch, the others per organization. Duplicates from before 023
  were kept on purpose (printed receipts are never renumbered): the UNIQUE indexes on
  (scope, number) are partial (`WHERE created_at >= '<migration time>'`), so never add a
  plain UNIQUE on these columns and always set `created_at` with `now()`. A number taken
  anyway becomes a 409 `DOCUMENT_NUMBER_CONFLICT`. `initializeDatabase()` re-creates a
  missing index at each start and shows `DOCUMENT_NUMBER_CHECK_OFF` while it can't.
- Branch codes (2026-12-04, migration 048, rules shared with the app in
  `backend/src/constants/branchCodes.js`; owner's decisions, roadmap section 8): `branches.code`
  is optional (2 to 5 letters or digits starting with a letter, so never mistaken for a year;
  unique per organization). With one, the branch's documents are SL-ACC-2026-0001, a series of
  its own (counter `document_type` `sale:ACC`); documents numbered per organization take the
  code of the branch they are made in, so pass it: `nextDocumentNumber(trx, type, orgId,
  { branchId })` (the 4th argument can still be a Date, or `{ date, branchId }`). A new call
  site of an organization type passes its branch too. It share-locks the branch row
  (`lockForShare`) while numbering, and `PUT /branches/:id` locks it before checking
  `branchCodeInUse` (a counter of one of its series exists): a code can change only until a
  number carries it (409 `BRANCH_CODE_FIXED`); `GET /branches/:id` gives `code_fixed` and,
  without a code, `suggested_code`. The Sales search knows the coded forms (SL-ACC-2026-6,
  SL-ACC, digits alone). The app's field is `BranchCodeSetting` on Settings > Pharmacy Info,
  for the PC's own branch (no Branches screen yet).
- Cash-up (`backend/src/services/cashSessions.js`, migration 025): `POST /sales` and
  `POST /returns` save the till's open session in `cash_session_id` inside their transaction
  (`findTillSession(trx, ...)`: the user's own open session in the branch, otherwise the
  branch's most recently opened one); nothing is refused because no session is open.
  `computeSessionCash()` is the one rule for the preview (`GET /cash-sessions/:id/expected`)
  and the close: opening float + cash tenders (`sale_payments`) of the session's sales -
  cash paid out by its refunds (`cash` in full; `original_method` the sale's cash share,
  worked out over the sale's refunds so far; `store_credit` nothing) + its pay-ins - its
  pay-outs. Rows from before 025 have no link and use the old rule (same user and branch
  while the session was open). Closed sessions keep the figures saved at closing (also
  `pay_ins` / `pay_outs`). Closing another user's till needs `cash_sessions.close_others`;
  session data is shown only to its owner or with `cash_sessions.view_all`.
- Pay-ins and pay-outs (1.5.0, migration 034, `cash_movements`): cash put into or taken out
  of an open till's drawer for other reasons than a sale, with a reason, in the audit trail
  (`pay_in` / `pay_out`). `POST /cash-sessions/:id/movements` needs `cash_sessions.pay_in_out`
  (admins and pharmacists by default: a pay-out could hide missing cash), at the user's own
  till, or another's with `cash_sessions.close_others`; a pay-out can't be more than the
  drawer should hold. `GET /cash-sessions/:id/movements` lists them.
- Cash-up controls and supervisor approvals (1.5.0, migration 039, rules in
  `backend/src/services/controlSettings.js`, set in Settings > System, also in
  `GET /settings/runtime` as `cashUp` and `approvals`):
  - Blind cash count (`blind_cash_count`, on unless saved off): users without
    `cash_sessions.view_all` get `{ blind: true, openingBalance }` instead of an open till's
    figures from `/cash-sessions/:id/expected` and `/calculate-expected`; they see the result
    once closed. Never send such a user an open till's expected cash another way.
  - Closing takes `denominations` (`{ id: pieces }`, Ghana notes and coins in
    `backend/src/constants/denominations.js`, shared with the app through
    `src/utils/denominations.js`) or `closing_balance` (both: they must agree), and
    `variance_reason`. Off by more than `cash_variance_tolerance` (GHS 5.00): a closer who
    could see the expected cash must give a reason (400 `VARIANCE_REASON_REQUIRED`), and the
    till gets `review_status = 'pending'`. `POST /cash-sessions/:id/review` (`notes`,
    `cash_sessions.review_variances`: admins and accountants; never your own till unless
    admin) marks it reviewed. `?review=pending` lists them; `/stats` counts `pendingReviews`.
  - Supervisor approvals (`backend/src/services/approvals.js`, `routes/approvals.js`): a
    sale whose discounts are more than `discount_approval_percent` (10%) of its subtotal, or
    a refund of more than `refund_approval_amount` (GHS 100.00), needs `approval_id`
    unless the user has `pos.approve_discounts` / `sales.approve_refunds` (admins and
    pharmacists); blank limits: never. 403 `APPROVAL_REQUIRED`, then `POST /approvals`
    (`action`, the supervisor's `username` and `password`, `amount`): checked like a sign-in
    (wrong passwords count towards the supervisor's lockout), never the user asking, one
    action up to the amount, once, by that user, within 10 minutes (`useApproval` inside the
    sale's or refund's transaction). The sale keeps `discount_approved_by`, the return
    `approved_by`; audit `approval_given`. `POST /returns/preview` says `needs_approval`.
    The app shows `SupervisorApproval` (`src/components/common/SupervisorApproval.jsx`) and
    retries with the approval; the password is never kept.
  - Tests: `startTestServer()` switches these controls off (`controls: 'off'`, so other
    tests see every figure); `test/cashUpControls.test.js` uses `controls: 'default'`.
    `t.setSetting(key, value)` writes a Settings value.
- Accounts payable (1.5.0, migration 040, `backend/src/services/payables.js`):
  - Payables aging (`GET /supplier-invoices/aging?as_of=`, Accounts Payable page): posted and
    part-paid invoices with something left to pay, by days past due on that local day (no due
    date: the invoice date): not yet due, 1-30, 31-60, 61-90, over 90; per supplier with their
    unused credit.
  - Returns to suppliers (`routes/supplierReturns.js`, SR- per organization, plan feature
    supplierInvoicing, `supplier_returns.view` / `.manage`): batches of that supplier (or
    with none recorded) leave stock (movements out / return referencing the return) at an
    agreed unit cost (default the batch's cost); the total is credit. A line can count a pack
    (`pack_id`, migration 046): whole packs at a cost per pack (default the batch's cost x the
    pack's size), quantity x size leaving stock, like the purchasing lines. Owner's decision: the
    credit waits until someone applies it to one of the supplier's open invoices
    (`apply_to_invoice_id` when recording, or `POST /supplier-returns/:id/apply`, also with
    `supplier_payments.create`): a `supplier_payments` row with payment_method
    `credit_note` and `credit_return_id`, guarded on the invoice's and the return's
    balances. Returns can't be undone.
  - Expenses (`routes/expenses.js`, EXP- per organization, categories in
    `backend/src/constants/expenses.js`): a plan feature of its own, `expenses` (owner's
    decision; plans get it in the admin platform), `expenses.view` / `.manage` (admins and
    accountants). One paid in cash from the till (`paid_from_till`) also records a pay-out at
    the user's own open till, with what a pay-out needs (`cash_sessions.pay_in_out`, Cash
    Reconciliation, no more than the drawer holds). Voiding keeps it, marked voided, out of
    the totals; its pay-out stays. Tests: `backend/test/payables.test.js`.
- Medicine classes (1.5.0, migration 041; rules in `backend/src/constants/medicineClasses.js`,
  shared with the app through `src/utils/medicineClasses.js`, and
  `backend/src/services/medicineRules.js`; owner's decisions, released in 1.5.0 without a
  pharmacist's review, like recalls and dispensing; see the roadmap): each product is POM (prescription-only, class A), P (pharmacy medicine,
  class B) or OTC (class C), plus `controlled_drug` (treated like POM), with manufacturer,
  Ghana FDA registration number and storage. `requires_prescription` is kept equal to
  "class is POM" (older screens sending only it set or clear POM). `POST /sales`: POM,
  controlled and P lines need a pharmacist, and so does any sale with a `prescription_id`
  (since dispensing, a prescription alone no longer stands in for the pharmacist). A seller
  with `prescriptions.dispense` is the pharmacist (recorded as
  `sales.pharmacist_approved_by`); anyone else gets 403 `PHARMACIST_REQUIRED` and a
  pharmacist's approval at the till (`POST /approvals` action `pharmacist`, sent as
  `pharmacist_approval_id`, separate from a discount's `approval_id`). Every plan, since it
  is the law; `prescription_id` needs the Prescriptions feature. The till shows POM / P / CD
  badges (`MedicineClassBadge`).
- Pack sizes (1.5.0, migration 044; rules shared with the app in
  `backend/src/constants/packSizes.js`, server side in `backend/src/services/productPacks.js`;
  owner's decisions): stock is always counted in a product's smallest unit, its
  `unit_of_measure` (a tablet). `product_packs` are the bigger units it is also sold, received
  and ordered in (a Strip of 10, a Pack of 100; at most 5, sizes and names different, `packs`
  in the product's body, `null` removes them). A pack has its own price for every batch
  (`selling_price`, needs `inventory.edit_prices`) or costs size x the batch's price
  (`packPrice`). A branch can set its own price for a pack (2026-12-04, migration 049
  `branch_pack_prices`, one row per pack and branch; owner's decisions, roadmap section 8),
  which replaces the pharmacy's price at that branch only: `packPrice` takes `branch_price`
  first. `packsOf` / `withPacks` / `linePack(..., { branchId })` read it for a branch (the
  till's list and `POST /sales` for the till's branch, the products routes for the user's);
  a pack's `branch_price` in a product's body sets it for the user's own branch (left out:
  unchanged; null: back to the pharmacy's price; needs `inventory.edit_prices`), and the
  product form shows that column (`PackSizesEditor` `branchName`) only with more than one
  active branch or while a pack has one. The CSV import sets the pharmacy's price only.
  A pack barcode can't be another product's or pack's (400 `BARCODE_IN_USE`),
  and scanning it sells or receives that pack (`scanned_pack_id` on `GET /products?barcode=`
  and `/sales/pos-products?barcode=`).
  - Lines carry `pack_id` (400 `PACK_NOT_FOUND` when it isn't the product's), whole packs
    only, and keep `pack_name` / `pack_size` (1 for the smallest unit). `sale_items.quantity`
    stays in the smallest unit (stock, prescriptions, reports, refunds count it) and
    `unit_price` is the price of one pack; the API adds `sold_quantity` /
    `sold_quantity_refunded` in packs. Refunds take `quantity_returned` in the line's unit
    (whole packs). Purchase order, goods receipt and supplier invoice lines count packs and
    cost per pack; posting a receipt or Add Stock (`POST /inventory` with `pack_id`) puts
    quantity x size into stock at the pack's cost / size to the pesewa (`unitCostOfPack`),
    while the receipt and its invoice keep the exact pack cost. A PO line's `received_quantity`
    stays in its own pack. The selling price on a receipt line or Add Stock is per unit.
  - The till (`src/utils/cart.js`): a cart line has `pack` and `base_price`; lines of one batch
    share its stock; `setCartLinePack` changes a line's unit (the cart's unit picker).
    Receipts name the pack ("Paracetamol - Pack of 100"). The till's batch picker
    (`BatchSelectionModal`) sells each chosen batch in a unit too (`pack` on each batch it
    hands `addCartBatches`).
  - Counting and returning in packs (owner's decisions, 2026-12-01): `GET /inventory` and
    `GET /stock-takes/:id/lines` carry each product's `unit_of_measure` and `packs`
    (`withPacks`). Inventory shows a batch's stock in packs (`stockInPacks`). A stock take line
    of a product with packs is counted in one box per pack, biggest first, plus loose units
    (`PackCountInput` in `src/pages/StockTake.jsx`, `packCountTexts` /
    `quantityFromPackCounts`); the app sends the total in the smallest unit, so the server's
    count is unchanged. Returns to suppliers count packs (above). Tests:
    `backend/test/packSizes.test.js`, `src/utils/__tests__/packSizes.test.js`,
    `StockTakePackCount.test.jsx`, `BatchSelectionModal.test.jsx`.
- Dispensing prescriptions (1.5.0, migration 043, `backend/src/services/prescriptionDispensing.js`;
  owner's decisions, not yet reviewed by a pharmacist): a sale with `prescription_id` dispenses
  it. Each line of a product the prescription lists counts towards that item, never more than
  what is left (400 `OVER_PRESCRIBED`; lines of other products are ordinary lines, a sale with
  nothing left on it is 400 `NOT_ON_PRESCRIPTION`); no repeats. Status: pending, partial
  (`prescription_items.quantity_dispensed`), dispensed, cancelled (`POST /prescriptions/:id/cancel`
  with a reason, `prescriptions.edit`; what was dispensed stays). Only at the branch that
  recorded it (owner's decision 2026-12-11): the sale's branch must be the prescription's, an
  admin's till too (409 `PRESCRIPTION_OTHER_BRANCH`, `otherBranchMessage`, which the till
  repeats from `branch_name` on `GET /prescriptions/:id` before filling the cart); the other
  branch records the paper prescription itself. Optional `valid_until` (a local
  day): past it the till refuses it (400 `PRESCRIPTION_EXPIRED`) and rows carry `is_expired`.
  Items can change only while pending (409 `PRESCRIPTION_DISPENSED`). A refund of a dispensing
  sale gives the quantities back. `GET /prescriptions/:id` gives `quantity_left` per item and
  `dispensings` (the sales, who sold and who checked); `?status=open` lists pending and partial.
  The Prescriptions page's "Dispense at the Till" opens `/pos?prescription=<id>`: the till puts
  what is left into the cart (first expiry first, `fefoBatchesFor` in `src/utils/cart.js`) and
  sends `prescription_id`. Tests: `backend/test/prescriptionDispensing.test.js`.
- Batches on hold and recalls (1.5.0, migration 042, `backend/src/services/batchHolds.js`,
  `routes/recalls.js`): `inventory.hold_status = 'quarantined'` (with reason, who, when and the
  holding `recall_id`) takes a batch out of sellable stock everywhere: `SELLABLE_BATCH`
  (`services/stockLevels.js`: low stock, stock value), `SELLABLE_X` (`routes/inventory.js`),
  the till's product list (`sellableBatch` in `routes/sales.js`), the FEFO list, and
  `POST /sales` refuses it (400 `BATCH_ON_HOLD`). A new sellable rule must leave held batches
  out too. It stays in stock (stock takes count it; dispose and return work); the stock value
  report gives it apart (`held*`). `POST /inventory/:id/hold` (reason) and `/release`
  (`inventory.manage_batches`, the user's branch, any for an admin). A recall (RC- per
  organization, every plan, owner's decision) holds the batch number in every branch at once
  and lists its sales with customers (`GET /recalls/:id/buyers`); batches it holds are released
  only once it is closed (`POST /recalls/:id/close`, `release: true` releases them all).
  Tests: `backend/test/recalls.test.js`.
- Store credit (1.5.0, migration 035, `customer_credits`, `backend/src/services/storeCredit.js`):
  a ledger per customer (refunds add, sales spend; the balance is the sum), the customer's in
  the whole organization. A `store_credit` refund credits the sale's customer, or for a sale
  made without one the `customer_id` sent with the refund (else 400 `CUSTOMER_REQUIRED`).
  A sale pays with it through the "Store Credit" tender, which needs the sale's
  `customer_id` and can't be more than the balance (400 `NOT_ENOUGH_CREDIT`). Owner's
  decision: store credit is never paid out in cash, so a sale paid with it can't be refunded
  in cash (400 `STORE_CREDIT_NOT_CASH`); refunded to the original method, its store credit
  share goes back to the credit (`tenderShareOfRefund`, the same rule as the cash share).
  `GET /customers/:id/credit` gives the balance and history; customer rows carry
  `store_credit`. Audit actions `store_credit_added` / `store_credit_used`.
- Reports (`backend/src/services/salesMetrics.js`, `reportPeriods.js`, `reportAccess.js`;
  low stock in `constants/stockLevels.js` + `services/stockLevels.js`):
  - Sales count by an allow-list of statuses (`COUNTED_SALE_STATUSES`). Gross sales by sale
    date; refunds and the cost of restocked returns by the day of the refund
    (`return_date`); net = gross - refunds, so a day with only a refund is negative. Share
    charts use gross. Discounts and refunds are spread over lines the way returns.js does.
  - Periods are half-open local-day windows of this PC (last 7 days = 7 days including
    today). Dates are compared as UTC ISO strings and grouped in JS; never use SQLite
    DATE()/strftime()/'localtime' on them. Keep filtering by `branch_id` + `sale_date` /
    `return_date`: migration 026 indexes exactly those pairs, and a report that reads every
    sale holds up the till (`backend/test/reportIndexes.test.js` checks the query plans).
  - Cost, profit and margin are left out server-side without `reports.view_financial`; stock
    at cost needs it or `inventory.view_cost_prices` (`canSeeStockCost(req)` in
    `services/reportAccess.js`). The same rule leaves cost prices out of the stock lists, the
    till's products, the stock and expiry alerts (null) and a sale's lines (`GET /sales/:id`,
    `/receipt`); pages hide those columns with the same permissions. Purchasing (orders,
    goods receipts, supplier invoices) shows costs to whoever may use it. Report pages load each
    section with `Promise.allSettled`.
  - Which branch (`reportScope` in `services/reportAccess.js`, also every list): the user's own;
    `?branch_id=<id>` (another branch of the same organization) only for admins and users with
    `reports.view_all_branches` ("See Every Branch's Reports", cloud phase 4, owner's decisions
    2026-12-09); `?branch_id=all` (every branch added up, `branchId` null as for a user without a
    branch) only where the route passes `{ allBranches: true }`: the reports and the Dashboard
    (`reportsScope` in routes/reports.js), never a list (400 `ONE_BRANCH_ONLY`). Writes keep their
    own rule (services/branchWrites.js: another branch for admins only). On every branch, stock
    levels are the pharmacy's whole stock against each product's reorder level. In the app the
    report functions (`src/services/reports.js`) take the branch first: null for the user's own
    (nothing sent), an id, or `ALL_BRANCHES` (`src/utils/branchScope.js`). On the cloud the
    Dashboard and Reports show `ReportBranchPicker` from `useReportBranch` (`src/hooks/`: only
    `isCloud()` with that permission and more than one active branch; All branches first, the
    choice kept in localStorage `report_branch`; pages wait for its `ready`). Desktop PCs show no
    picker: a branch's PC holds only its own branch's records.
  - The Branches report (cloud phase 4 step 2, `GET /reports/branches?period=`,
    `services/branchesReport.js`; plan feature cloudSync, `reports.view_all_branches` and
    `reports.view_basic`): each active branch's `salesTotals`, sellable stock value (the
    inventory-value rules), low and out-of-stock counts from that branch's
    `productStockLevels`, and open tills, with totals (the stock alerts counted at each branch).
    Profit needs `canSeeFinancial`, stock at cost `canSeeStockCost`. On the cloud each branch
    lists its PCs from the directory (`branchPcList`: `lastSeenAt`, written at most once a
    minute); `asOf` is the server's time, so "ago" uses one clock. Off the cloud `pcs` is null.
    A new figure there must equal the branch's own report (`backend/test/branchesReport.test.js`
    compares them). The app's tab is `BranchesReport` on Reports, first, when
    `useReportBranch().canPick` and the plan has Cloud Sync; a branch's name picks it.
  - Lists on the cloud (phase 4 step 3): `useListBranch` (`src/hooks/useListBranch.js`; both
    pickers are `useBranchChoice`, the rules above, no All branches, the user's own by default,
    localStorage `list_branch`) with `ListBranchPicker` and `OtherBranchNotice`
    (`components/reports/ReportBranchPicker.jsx`): `branch` is null for the user's own (send
    nothing: `withBranch(branch, params)`), `otherBranch` the row while another is shown. A
    page showing another branch only shows: hide its writes while `otherBranch` is set (the
    server's write rules stay as they are). Every list page has it: Sales History, Inventory, Stock
    History, Cash Reconciliation, Expiry and Low Stock Alerts, Purchase Orders, Goods Receiving,
    Supplier Invoices, Accounts Payable, Prescriptions, Expenses and Stock Take; a new list page
    gets it too, and its cards and statistics take the same branch (services take it as an
    argument, null for the user's own: `withBranch` in `src/utils/branchScope.js`). Another
    branch's sale (`visibleSale`), tills (`requestedBranch`, `findVisibleSession` in
    routes/cashSessions.js) and stock takes (`findTake(..., { read: true })`) open with
    `seesEveryBranch(req)`, the lists' rule. One record read by id takes it too:
    `whereVisibleBranch(query, req, column)` (reportAccess.js; purchase orders, goods receipts,
    supplier invoices and returns, prescriptions and their scans, refunds, stock batches), 404
    otherwise. Changing a record of a branch checks `assertBranchWritable` once it is found
    (another branch: admins only, never on a branch PC); a new route that reads or changes one
    record of a branch does the same. A receipt is received against an order of its own branch,
    an invoice made from a receipt of its own branch; supplier credit stays the pharmacy's
    (any branch's return applies, to an invoice the user may change).
  - Low stock is per product on sellable stock (active, unexpired batches of active
    products that have had stock): out = 0, critical = at most 25% of the reorder level,
    low = at most the reorder level; a reorder level of 0 means "warn only when it runs out".
  - Settings > System stock levels (`backend/src/services/stockSettings.js`; also
    `GET /settings/runtime` `stock`, `useStockSettings()` in the app): "Default Reorder
    Level" (`low_stock_threshold`) fills in a new product's reorder level (the form,
    `POST /products`, CSV rows without one); "Expiring Soon (days)" (`expiry_alert_days`,
    1-365) is the expiring-soon window of the Dashboard, Inventory, the expiring report and
    the Expiry page's Upcoming band (never shorter than 30 days there). Never type 90 days
    into a page.
  - Stock value (`/reports/inventory-value`) is sellable stock of active products; expired
    stock and stock of switched-off or deleted products are reported apart (`expired*`,
    `inactive*`).
- Notifications (1.5.0, migration 036, `backend/src/services/alertCheck.js`,
  `routes/notifications.js`, `src/services/notifications.js`): with the plan's Notifications
  feature the app runs `POST /notifications/check` a few seconds after sign-in and then
  hourly (`useNotifications`, at most once an hour per PC). The server works out the user's
  current problems (stock by the shared low stock rule and the user's "notify at"; batches
  expired or within the critical/warning days; tills open past the hours: own with
  `pos.access`, the branch's with `cash_sessions.view_all`; stock and expiry need
  `inventory.view`), keeps one `alert_states` row per problem while it lasts and writes ONE
  notification per kind of new problem ("2 products are out of stock: A and B"). A problem
  is never told twice while it lasts; fixed and back, it is new again. The app shows each
  new one as a Windows notification (click opens its `link`) and in the bell. The levels
  (Settings > Notifications, `NotificationSettings`) are kept per PC in localStorage and
  sent with each check; the server clamps them.
- Stock history and stock takes (1.5.0, migration 038):
  - Every change to a batch's quantity writes one `stock_movements` row in the same
    transaction (sales, customer refunds, goods receipts, Add Stock, adjustments, disposals,
    returns to a supplier, the CSV import's opening stock, approved stock takes). A new way of
    changing stock must write one too: the Stock History page (`GET /inventory/movements`,
    kinds in `backend/src/services/stockMovements.js`, named by movement_type +
    reference_type) and its check (`GET /inventory/reconciliation`: each active batch's
    quantity against its last movement's `new_quantity`) rely on it. Inventory's History
    button opens a batch's history.
  - Stock takes (`backend/src/routes/stockTakes.js`, `/api/v1/stock-takes`, plan feature
    stockAdjustments, numbered ST- per branch): starting one copies the branch's active
    batches with stock (optionally one category or empty batches too) onto count lines with
    the expected quantity; one open (counting or submitted) per branch. A blind stock take
    hides the expected quantities and differences from everyone while counting. Counting and
    submitting need `inventory.stock_take`; reviewing, reasons once submitted, approving,
    sending back (reopen) and cancelling a submitted one need
    `inventory.approve_stock_take` (self-approval is allowed: one-pharmacist pharmacies).
    Approval needs a reason on every counted line that differs and changes each batch by
    counted - expected (sales made while counting stay counted), never below 0
    (`applied_quantity` keeps what changed), as `adjustment` / `stock_take` movements.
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
  Dates are day first (31/03/2027). Pack sizes (owner's decision, 2026-12-01): columns
  `pack1_name`, `pack1_size`, `pack1_price`, `pack1_barcode` ... up to `pack5_` (the sample file
  shows 2; "Pack 1 Name" style headers work too), checked with the shared `packsProblem` and
  saved for new products only (existing products keep theirs, with a warning; a later row of
  a new product with other packs: the first row's, with a warning). A pack barcode can't be
  another product's or pack's, in Products or in the file. A pack's own price needs
  `inventory.edit_prices`, as on the product form (`summary.packPricesToSet`).
- Money is stored as whole pesewas (12.50 cedis = 1250) since migration 029: the columns
  are still REAL, guard triggers refuse anything else (`MONEY_NOT_PESEWAS`), and
  `database_info.money_unit = 'pesewas'` marks it (checked at every start and after a
  restore by `checkMoneyStorage()`). The API's JSON still carries cedis. Server code works
  in pesewas and touches stored money only through `backend/src/utils/moneyDb.js`:
  `fromDb`/`fromDbSum` to read, `toDb` to write, `toApi`/`rowToApi`/`moneyToApi` when
  a response is built (`MONEY_COLUMNS` lists each table's money columns), `moneySql` for
  running totals updated in SQL. Request amounts: `parseMoney` / `toPesewas`. The rules
  live in ONE module shared with the app, `backend/src/constants/money.js` (no imports):
  half away from zero, `multiply`, `percentOf`, `share`, `allocate` (largest remainder),
  `sum`, `formatMoney`; the app imports it through `src/utils/money.js`. Audit entries
  and held carts' items JSON stay in cedis. Tests write money in cedis: `t.stored(12.5)`,
  `t.storedMoney(table, row)` to insert, `t.cedis()` / `t.cedisRow()` to read rows back.
  Batch prices must be whole pesewas; changing a selling price needs
  `inventory.edit_prices`. The refund dialog shows the server's amounts
  (`POST /returns/preview`). A customer's total purchases are worked out from their sales
  when read (the stored column is no longer updated).
- What each sale line was paid is stored: `sale_items.paid_amount`, the sale total (cart
  discount included) split over the lines by `allocate()` when sold (migration 030 filled
  older sales with the same rule in SQL). Refunds give back a line's share of it for the
  units returned so far, less what the line refunded before (never more than it was paid);
  a refund is the sum of its lines. Product and category reports add up `paid_amount` and
  refund lines, so they equal the sales totals. Receipts (screen, printed, text) all use
  `receiptView()` in `src/services/receipt.js`.
- The app shows money with ONE formatter, `formatCurrency()` in `src/utils/money.js`
  ('GHS 1,250.50', '-GHS 5.00'; never `toFixed` or a local copy). Exports mark money
  columns `{ money: true }` and write plain amounts ('1250.50'). Totals worked out on a
  screen use the server's rules: `getCartTotals` (`src/utils/cart.js`) for the till,
  `lineTotal` / `addAmounts` for purchasing forms.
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
    so a slow PC can't be locked out by Electron's 60 s ready timeout). A restore ends in
    this order: its audit entry, `lastRestore` in backup-status.json, the mark cleared from
    the file's header, the marker removed. The next start handles a stop between any two
    (recorded once, no mark left; `restoreRecovery.test.js`), so keep that order.
  - Paid tier only: the backend reads `system_settings.feature_config.backupRestore`, the
    same flag as the UI; restoring a file in `safety-copies/` (the undo) is exempt. The
    pre-update safety copy runs on every tier.
  - Encrypted copies (1.5.0, `backend/src/services/backupEncryption.js`; owner's decisions):
    only the copies in the extra folder are encrypted (`<backup name>.db.enc`; backups on
    this PC and safety copies stay plain, like the live database beside them), and none is
    made there until a backup password is set (`BACKUP_PASSWORD_REQUIRED` when choosing the
    folder, on the copy, and in the health card). One random data key per PC in
    `backup-key.json` in the data folder (outside pharmacy.db), so this PC copies and opens
    its own copies without asking; each copy's header carries the key wrapped with the
    backup password (scrypt) and with the recovery key (160 random bits, shown once, HKDF),
    so another PC opens it with either (`backup_password` on `/backups/inspect`, `/restore`
    and the first-run `/setup/restore*`; 409 `BACKUP_PASSWORD_NEEDED`, 401
    `BACKUP_PASSWORD_WRONG`). Streamed AES-256-GCM, decrypted into `restore-staging/` and
    used only once its tag checks. `POST /backups/password` (first time, answers the
    recovery key), `PUT /backups/password` (`current`: the password or the recovery key),
    `POST /backups/recovery-key`; copies made before a change open with what they were made
    with. Never log or audit the backup password or the recovery key, and never put the
    data key anywhere a copy goes. Tests: `backend/test/encryptedBackups.test.js`.
  - Closing the app (`electron/closeFlow.js`, the only place that decides; Vitest drives it
    in `src/config/__tests__/closeFlow.test.js`): every close and quit goes through
    `closeFlow.request()`. It asks the backend over IPC (`{type: 'close-backup'}` ->
    `runCloseBackup`) for an 'auto' backup if anything changed since this run's last backup
    (`total_changes()` on the pooled connection), on a paid plan, with automatic backups and
    "Also back up when Adurofie closes" on; the extra folder gets it if its newest copy is over
    1 h old (3 s folder probe). The result is in `backup-status.json` `lastClose`. A small
    window appears only when there is something to wait for, with "Close now" at once; 90 s
    limit. A restore replacing data is waited for ("Close anyway" after 2 min); one still
    checking its backup asks first. An update's "Restart Now" and Windows shutdown/logoff
    (`query-session-end` / `session-end`) never wait. A cut-off backup is cleaned up at the
    next start, and data not backed up at closing is backed up by the first scheduled check.
    `npm run verify:package -- --source` runs the packaging check (backup, close backup,
    first-run restore) on the source tree.
  - Restore when the app can't start (1.5.0, `electron/startupRestore.js`): the startup
    error dialog has "Restore from a Backup..." (a file chooser in `backups/`, then a
    confirmation). With the failed backend stopped, Electron moves pharmacy.db (with its
    -journal/-wal/-shm files) to `safety-copies/` as an ordinary `pre-restore` safety copy
    (Settings lists it, so the restore can be undone there), copies the backup in through
    a temporary name, and writes `startup-restore.json`; `initializeDatabase()` turns that
    into a backup notice (`noteStartupRestore`) at the next good start. Only an SQLite
    header is checked first: a bad backup simply fails to start and the dialog comes back.
  - Attachments (1.5.0, migration 045, `backend/src/services/attachments.js`,
    `routes/attachments.js`; owner's decisions): photos and scans are FILES beside the
    database (`<data>/attachments/ab/<sha256>.<ext>`, never in pharmacy.db), named by the
    SHA-256 of their bytes, so a file never changes and the same photo is kept once; written
    to a temporary name, flushed, checked against its name and renamed. The `attachments`
    table says whose they are (`entity_type` prescription | product | organization, with
    `ENTITY_RULES`: who may see and change them, follows the record; a prescription's scans
    need the Prescriptions feature and can be removed only while it is pending; a product's
    photo and the receipt logo are one at a time). The app shrinks photos and makes the
    preview (`thumbnail`); the server takes JPEG, PNG and WebP by their first bytes, at most
    5 MB (256 KB for a preview), as base64 JSON. Removing marks the row only: files are never
    deleted, so an older backup restored still finds them. Their own backup track
    (`services/backups.js`): each new file is copied once, encrypted like a backup copy, to
    `<extra folder>/adurofie-attachments/<installId>/<name>.enc` and checked (with every
    backup, a scheduled check when there are new ones, and at closing for at most 20 s);
    backups on this PC hold the database only. After a restore, `bringBackAttachments`
    copies back the files the restored database names from the folder the backup came from
    (encrypted copies, opened with the restore's backup password) or another PC's data
    folder (`backups/..`), in the background; Settings > Backup's "Photos and scans" card
    (`AttachmentBackupCard`) shows what is missing and brings it back
    (`POST /backups/attachments/bring-back`). `scripts/verify-package.js` checks a photo
    comes back with a first-run restore. Tests: `backend/test/attachments.test.js`,
    `attachmentBackups.test.js`.
    - In the app: `src/services/attachments.js` (list, upload as base64, remove, and
      `attachmentUrl`: the picture fetched with the sign-in as an object URL, cached;
      `api.getBlob`), `src/utils/images.js` (shrinking on a canvas: a scan 1600 px JPEG, a
      photo 800 px, the logo 512 px PNG, a 240 px preview; turned; `preparePicture`).
      `PhotoCaptureDialog` (a file or the webcam; several cameras: a picker, the one used
      last kept in localStorage, since PCs often have virtual cameras that send no picture),
      `ImageViewer` (pages, fit or actual size, turn), `AttachmentImage` ("Not on this PC"
      for a file missing after a restore) and `ScanPages` / `PendingScanPages`. The photo
      dialogs and the viewer render into document.body (a portal): the common `Modal` has a
      CSS transform, so a fixed dialog inside it would be clipped.
    - Prescription scans: pages on the New Prescription form (saved after it is created) and
      in its details (add; remove only while pending), a paperclip in the list
      (`scan_count` on `GET /prescriptions` and `/:id`), and "View Scan" on the till's
      prescription chip while dispensing.
    - The receipt logo (Settings > System, `ReceiptLogoSetting`, `settings.edit_receipt`):
      `GET /settings/runtime` gives `receipt.logoId` (`receiptLogo` in
      services/runtimeSettings.js); `getReceiptSettings()` loads it once as a data: URL
      (`logoDataUrl`), because the printed receipt is a separate document (the silent print
      window runs with JavaScript off) and the PDF is a canvas of the screen receipt.
      `receiptLogoSrc()` lets only a `data:image/(png|jpeg|webp);base64` picture into a
      receipt. Product photos (`ProductPhotoField` on the Products form; a new product's waits
      until it is created): `photo` ({ id, has_thumbnail } or null) on `GET /products`,
      `/products/:id` and `/sales/pos-products` (`photosOf` / `withProductPhotos` in
      services/attachments.js), shown in the Products list and on the till's product cards.
    - The camera: `electron/permissions.js` is the app's only permission rule
      (`setPermissionRequestHandler` in main.js): the camera (video only) and clipboard
      writes for the app's own page; everything else is refused (Electron grants every
      request without a rule). A new browser permission the app needs goes there.
  - Tests needing a real file: `startTestServer({ dbFile, dataDir })` (the knex test profile
    uses `TEST_DB_PATH`); see `backend/test/backupFixtures.js`. `database.js` refuses to
    load under `node --test` unless NODE_ENV is "test", so import `test/harness.js` first.
    To build an older database, stop before a NAMED migration
    (`skipLastMigrations: migrationsFrom('023_...')`) and undo one by name
    (`migrate.down({ name })`): counting from the end breaks as soon as a later migration
    is added. `--test-timeout=60000` limits each test file, so put a test with a big fixture
    in a file of its own.
  - Tests that stop or close a backend while a backup runs (`backend/test/closeStop.test.js`,
    `closeIpc.test.js`) start it with `spawnBackend(dataDir, { env: { ADUROFIE_TEST_BACKUP_PAGES_PER_STEP: '1' } })`:
    one page per backup step keeps the backup running until the test acts. Without it a fast
    CI runner finishes the backup first and the test fails at random.
  - To prove two requests can't both pass a read-then-write check, hold the pool's only
    connection (`t.db.client.acquireConnection()`) until `t.db.client.pool.numPendingAcquires()`
    shows both waiting, then release it; otherwise they just run one after the other. (On
    PostgreSQL the pool has 10 connections and both run at once: the row lock decides.)
  - Reports tests set `process.env.TZ` in code before importing the harness: Node ignores a
    TZ variable set from Git Bash on Windows.
- `src/main.jsx` still initialises the legacy Dexie/IndexedDB database
  (`src/services/database/db.js`); the backend is the real data store.
- The desktop backend has no `/api/v1/sync` any more (1.5.0): its last read-only routes were
  unused, and its writes went in 1.3.0. The cloud's `/api/v1/sync` (phase 3, above) is for
  linked PCs' device tokens only. Never add raw table access for the app: it bypasses
  permissions, plan features, plan limits and the money conversion.
