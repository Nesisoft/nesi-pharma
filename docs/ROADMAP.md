# Adurofie PMS - improvement roadmap

Written November 2026 from a full code audit of both repos (desktop `nesi-pharma`, admin
`nesi-pharma-admin`). File references point at the code as of the branches listed below.
Delete items as they ship; this file replaces the old planning docs.

## Already done (branches, merge in this order)

| Repo | Branch | What |
|---|---|---|
| desktop | `chore/consolidate-electron-desktop-work` | Brings the newest work (was only on `claude/plan-dev-phases-6mXJR`) onto a main-compatible branch |
| desktop | `fix/desktop-backend-port-conflict` | Dynamic loopback port, runtime API URL + client token, single instance, crash restart, clean shutdown, backend.log, navigation guard |
| desktop | `feat/role-based-access-accountant-role` | Accountant + Inventory Manager roles, permission-aware menu and route guard, /sync lockdown, staff branch fix |
| desktop | `chore/cleanup-docs-and-claude-md` | Dead code/assets removed, README, CLAUDE.md, this roadmap, ESLint Node globals |
| admin | `chore/consolidate-deployment-fixes` | Deployment fixes from `claude/admin-dashboard-pharmacy-xsfOY` |
| admin | `fix/admin-default-secrets-and-feature-roles` | No placeholder JWT secrets in production; feature edits super-admin only |
| admin | `chore/cleanup-docs-and-claude-md` | README rewrite, CLAUDE.md, Vite cache untracked |

## 1. Fix first - money, stock and data safety (desktop backend)

These produce wrong numbers or lost data today. Do them before new features.

1. **Transactions.** Only `setup.js` and `backup.js` use `db.transaction`. `POST /sales`
   deletes just the sale row when line N fails, leaving earlier lines' stock deducted
   (`backend/src/routes/sales.js` ~339-444). Same pattern in returns, goods-receipt
   posting, supplier payments, stock adjustments. Wrap each command in one transaction
   and decrement stock with a guarded update (`where quantity >= n`).
2. **Server-side pricing.** `POST /sales` trusts client prices, totals and quantities.
   Recompute on the server; discount needs `pos.apply_discount`.
3. **Split payments are never saved** (frontend sends `payment_splits`, backend reads
   `payments`), so cash-up is wrong. Write one `sale_payments` row per tender.
4. **Supplier payments always fail** (`supplier_id` never sent) and **manual supplier
   invoices total 0** (subtotal never sent). Derive both on the server.
5. **Expired stock sells first**: FEFO includes expired batches (`sales.js` ~113-141).
   Exclude them and reject them in `POST /sales`.
6. **Double submit**: Complete Sale and GRN posting can run twice. Disable while
   submitting + idempotency key; GRN post must flip `draft -> posted` atomically.
7. **Money as floats** (`toFixed` on sums, exact cash rejected for prices like 1.10 x 3).
   Store pesewas (integers) or use one rounding helper everywhere.
8. **Backups**: scheduled backups record "success" but write nothing; restore has no
   confirmation and half-restores; a backup can't be restored on a new PC (setup makes
   a new organization id). Use better-sqlite3 `db.backup()` from the backend/main
   process to a chosen folder with rotation, verify each copy, take a safety copy before
   migrations and restores, and offer "Restore from backup" in the first-run wizard.
9. **Reports**: revenue excludes partially refunded sales, refunds always 0, low-stock is
   per batch instead of per product, cash expected-balance preview and close disagree.
10. **Document numbers** repeat after 9999 per year and can collide; add a counter table
    and UNIQUE constraints. Turn on SQLite `foreign_keys`, `journal_mode=WAL`,
    `busy_timeout`.
11. **CSV product import** posts to `/products/bulk`, which doesn't exist.
12. **Licensing trusts local data**: the desktop stores tier/features unsigned in its own
    DB. Have the admin server return a signed licence (Ed25519/JWS) and verify it with an
    embedded public key.

## 2. Counter (POS) UX

Now: barcode scans use a stale cart (second scan replaces the cart) - use functional
state updates; batch modal keeps only the last selected batch; receipt printing fails in
the packaged app (`window.open` is denied) - route through `printSilent` with the saved
printer and 58/80 mm settings; paging: Products, Inventory, Sales and pickers silently
stop at 50/100 rows - server-side search and paging everywhere.

