# Adurofie PMS (Aduro Fie) - Desktop

Pharmacy management system for community pharmacies, by Nesisoft. Point of sale,
inventory with batches and expiry, prescriptions, customers, purchasing and goods
receiving, supplier invoices and payments, cash reconciliation, reports, users and
roles, audit trail and backups.

The desktop app is an Electron shell around a React frontend and a local Express +
SQLite backend. Licences are issued by the separate admin platform (`nesi-pharma-admin`).

## Requirements

- Node.js 22 LTS (Vite 7 needs 20.19+ or 22.12+)
- Windows 10/11 x64 is the main target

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
install of the backend's dependencies, and after packaging starts the packaged backend
with that runtime (`scripts/verify-package.js`). Build with Node.js 22, the same major
version as the bundled runtime, or the build stops. Set `VITE_LICENSE_API_URL`
to the production licence server before building. Publishing a release for auto-update:
bump `version` in `package.json`, then build with `GH_TOKEN` set and `--publish always`.

## Where things live on a customer PC

| What | Path |
|---|---|
| Database | `%APPDATA%\Adurofie PMS\data\pharmacy.db` |
| Backend log | `%APPDATA%\Adurofie PMS\logs\backend.log` |
| Window size/position | `%APPDATA%\Adurofie PMS\window-state.json` |

The backend listens only on `127.0.0.1`, on a free port chosen at every launch, so
port conflicts with other software are not possible.

## Roles

Administrator, Pharmacist, Technician, Cashier, Accountant and Inventory / Store
Manager. Each role has default permissions (`backend/src/constants/permissions.js`),
and an administrator can add or remove individual permissions per user.

See [CLAUDE.md](CLAUDE.md) for architecture and conventions, and
[docs/ROADMAP.md](docs/ROADMAP.md) for planned work.
