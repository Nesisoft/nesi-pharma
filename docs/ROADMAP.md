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
| desktop | `fix/backend-transactions-and-sale-integrity` | Transactions and guarded stock updates for sales, returns, GRN, supplier invoices/payments and stock changes; server-side sale pricing; split tenders saved; supplier payments/manual invoice totals fixed; expired batches blocked; sale idempotency key; backend API tests |
| admin | `chore/consolidate-deployment-fixes` | Deployment fixes from `claude/admin-dashboard-pharmacy-xsfOY` |
| admin | `fix/admin-default-secrets-and-feature-roles` | No placeholder JWT secrets in production; feature edits super-admin only |
| admin | `chore/cleanup-docs-and-claude-md` | README rewrite, CLAUDE.md, Vite cache untracked |

## 1. Fix first - money, stock and data safety (desktop backend)

These produce wrong numbers or lost data today. Do them before new features.

1. **Backups (follow-ups)**: verified `.db` backups, rotation, a copy to another folder,
   safety copies before migrations and restores, restore in Settings and in the
   first-run wizard, restore from the error when the app can't start, and encrypted
   copies in the extra folder (1.5.0) shipped (`backend/src/services/backups.js`, `electron/startupRestore.js`). Still to do:
   - A backup after a quiet spell (no sale for a while), for PCs that are switched off
     without closing Adurofie: today the next start backs them up.
   - Backups on this PC stay unencrypted, like the live database: encrypting pharmacy.db
     itself (SQLCipher or Windows DPAPI for the key) would protect a stolen PC.
   - Drop the unused `backup_history` / `backup_schedules` tables.
2. **Reports, cash-up and alerts (follow-ups)**: report totals, low stock per product and
   the till-based cash-up shipped in 1.2.0; the stock levels in Settings > System, stock
   value without switched-off products, and stock, expiry and till alerts that work (the
   bell and Windows notifications) in 1.5.0. Still to do:
   - The alert levels (Settings > Notifications) are kept per PC, not per user, and alerts
     are checked only while the app is open with someone signed in.
3. **WAL (its own change)**: `journal_mode=WAL` saves only a few ms per commit with one
   connection and has risks on customer PCs. If done: set it in knex `pool.afterCreate`
   and check the result; set `synchronous=FULL` (a power cut under NORMAL can lose the
   last sales and reissue their document numbers); set a `journal_size_limit`; set
   `APP_JOURNAL_MODE = 'wal'` in `backend/src/services/backups.js`; checkpoint
   (TRUNCATE) after a restore and at shutdown; add `.partial-wal`/`.partial-shm` to
   `PARTIAL_SUFFIXES`; run the crash-safety, restore and backup tests in WAL mode on
   Windows. Document numbers (counters, unique for new documents) shipped in 1.2.0.
   Branch codes (2026-12-04, section 8: SL-ACC-2026-0001 once a branch has one, also in the
   documents numbered per organization) cover the follow-ups for branches that number apart;
   still to do: two open cash sessions per user left by older versions.