Next: keyboard-first POS (F2 search, F4 qty, F6 discount, F8 hold, F9 recall, F12 pay,
Esc), editable quantity, Exact/50/100/200 tender buttons; attach customer by phone with
allergy banner (allergies are currently discarded on save); prescription-only flag
enforced with pharmacist override; MoMo network + transaction ID and card approval code;
safer refunds (default qty 0, confirm, permission); cart persisted across navigation and
idle logout; dedicated 1024x768 / 1366x768 POS layout; accessible Dialog (Esc, focus
trap, no loss on stray click); dark-mode contrast pass.

Later: pack/strip/tablet selling with conversions, NHIS and private insurance claims,
customer credit accounts and loyalty, wholesale price levels, X/Z shift reports, VAT/NHIL/
GETFund tax categories (GRA e-VAT for registered outlets), dosage labels, SMS/WhatsApp
receipts, customer-facing display.

## 3. Back office

Now: searchable product combobox for PO/GRN/invoices; GRN row validation (no silent
skipping); settings that do nothing (receipt header, TIN, tax rate, alert thresholds) -
wire or hide; plain `href="/..."` links replaced with router links.

Next: Accounts Payable page (balances, aging 30/60/90, statements, bulk payments);
report layout with date-range picker, Export (CSV/real XLSX/PDF) and Print on every
report, daily register, cashier performance, stock valuation; end-of-day per tender
(cash by denomination, MoMo by network), blind count, supervisor approval; Settings split
into routed sub-pages with unsaved-changes guard; first-run wizard: "How will this PC be
used?" (standalone / connect to server / restore) + business identity (TIN, Pharmacy
Council licence, GhanaPost GPS); opening-stock import; audit-trail filters and export.

Later: stock take with variance approval, inter-branch transfers, expenses and simple
P&L, price history and margin guard, scheduled email/SMS/WhatsApp owner reports,
supplier returns with credit notes, reorder-to-PO.

## 4. Roles and access (remaining)

- Strip cost prices and profit from inventory, POS and "basic" report payloads unless the
  user has `inventory.view_cost_prices` / `reports.view_financial`; hide cost columns.
- Cashiers need operational settings (receipt header, require-cash-session, licensed
  features) but lack `settings.view` - add `GET /settings/runtime` for any signed-in user.
- Reports, Dashboard and Cash Reconciliation load with `Promise.all`; one 403 blanks the
  page. Use `allSettled` and request only permitted sections.
- Implement the missing endpoints the Users page calls: reset password, activate/
  deactivate, user stats. Make the forced first-login password change work.
- Enforce `users.*` keys (with "only admins grant admin"), `pos.apply_discount`,
  `prescriptions.dispense` (endpoint missing), refund/export buttons by permission.
- Login throttling/lockout; generate a per-install JWT secret instead of the default.
- Make roles data-driven (roles + role_permissions tables) so owners can clone roles;
  add Branch Manager when multi-branch ships.

## 5. Native desktop polish (Electron)

- **Bundled runtime**: Node 20.18.1 is end-of-life and `better-sqlite3` is compiled by the
  build machine's Node (ABI mismatch = backend dies on every customer PC). Best fix: run
  the backend with Electron's `utilityProcess` and rebuild it for Electron (drops the
  70 MB `node.exe`); otherwise pin Node 22/24 in one place and smoke-test the packaged
  backend in the build.
- Code-sign the installer (SmartScreen "unknown publisher"; updater can't verify).
- Move auto-update off the source repo's GitHub releases to a generic provider (admin
  server or object storage) with a version bump per release; update prompts must never
  default to "Restart now" over the POS - non-modal banner, install on quit.
- Move renderer libraries to devDependencies (Vite bundles them; ~149 MB currently copied
  into app.asar), remove unused deps (react-query is installed but unused - adopt it or
  drop it, dexie, headlessui, heroicons, marked, puppeteer-core...).
- Remove or restrict `file:write` and `shell:openPath` IPC, add a CSP, disable DevTools
  and reload accelerators in production builds, tray icon actually packaged, AppUserModelID.
- Clamp the window to the display work area (1366x768 laptops), F-key map in menus that
  respects role/licence gating.

## 6. Code health

- Remove the legacy Dexie/IndexedDB boot path (`src/main.jsx` -> `services/database/db.js`)
  and `dataService`/`useDataAccess` caching; one layer: `api/client` -> `services/*` -> pages.
