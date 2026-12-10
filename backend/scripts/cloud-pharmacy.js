/**
 * The cloud's pharmacies from the command line (roadmap section 8, phase 2
 * step 3). The admin platform does list, invite, invites, devices, suspend
 * and activate too (phase 5 step 2, routes/cloudAdmin.js); add and update are
 * here only:
 *
 *   cd backend
 *   npm run cloud:pharmacy -- add --code agnes-pharmacy --from <backup.db> [--name "Agnes Pharmacy"] [--manifest <file.json>]
 *   npm run cloud:pharmacy -- list
 *   npm run cloud:pharmacy -- suspend --code agnes-pharmacy
 *   npm run cloud:pharmacy -- activate --code agnes-pharmacy
 *   npm run cloud:pharmacy -- update
 *   npm run cloud:pharmacy -- invite --code agnes-pharmacy [--name "Agnes Pharmacy"] [--days 7]
 *   npm run cloud:pharmacy -- invites
 *   npm run cloud:pharmacy -- devices --code agnes-pharmacy
 *   npm run cloud:pharmacy -- commands [--days 7]
 *
 * add       a pharmacy joins from its desktop backup (.db, or an encrypted
 *           .db.enc from the extra folder): a new database, the backup copied
 *           in and checked (pms-migrate), then listed under its code
 *           (services/cloudPharmacies.js). --manifest: where pms-migrate's
 *           record goes (default pms-migrate-<code>-<date and time>.json in
 *           the current folder)
 * list      every pharmacy: code, status, name, database
 * suspend   its requests are refused; activate: allowed again
 * update    every pharmacy's database brought up to this version (the cloud
 *           server's start does it too)
 * invite    an invite code for a pharmacy to join from its main PC (phase 3:
 *           Settings > Cloud there sends its data): for that pharmacy code,
 *           used once, for --days (default 7). The code is shown only now;
 *           a new invite for the same pharmacy code replaces the last one
 * invites   the invites that can still be used (their codes aren't kept)
 * devices   a pharmacy's PCs that sync with the cloud
 * commands  the admin platform's commands received (default the last 7
 *           days): when, who, what, and the answer's status
 *
 * Addresses and secrets come from settings, never the command line (it is
 * kept in the shell's history): PHARMACY_DIRECTORY_URL (DB_CLIENT is postgres
 * unless set), PMS_BACKUP_PASSWORD for an encrypted backup.
 */
import fs from 'fs';
import path from 'path';

// Before the backend's logger is loaded (the migrations log)
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'silent';
process.env.DB_CLIENT = process.env.DB_CLIENT || 'postgres';

const USAGE = [
  'Usage (PHARMACY_DIRECTORY_URL set):',
  '  npm run cloud:pharmacy -- add --code <code> --from <backup.db> [--name <name>] [--manifest <file.json>]',
  '  npm run cloud:pharmacy -- list',
  '  npm run cloud:pharmacy -- suspend --code <code>',
  '  npm run cloud:pharmacy -- activate --code <code>',
  '  npm run cloud:pharmacy -- update',
  '  npm run cloud:pharmacy -- invite --code <code> [--name <name>] [--days <1-30>]',
  '  npm run cloud:pharmacy -- invites',
  '  npm run cloud:pharmacy -- devices --code <code>',
  '  npm run cloud:pharmacy -- commands [--days <days>]',
].join('\n');

function option(name) {
  const args = process.argv.slice(3);
  const at = args.indexOf(`--${name}`);
  if (at !== -1) return args[at + 1] ?? null;
  const joined = args.find((arg) => arg.startsWith(`--${name}=`));
  return joined ? joined.slice(name.length + 3) : null;
}

function stop(message, exitCode = 2) {
  console.error(message);
  process.exit(exitCode);
}

const { cloudConfig } = await import('../src/config/databaseConfig.js');
if (!cloudConfig()) {
  stop(`${USAGE}\nMissing PHARMACY_DIRECTORY_URL (the cloud's directory database), or DB_CLIENT is not postgres.`);
}
const directory = await import('../src/db/directory/directory.js');
const { closePharmacyDatabases } = await import('../src/db/pharmacyDatabases.js');
const { addPharmacyFromBackup, prepareEveryPharmacy } = await import('../src/services/cloudPharmacies.js');
const { createInvite, openInvites, INVITE_DAYS } = await import('../src/db/directory/invites.js');
const { listDevices } = await import('../src/db/directory/devices.js');
const { recentCommands } = await import('../src/services/adminCommands.js');

// npm runs scripts in backend/: paths are read from where the command was typed
const here = process.env.INIT_CWD || process.cwd();
const command = process.argv[2];

const day = (value) => String(value).slice(0, 10);

// The plan the pharmacy has on the cloud, from its main PC's licence
function planLine({ source, planCode, trust }) {
  if (source === 'licence') return `${planCode || 'its plan'}, from the main PC's licence until ${day(trust.until)} (its lease)`;
  if (source === 'free') return 'the free plan (no licence in the backup)';
  if (source === 'enforced') return "the free plan: the main PC's licence was downgraded by licence enforcement";
  const why = {
    lease_ended: `its lease ended on ${trust.until ? day(trust.until) : 'an earlier date'}: the main PC must check its licence`,
    unsigned: 'the licence server has not signed it yet: the main PC must check its licence',
  }[trust?.state] || 'it could not be checked';
  return `the free plan: the main PC's licence doesn't count yet (${why})`;
}