4. **Product import (follow-ups)**: Products > Import CSV with opening stock shipped
   (`POST /products/bulk`, `backend/src/services/productImport.js`). Still to do: choose
   the branch for the opening stock (today: the importing user's branch); update existing
   products from a file (today they are left as they are and only new batches are added);
   read .xlsx directly.

## 2. Counter (POS) UX

Now: keyboard-first POS (F2 search, F4 qty, F6 discount, F8 hold, F9 recall, F12 pay,
Esc), editable quantity, Exact/50/100/200 tender buttons; attach customer by phone (the
payment dialog's customer picker shows allergies since 1.5.0); MoMo network + transaction ID and card approval code;
safer refunds (default qty 0, confirm, permission); cart persisted across navigation and
idle logout; dedicated 1024x768 / 1366x768 POS layout; accessible Dialog (Esc, focus
trap, no loss on stray click); dark-mode contrast pass.

Photos and scans (attachments; owner's decisions 2026-11-30) shipped: the file store beside
the data with its own backup track (migration 045), prescription scans (a file or the webcam,
the viewer, pages on the prescription, "View Scan" at the till), the receipt logo (screen,
printed and PDF receipts) and product photos (Products, till cards). Later: supplier
invoices and delivery notes, expense receipts (needs PDF viewing), NHIS and insurance cards,
licence documents with expiry reminders, recall and disposal evidence.

Pack sizes shipped in 1.5.0 (selling, receiving and ordering in packs, migration 044). Since
then: the Inventory list, stock takes (packs plus loose units) and the till's batch picker in
packs, returns to suppliers in packs (migration 046), and pack sizes in the CSV import (new
products only; changing existing products from a file is the import follow-up in section 1).

Pharmacist's review: the medicine classes and the till's pharmacist rule, batch holds and
recalls, and dispensing prescriptions follow the owner's decisions and shipped in 1.5.0
without a pharmacist checking them (owner's decision, 2026-12-01). Have a pharmacist review
them, and change what they say needs changing.

Later: NHIS and private insurance claims,
customer credit accounts and loyalty, wholesale price levels, X/Z shift reports, VAT/NHIL/
GETFund tax categories (GRA e-VAT for registered outlets), dosage labels, SMS/WhatsApp
receipts, customer-facing display.

## 3. Back office

Now: searchable product combobox for PO/GRN/invoices; GRN row validation (no silent
skipping); settings that do nothing (receipt header, TIN, tax rate, alert thresholds) -
wire or hide.

Next: Accounts Payable follow-ups (supplier statements, bulk payments, applying supplier
credit from the invoice's payment dialog);
report layout with date-range picker, Export (CSV/real XLSX/PDF) and Print on every
report, daily register, cashier performance, stock valuation; end-of-day per tender
(MoMo by network); Settings split
into routed sub-pages with unsaved-changes guard; first-run wizard: "How will this PC be
used?" (standalone / connect to server / restore) + business identity (TIN, Pharmacy
Council licence, GhanaPost GPS); audit-trail filters and export.

Later: inter-branch transfers (stock, and moving a prescription to another branch: section 8),
a simple P&L (sales, cost of goods and expenses), price
history and margin guard, scheduled email/SMS/WhatsApp owner reports, reorder-to-PO.

## 4. Roles and access (remaining)

- Enforce `users.*` keys (with "only admins grant admin"), refund/export buttons by
  permission (`pos.apply_discount` is enforced by `POST /sales`; `prescriptions.dispense`
  makes the seller the pharmacist at the till).
- Make roles data-driven (roles + role_permissions tables) so owners can clone roles;
  add Branch Manager when multi-branch ships.

## 5. Native desktop polish (Electron)

- **Bundled runtime** (later): run the backend with Electron's `utilityProcess` and
  rebuild `better-sqlite3` for Electron, dropping the ~85 MB bundled `node.exe` and the
  "build machine Node major must match" rule. Today Node 22 LTS is pinned in
  `scripts/download-node.js` and the packaged backend is smoke-tested in the build.
- Code-sign the installer (SmartScreen "unknown publisher"; updater can't verify).
- Move auto-update off the source repo's GitHub releases to a generic provider (admin
  server or object storage) with a version bump per release; update prompts must never
  default to "Restart now" over the POS - non-modal banner, install on quit.
- Move renderer libraries to devDependencies (Vite bundles them; ~149 MB currently copied
  into app.asar), remove unused deps (react-query is installed but unused - adopt it or
  drop it, dexie, headlessui, heroicons, marked...).
- electron-builder: the dependency alerts left (2026-12-12) are all in packages it and
  @electron/rebuild use while building: tar 7 (fixed only in tar 8), glob 7 and minimatch 9
  and 10. electron-builder 26.x and @electron/rebuild 4.2.x still require tar 7, so there is
  no fix in 26.x; never take npm audit's suggested downgrade to 24.x (the NSIS installer
  crash, see CLAUDE.md). Update when electron-builder 27 is out (an alpha on 2026-12-12).
  What ships has none: `npm audit --omit=dev` is clean at the root and in `backend/`.
- Disable the reload accelerators in production builds (DevTools are off since 1.3.0;
  `file:write` is gone, `shell:openPath` opens folders only and the built page has a CSP
  since 1.5.0), AppUserModelID. (The tray icon is packaged since LAN part 2: `APP_ICON`.)
- Clamp the window to the display work area (1366x768 laptops), F-key map in menus that
  respects role/licence gating.

## 6. Code health

- Remove the legacy Dexie/IndexedDB boot path (`src/main.jsx` -> `services/database/db.js`)
  and `dataService`/`useDataAccess` caching; one layer: `api/client` -> `services/*` -> pages.
- Backend API tests (`backend/test`, `cd backend && npm test`) cover sales, returns, GRN,
  supplier invoices/payments, stock changes, backups and restore, product import,
  document numbers, licence checks, reports and cash sessions. CI
  (`.github/workflows/ci.yml`) runs them, lint (clean since 1.5.0: 0 errors, 0 warnings),
  the Vitest suite and the Vite build on every PR. They can't be made required on `main`:
  GitHub allows branch protection on a private repository only on a paid plan (GitHub Team),
  so merging waits for all of them by hand. Release quality (owner's order): Electron fuses
  shipped in 1.5.0, and the real-app test (`e2e/real-app.js`) runs the packaged app on a
  Windows runner for every pull request that changes code, each feature on the plan that has
  it (Free, Standard, Professional, Enterprise; a throwaway signing key per CI run): setup
  wizard, sign-in, import, sales by name and barcode, a refund, a prescription dispensed, a
  return to a supplier, every page on every plan, close and restart, and a restore from
  backup. Code signing: not for now (owner's decision). Next for the real-app test: a supervisor
  approval and a pharmacist approval at the till (two users), and cash-up.
- One shared request/response schema (zod) for frontend and backend + contract tests;
  many query parameters are silently ignored today.
- Split Settings.jsx (2,476 lines), Reports, POS, GoodsReceiving; route-level code splitting.
  The legacy services still take user and branch ids they don't use in some callers.

## 7. Admin platform and licensing

- Commit Prisma migrations (currently gitignored; production uses `db push`).
- Renewals and expiry reminders.
- Licence enforcement (1.3.0) and signed licences bound to the PC with a 60-day lease
  (1.4.0) shipped; see CLAUDE.md. Editing `pharmacy.db` no longer switches anything on.
  Still open:
  - The device id is a random file in the data folder (`device-id.json`): someone who
    copies the whole data folder, not just a backup, takes the PC's id along. A hardware
    id (Windows MachineGuid) would stop that, at the cost of a re-activation after
    reinstalling Windows.
  - The backend is plain JavaScript in `resources/backend`, so someone can still edit
    it (it runs on the bundled node.exe, which the Electron fuses don't cover) or start
    the app with `--remote-debugging-port`. Since 1.5.0 the fuses stop running the app as
    Node, `NODE_OPTIONS` and `--inspect`, and a changed `app.asar` is refused. Client-side
    licensing can't stop code changes; code signing would raise the bar further. (Since
    1.4.0 an installed app is never a development run, so it ignores `NODE_ENV` and
    `BACKEND_URL`: `electron/runMode.js`.) Serving the page from a custom protocol instead
    of `file://` would let the GrantFileProtocolExtraPrivileges fuse be turned off too.
  - A PC clock set back keeps a lease running (it never counts from before the licence
    was issued, and a check online ends the trick).
  - Plan limits (1.4.0) count active users, branches and products; a downgraded
    pharmacy keeps what it has over the free plan's limits (it can only add once under
    them).
- Sign-in licence checks are limited to one an hour per PC (consider longer, or pruning
  LicenseVerification rows on the admin platform). The backend applies the free plan to
  unlicensed PCs at every check since 1.5.0.
- Databases from 1.1.0 still hold the full key in `organizations.license_key` (masked in
  responses, never read): clear or drop it in a later migration.
- Plan features are enforced by the routes since 1.5.0 (`middleware/features.js`), Discounts,
  Multi-Payment and Barcode Scanning included. A keyboard scanner typing into a search box
  can't be told apart from typing, so only the scan handling and exact barcode lookups follow
  Barcode Scanning.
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
| Professional (LAN) | The main PC's app (started with Windows, kept running in the tray) serves the same backend to the shop (`HOST=0.0.0.0`); other PCs run the app in "connect to server" mode (discover by mDNS or type the address) | SQLite on the main PC (one backend for every till), PostgreSQL beyond that |
| Cloud (multi-branch) | The same backend hosted; each branch keeps a local node so it can sell offline and syncs through a transactional outbox | PostgreSQL, a database per pharmacy |

- Prefer **PostgreSQL over MySQL** for the server and cloud editions (transactional DDL,
  `SELECT ... FOR UPDATE`, `ilike`). Supporting both
  doubles the testing for little gain.
- Never share the SQLite file over a network share; always go through one backend.
- LAN needs: firewall rule for the port, static IP or hostname, TLS (self-signed
  certificate pinned when a till is paired) or at least a pairing code, and login
  throttling.
- Moving between editions: IDs are already UUIDs, so SQLite -> PostgreSQL is a table copy,
  done by `pms-migrate` (below). PostgreSQL -> SQLite (a server pharmacy back to one PC) has no
  tool yet.
- Prerequisites, in order (money is stored as pesewas since 1.3.0): `DB_CLIENT` config and a
  small SQL dialect helper, CI running the API tests on SQLite and PostgreSQL, then server/client
  modes, then outbox sync and the cloud edition.

Owner's decisions (2026-12-02):

- **PostgreSQL groundwork comes first**, before LAN. Done: the database is chosen by
  `DB_CLIENT` (`sqlite` or `postgres`) with `DB_PATH` / `DATABASE_URL`, not `NODE_ENV`; the
  MySQL profiles are gone; `backend/src/db/dialect.js` builds the SQL that differs. The
  PostgreSQL schema is one baseline generated from the 46 SQLite migrations
  (`backend/src/db/postgres/baseline.sql`: text dates, bigint money in pesewas, smallint 0/1
  yes/no columns, `lower()` indexes, a real `rowid` column for the newest-first lists), then
  the migrations after it, written for both. The API tests run on PostgreSQL too
  (`npm run test:postgres`, a CI job with a PostgreSQL 17 service container); it found and
  fixed the check-then-write routes that SQLite's one-at-a-time transactions had kept safe
  (row locks: refunds, supplier payments, opening a till, document counters). Backups,
  restores, safety copies and the attachments' backup track are the desktop app's (SQLite
  files) and stay SQLite-only (skipped on PostgreSQL, saying why). `pms-migrate`
  (`cd backend && DATABASE_URL=... npm run pms-migrate -- --from <backup>`) copies a desktop
  backup (or an encrypted copy, with `PMS_BACKUP_PASSWORD`) into an empty PostgreSQL database:
  the backup is updated on a copy first, everything is copied and read back in one
  transaction (row counts, a checksum of every row, money and stock totals), and a manifest
  records it. It doesn't copy sign-in sessions, photos and scans (files beside the database),
  or the licence's PC binding (the server needs its own activation), and refuses document
  numbers used twice before 1.2.0 (PostgreSQL's unique indexes have no room for them).
- **LAN** (after the groundwork): Professional and Enterprise only (a new plan feature, added
  in the admin platform's catalogue and Tier Configs). The main PC is the app itself, started
  with Windows and serving from the tray when its window is closed (no Windows service; the
  installer and updater stay as they are). When the other PCs can't reach it they stop and
  say so: no offline selling on LAN, so nothing is sold or numbered twice (offline selling
  belongs to the cloud edition's sync). All tills go through the main PC's one backend, so
  SQLite's journal mode needn't change for it.
- **A PC limit per plan** (2026-12-03, owner's choice over "no separate limit"): the admin
  platform has the `multiPc` feature ("Multi-PC (LAN)") and the plan's `maxPcs` ("Max PCs
  (LAN)", the main PC included; separate from licence activations: the other PCs don't
  activate the licence). Done in the admin platform (nesi-pharma-admin PR #11); the live plans
  have it since 2026-12-03 (Professional and Enterprise), and the recorded plans too.
- LAN, part 1 (backend): the main PC's certificate (self-signed ECDSA, pinned by the PCs),
  sharing on a second HTTPS listener (`network-sharing.json`, port 47821 unless changed),
  pairing with a code that is never sent (HMAC proofs over the certificate each side sees),
  the paired PCs (`paired_devices`) and the gate that lets only them through, with the plan's
  `multiPc` and `maxPcs` and the same version as the main PC; backups and the licence's
  activation stay on the main PC.
- LAN, part 2 (the main PC): Settings > Other PCs (LAN) turns sharing on and off (port, the
  addresses to type, the certificate), pairs a PC with a code (countdown, Cancel) and renames
  or removes the paired PCs, within the plan's PC limit. While this PC serves the other PCs
  (sharing on and the plan has Multi-PC), closing the window leaves Adurofie in the tray
  (shown once: "still running"), the tray's Quit and File > Exit warn that the other PCs stop,
  and Adurofie starts with Windows (`--hidden`: in the tray, no splash or window). Installed
  copies only: a test copy never touches Windows' start list. The real-app test covers it on
  Professional. Known
  limits: a plan dropping Multi-PC is seen by the tray at the next start (the backend's gate
  stops the PCs at once); uninstalling leaves the start entry until Windows drops it (it points
  at a missing file).
- LAN, part 3 (the other PCs): the first-run wizard's "Connect to the main PC" pairs a PC with
  the address and code the main PC shows (Settings > Main PC (LAN) pairs again or stops). Such
  a PC starts no backend: the window talks to a proxy in Electron (`electron/tillProxy.js`,
  127.0.0.1, the page's client token), which forwards to the main PC over HTTPS pinned to the
  certificate it was paired with, with its device token (DPAPI-encrypted in `main-pc.json`).
  It checks the main PC every 15 seconds (every 3 while there's a problem, and after any request
  that found one) and covers the window, keeping the page underneath, while it can't be reached
  or no longer accepts this PC (removed, another certificate, the plan without Multi-PC,
  another version: Check for Updates). Backups and the licence's activation are hidden there.
  The real-app test pairs a second test copy, sells through it, stops sharing and removes it.
  Known limits: the other PCs find the main PC by the address typed (mDNS discovery can come
  later; a main PC whose address changes needs a fixed address in the router, or pairing
  again); a PC that stopped using the main PC keeps the empty database its wizard made;
  Windows' firewall may ask on the main PC when sharing first starts, and the other PCs can't
  reach it until it is allowed (an installer rule could come later).

Owner's decisions (2026-12-03), after LAN:

- **Release LAN first** (1.7.0), then start the cloud edition.
- **Cloud: branches keep selling offline and sync.** Each branch keeps its own data on its
  main PC (with LAN tills if it has any) and sends its changes to the cloud when it is online,
  through the outbox. Chosen over branch PCs working on the cloud's data directly and stopping
  when the internet drops.
- **Cloud: Enterprise only**, through a new plan feature that the owner adds in the admin
  platform's catalogue and Tier Configs, as with Multi-PC. Professional's branches then share
  one shop's network.

Owner's decisions (2026-12-04), the cloud design:

- ~~One shared database for every pharmacy~~: replaced on 2026-12-07 by a database per
  pharmacy (below).
- **Hosting: compare quotes when going live.** Until then it is built and tested on a local
  PostgreSQL.
- **Products and pack sizes are changed once, online, for every branch; each branch sets the
  selling prices of its own stock.** Batch prices are already per branch; pack prices are per
  product today, so they get a price per branch.
- The plan, five phases: (1) branch codes in document numbers, per-branch pack prices;
  (2) a database per pharmacy on the cloud (below); (3) the outbox, sync, and which data goes
  where; (4) the owner's online view and reports across branches; (5) the admin platform,
  hosting, tests, release.
- **Branch codes** (phase 1, done): optional, so a one-PC or LAN pharmacy keeps SL-2026-0001;
  once a branch has one, every kind of document it numbers carries it (SL-ACC-2026-0001, a
  series of its own from 0001; documents numbered per organization take the code of the
  branch they are made in). 2 to 5 letters or digits starting with a letter, different for
  each branch of a pharmacy, suggested from the branch's name (Accra Central: ACC). An
  administrator can change it until a number carries it; then it stays (printed numbers
  never change). A branch needs one before it joins the cloud. Set on Settings > Pharmacy
  Info for the PC's own branch: the app has no Branches screen yet.
- **Pack prices per branch** (phase 1, done; owner's decisions 2026-12-04): a pack keeps one
  price for the whole pharmacy (or none: size x the batch's price), and a branch can set its
  own, which replaces it at that branch only, so a pharmacy with one branch sees no change.
  Set on the product form ("Price at <branch>" beside each pack's price, for the user's own
  branch, shown only with more than one branch). The product import's pack price columns
  keep setting the pharmacy's price. This finishes phase 1.

Owner's decisions (2026-12-07), phase 2:

- **A database per pharmacy on the cloud** (replacing the shared database of 2026-12-04). A
  shared database needed a pharmacy column on 21 more tables, and migrations run on the desktop
  app's SQLite too (the schemas must match), so every desktop database would have carried it.
  With a database each:
  - the desktop tiers don't change;
  - no row-level security is needed: a mistake in a query can't reach another pharmacy;
  - each database holds one pharmacy as on the desktop, so the licence, settings and
    `database_info` work as they do;
  - one pharmacy is restored, exported or removed on its own.
  The costs: each update migrates every pharmacy's database, one after another; each database
  needs its own connections (opened as needed and closed when idle, then a connection pooler
  beyond a few hundred pharmacies); figures across every pharmacy need a query per database.
- **Cloud sign-in: a pharmacy code plus username and password.** The code is chosen when the
  pharmacy joins the cloud and is unique there; usernames stay unique within a pharmacy only.
  Desktop and LAN sign-in don't change.
- **Each pharmacy's plan on the cloud comes from its main PC's signed licence**, copied when it
  joins and then sent with each sync. The cloud checks it was signed for that pharmacy's
  licence key and that its lease hasn't ended, but not which PC: pharmacies can't edit the
  cloud's database. The admin platform doesn't change.
- **Phase 2, the steps:**
  1. Records a request names are the pharmacy's own (done, below). Still worth having with a
     database each: it keeps a pharmacy's branches apart, and costs little.
  2. A small directory database listing each pharmacy (its code, its database, its state), and
     the server opening the right pharmacy's database for each request (done, below: by the
     pharmacy code; by the device at sync comes with sync, phase 3).
  3. Adding a pharmacy (a new database, its backup copied in with `pms-migrate`, which already
     copies into an empty database) and migrating every pharmacy's database at each update
     (with the money and document number checks the desktop runs at each start). Done, below.
  4. Cloud sign-in with the pharmacy code, and each pharmacy's plan from its main PC's licence
     (a licence signed for another PC counts there). No first-run wizard on the cloud, and no
     backups or PC licence check there: those are about one PC's database file. Done, below.
     This finishes phase 2.
- **Records a request names** (phase 2 step 1, done, `backend/src/services/ownRecords.js`):
  - The gaps were held carts changed or deleted by id without checking whose they were, an
    admin's cart cleanup reaching every pharmacy, and purchase orders, goods receipts,
    supplier invoices, prescriptions and products saving another pharmacy's supplier,
    product, purchase order or its lines, goods receipt or its lines, customer or category.
  - A goods receipt against another pharmacy's order would have changed that order when
    posted.
  - `backend/test/pharmacyScope.test.js` gives a second pharmacy a record of every kind and
    tries every route that takes an id, every list and those writes.
- **The directory and each request's database** (phase 2 step 2, done; `backend/src/cloud.js`,
  `npm run cloud` in `backend/`):
  - The cloud server is `DB_CLIENT=postgres` with `PHARMACY_DIRECTORY_URL`, the directory
    database. It lists each pharmacy: its code, name, organization, database and state (active
    or suspended). Each pharmacy's database is on the same server.
  - Each request sends its pharmacy code and runs on that pharmacy's database only; another
    pharmacy's session is unknown there. A database is opened at its first request and closed
    after 10 minutes unused.
  - It serves the desktop app's API, without backups, the shop network and the first-run
    wizard.
  - Each pharmacy's photos and scans are in a folder of its own on the cloud (phase 5, done).
- **Adding a pharmacy and updating every pharmacy's database** (phase 2 step 3, done;
  `backend/src/services/cloudPharmacies.js`, `npm run cloud:pharmacy` in `backend/`):
  - `add --code <code> --from <backup>`: a new database for the pharmacy (`pharmacy_<code>`),
    its desktop backup copied in and checked by `pms-migrate`, and only then listed in the
    directory, so a code never opens a half-made database. If anything fails, the new database
    is removed. Refused: a code taken, a database of that name already on the server (left as
    it is), a backup of more than one pharmacy, and an active branch without a code (owner's
    decision 2026-12-04: a branch needs one before it joins the cloud).
  - `list`, `suspend`, `activate`, and `update` (every pharmacy's database to this version).
    The admin platform does list, suspend and activate too since phase 5 (below); `add` and
    `update` stay on the command line.
  - At each start, once it listens, the server brings every pharmacy's database up to this
    version one after another, with the money check the desktop runs; a pharmacy's request
    that comes first does its own. A pharmacy whose database can't be updated or checked is
    refused (503) and tried again at its next request; the others go on.
  - Photos and scans aren't copied (pms-migrate counts them): a joined PC sends them with
    sync (phase 5, done).
- **Cloud sign-in and each pharmacy's plan** (phase 2 step 4, done):
  - The app runs in a browser on the cloud: `npm run build:cloud` (at the top of the
    repository) builds it into `dist-cloud/`, and the cloud server serves it at `/`
    (`CLOUD_WEB_DIR` names another folder), so the API is on the same address.
  - The app's first request, the setup status, tells it it is on the cloud. Its sign-in then
    asks for the pharmacy code above the username and password, starting with the code this
    browser used last, and every request after sends it. A code that can't be one is refused
    before anything is sent; one no pharmacy has, or a suspended pharmacy, gets the server's
    answer.
  - No first-run wizard there: its routes answer that a pharmacy joins from its main PC's
    backup.
  - Each pharmacy's plan is its main PC's licence, copied with its backup: it counts on the
    cloud while its lease runs (60 days after the main PC's last licence check), whichever PC
    it was signed for, and still only for its own licence key. A lease that ended, or a licence
    that can't be checked, is the free plan there, as on a PC. `add` says which plan the
    pharmacy gets.
  - Activating, deactivating and checking the licence stay on the main PC: the cloud refuses
    them, and its licence check answers at once that the main PC does it. Settings there has
    no Backup & Restore or LAN tab, and its License tab says the licence is the main PC's and
    until when it counts.
  - Since phase 3 step 3, each batch of changes from the main PC carries its renewed licence,
    so the cloud's copy is renewed while the PC sends (at least hourly). A PC that stops
    sending leaves the plan there until that lease ends.

Owner's decisions (2026-12-07), phase 3 (sync):

- **Joining the cloud: with an invite code.** Adurofie makes the code (on the admin platform
  since phase 5, or a command); the owner types it in Settings > Cloud on the main PC, which sends its
  data and starts syncing at once, so nothing sold in between is missed. It also needs the
  Enterprise plan's cloud feature. Chosen over any PC with that feature joining by itself.
- **Customers, suppliers and staff accounts are changed at any branch, offline too.** When two
  places change the same one, the later change wins. Chosen over changing them online only.
- **Products, pack sizes and categories are changed on a branch's PC while it is online**: each
  change goes to the cloud first, and from there to every branch; while the PC can't reach the
  cloud those screens are locked, saying why. Chosen over changing them on the cloud only.
  How (2026-12-08): the PC passes the change to the cloud, which checks and saves it (unique
  barcodes, the plan's product limit), then the PC fetches it back, so one place decides; the
  pharmacy's settings go the same way. Chosen over the PC saving it and sending it at once.
- **A branch's sales, stock and cash are made in one place only**: its PC once it has one (the
  cloud keeps a copy for the owner's view, phase 4), the cloud while it has none. Chosen over
  both, which would mean merging stock changed in two places.
- Also part of the design: each branch's PC activates the pharmacy's licence key as today
  (Enterprise has no limit on activations); a new branch's PC starts with an empty database and
  gets the pharmacy's data from the cloud (a database used on its own before isn't merged in).
- **Phase 3, the steps:**
  1. Recording every change, in the same transaction (the outbox). Done, below.
  2. Joining with an invite code: the cloud's invites and the PCs it knows (a device token
     picks the pharmacy's database, beside the pharmacy code), Settings > Cloud on the main
     PC sending its data, the plan's cloud feature. Done, below.
  3. Sending a PC's changes up, in order and only once, with its licence; the cloud checks
     each change is the PC's to make and works out supplier balances from every branch.
     Done, below.
  4. Fetching the cloud's changes on each PC, and products, packs and categories changed from a
     PC through the cloud; recall holds made by each branch on its own batches. Done, below:
     fetching, the recall holds and the cloud leaving each branch's records to its PC, then
     products, packs, categories, branches, recalls and the pharmacy's settings saved on the
     cloud first (owner's decision 2026-12-08, above).
  5. A new branch's PC joining from the cloud (the cloud's Branches screen, a code for the
     branch, the first-run wizard). Done, below: the cloud's side, then the PC's.
- **Recording every change** (phase 3 step 1, done; `backend/src/sync/`, migration 050):
  - Every table is listed with the way it syncs: a branch's own records (up from its PC
    only), shared and changed anywhere (both ways), shared and changed online only (down to
    every PC), or the PC's own (never: sign-in sessions, the licence activation, backups, the
    shop network's PCs, document counters, alerts, held sales, supplier balances). A new table
    can't be left out: a test fails.
  - Triggers on each synced table add a row to `sync_outbox` in the same transaction as the
    change (the table, the row's key, upsert or delete; the row itself is read when it is
    sent), so whatever writes, the change and its record are saved together. A PC's own
    sign-in counters aren't changes.
  - A PC records nothing until it joins the cloud (step 2): the desktop app works as before.
    Every pharmacy's database on the cloud records, and names the PC whose changes it saved,
    so they aren't sent back to it. Neither side records what its migrations change (each side
    runs them), nor what came from elsewhere.
  - The triggers are made again at each start, from the tables as they are then.
- **Joining with an invite code** (phase 3 step 2, done; `backend/src/services/cloudLink.js` on
  the main PC, `cloudJoin.js` on the cloud):
  - Adurofie makes an invite for a pharmacy code (on the admin platform since phase 5, or
    `npm run cloud:pharmacy -- invite --code <code>`). It is used once, runs out after 7
    days, and only its fingerprint is kept, so the cloud's records alone can't be used to
    join. A new invite for the same code replaces the last.
  - On the main PC, Settings > Cloud asks for the code and shows which pharmacy code it joins
    as before anything is sent. Joining needs the plan's Cloud Sync and a code on every branch.
  - The data is copied and, in the same moment, the PC starts recording every change, so
    nothing sold while the copy is sent is missed. The cloud adds the pharmacy only if the main
    PC's licence includes Cloud Sync, and gives the PC its device token in the same step.
  - If the cloud refuses, nothing was added and the PC stops recording. If no answer comes,
    the PC can't tell whether it joined: it keeps recording, and Try Again either gets its
    token (it had joined) or sends a new copy (it hadn't). The owner can also stop joining.
  - The token is kept beside the database, never in it, so a backup carries none. Sync
    requests send it; the cloud knows each PC and the branches it writes for.
  - A joined PC always records: starting up turns recording back on whatever the data says.
    Restoring a backup there is refused since step 3 (below).
  - Installed apps have no cloud address until the cloud is hosted (phase 5): Settings > Cloud
    says it isn't open yet. Plan feature `cloudSync` ("Cloud Sync"): Enterprise only, in the
    admin platform's catalogue and the recorded plans since 2026-12-08.
  - Photos and scans go with sync since phase 5 (below).
- **Sending a PC's changes up** (phase 3 step 3, done; `backend/src/services/cloudSync.js` on
  the PC, `syncPush.js` on the cloud, migration 051). Owner's decisions (2026-12-08):
  - **Restores are refused on a joined (or joining) PC.** The cloud has newer data than any
    backup; Settings > Backup & Restore says so, and backups are still made. Only the restore
    when the app can't start remains; after it the PC stops sending (its data no longer
    matches the cloud's) until Adurofie support looks at it.
  - **A change the cloud refuses is skipped and recorded**, and the rest of the batch goes in.
    Settings > Cloud on the PC shows how many were refused; the cloud keeps each one with the
    row as sent, for Adurofie support.
  - How it works: every 15 seconds while there are changes (and at least hourly without, so
    the cloud's licence is renewed), the PC sends up to 500, each row once as it is now (a row
    gone is a delete), with its signed licence and the name of its last migration. The cloud
    answers up to which change it has them, and only those leave the PC's outbox; a batch sent
    twice is taken once. No answer keeps everything and tries again after 30 s, 1, 2, then 5
    minutes. Send Now in Settings > Cloud sends at once.
  - The cloud refuses a batch while the plan lacks Cloud Sync, or from a version newer than its
    own (the PC waits until the cloud is updated). It checks each change: a branch's records
    only from a PC that writes for that branch (also the row it replaces, and a line's
    document); values its columns can hold; the pharmacy's own rows. Settings each PC keeps for
    itself are left out on both sides.
  - Customers, suppliers and staff (and what a PC still saves itself of the records changed
    online, such as its licence's tier on the pharmacy: since step 4 its screens save those on
    the cloud first): the later change wins, by when it was made on the PC, its clock
    corrected by the time it sent. An older change is skipped, not refused.
  - Supplier balances aren't synced: the cloud works out those of the suppliers a batch touched
    from every branch's invoices and payments.
  - A PC stops sending (Settings > Cloud says why) when its data was restored from a backup
    (each copy the cloud got carries a join id, and the data keeps how far the cloud has its
    changes, as does the link), or when the cloud no longer knows its token. Since phase 5 a
    stopped PC tells the cloud why, and starting again is taking the cloud's copy (step 3,
    done).
  - The cloud's record of changes is pruned every hour (done, `backend/src/services/outboxPruning.js`):
    of the records that come down, each row keeps, for each PC and for the cloud's own pages,
    its latest change (fetching needs it) and its newest by when it was made (the later change
    wins by it); a branch's records keep none, since nothing on the cloud reads them. Only
    changes whose saving has ended are looked at, in short batches.
  - The cloud refuses web changes to a branch's records once that branch has a PC since step 4
    (below).
- **Fetching the cloud's changes** (phase 3 step 4, first part, done; `backend/src/services/cloudFetch.js`
  on the PC, `syncPull.js` on the cloud, migration 052):
  - After each send (every 15 seconds), the PC fetches up to 500 of the changes made elsewhere:
    customers, suppliers, staff and store credit changed on the cloud or at another branch,
    and products, packs, categories and the pharmacy's details and settings. Never a branch's
    own records, never the PC's own changes back, and never the settings each PC keeps for
    itself. A full answer is followed by the next at once. Sync Now in Settings > Cloud sends
    and fetches at once; Settings > Cloud shows when the last changes were received.
  - In order, none skipped: the cloud saves several things at once, so it hands out only
    changes whose saving has ended, in the order they were saved. A very long save anywhere on
    the cloud (a pharmacy joining) delays every pharmacy's changes until it ends.
  - The PC saves each batch in one go, without recording it (so it isn't sent back), and moves
    on only once it is saved. A row the PC changed after the cloud did, and hasn't sent yet,
    keeps the PC's change, which goes up and wins there too. A change the PC can't save is
    skipped and kept for Adurofie support, and Settings > Cloud counts them; the rest go in.
    Columns the PC doesn't have (a cloud newer than the PC) are left out; its sign-in counters
    stay its own.
  - What follows a change is done by the PC and sent up as its own: a recall that reaches it
    holds its batches of that batch number, and when the recall comes back closed with its
    batches released, it releases them; a pack removed takes the PC's branch prices of it
    along; staff deactivated or given a new password elsewhere are signed out.
  - The cloud leaves each branch's sales, stock and cash to the branch's PC: once a branch has
    a PC (from the moment it joins), the cloud's own pages can't change those records ("this
    branch has its own PC: make this change there"); its audit log, approvals and feedback
    are still written there. A recall recorded on the cloud holds only the batches of branches
    without a PC, and closing it releases only theirs; removing a pack on the cloud keeps the
    branch prices of branches with a PC (their PCs remove them).
  - Two gaps of this first part went with the second (below): recalls are numbered by the
    cloud only, and a shared setting is saved there only, so two places can no longer number
    a recall the same way or make two rows of one setting.
- **Products, packs, categories and settings saved on the cloud first** (phase 3 step 4,
  second part, done; `backend/src/services/cloudFirst.js` on the PC, `routes/pcChanges.js` on
  the cloud; owner's decision of 2026-12-08):
  - On a joined PC, adding, changing or removing a product (its packs and barcode), a
    category, a branch, the pharmacy's details or a shared setting, and recording or closing
    a recall, is passed to the cloud as the signed-in user. The cloud checks and saves it with
    the same rules as its own pages (unique barcodes, the plan's limits, that user's
    permissions; it numbers every recall), and the PC fetches it back before the screen gets
    the answer, usually within a second. A change that takes longer still comes with the next
    sync, and the screen says so.
  - While the PC can't reach the cloud, or has stopped syncing, these changes are refused and
    nothing is saved: the Products, Recalls and Settings (Pharmacy Info, System) screens say
    why and keep their Save buttons off. Selling, stock, customers, suppliers and staff work
    as before, offline too.
  - What is the branch's own stays on its PC and goes up as its change: the pack prices of the
    user's branch (saved once the product is back) and the opening stock of Import CSV (the
    file's new products go to the cloud first, then the same file adds the stock here; a file
    of products the PC already has adds its stock at once, offline too). So does each PC's own
    plan (Settings > Features), and a recall's holds on the PC's batches, made when the recall
    comes back.
  - The audit log entry of such a change is the cloud's (where it was made); the PC adds its
    own for what it saves itself (its branch's pack prices, the import's stock, recall holds).
  - A PC that hasn't joined, or is still joining, saves everything itself as before.

Owner's decisions (2026-12-08), phase 3 step 5 (a new branch's PC joining from the cloud):

- **The code comes from the cloud's Settings > Branches**: an administrator makes it for one
  branch; it works once and runs out after 24 hours. The new PC's first-run wizard asks for the
  pharmacy code and that code. Chosen over Adurofie making it with a command.
- **On a branch's PC, every write goes to the PC's branch, whoever signs in**: an administrator
  from head office selling there sells for that branch, and can't choose another branch there.
  Chosen over keeping staff of other branches from signing in.
- **Only a branch without a PC can get one.** A branch the main PC writes for (every branch it
  had when it joined) keeps it; moving a branch off the main PC is a later step. Chosen over
  handing it over now.
- **The new PC's licence is activated after joining**, in Settings > License, as on any PC: the
  pharmacy's key (Enterprise has no limit on activations). Its changes wait on the PC until
  then. Chosen over asking for the key in the wizard.
- **A new branch's PC: the cloud's side** (phase 3 step 5, first part, done;
  `backend/src/services/branchJoin.js`, `firstCopy.js`):
  - The cloud's Settings > Branches lists the pharmacy's branches with each one's PC (and when
    it was last heard from) and adds or changes branches. "Set Up a PC" makes the code for an
    active branch that has its code for document numbers and no PC, while the plan has Cloud
    Sync; it is shown once, with the pharmacy code and what to do on the new PC, and only its
    fingerprint is kept. A new code replaces one not yet used.
  - The new PC checks the two codes (the cloud says which pharmacy and branch they join), then
    joins: from that moment the cloud's own pages can't change the branch's sales, stock and
    cash, and the PC gets its device token, writing for that branch only. If the answer never
    arrives, the same code gives that PC its token again, until it has used one.
  - With its token the PC fetches its first copy: every shared record (customers, suppliers,
    staff, products, packs, categories, branches, recalls, the pharmacy's details and
    settings, less each PC's own settings), the branch's own records (a branch that worked on
    the cloud brings its stock, sales and cash) and the branch's document counters, so no
    number already given is given again, and where its fetching goes on from. A page that
    was still saving the branch's records when the PC joined is waited for (up to a minute,
    then the PC tries again), so nothing the cloud saved for the branch is missed. A long copy
    holds back every pharmacy's fetching until it ends, as a join's upload does.
- **A new branch's PC: the PC's side** (phase 3 step 5, second part, done;
  `backend/src/services/branchPcSetup.js`, `firstCopySave.js`, the wizard's
  `src/components/setup/CloudJoinForm.jsx`):
  - The first-run wizard offers "Join your pharmacy's cloud" once the app has the cloud's
    address (none in installed apps until the cloud is hosted, phase 5). It asks for the
    pharmacy code and the PC code, says which pharmacy and branch they join before anything
    changes, then joins and copies the pharmacy's data to the PC.
  - The copy is fetched whole and checked against its end before anything is saved, then saved
    in one go, with the PC's record of changes turned on in the same moment, so nothing done on
    the PC afterwards is missed and nothing from the cloud is sent back. Columns and tables the
    PC doesn't have (a cloud newer than the PC) are left out. Supplier balances are worked out
    from the invoices copied.
  - The device token is kept only once the cloud's answer has arrived; a join whose answer was
    lost asks the cloud again (the same code gives that PC its token again). A copy that didn't
    arrive (the connection dropped, the cloud busy) leaves the PC empty, and the wizard offers
    to copy it again or stop joining. Stopping doesn't tell the cloud: Adurofie support frees
    the PC on the admin platform (phase 5 step 3) before another PC joins for the branch. Setting up a new pharmacy or restoring a backup
    is refused meanwhile.
  - On the branch's PC everyone works in its branch, whatever their own (decision above):
    sign-in tells the app the PC's branch, every write goes to it, and naming another branch is
    refused, an administrator's too.
  - Then users sign in with their usual accounts, and an administrator activates the pharmacy's
    licence in Settings > License; until then the PC is on the free plan and its changes wait.

Owner's decisions (2026-12-09), phase 4 (the owner's online view and reports across branches):

- **Every branch together on the cloud only.** The owner signs in to the cloud's pages with the
  pharmacy code; each branch's PC keeps only its own branch's records, and nothing more is sent
  down to the main PC. Chosen over also showing every branch on the main PC.
- **Who: administrators, and users given a new permission**, "See Every Branch's Reports"
  (`reports.view_all_branches`, administrators by default), which the owner can give an
  accountant or an area manager on the Users page. Chosen over administrators only.
- **First: a branch picker with "All branches" on the Dashboard and Reports** (every branch
  added up), **and a Branches report** comparing them: each branch's sales, refunds, profit,
  stock value, low stock, open tills, and when its PC last sent its figures.
- **Lists stay one branch at a time** (Sales History, Inventory, Cash Reconciliation and the
  others): the same picker chooses the branch; "All branches" is only for the Dashboard and
  Reports, where figures add up. Chosen over every branch in the lists too.
- Phase 4, the steps: (1) the permission, every branch added up and the picker on the Dashboard
  and Reports; (2) the Branches report; (3) the picker on the lists.
- **Every branch on the Dashboard and Reports** (phase 4 step 1, done;
  `backend/src/services/reportAccess.js`, `src/hooks/useReportBranch.js`):
  - On the cloud, an administrator or a user with the new permission sees a Branch picker on
    the Dashboard and Reports of a pharmacy with more than one active branch. It opens on All
    branches (every branch's sales, refunds, stock and charts added up; the Dashboard's recent
    sales name their branch) and keeps the branch chosen for the next visit. On All branches,
    stock levels are the pharmacy's whole stock against each product's reorder level; a
    branch's own shortages show when that branch is chosen (and in the Branches report, step 2).
  - The permission also lets its holders look at another branch through the lists' reads
    (`?branch_id=`), as administrators could; the lists' picker is step 3. Every branch at once
    is refused on a list. Changing another branch's records stays the administrators' (and on a
    branch's PC, nobody's).
  - Desktop PCs show no picker: a branch's PC holds only its own branch's records.
- **The Branches report** (phase 4 step 2, done; `backend/src/services/branchesReport.js`,
  `GET /reports/branches`, `src/components/reports/BranchesReport.jsx`):
  - On the cloud, the same users see a Branches tab first on Reports: every active branch side
    by side for the period, with a row adding them up. Each branch's sales, gross, refunds and
    net, its profit and margin (with "View Financial Reports"), its sellable stock at selling
    price (and at cost, for those who may see costs), how many products are low or out of stock
    at that branch, and its open tills. Each figure equals what that branch's own reports show.
  - Each branch says who keeps its figures: its PC, and how long ago the cloud last heard from
    it, or "Works on the cloud" for a branch without a PC. A PC not heard from for over an hour
    is marked and named above the table (its latest sales may not be there yet: no internet,
    Adurofie closed there, or its licence not activated).
  - Choosing a branch's name shows that branch's own reports (the picker moves to it).
  - It needs the plan's Cloud Sync (as everything on the cloud).
- **The branch picker on the lists** (phase 4 step 3, done; `src/hooks/useListBranch.js`):
  - On the cloud, the same users get a Branch picker on Sales History, Inventory, Stock History,
    Cash Reconciliation, Expiry Alerts, Low Stock Alerts, Purchase Orders, Goods Receiving,
    Supplier Invoices, Accounts Payable (the aging and the returns to suppliers), Prescriptions,
    Expenses and Stock Take: one branch at a time, their own by
    default (marked "yours"), the choice shared by the lists and kept for the next visit (the
    Dashboard and Reports keep theirs).
  - While another branch is shown the page only shows: refunds, adding, adjusting and holding
    stock, the user's own till, closing and reviewing tills, and disposing, discounting or
    returning expiring stock are hidden, with a line saying changes are made at that branch.
  - A receipt of another branch's sale and another branch's tills now open to those users (as
    their lists did); before, another branch's tills opened to anyone allowed to see every till
    of their own branch.
  - The purchasing cards (`/purchase-orders/statistics`, `/goods-receipts/statistics`,
    `/supplier-invoices/statistics`) and the variance report follow the lists' branch rule;
    before, they took any branch of the pharmacy asked for, and the order and invoice cards
    added up every branch. Another branch's stock take opens to look at for those users.
  - One record follows the same rules (done after the picker): a purchase order, goods
    receipt, supplier invoice, return to a supplier, prescription (and its scans), refund or
    stock batch opens in the user's own branch, or any branch for users who see every branch
    (404 otherwise); approving, editing, sending, cancelling, posting, invoicing, paying,
    voiding and applying credit to them, and changing a prescription or its scans, are made in
    its branch, another one by an admin only (403 `BRANCH_FORBIDDEN`). Goods are received
    against an order of the same branch and invoiced in the receipt's branch. The orders
    waiting to be received and the supplier payments list follow the lists' rule. Dispensing a
    prescription at the till was left as it is until the owner decided (below).
- **A prescription is dispensed only at the branch that recorded it** (done; owner's decision
  2026-12-11, not yet reviewed by a pharmacist). `POST /sales` found the prescription by
  pharmacy only, so on one database (one PC, a shop network's main PC, the cloud's pages) any
  branch's till could dispense any branch's prescription, while between branch PCs it never
  could (a prescription is its branch's record in sync). Now another branch's till is
  refused, an admin's too (409 `PRESCRIPTION_OTHER_BRANCH`, naming the branch that recorded
  it), and the till says so when Dispense opens it, before filling the cart. Reasons: branches
  sell offline, so only the prescription's own branch knows what is left, and two branches
  dispensing it at once could hand out more than was prescribed (medicine handed over can't
  be taken back); it is how sync already works; the dispensing record (who sold, who checked)
  stays in one branch's books. The patient isn't stuck: the other branch records the paper
  prescription itself, which loses the check of what is left across branches. Later, if
  wanted: a recorded move of a prescription to another branch (what is left goes with it, so
  only one branch can dispense it at a time).
- **Photos and scans go with sync** (phase 5, done; `backend/src/services/cloudFiles.js` on a
  PC, `syncFiles.js` on the cloud). An attachment's row synced like any other, but its picture
  is a file beside the database, so the cloud showed "not here" for every photo and scan:
  - A PC sends the files a batch of changes names before the batch, those the cloud lacks, so
    a record never reaches the cloud before its picture. No answer keeps the batch on the PC; a
    file the cloud refuses, or one the PC lost before it joined, doesn't hold up the rest.
  - The photos a PC had when it joined go a few at a time after each sync until all are there.
  - Each PC fetches the pictures of the records it holds: product photos and the receipt logo
    at every PC, a prescription's scans only at its own branch's PCs (prescriptions never go to
    another branch). One the cloud is still waiting for is asked for again an hour later.
  - Each pharmacy has its own folder on the cloud. A picture still on its way says "Not here
    yet" (it comes with the next sync), and Settings > Cloud shows how they are going.

Owner's decisions (2026-12-10), phase 5 step 2 (the admin platform's link to the cloud; every
recommendation accepted):

- The admin platform takes over the command line's list, invite, invites, devices, suspend and
  activate: a Cloud section on each pharmacy's page and a Cloud page listing every cloud
  pharmacy. Adding a pharmacy from a backup file and updating the databases stay on the
  command line (invites replaced the first; the cloud does the second at every start).
- The admin platform's SERVER calls the cloud; a browser never does. Each command is signed
  with a key pair of its own (not the licence key): the private key on the admin platform's
  server, the public key on the cloud, so reading the cloud's settings can't send commands.
  Each carries its time and a once-only number: refused if older than 5 minutes or seen. Each
  names the admin user; the cloud records every command, and the admin platform's audit log too.
- The cloud's directory is the only record of the cloud's pharmacies: the admin platform keeps
  no copy (its database doesn't change) and reads it live, saying so when it can't.
- An invite is made from a pharmacy's page for one of its licences: the main PC joins only with
  that licence, and one admin platform pharmacy has at most one pharmacy on the cloud.
- Making invites and suspending need the admin platform's Admin role, looking Support.
- The pharmacy code is suggested from the pharmacy's name and can be changed.
- Suspending a pharmacy in the admin platform doesn't cut its cloud access at once: "Suspend on
  the cloud" is its own action (for urgent cases); a downgraded licence already loses Cloud Sync
  after 14 days.
- The admin platform gets two optional settings, the cloud's address and its private key;
  without them its Cloud pages say no cloud is set up.

- **The cloud's side of the admin platform's link** (phase 5 step 2, part 1, done;
  `backend/src/routes/cloudAdmin.js`, `services/adminCommands.js`, directory migration 004):
  - `/api/v1/admin` on the cloud takes only commands signed with a key in
    `ADMIN_COMMAND_PUBLIC_KEYS` (several allowed, so a new key can be added first), for that
    request (method, path, body), signed within 5 minutes of the cloud's time, once each. A
    cloud without the setting takes none (503 `ADMIN_LINK_OFF`).
  - Commands: check the link (`/hello`), list the pharmacies (state, PCs and when last seen,
    how its database last updated), one pharmacy with its PCs and their branches, suspend and
    allow again, list and make invites, and suggest a free code from a name.
  - Invites from the admin platform name its pharmacy and licence. The main PC sends its
    licence's id when it checks the code, so another licence is refused before its data goes,
    and the join checks the licence in the data again. A new invite for the pharmacy replaces
    its earlier ones; another pharmacy's waiting invite keeps its code (409 `CODE_INVITED`).
  - Every command is recorded in the directory (`admin_commands`: who, what, when, the
    answer); `npm run cloud:pharmacy -- commands` lists them.
  - Part 2, the admin platform's side (nesi-pharma-admin): done, its Cloud page and each
    pharmacy's Cloud section.

Owner's decisions (2026-12-10), phase 5 step 3 (support's actions; every recommendation
accepted):

- **Freeing a PC**: "Free this PC" in the admin platform, for its Admin role, after a
  confirmation naming the PC's branches and when it was last seen. Any PC, the main PC too (a
  dead main PC is the likeliest case). The cloud stops its token at once and its branches have
  no PC: the cloud's own pages write their sales, stock and cash again, and the cloud's
  Settings > Branches can set up a new PC for each. What the PC never sent stays on it.
- **A PC restored from a backup starts again by taking the cloud's copy**: its shared records
  and its branches' records are replaced by the cloud's (the newest), keeping what is its own
  (its licence, its shop network PCs, its backups and its own settings), after a safety copy of
  the whole database. Changes made on it after the restore that never reached the cloud are
  not sent (they are in that safety copy). Chosen over sending its data up as it is (numbers
  given twice, older data over newer).
- **The pharmacy's admin starts it on that PC** (Settings > Cloud, "Take the Cloud's Copy",
  after a confirmation saying what is lost), without a step by support, who sees on the admin
  platform that the PC stopped and why.
- **A PC the cloud no longer knows can join again** from Settings > Cloud with a new PC code
  from the cloud's Settings > Branches, then takes the cloud's copy the same way, without a
  new installation. A freed main PC comes back as one branch's PC.
- **A stopped PC still says why**, when it stops and every hour after, so the admin platform
  shows it ("Stopped: restored from a backup").
- Three PRs: freeing a PC and the stopped reports (here), the admin platform's PC states and
  Free button, then taking the cloud's copy and joining again (here).

- **Freeing a PC, and PCs saying they stopped** (phase 5 step 3, part 1, done;
  `backend/src/services/freePc.js`, `sync/branchPcs.js`, directory migration 005):
  - `POST /api/v1/admin/pharmacies/:code/pcs/:id/free` stops every token of the PC (`revoked_by`:
    the admin) and then removes its `sync_devices` row in the pharmacy's database, so its
    branches have no PC. A sync request already under way can't claim them again: what a sync
    request writes there and the freeing take the same lock on the PC, and the request checks
    its token once it has it (401 `DEVICE_NOT_LINKED`). Freeing again answers the same, and
    finishes a freeing whose second half failed.
  - A PC stopped because its data was restored tells the cloud (`POST /api/v1/sync/stopped`)
    when it stops and every hour after (every 5 minutes while that fails); the admin
    platform's PC list shows it, and the pharmacy list counts the stopped PCs. A PC that sends
    its changes again is no longer shown stopped. A 401 there turns the PC's stop into
    `DEVICE_NOT_LINKED`.
- **The admin platform's PC states and Free button** (part 2, done in nesi-pharma-admin): its
  Cloud page shows each PC syncing, stopped and why, freed by whom, or replaced by a new join,
  with Free for Admins.
- **Taking the cloud's copy, and joining again** (part 3, done; `backend/src/services/cloudCopy.js`,
  `firstCopySave.js` `replaceWithCloudCopy`, `routes/cloud.js`, Settings > Cloud):
  - A PC stopped because its data was restored has "Take the Cloud's Copy" in Settings > Cloud,
    after a confirmation that says what goes (the changes waiting are counted), what stays
    and where the safety copy is. It fetches the first copy whole with its token, makes a
    `pre-restore` safety copy (listed as "Before a restore"; none on PostgreSQL), then in ONE
    transaction empties every table the copy holds and fills it from the copy, keeping each
    PC's own settings, the users' sign-in counters, and every local table (licence, shop
    network PCs, sessions: nobody is signed out). Document counters only go up. The waiting
    changes are dropped; the next ones are numbered after the last the cloud took from it
    (`lastSeq`, new in the copy's start), and fetching goes on from the copy's cursor with a
    new join id. The cloud is told it syncs again (`POST /sync/stopped` with no code).
  - A PC the cloud no longer knows (freed, `DEVICE_NOT_LINKED`) asks for a PC code from the
    cloud's Settings > Branches instead: checked with its own pharmacy code, it says which
    branch the PC becomes, joins as that branch's PC (a freed main PC comes back as one
    branch's PC) and takes the copy the same way. If the copy fails after the join, the PC
    waits with `COPY_NEEDED` and Take the Cloud's Copy finishes it.
  - The cloud's lost-answer retry for a branch code (`/join/branch/again`) counts only the
    tokens that code gave, so a freed PC joining again can ask for its token again.
  - A copy put in before the app stopped, without the link written, is finished at the next
    start (`settleCloudCopy`, beside `settleBranchJoin`).
  - Tests: `test/cloudCopy.test.js` (a stand-in cloud, both databases), `branchJoin.test.js`
    (the cloud's side, PostgreSQL), `components/cloud/__tests__/CloudSettings.test.jsx`.
- **The whole cloud, end to end** (phase 5 step 4, done;
  `backend/test/cloudEndToEnd.test.js`, PostgreSQL, in CI's PostgreSQL job, about 40 s): the
  real cloud server and two real PCs (spawned backends, their own SQLite data) used as a
  pharmacy uses them, in nine steps that build on each other: the main PC joins with an
  invite; a branch added on the cloud gets its own PC from the first-run wizard (and the
  main PC's branch can't); each PC's sales go up in its own branch; a customer made at one
  branch and a product made on the cloud's pages come down; a product renamed on a PC is
  saved on the cloud first and reaches the other PC; a product photo crosses from one PC,
  through the cloud, to the other; the Branches report shows each branch's sales and PC; a
  PC restored from a backup stops, takes the cloud's copy (its later sale comes back, the
  next sale number follows) and syncs again; support frees the main PC, which joins again
  with a PC code as Main's PC. The same flows were also tried by hand on 2026-12-11, through
  the app's own Settings > Cloud screens, against a local cloud.
  - The admin platform's own pages were tried by hand on 2026-12-11 against a local cloud, on
    a database of their own with throwaway keys (the automated test calls the same services
    directly): a main PC activated its Enterprise licence through the platform, joined with an
    invite made on the pharmacy's page (the cloud recorded the platform's pharmacy and
    licence), the Cloud page listed the pharmacy and its PC, and Free stopped the PC at its
    next sync (`DEVICE_NOT_LINKED`, the cloud-first screens locked), with "Freed by" on the
    PC's row, an entry in the platform's audit log and every command in the cloud's log. To
    run it again: the platform's catalogue needs Cloud Sync on Enterprise (its seed doesn't
    add it), `CLOUD_URL` may be `http://` for a local address only, and the PC's
    `LICENSE_API_URL` must be that platform, so its licence is the invite's.
  - Known, small: once a pharmacy's last PC is freed, its row on the admin platform's Cloud
    page says Last seen "Not yet" (the cloud counts only linked PCs); a dash or "No PC" would
    read better.
  - Then step 5: hosting quotes, the cloud's address in the app (`electron/cloudServer.js`),
    release.
  - Step 5, first part (done, 2026-12-18): the proxy in front and limits on requests
    (`backend/src/middleware/requestLimits.js`; no Redis: one cloud process counts in its own
    memory, owner's question answered 2026-12-18). Set `TRUST_PROXY` on the host: `1` on
    Render, `loopback` behind Caddy on the same server; `/api/v1/health` answers the address
    it sees, which should be your own. Still to do: the host (the owner's choice between a VPS
    and Render, with quotes), its setup and backups, the address in the app and the CSP,
    the admin platform's `CLOUD_URL` and keys, release.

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
