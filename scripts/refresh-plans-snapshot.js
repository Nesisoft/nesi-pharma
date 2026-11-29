/**
 * Check or refresh the built-in plans (backend/src/constants/plansSnapshot.json): the
 * plans a PC shows and uses before it has ever reached the licence server.
 * Run it before every release:
 *
 *   npm run plans:check      compare the snapshot with the live plans
 *                            (exit 0: same, 1: the live plans differ,
 *                            2: the plans could not be checked)
 *   npm run plans:snapshot   record the live plans in the snapshot, and list
 *                            what changed (review it before committing)
 *
 * It asks GET <server>/api/public/license/plans, where <server> is
 * LICENSE_API_URL or https://adurofie.nesisoft.com (the address installed apps
 * use). Never run it in CI or from a test: the server on Render can take
 * about a minute to wake up, and CI must not depend on it.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  DEFAULT_LICENCE_SERVER,
  PLANS_PATH,
  buildSnapshot,
  describePlanChanges,
  plansDataProblems,
  samePlansData,
  snapshotText,
} from '../src/config/planSnapshotTools.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SNAPSHOT_FILE = path.resolve(__dirname, '../backend/src/constants/plansSnapshot.json');

// The licence server on Render sleeps when idle and takes up to a minute to
// wake; meanwhile its proxy answers 502/503/504, so those are asked again
const TIMEOUT_MS = 90 * 1000;
const RETRY_MS = 5 * 1000;
const WAKING_STATUSES = new Set([502, 503, 504]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function usage() {
  console.log('Usage: node scripts/refresh-plans-snapshot.js --check | --write');
  console.log('  --check  compare backend/src/constants/plansSnapshot.json with the live plans');
  console.log('  --write  record the live plans in backend/src/constants/plansSnapshot.json');
}

function plansUrl() {
  const server = (process.env.LICENSE_API_URL || DEFAULT_LICENCE_SERVER).replace(/\/+$/, '');
  return `${server}${PLANS_PATH}`;
}

async function fetchPlans(url) {
  const deadline = Date.now() + TIMEOUT_MS;
  const asleep = `No answer from ${url} within ${TIMEOUT_MS / 1000} s. The licence server may be asleep or down: wait a minute and run this again.`;
  let response;
  for (;;) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1, deadline - Date.now()));
    try {
      response = await fetch(url, { headers: { Accept: 'application/json' }, signal: controller.signal });
    } catch (error) {
      if (error.name === 'AbortError') throw new Error(asleep);
      throw new Error(`Could not reach ${url}: ${error.cause?.message || error.message}`);
    } finally {
      clearTimeout(timer);
    }
    if (!WAKING_STATUSES.has(response.status)) break;
    if (Date.now() + RETRY_MS >= deadline) throw new Error(`${asleep} (last answer: HTTP ${response.status})`);
    console.log(`  HTTP ${response.status}: the server is probably waking up, asking again in ${RETRY_MS / 1000} s...`);
    await sleep(RETRY_MS);
  }

  if (!response.ok) {
    throw new Error(`${url} answered HTTP ${response.status}. The licence server may be starting or down: try again in a minute.`);
  }
  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error(`${url} did not answer with JSON (a proxy or error page?).`);
  }
  if (body?.success !== true || !body.data) {
    throw new Error(`${url} did not answer with plans: ${JSON.stringify(body).slice(0, 200)}`);
  }
  return body.data;
}

function readSnapshot() {
  try {
    return JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`Could not read ${SNAPSHOT_FILE}: ${error.message}`);
  }
}

async function main() {
  const mode = process.argv[2];
  if (mode !== '--check' && mode !== '--write') {
    usage();
    return 2;
  }

  const url = plansUrl();
  console.log(`Asking ${url} for the plans (it can take up to a minute to wake up)...`);
  const started = Date.now();
  const live = await fetchPlans(url);
  console.log(`Answered in ${((Date.now() - started) / 1000).toFixed(1)} s.`);

  const problems = plansDataProblems(live);
  if (problems.length) {
    console.error('The live plans cannot be used by this app:');
    for (const problem of problems) console.error(`  - ${problem}`);
    console.error('Fix the Tier Configs in the admin platform first. The snapshot was not changed.');
    return 2;
  }

  const current = readSnapshot();
  const changes = current?.data ? describePlanChanges(current.data, live) : ['There is no snapshot yet.'];
  const same = Boolean(current?.data) && samePlansData(current.data, live);

  if (mode === '--check') {
    if (same) {
      console.log(`The built-in plans match the live plans (recorded ${current.recordedAt}).`);
      return 0;
    }
    console.log(`The live plans differ from the built-in plans (recorded ${current?.recordedAt || 'never'}):`);
    for (const line of changes) console.log(`  - ${line}`);
    console.log('Run `npm run plans:snapshot` to record them, then review and commit backend/src/constants/plansSnapshot.json.');
    return 1;
  }

  if (same) {
    console.log(`Nothing to record: the built-in plans already match the live plans (recorded ${current.recordedAt}).`);
    return 0;
  }
  const snapshot = buildSnapshot(live, { source: url, recordedAt: new Date().toISOString() });
  // "\n" line endings, so a Windows checkout doesn't show the whole file as changed
  fs.writeFileSync(SNAPSHOT_FILE, snapshotText(snapshot), 'utf8');
  console.log(`Recorded the live plans in ${path.relative(process.cwd(), SNAPSHOT_FILE)}. What changed:`);
  for (const line of changes) console.log(`  - ${line}`);
  console.log('Review these changes (they decide what an offline PC shows and which plan the upgrade messages name), then run the tests: npm run test:run');
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 2;
  });