- Select the database with `DB_CLIENT`/`DATABASE_URL`, not `NODE_ENV`; delete the unused
  MySQL knex profiles until a server edition exists.
- Backend tests for money and stock (sales, returns, GRN, payments, cash sessions) - the
  existing Vitest suite only tests frontend wrappers around a mocked API.
- One shared request/response schema (zod) for frontend and backend + contract tests;
  many query parameters are silently ignored today.
- 272 real lint problems remain (mostly unused variables); split Settings.jsx (2,476
  lines), Reports, POS, GoodsReceiving; route-level code splitting.

## 7. Admin platform and licensing

- Commit Prisma migrations (currently gitignored; production uses `db push`).
- Signed licence tokens (see 1.12), device fingerprint stronger than localStorage +
  user agent, offline grace period, renewals and expiry reminders.
- Hide feature-edit buttons for non-super-admins in `FeaturesPage`; admin tokens: shorter
  lifetime, httpOnly cookie or refresh rotation.
- Business features: Paystack / mobile-money subscription billing, install heartbeat and
  version tracking, support tickets from the desktop Support page (today feedback stays in
  the pharmacy's local DB), release channels, tenant management for the cloud edition.

## 8. Editions: single PC, LAN, cloud

Recommendation: **one codebase, three deployment modes**, chosen in the first-run wizard
and unlocked by the licence tier - not three separate products. Growth then means
"switch mode and move the data", not "migrate to another system".

| Edition | How it runs | Database |
|---|---|---|
| Starter (one PC) | Today's model: Electron starts the backend on 127.0.0.1 | SQLite in `%APPDATA%` |
| Professional (LAN) | The same backend runs as a Windows service on a server PC (`HOST=0.0.0.0`); other PCs run the app in "connect to server" mode (discover by mDNS or type the address) | SQLite (WAL) for 2-4 tills, PostgreSQL beyond that |
| Cloud (multi-branch) | The same backend hosted; each branch keeps a local node so it can sell offline and syncs through a transactional outbox | PostgreSQL, strict per-organization scoping |

- Prefer **PostgreSQL over MySQL** for the server and cloud editions (transactional DDL,
  `SELECT ... FOR UPDATE`, row-level security for tenants, `ilike`). Supporting both
  doubles the testing for little gain.
- Never share the SQLite file over a network share; always go through one backend.
- LAN needs: firewall rule for the port, static IP or hostname, TLS (self-signed
  certificate pinned when a till is paired) or at least a pairing code, and login
  throttling.
- Moving between editions: IDs are already UUIDs, so SQLite -> PostgreSQL is a table copy.
  Build a `pms-migrate` tool that runs migrations on the target, streams tables in
  foreign-key order normalising types, verifies row counts and money/stock checksums, and
  writes a manifest. The same format replaces the JSON backup.
- Prerequisites, in order: section 1 (transactions, pesewas), `DB_CLIENT` config and a
  small SQL dialect helper (today: `strftime`, camelCase aliases, LIKE case-sensitivity,
  numeric strings), CI running the API tests on SQLite and PostgreSQL, then server/client
  modes, then outbox sync and the cloud edition.

## 9. Electron vs Tauri vs Kotlin

**Stay on Electron.** The 60k-line React UI and the Node/Knex backend are reused as they
are, the same React code can serve the future cloud web edition, printing and native
integrations are mature, and the real performance problems are in the app, not the
framework (no caching, full catalogue refetch after each sale, 149 MB of unneeded files in
the package, a second Node runtime).

- **Tauri 2** gives a ~10 MB installer and lower idle RAM by using WebView2 (built into
  Windows 10/11). But the Node backend would have to ship as a sidecar (bringing Node
  back, which removes most of the size win) or be rewritten in Rust, and silent thermal
  printing/hardware support is less mature. Revisit only if installer size or RAM on
  very old PCs becomes a proven sales blocker, after the backend is a clean separate
  service (it then doesn't matter which shell hosts the UI).
- **Kotlin (Compose Multiplatform)** means rewriting both UI and backend, with a JVM
  footprint similar to Electron and no code shared with a web edition. Not recommended.
- Biggest Electron wins: `utilityProcess` instead of bundled `node.exe`, devDependencies
  cleanup, react-query caching with local stock updates after a sale, lazy-loaded routes,
  removing the global CSS transition, and signing the installer.