async function add() {
  const code = option('code');
  const from = option('from') ? path.resolve(here, option('from')) : null;
  if (!code || !from) stop(`${USAGE}\nMissing ${!code ? '--code' : '--from (the backup to copy)'}.`);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const manifestPath = path.resolve(here, option('manifest') || `pms-migrate-${code}-${stamp}.json`);
  if (!fs.existsSync(path.dirname(manifestPath))) stop(`The folder for the manifest doesn't exist: ${path.dirname(manifestPath)}`);
  const { pharmacy, manifest, plan } = await addPharmacyFromBackup({
    code,
    name: option('name'),
    source: from,
    secret: process.env.PMS_BACKUP_PASSWORD || null,
    manifestPath,
    log: (line) => console.log(line),
  });
  for (const note of manifest.notes) console.log(`Note: ${note}`);
  console.log(`Plan on the cloud: ${planLine(plan)}`);
  console.log(`Done: ${pharmacy.code} is on the cloud. Manifest: ${manifestPath}`);
}

async function list() {
  await directory.migrateDirectory();
  const rows = await directory.listPharmacies();
  if (!rows.length) {
    console.log('No pharmacies yet.');
    return;
  }
  for (const row of rows) console.log([row.code, row.status, row.name, row.database_name].join('\t'));
}

async function setStatus(status) {
  const code = option('code');
  if (!code) stop(`${USAGE}\nMissing --code.`);
  await directory.migrateDirectory();
  await directory.setPharmacyStatus(code, status);
  console.log(`${code} is ${status}.`);
}

async function update() {
  await directory.migrateDirectory();
  const results = await prepareEveryPharmacy({
    onPharmacy: (result) => console.log(result.ok ? `${result.code}: up to date` : `${result.code}: FAILED (${result.error.code}) ${result.error.message}`),
  });
  const failed = results.filter((result) => !result.ok).length;
  console.log(`${results.length} ${results.length === 1 ? 'pharmacy' : 'pharmacies'}, ${failed} failed.`);
  if (failed) process.exitCode = 1;
}

async function invite() {
  const code = option('code');
  if (!code) stop(`${USAGE}\nMissing --code (the pharmacy code it joins as).`);
  await directory.migrateDirectory();
  const made = await createInvite({ pharmacyCode: code, name: option('name'), days: option('days') ?? INVITE_DAYS });
  console.log(`Invite code: ${made.code}`);
  console.log(`For: ${made.pharmacyCode}${made.name ? ` (${made.name})` : ''}, until ${made.expiresAt}`);
  console.log('The pharmacy types it in Settings > Cloud on its main PC. It is shown only now: send it to the pharmacy.');
}

async function invites() {
  await directory.migrateDirectory();
  const rows = await openInvites();
  if (!rows.length) {
    console.log('No invites waiting.');
    return;
  }
  for (const row of rows) console.log([row.pharmacy_code, row.name || '', `made ${row.created_at}`, `until ${row.expires_at}`].join('\t'));
}

async function devices() {
  const code = option('code');
  if (!code) stop(`${USAGE}\nMissing --code.`);
  await directory.migrateDirectory();
  const pharmacy = await directory.findPharmacy(code);
  if (!pharmacy) stop(`No pharmacy has the code ${code}.`, 1);
  const rows = await listDevices(pharmacy.id);
  if (!rows.length) {
    console.log('No PCs yet.');
    return;
  }
  for (const row of rows) {
    const state = row.revokedAt ? `revoked ${row.revokedAt}` : row.lastSeenAt ? `seen ${row.lastSeenAt}` : 'not seen yet';
    console.log([row.id, row.name || '(no name)', state, `branches: ${row.branchIds.length}`].join('\t'));
  }
}

async function adminCommands() {
  const days = Number(option('days') ?? 7);
  if (!Number.isInteger(days) || days < 1) stop(`${USAGE}\n--days is a whole number of days.`);
  await directory.migrateDirectory();
  const rows = await recentCommands({ since: new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString() });
  if (!rows.length) {
    console.log('No commands from the admin platform.');
    return;
  }
  for (const row of rows) {
    console.log([row.received_at, row.admin_email || row.admin_user_id, `${row.method} ${row.path}`, row.status ?? 'no answer'].join('\t'));
  }
}

const commands = { add, list, suspend: () => setStatus('suspended'), activate: () => setStatus('active'), update, invite, invites, devices, commands: adminCommands };
if (!commands[command]) stop(USAGE);

try {
  await commands[command]();
} catch (error) {
  console.error(`${command} stopped (${error.code || 'ERROR'}): ${error.message}`);
  process.exitCode = 1;
} finally {
  await closePharmacyDatabases();
  await directory.closeDirectory();
}
