# Adurofie PMS (Aduro Fie) - Desktop

Pharmacy management system for community pharmacies, by Nesisoft. Point of sale,
inventory with batches and expiry, prescriptions, customers, purchasing and goods
receiving, supplier invoices and payments, cash reconciliation, reports, users and
roles, audit trail and backups.

The desktop app is an Electron shell around a React frontend and a local Express +
SQLite backend. Licences are issued by the separate admin platform (`nesi-pharma-admin`).

## Setting up a development PC (Windows 10/11 x64)

1. Install the tools. Use **Node.js 22** (latest 22.x MSI from
   <https://nodejs.org/download/release/latest-v22.x/>), not a newer major: installer builds
   bundle Node 22 and stop if the build machine's major differs.

   ```powershell
   winget install --id Git.Git -e
   winget install --id GitHub.cli -e
   ```

2. Sign in to GitHub and set the commit identity (open a new terminal first):

   ```powershell
   gh auth login
   git config --global user.name "Anlimah"
   git config --global user.email "y.m.ratty7@gmail.com"
   ```

3. Clone both repos side by side, under a short path (long Windows paths break npm):

   ```powershell
   mkdir C:\dev\nesisoft; cd C:\dev\nesisoft
   gh repo clone Nesisoft/nesi-pharma
   gh repo clone Nesisoft/nesi-pharma-admin
   cd nesi-pharma
   npm ci
   npm run backend:install
   npm run test:run; cd backend; npm test; cd ..
   ```

4. To build installers, turn on **Developer Mode** (Settings > System > For developers):
   electron-builder's code-signing tools archive contains symlinks, which Windows only lets
   normal users create in Developer Mode.

The admin platform has its own setup (PostgreSQL and `server/.env`): see
`../nesi-pharma-admin/README.md`.

## Development

```bash
npm install
npm run backend:install
npm run electron:dev      # Vite dev server + Electron; the app starts its own backend
```

Browser-only frontend work: run `npm run dev` here and `npm run dev` in `backend/`
(the frontend then uses `VITE_API_URL`, default `http://127.0.0.1:3001/api/v1`).

```bash
npm run test:run   # Vitest
npm run lint       # ESLint
npm run build      # production frontend build into dist/
```

## Building the Windows installer

```bash
npm run electron:dist:win   # output in release/
```

`electron:dist:*` downloads the Node.js runtime that ships inside the installer
(`scripts/download-node.js`, checked against the nodejs.org checksums), does a clean
install of the backend's dependencies, and after packaging checks the packaged backend
with that runtime (`scripts/verify-package.js`): it starts, makes a backup and restores it
on a fresh install, or the build stops. Build with Node.js 22, the same major version as
the bundled runtime, or the build stops.

Builds talk to the licence server at https://adurofie.nesisoft.com (`.env.production`, baked
in at build time); `npm run dev` uses `.env` instead (the local admin platform).

## Publishing a release

Installers are published to the **public** repository
[Nesisoft/adurofie-pms-releases](https://github.com/Nesisoft/adurofie-pms-releases) (this
repository stays private). The landing page's Download button and the app's auto-update
both read its latest release.

1. Bump `version` in `package.json`.
2. Create a GitHub token that can write releases to `Nesisoft/adurofie-pms-releases` (a
   fine-grained token with Contents: read and write on that repository).
3. Build and upload (PowerShell):

   ```powershell
   $env:GH_TOKEN = "<token>"; npm run release:win
   ```

   electron-builder uploads the installer and `latest.yml` to a **draft** release.
4. Test the installer with a fresh install and an upgrade from the previous version, put
   the release notes (`docs/releases/<version>.md`, written in the release PR) in the
   draft's description, then publish the draft on GitHub. Only published releases reach
   the landing page and installed apps.

## Where things live on a customer PC

| What | Path |
|---|---|
| Database | `%APPDATA%\Adurofie PMS\data\pharmacy.db` |
| Backups (automatic and manual) | `%APPDATA%\Adurofie PMS\data\backups\` (plus the extra copy folder chosen in Settings) |
| Safety copies (before updates and restores) | `%APPDATA%\Adurofie PMS\data\safety-copies\` |
| Backend log | `%APPDATA%\Adurofie PMS\logs\backend.log` |
| Window size/position | `%APPDATA%\Adurofie PMS\window-state.json` |

Development runs (`npm run electron:dev`) keep everything in `%APPDATA%\Adurofie PMS (dev)`
instead, so testing on a PC with an installed copy never touches its pharmacy data. To try
an installer build on such a PC, start it with its own folder (a copy started this way
never checks for updates, so it can't update the installed copy):

```powershell
$env:ADUROFIE_USER_DATA_DIR = "C:\temp\adurofie-test"; & "release\win-unpacked\Adurofie PMS.exe"
```

The backend listens only on `127.0.0.1`, on a free port chosen at every launch, so
port conflicts with other software are not possible.

## Roles

Administrator, Pharmacist, Technician, Cashier, Accountant and Inventory / Store
Manager. Each role has default permissions (`backend/src/constants/permissions.js`),
and an administrator can add or remove individual permissions per user.

See [CLAUDE.md](CLAUDE.md) for architecture and conventions, and
[docs/ROADMAP.md](docs/ROADMAP.md) for planned work.
