/**
 * The real-app test: the packaged app (electron-builder's unpacked folder, the
 * same files the installer puts on a pharmacy's PC, fuses and all) started
 * the way a pharmacy starts it, and driven through its own screens.
 *
 *   npm run test:e2e [-- <unpacked app folder>] [--plans=standard,professional]
 *   (default: release/win-unpacked, every plan)
 *
 * Each feature is tested on the plan that has it (owner's decision): the app
 * starts on the free plan, then gets each paid plan's test licence in turn,
 * on the same data, as a pharmacy that upgrades.
 * 1. The fuses are as built, and a changed app.asar is refused.
 * 2. Free: the first-run wizard sets up a pharmacy and its admin; sign in;
 *    opening stock through the product import (with a pack size); a cash
 *    sale at the till by name; every main page opens, the plan's locked pages
 *    showing their upgrade page.
 * 3. Standard: the same page tour; a sale by barcode; a backup.
 * 4. Professional: the page tour (nothing locked); a refund on the Sales page;
 *    a prescription dispensed at the till; stock returned to a supplier on the
 *    Accounts Payable page (purchasing is in Professional since 2026-12-02);
 *    the main PC of the shop network (LAN): sharing turned on in Settings >
 *    Other PCs and a pairing code shown; another PC (a second test copy on
 *    its own data folder) pairs with it from its first-run wizard, sells
 *    through it, is covered by "Can't reach the main PC" while sharing is off
 *    and carries on once it's back, asks to pair again once removed, and
 *    closes at once (no backend of its own); closing the window leaves it running
 *    in the tray (still sharing), opening it again shows the window, turning
 *    sharing off asks first and then closing closes; started by Windows
 *    (--hidden) it starts in the tray, sharing, and shows its window once
 *    sharing stops. A test copy never puts itself in Windows' start list.
 *    It listens on 127.0.0.1 only (NETWORK_HOST), so Windows' firewall never
 *    asks.
 * 5. Enterprise: the page tour (nothing locked: Enterprise adds Cloud Sync,
 *    which has no page of its own, and features this app doesn't have yet).
 * 6. Closed as Windows closes it, then started again: the same pharmacy (not
 *    the wizard), its sales, stock and plan.
 * 7. The Standard backup restored: the sales, stock and plan of that moment.
 * No page may throw an uncaught error at any point.
 *
 * The test licences are signed for this test copy's PC id, for 2 hours, as the
 * licence server signs them: on the release PC with the licence signing key
 * (as scripts/verify-package.js signs its own), in CI with a throwaway key
 * that only that run's build trusts (e2e/ci-test-licence-key.js). Without a
 * key, a run outside CI tests the free plan only and says so.
 *
 * Safe on any PC: the app runs on a new data folder in the temp folder
 * (ADUROFIE_USER_DATA_DIR, which also turns its updater off), so it never
 * touches an installed copy's data. The admin's password is made up for each
 * run. The app can't look up any address on the internet
 * (--host-resolver-rules), so it never reaches the licence server: a test
 * licence is never checked there, and the test proves it.
 *
 * Results, screenshots and the app's logs go to e2e-results/ (CI keeps them
 * when the test fails).
 */
import { execFileSync, spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import https from 'https';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { FuseV1Options, FuseVersion, getCurrentFuseWire } from '@electron/fuses';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const APP_DIR = path.resolve(args.find((arg) => !arg.startsWith('--')) || path.join(ROOT, 'release', 'win-unpacked'));
const EXE = path.join(APP_DIR, 'Adurofie PMS.exe');
const OUT = path.join(ROOT, 'e2e-results');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'adurofie-e2e-'));
const DATA = path.join(WORK, 'data');

const ADMIN = {
  username: 'e2e_admin',
  fullName: 'E2E Test Admin',
  // Made up for this run only (letters, digits and a symbol, as the password rule asks)
  password: `E2e-${crypto.randomBytes(9).toString('base64url')}!7`,
};
const PHARMACY = 'E2E Test Pharmacy';
const PRODUCT = { name: 'E2E Paracetamol 500mg', barcode: '9900000000017', batch: 'E2E-1', stock: 100, price: '10.00' };

// The pages of the side menu (src/router.jsx); a plan without a feature shows
// its upgrade page, which is fine: only the error page fails
const ROUTES = ['/', '/pos', '/products', '/inventory', '/sales', '/customers', '/prescriptions', '/suppliers',
  '/purchase-orders', '/goods-receiving', '/supplier-invoices', '/accounts-payable', '/expenses', '/cash-reconciliation',
  '/stock-take', '/stock-history', '/expiry-alerts', '/low-stock-alerts', '/recalls', '/reports', '/users',
  '/audit-trail', '/notifications', '/settings'];
const ERROR_PAGE = /Unexpected Application Error|Something went wrong|Oops/i;
// A feature the plan doesn't include: its upgrade prompt, or the backend's refusal shown
const LOCKED = /See plans|isn't included in this pharmacy's plan/i;

// The plans the app ships with (backend/src/constants/plansSnapshot.json), in
// the order a pharmacy upgrades; FREE is the admin platform's BASIC plan
const SNAPSHOT_PLANS = JSON.parse(fs.readFileSync(path.join(ROOT, 'backend', 'src', 'constants', 'plansSnapshot.json'), 'utf8')).data.plans;
const PAID_PLANS = ['STANDARD', 'PROFESSIONAL', 'ENTERPRISE'];
const planNamed = (code) => {
  const plan = SNAPSHOT_PLANS.find((row) => row.code === code);
  if (!plan) throw new Error(`Unknown plan ${code}`);
  return plan;
};
const plansArg = args.find((arg) => arg.startsWith('--plans='))?.slice(8);
const WANTED = plansArg ? plansArg.split(',').map((code) => code.trim().toUpperCase()).filter((code) => code && code !== 'FREE') : PAID_PLANS;
for (const code of WANTED) {
  if (!PAID_PLANS.includes(code)) throw new Error(`Unknown plan ${code}: use ${PAID_PLANS.join(', ').toLowerCase()}`);
}
// The pages each plan leaves locked, each showing its upgrade page (or a
// locked part's hint): the test fails on a page locked that shouldn't be, and
// on one that should be but shows no upgrade page
const LOCKED_PAGES = {
  FREE: ['/', '/inventory', '/customers', '/prescriptions', '/suppliers', '/purchase-orders', '/goods-receiving',
    '/supplier-invoices', '/accounts-payable', '/expenses', '/cash-reconciliation', '/expiry-alerts', '/low-stock-alerts',
    '/reports', '/audit-trail'],
  STANDARD: ['/', '/inventory', '/customers', '/prescriptions', '/suppliers', '/purchase-orders', '/goods-receiving',
    '/supplier-invoices', '/accounts-payable', '/expenses', '/reports', '/audit-trail'],
  // Purchasing joined Professional on 2026-12-02 (owner's change in Tier Configs)
  PROFESSIONAL: [],
  ENTERPRISE: [],
};
// Plan features new in this app that the recorded plans don't have yet (the
// owner adds them in the admin platform's catalogue and Tier Configs; then
// `npm run plans:snapshot` records them and the recorded value wins). As in
// NOT_YET_RECORDED in src/config/__tests__/builtinPlans.test.js, e.g.
// PROFESSIONAL: { someFeature: true }. Empty: the recorded plans have them all.
const NOT_YET_RECORDED = {};
const SIGNING_KEY_FILE =
  process.env.ADUROFIE_LICENCE_SIGNING_KEY_FILE || path.join(os.homedir(), '.adurofie', 'licence-signing-key.pem');
const HAS_SIGNING_KEY = fs.existsSync(SIGNING_KEY_FILE);
// The paid plans this run tests (none without a key, outside CI)
const PLANS = HAS_SIGNING_KEY || process.env.CI ? WANTED : [];
// Every name the app looks up fails (loopback addresses still work): no
// licence server, no update server, nothing on the internet
const OFFLINE = '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1';
// Keep drawing with the window behind others (a PC in use while the test runs):
// Chromium otherwise stops a hidden window's frames and timers, and
// puppeteer's clicks wait for frames
const KEEP_DRAWING = [
  '--disable-features=CalculateNativeWinOcclusion',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
];

const results = [];
const pageErrors = [];
const consoleErrors = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (line) => {
  console.log(line);
  results.push(line);
};
let shotCount = 0;
// The running app (launch()) and its main page
let app = null;
let page = null;
// A second test copy: another PC on the shop network, using the main PC's data
const TILL_DATA = path.join(WORK, 'till-data');
let tillApp = null;

// Drive another copy's page with the same helpers (they use `page`)
async function onPage(target, run) {
  const previous = page;
  page = target;
  try {
    return await run();
  } finally {
    page = previous;
  }
}

async function screenshot(name) {
  if (!page) return;
  shotCount += 1;
  const file = path.join(OUT, `${String(shotCount).padStart(2, '0')}-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`);
  // A window that isn't being drawn (screen locked, minimized) has no frame
  // to capture: give up after 10 seconds rather than hold the test
  await Promise.race([page.screenshot({ path: file }), sleep(10000)]).catch(() => {});
}

// A named step: PASS, or FAIL with a screenshot and the reason; the test stops
// at the first failure (later steps build on earlier ones)
async function step(name, run) {
  try {
    const detail = await run();
    log(`PASS ${name}${detail ? `: ${detail}` : ''}`);
  } catch (error) {
    log(`FAIL ${name}: ${error.message}`);
    await screenshot(`fail-${name}`);
    throw new StepFailed();
  }
}
class StepFailed extends Error {}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function processRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killTree(pid) {
  try {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {
    // already gone
  }
}

/**
 * Start the app (any exe given) on a data folder with the DevTools protocol on
 * a free port; resolves once its main page has loaded, or with { page: null }
 * if it exits or never shows one within the time given
 */
async function launch({ exe = EXE, dataDir = DATA, waitMs = 90000, extraArgs = [] } = {}) {
  const port = await freePort();
  const child = spawn(exe, [`--remote-debugging-port=${port}`, OFFLINE, ...KEEP_DRAWING, ...extraArgs], {
    env: launchEnv(dataDir),
    stdio: 'ignore',
  });
  let exitCode = null;
  child.on('exit', (code) => {
    exitCode = code;
  });
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline && exitCode === null) {
    await sleep(1000);
    try {
      const browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${port}`, defaultViewport: null, protocolTimeout: 60000 });
      const found = (await browser.pages()).find((candidate) => candidate.url().includes('index.html'));
      if (found) {
        return { child, browser, page: found, exitCode: () => exitCode };
      }
      browser.disconnect();
    } catch {
      // not listening yet
    }
  }
  return { child, browser: null, page: null, exitCode: () => exitCode };
}

// The app's environment: its own data folder (a test copy), and the shop
// network's listener on 127.0.0.1 only, so Windows' firewall never asks
function launchEnv(dataDir = DATA) {
  return { ...process.env, ADUROFIE_USER_DATA_DIR: dataDir, NETWORK_HOST: '127.0.0.1' };
}

// The shop network's health answer on this PC ("another PC" asking), or null
function networkHealth(port) {
  return new Promise((resolve) => {
    const request = https.get(
      { host: '127.0.0.1', port, path: '/api/v1/health', rejectUnauthorized: false, agent: false, timeout: 5000 },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => (text += chunk));
        response.on('end', () => {
          try {
            resolve(JSON.parse(text));
          } catch {
            resolve(null);
          }
        });
      }
    );
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(null));
  });
}

// Windows' view: does the app show a window? (a window hidden in the tray,
// or never shown, gives no main window handle)
function windowShows(pid) {
  try {
    const handle = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid}).MainWindowHandle`], {
      encoding: 'utf8',
    }).trim();
    return handle !== '' && handle !== '0';
  } catch {
    return false;
  }
}

async function waitUntil(check, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(500);
  }
  throw new Error(`${what} (waited ${timeoutMs / 1000} s)`);
}

// A test copy must never put itself in Windows' start list (electron/mainPc.js):
// it would take the installed app's place there
function inWindowsStartList() {
  try {
    const run = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'], { encoding: 'utf8' });
    return run.toLowerCase().includes(APP_DIR.toLowerCase());
  } catch {
    return false;
  }
}

function watch(target) {
  target.on('pageerror', (error) => pageErrors.push(`${target.url().split('#')[1] || '/'}: ${error.message}`));
  target.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`${target.url().split('#')[1] || '/'}: ${message.text()}`);
  });
}

/**
 * A test licence for a plan, as the licence server signs one (admin
 * platform: server/src/utils/licenceToken.ts; scripts/verify-package.js signs
 * the same way), for this test copy's PC id and for 2 hours
 */
function signTestLicence(plan, { licenseKey, deviceId }) {
  if (!fs.existsSync(SIGNING_KEY_FILE)) {
    throw new Error(`The paid plans need a licence signing key (${SIGNING_KEY_FILE}): the release PC's, or in CI the one e2e/ci-test-licence-key.js makes`);
  }
  const privateKey = crypto.createPrivateKey(fs.readFileSync(SIGNING_KEY_FILE, 'utf8'));
  const publicDer = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
  const now = new Date();
  const claims = {
    typ: 'licence',
    kid: crypto.createHash('sha256').update(publicDer).digest('hex').slice(0, 16),
    lid: 'e2e-test',
    khash: crypto.createHash('sha256').update(licenseKey.trim().toUpperCase()).digest('hex'),
    aid: 'e2e-test',
    dev: deviceId,
    plan: plan.code,
    tier: plan.code,
    features: { ...NOT_YET_RECORDED[plan.code], ...plan.features, ...plan.limits },
    exp: null,
    iat: now.toISOString(),
    until: new Date(now.getTime() + 2 * 60 * 60 * 1000).toISOString(),
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signature = crypto.sign(null, Buffer.from(`v1.${payload}`), privateKey).toString('base64url');
  return `v1.${payload}.${signature}`;
}

const bodyText = () => page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
// The page is driven through its DOM and polled on a timer, never through
// puppeteer's locators or animation frames: Windows stops drawing a window
// while the screen is locked or the window is minimized (CI's desktop is
// always drawn, a PC left alone is not), and frame-based waits stop with it
const waitForText = (pattern, timeout = 30000) =>
  page.waitForFunction((source, flags) => new RegExp(source, flags).test(document.body.innerText), { timeout, polling: 250 }, pattern.source, pattern.flags);

// The first element matching (CSS or puppeteer's ::-p-text / ::-p-xpath),
// once it is there and not disabled
async function element(selector, timeout = 30000) {
  const deadline = Date.now() + timeout;
  const handle = await page.waitForSelector(selector, { timeout });
  while (await handle.evaluate((node) => Boolean(node.disabled))) {
    if (Date.now() > deadline) throw new Error(`${selector} stayed disabled`);
    await sleep(200);
  }
  return handle;
}
async function clickOn(selector, timeout) {
  const handle = await element(selector, timeout);
  await handle.evaluate((node) => {
    node.scrollIntoView({ block: 'center' });
    node.click();
  });
  await handle.dispose();
}
// Type into an input as a person does: React sees the new value
async function typeInto(selector, value, timeout) {
  const handle = await element(selector, timeout);
  await handle.evaluate((node, text) => {
    node.focus();
    const prototype = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(node, text);
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
  await handle.dispose();
}
const fill = (placeholder, value) => typeInto(`input[placeholder="${placeholder}"]`, value);
const clickButton = (text) => clickOn(`button::-p-text(${text})`);
// The Sales page opens on Today. A run can cross midnight (CI's clock is UTC),
// and then the first sale is yesterday's: list every sale before looking for it
const openSalesAllTime = async () => {
  await go('/sales');
  await clickButton('All Time');
};
// The stored licence's plan (GET /licenses/current keeps it in lower case)
const planOf = (licence) => String(licence?.plan_code || '').toUpperCase();
// Open a page from the menu's routes; resolves once it has replaced the page
// before (pages load on demand, and the old one shows until then) and its
// text has stopped changing, or after 10 seconds
const go = async (route) => {
  const before = await bodyText();
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `#${route}`);
  const deadline = Date.now() + 10000;
  let last = before;
  let steadySince = Date.now();
  while (Date.now() < deadline) {
    await sleep(250);
    const now = await bodyText();
    if (now !== last) {
      last = now;
      steadySince = Date.now();
    } else if (now !== before && Date.now() - steadySince >= 1000) {
      return;
    }
  }
};

// The backend, through the page (its address and client token come from the
// preload script) with the signed-in session's token, as the screens call it
async function api(method, route, body) {
  const response = await page.evaluate(
    async (method, route, body) => {
      const headers = { 'Content-Type': 'application/json', 'X-Client-Token': window.electronAPI.apiClientToken };
      const token = localStorage.getItem('auth_token');
      if (token) headers.Authorization = `Bearer ${token}`;
      const reply = await fetch(window.electronAPI.apiUrl + route, { method, headers, body: body ? JSON.stringify(body) : undefined });
      let json = null;
      try {
        json = await reply.json();
      } catch {
        // no body
      }
      return { status: reply.status, json };
    },
    method,
    route,
    body ?? null
  );
  if (response.status >= 400) {
    throw new Error(`${method} ${route}: HTTP ${response.status} ${JSON.stringify(response.json).slice(0, 300)}`);
  }
  return response.json?.data;
}

async function signIn() {
  await waitForText(/sign in/i, 60000);
  await fill('Enter your username', ADMIN.username);
  await fill('Enter your password', ADMIN.password);
  await clickOn('button[type="submit"]');
  await page.waitForFunction(() => Boolean(localStorage.getItem('auth_token')) && !/#\/login/.test(window.location.hash), { timeout: 30000, polling: 250 });
  await sleep(2000);
}

// Close the app as Windows does (WM_CLOSE, as the X button or a shutdown):
// the close flow runs and the app must exit by itself
async function closeApp(app) {
  app.browser?.disconnect();
  try {
    execFileSync('taskkill', ['/PID', String(app.child.pid)], { stdio: 'ignore' });
  } catch {
    // reported below if it keeps running
  }
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline && processRunning(app.child.pid)) await sleep(500);
  const closed = !processRunning(app.child.pid);
  killTree(app.child.pid);
  await sleep(2000);
  return closed;
}

function copyLogs(label, dataDir = DATA) {
  const logs = path.join(dataDir, 'logs');
  if (!fs.existsSync(logs)) return;
  for (const name of fs.readdirSync(logs)) {
    fs.copyFileSync(path.join(logs, name), path.join(OUT, `${label}-${name}`));
  }
}

// What the pharmacy should hold now (sales made, units of PRODUCT in stock),
// kept as the test goes, and checked against the backend
const expected = { sales: 0, stock: 0 };
let productId = null;
let firstSale = null;
// The Standard phase's backup, restored at the end: { path, sales, stock, plan }
let backup = null;

const planTitle = (code) => (code === 'FREE' ? 'Free' : planNamed(code).name || code);

async function expectCounts() {
  const sales = await api('GET', '/sales?limit=100');
  const [product] = await api('GET', `/sales/pos-products?search=${encodeURIComponent(PRODUCT.name)}`);
  productId = product?.id || productId;
  if (sales?.length !== expected.sales || Number(product?.stock) !== expected.stock) {
    throw new Error(`${sales?.length} sales and ${product?.stock} in stock, not ${expected.sales} and ${expected.stock}`);
  }
}

// A cash sale of one PRODUCT at the till: by barcode (scanned or typed, then
// Enter: straight into the cart) or found by name
async function tillSale({ byBarcode }) {
  await go('/pos');
  if (byBarcode) {
    await fill('Search by name, barcode...', PRODUCT.barcode);
    await page.keyboard.press('Enter');
  } else {
    await fill('Search by name, barcode...', 'E2E Paracetamol');
    await clickOn(`h4::-p-text(${PRODUCT.name})`);
  }
  await page.waitForFunction(
    () => [...document.querySelectorAll('button')].some((button) => /Proceed to Payment/.test(button.innerText) && !button.disabled),
    { timeout: 15000, polling: 250 }
  );
  await clickButton('Proceed to Payment');
  // The payment dialog's Amount Tendered (the cart's discount box, on plans
  // with discounts, has the same placeholder)
  await typeInto('::-p-xpath(//label[contains(., "Amount Tendered")]/following::input[1])', '20');
  await clickButton('Complete Sale');
  await waitForText(/Sale completed successfully|Receipt/i, 30000);
  await screenshot(`sale-${byBarcode ? 'by-barcode' : 'by-name'}`);
  await page.keyboard.press('Escape');
}

// Every main page on this plan: none shows the error page, and exactly the
// plan's locked pages show an upgrade page (or a locked part's hint)
async function pageTour(code) {
  await step(`${planTitle(code)}: all ${ROUTES.length} main pages open, ${LOCKED_PAGES[code].length} locked`, async () => {
    await page.keyboard.press('Escape');
    const broken = [];
    const locked = [];
    const lockedText = {};
    for (const route of ROUTES) {
      await go(route);
      // Without toasts: one can still show from the page before
      const text = await page.evaluate(() => {
        let all = document.body.innerText;
        for (const toast of document.querySelectorAll('[role="status"]')) all = all.replace(toast.innerText, '');
        return all.replace(/\s+/g, ' ');
      });
      if (ERROR_PAGE.test(text)) {
        broken.push(route);
        await screenshot(`error-page-${route}`);
      }
      // What the page shows (a refusal in the console can belong to the page before)
      const match = LOCKED.exec(text);
      if (match) {
        locked.push(route);
        lockedText[route] = text.slice(Math.max(0, match.index - 100), match.index + 60);
      }
    }
    if (broken.length) throw new Error(`the error page on ${broken.join(', ')}`);
    const want = LOCKED_PAGES[code];
    const missing = want.filter((route) => !locked.includes(route));
    const unexpected = locked.filter((route) => !want.includes(route));
    for (const route of [...missing, ...unexpected]) {
      await go(route);
      await screenshot(`${code.toLowerCase()}-${route}`);
    }
    const problems = [];
    if (missing.length) problems.push(`no upgrade page on ${missing.join(', ')}`);
    if (unexpected.length) problems.push(`locked: ${unexpected.map((route) => `${route} ("...${lockedText[route]}...")`).join(', ')}`);
    if (problems.length) throw new Error(problems.join('; '));
    return locked.length ? `locked: ${locked.join(', ')}` : 'none locked';
  });
}

// A paid plan's test licence, stored as activation stores one (an upgrade:
// the same licence key, a new signed copy for the plan)
async function usePlan(code) {
  const plan = planNamed(code);
  await step(`the ${planTitle(code)} test licence is stored`, async () => {
    const { deviceId } = await api('GET', '/licenses/device');
    const licenseKey = 'E2E0-TEST-0000-0000-0001';
    await api('POST', '/licenses/store', {
      license_key: licenseKey,
      licence_token: signTestLicence(plan, { licenseKey, deviceId }),
    });
    // The screens read the plan's features when they load
    await page.reload();
    await sleep(4000);
    const current = await api('GET', '/licenses/current');
    if (planOf(current) !== code) throw new Error(`the licence's plan is ${current?.plan_code}`);
    return `plan ${planOf(current)}, for this test copy's PC only, 2 hours`;
  });
}

async function licenceServerOutOfReach() {
  await step('the licence server is out of reach (the test licence is never checked there)', async () => {
    const before = planOf(await api('GET', '/licenses/current'));
    const checked = await api('POST', '/licenses/check', { force: true });
    let result = checked?.result;
    for (let i = 0; i < 30 && !result; i += 1) {
      await sleep(1000);
      result = (await api('GET', '/licenses/check'))?.result;
    }
    if (result?.outcome !== 'unreachable') throw new Error(`the check's outcome: ${JSON.stringify(result)}`);
    const after = planOf(await api('GET', '/licenses/current'));
    if (after !== before) throw new Error(`the plan changed to ${after}`);
    return `check outcome "${result.outcome}", still ${after}`;
  });
}

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  if (!fs.existsSync(EXE)) throw new Error(`No app at ${EXE}: build it first (electron-builder --win --dir)`);
  log(`App: ${APP_DIR}`);
  log(PLANS.length ? `Plans: Free, then ${PLANS.map(planTitle).join(', ')}` : `SKIP the paid plans: no licence signing key at ${SIGNING_KEY_FILE} (the free plan only)`);

  // 1. The fuses (package.json build.electronFuses), read from the exe
  await step('the fuses are as built', async () => {
    const wire = await getCurrentFuseWire(EXE);
    if (wire.version !== FuseVersion.V1) throw new Error(`unknown fuse version ${wire.version}`);
    const want = {
      RunAsNode: false,
      EnableCookieEncryption: true,
      EnableNodeOptionsEnvironmentVariable: false,
      EnableNodeCliInspectArguments: false,
      EnableEmbeddedAsarIntegrityValidation: true,
      OnlyLoadAppFromAsar: true,
      GrantFileProtocolExtraPrivileges: true,
    };
    // '1' is on, '0' is off ('r' removed)
    const wrong = Object.entries(want).filter(([name, on]) => wire[FuseV1Options[name]] !== (on ? 49 : 48));
    if (wrong.length) throw new Error(wrong.map(([name, on]) => `${name} should be ${on ? 'on' : 'off'}`).join(', '));
    return Object.keys(want).length + ' fuses checked';
  });

  await step('a changed app.asar is refused', async () => {
    // A copy of the app without its backend and Node (not reached: Electron
    // checks app.asar before it loads anything), one letter changed
    const copy = path.join(WORK, 'tampered');
    fs.cpSync(APP_DIR, copy, {
      recursive: true,
      filter: (source) => !/[\\/]resources[\\/](backend|node)([\\/]|$)/.test(source),
    });
    const asar = path.join(copy, 'resources', 'app.asar');
    const bytes = fs.readFileSync(asar);
    const at = bytes.indexOf(Buffer.from('"index.html"'));
    if (at < 0) throw new Error('index.html not found in app.asar');
    bytes[at + 1] = bytes[at + 1] === 0x69 ? 0x6a : 0x69;
    fs.writeFileSync(asar, bytes);
    const tampered = await launch({ exe: path.join(copy, 'Adurofie PMS.exe'), dataDir: path.join(WORK, 'tampered-data'), waitMs: 20000 });
    if (tampered.page) {
      tampered.browser.disconnect();
      killTree(tampered.child.pid);
      throw new Error('the changed app opened');
    }
    killTree(tampered.child.pid);
    return `it did not open (exit code ${tampered.exitCode()})`;
  });

  // 2. A fresh install on the free plan: the first-run wizard
  app = await launch();
  page = app.page;
  if (!page) {
    log(`FAIL the app starts: no window within 90 s (exit code ${app.exitCode()})`);
    copyLogs('first-run');
    throw new StepFailed();
  }
  watch(page);
  log('PASS the app starts on a new data folder');

  await step('the first-run wizard sets up a pharmacy', async () => {
    await waitForText(/How do you want to start/i, 60000);
    await screenshot('first-run');
    await clickButton('Set up a new pharmacy');
    await fill('e.g., ABC Pharmacy', PHARMACY);
    await clickButton('Continue');
    await element('input[placeholder="e.g., Main Branch"]');
    await clickButton('Continue');
    await fill('Choose a username', ADMIN.username);
    await fill('Your full name', ADMIN.fullName);
    await fill('Min. 8 characters', ADMIN.password);
    await fill('Repeat password', ADMIN.password);
    await clickButton('Continue');
    await waitForText(/Tax Rate/i, 10000);
    await clickButton('Continue');
    await waitForText(new RegExp(PHARMACY), 10000);
    await clickButton('Complete Setup');
    await waitForText(/sign in/i, 60000);
  });

  await step('the new admin signs in', async () => {
    await signIn();
    const text = await bodyText();
    if (ERROR_PAGE.test(text)) throw new Error('the error page shows');
    await screenshot('signed-in');
  });

  // Still on the free plan: opening stock, a sale at the till, the page tour
  await step('opening stock goes in through the product import (with a pack size)', async () => {
    const expiry = `31/12/${new Date().getFullYear() + 2}`;
    await api('POST', '/products/bulk', {
      products: [{
        row: 2,
        name: PRODUCT.name,
        unit_of_measure: 'Tablet',
        barcode: PRODUCT.barcode,
        quantity: String(PRODUCT.stock),
        batch_number: PRODUCT.batch,
        expiry_date: expiry,
        cost_price: '5.00',
        selling_price: PRODUCT.price,
        pack1_name: 'Strip',
        pack1_size: '10',
      }],
    });
    const [product] = await api('GET', `/sales/pos-products?search=${encodeURIComponent(PRODUCT.name)}`);
    if (!product || Number(product.stock) !== PRODUCT.stock) throw new Error(`stock ${product?.stock}`);
    if (product.packs?.[0]?.name !== 'Strip') throw new Error(`packs ${JSON.stringify(product.packs)}`);
    expected.stock = PRODUCT.stock;
    return `${product.name}, ${product.stock} in stock, sold by the Strip of 10 too`;
  });

  await step('a cash sale at the till', async () => {
    await tillSale({ byBarcode: false });
    expected.sales += 1;
    expected.stock -= 1;
    await expectCounts();
    const [sale] = await api('GET', '/sales?limit=1');
    firstSale = sale.sale_number;
    return `sale ${firstSale}, ${expected.stock} left`;
  });

  await pageTour('FREE');

  // 3. Standard: a sale by barcode and a backup
  if (PLANS.includes('STANDARD')) {
    await usePlan('STANDARD');
    await licenceServerOutOfReach();
    await pageTour('STANDARD');

    await step('Standard: a sale at the till by barcode', async () => {
      await tillSale({ byBarcode: true });
      expected.sales += 1;
      expected.stock -= 1;
      await expectCounts();
      return `${expected.sales} sales, ${expected.stock} left`;
    });

    await step('Standard: a backup is made', async () => {
      const made = await api('POST', '/backups');
      if (!made?.backup?.path || !fs.existsSync(made.backup.path)) throw new Error(`no backup file: ${JSON.stringify(made).slice(0, 200)}`);
      backup = { path: made.backup.path, sales: expected.sales, stock: expected.stock, plan: 'STANDARD' };
      return `${made.backup.name}, ${made.backup.sizeBytes} bytes`;
    });
  }

  // 4. Professional: a refund, a prescription dispensed at the till, a return to a supplier
  if (PLANS.includes('PROFESSIONAL')) {
    await usePlan('PROFESSIONAL');
    if (!PLANS.includes('STANDARD')) await licenceServerOutOfReach();
    await pageTour('PROFESSIONAL');

    await step('Professional: a refund on the Sales page', async () => {
      await openSalesAllTime();
      await fill('Search by receipt number, customer name or phone...', firstSale);
      await waitForText(new RegExp(firstSale), 20000);
      await page.waitForFunction(() => document.querySelectorAll('button[title="Process Refund"]').length === 1, { timeout: 20000, polling: 250 });
      await clickOn('button[title="Process Refund"]');
      await waitForText(/Select Items to Refund/, 20000);
      await typeInto('::-p-xpath(//label[contains(., "Qty to return")]/following::input[1])', '1');
      const reason = await page.$('::-p-xpath(//select[option[text()="Select a reason..."]])');
      await reason.select('customer_request');
      // The server's amount, then the button
      await page.waitForFunction(
        () => /GHS/.test(document.querySelector('[data-testid="refund-total"]')?.innerText || '') &&
          [...document.querySelectorAll('button')].some((button) => button.innerText.trim() === 'Process Refund' && !button.disabled),
        { timeout: 20000, polling: 250 }
      );
      await screenshot('refund-dialog');
      await clickButton('Process Refund');
      await waitForText(/Refund Processed/, 20000);
      await page.keyboard.press('Escape');
      expected.stock += 1;
      await expectCounts();
      const [sale] = await api('GET', `/sales?search=${encodeURIComponent(firstSale)}`);
      if (sale?.status !== 'refunded') throw new Error(`the sale is ${sale?.status}`);
      return `${firstSale} refunded (GHS ${PRODUCT.price}), the unit back in stock: ${expected.stock}`;
    });

    await step('Professional: a prescription dispensed at the till', async () => {
      const prescription = await api('POST', '/prescriptions', {
        patient_name: 'E2E Walk-in Patient',
        prescriber_name: 'Dr E2E',
        items: [{ product_id: productId, quantity: 2 }],
      });
      // The Prescriptions page's "Dispense at the Till"
      await go(`/pos?prescription=${prescription.id}`);
      await waitForText(new RegExp(prescription.prescription_number), 20000);
      await page.waitForFunction(
        () => [...document.querySelectorAll('button')].some((button) => /Proceed to Payment/.test(button.innerText) && !button.disabled),
        { timeout: 20000, polling: 250 }
      );
      await screenshot('prescription-in-cart');
      await clickButton('Proceed to Payment');
      await typeInto('::-p-xpath(//label[contains(., "Amount Tendered")]/following::input[1])', '50');
      await clickButton('Complete Sale');
      await waitForText(/Sale completed successfully|Receipt/i, 30000);
      await page.keyboard.press('Escape');
      expected.sales += 1;
      expected.stock -= 2;
      await expectCounts();
      const after = await api('GET', `/prescriptions/${prescription.id}`);
      if (after.status !== 'dispensed') throw new Error(`the prescription is ${after.status}`);
      return `${prescription.prescription_number} dispensed (2 units), ${expected.stock} left`;
    });

    await step('Professional: stock returned to a supplier on the Accounts Payable page', async () => {
      await api('POST', '/suppliers', { name: 'E2E Supplier Ltd', phone: '0200000000' });
      await go('/accounts-payable');
      await clickButton('Returns to Suppliers');
      await clickButton('Return Stock to a Supplier');
      await clickOn('input[placeholder="Search suppliers..."]');
      await fill('Search suppliers...', 'E2E Supplier');
      await clickOn('[role="option"]::-p-text(E2E Supplier Ltd)');
      await fill('e.g. Short expiry, damaged in delivery', 'Damaged in delivery');
      await fill('Search product or batch...', PRODUCT.batch);
      await clickOn(`button::-p-text(${PRODUCT.batch})`);
      await waitForText(/Credit: GHS 5\.00/, 10000);
      await screenshot('supplier-return');
      await clickButton('Record Return');
      await waitForText(/recorded/i, 20000);
      expected.stock -= 1;
      await expectCounts();
      const [returned] = await api('GET', '/supplier-returns');
      return `${returned.return_number}: 1 unit, GHS ${returned.total_credit.toFixed(2)} credit; ${expected.stock} left`;
    });

    // The main PC of the shop network (LAN, roadmap section 8)
    let sharingPort = null;
    await step('Professional: this PC shares with the other PCs (LAN) and shows a pairing code', async () => {
      await go('/settings?tab=network');
      await clickButton('Turn On Sharing');
      await waitForText(/The other PCs find this PC at/, 30000);
      const network = await api('GET', '/network');
      if (!network.sharing.running) throw new Error(`not sharing: ${network.sharing.error}`);
      sharingPort = network.sharing.port;
      const health = await networkHealth(sharingPort);
      if (health?.app !== 'adurofie-pms') throw new Error(`the shop network's listener answered ${JSON.stringify(health)}`);
      await clickButton('Pair a PC');
      const code = await page.waitForFunction(() => document.querySelector('[data-testid="pairing-code"]')?.innerText.trim(), {
        timeout: 20000,
        polling: 250,
      });
      const text = await code.jsonValue();
      if (!/^[0-9A-Z]{5}-[0-9A-Z]{5}$/.test(text)) throw new Error(`the code is "${text}"`);
      await screenshot('pairing-code');
      await clickButton('Cancel Code');
      return `port ${sharingPort} (version ${health.version}), code ${text} shown and cancelled, ${network.pcs.used} of ${network.pcs.limit} PCs`;
    });

    // Another PC: a second test copy on its own data folder (LAN part 3)
    let tillPage = null;
    let tillDevice = null;
    await step('Professional: another PC pairs with it from its first-run wizard and opens on its data', async () => {
      const { code } = await api('POST', '/network/pairing-code');
      tillApp = await launch({ dataDir: TILL_DATA });
      tillPage = tillApp.page;
      if (!tillPage) throw new Error(`the other PC showed no page within 90 s (exit code ${tillApp.exitCode()})`);
      watch(tillPage);
      await onPage(tillPage, async () => {
        await waitForText(/How do you want to start/i, 60000);
        await clickButton('Connect to the main PC');
        await fill('192.168.1.20:47821', `127.0.0.1:${sharingPort}`);
        await fill('AB1CD-EF0GH', code);
        await fill('Front counter', 'E2E Till');
        await clickButton('Pair with the Main PC');
        // The window reloads on the main PC's data: its sign-in page, not the wizard
        await page.waitForFunction(() => window.electronAPI?.tillMode === true, { timeout: 60000, polling: 500 });
        await waitForText(/sign in/i, 60000);
        await screenshot('other-pc-paired');
      });
      const network = await api('GET', '/network');
      tillDevice = network.devices.find((pc) => pc.name === 'E2E Till');
      if (!tillDevice) throw new Error(`the main PC lists ${JSON.stringify(network.devices.map((pc) => pc.name))}`);
      // The device token is kept with Windows' DPAPI, never as it is
      const saved = JSON.parse(fs.readFileSync(path.join(TILL_DATA, 'data', 'main-pc.json'), 'utf8'));
      if (saved.token?.protection !== 'dpapi') throw new Error(`the device token is kept as "${saved.token?.protection}"`);
      return `"${tillDevice.name}" paired; ${network.pcs.used} PCs; its token kept with DPAPI`;
    });

    await step('Professional: a sale on the other PC goes into the main PC\'s data', async () => {
      await onPage(tillPage, async () => {
        await signIn();
        await tillSale({ byBarcode: false });
        // The backups and the licence's activation are the main PC's
        await go('/settings?tab=network');
        await waitForText(/Connected to the main PC/, 20000);
        const settings = await bodyText();
        if (/Backup & Restore/.test(settings)) throw new Error('the other PC shows Backup & Restore');
      });
      expected.sales += 1;
      expected.stock -= 1;
      await expectCounts();
      return `${expected.sales} sales and ${expected.stock} in stock on the main PC`;
    });

    await step('Professional: the other PC stops and says so while the main PC isn\'t sharing, and carries on once it is', async () => {
      await api('PUT', '/network/sharing', { enabled: false });
      await onPage(tillPage, async () => {
        await waitForText(/Can't reach the main PC/, 45000);
        await screenshot('other-pc-cannot-reach');
      });
      await api('PUT', '/network/sharing', { enabled: true, port: sharingPort });
      await onPage(tillPage, () =>
        page.waitForFunction(() => !/Can't reach the main PC/.test(document.body.innerText), { timeout: 30000, polling: 500 })
      );
      return 'the window was covered until the main PC shared again';
    });

    await step('Professional: removed on the main PC, the other PC asks to pair again; it closes at once (no backend of its own)', async () => {
      await api('DELETE', `/network/devices/${tillDevice.id}`);
      await onPage(tillPage, () => waitForText(/isn't paired with the main PC any more/, 45000));
      const closed = await closeApp(tillApp);
      copyLogs('other-pc', TILL_DATA);
      tillApp = null;
      if (!closed) throw new Error('still running after 2 minutes');
      return 'asked to pair again, then closed';
    });

    await step('Professional: closing the main PC\'s window leaves it running in the tray, still sharing', async () => {
      // WM_CLOSE, as the X button
      try {
        execFileSync('taskkill', ['/PID', String(app.child.pid)], { stdio: 'ignore' });
      } catch {
        // checked below
      }
      await waitUntil(() => !windowShows(app.child.pid), 15000, 'the window still shows');
      await sleep(3000);
      if (!processRunning(app.child.pid)) throw new Error('the app closed');
      if ((await networkHealth(sharingPort))?.app !== 'adurofie-pms') throw new Error('the other PCs can no longer reach it');
      // Opening Adurofie again (its shortcut) shows the window
      const again = spawn(EXE, [OFFLINE], { env: launchEnv(), stdio: 'ignore' });
      again.on('error', () => {});
      await waitUntil(() => windowShows(app.child.pid), 20000, 'opening Adurofie again didn\'t show its window');
      if (inWindowsStartList()) throw new Error('the test copy put itself in Windows\' start list');
      return 'hidden in the tray, still sharing; shown again when opened; not in Windows\' start list (a test copy)';
    });

    await step('Professional: turning sharing off asks first; then closing the window closes the app', async () => {
      await go('/settings?tab=network');
      await clickButton('Turn Off Sharing');
      await waitForText(/The other PCs stop working at once/, 10000);
      await clickOn('::-p-xpath(//button[normalize-space(.)="Turn Off"])');
      await waitForText(/Turn On Sharing/, 20000);
      if ((await networkHealth(sharingPort)) !== null) throw new Error('still listening on the shop network');
      const closed = await closeApp(app);
      if (!closed) throw new Error('still running after 2 minutes');
      return 'stopped sharing, then closed as before';
    });

    await step('Professional: started by Windows while sharing, it starts in the tray; its window shows once sharing stops', async () => {
      // This PC's setting says share (as left by a main PC that was shut down)
      fs.writeFileSync(path.join(DATA, 'data', 'network-sharing.json'), JSON.stringify({ enabled: true, port: sharingPort }));
      app = await launch({ extraArgs: ['--hidden'] });
      page = app.page;
      if (!page) throw new Error(`no page within 90 s (exit code ${app.exitCode()})`);
      watch(page);
      await waitUntil(async () => (await networkHealth(sharingPort))?.app === 'adurofie-pms', 30000, 'not sharing after the start');
      await sleep(2000);
      if (windowShows(app.child.pid)) throw new Error('a window shows');
      await waitForText(/sign in|Dashboard/i, 60000);
      if (/sign in/i.test(await bodyText()) && !(await page.evaluate(() => localStorage.getItem('auth_token')))) await signIn();
      await api('PUT', '/network/sharing', { enabled: false });
      await waitUntil(() => windowShows(app.child.pid), 20000, 'the window didn\'t show once sharing stopped');
      if (inWindowsStartList()) throw new Error('the test copy put itself in Windows\' start list');
      return 'no window while sharing; shown when sharing stopped';
    });
  }

  // 5. Enterprise: the page tour
  if (PLANS.includes('ENTERPRISE')) {
    await usePlan('ENTERPRISE');
    if (!PLANS.includes('STANDARD') && !PLANS.includes('PROFESSIONAL')) await licenceServerOutOfReach();
    await pageTour('ENTERPRISE');
  }

  // 6. Closed, then started again on the same data
  await step('the app closes by itself when Windows asks it to', async () => {
    const closed = await closeApp(app);
    copyLogs('first-run');
    if (!closed) throw new Error('still running after 2 minutes');
  });

  app = await launch();
  page = app.page;
  if (!page) {
    log(`FAIL the app starts again: no window within 90 s (exit code ${app.exitCode()})`);
    copyLogs('second-run');
    throw new StepFailed();
  }
  watch(page);

  await step('started again: the same pharmacy, its sales, stock and plan', async () => {
    // Still signed in (the session outlives a restart) or the sign-in page;
    // never the first-run wizard
    await waitForText(/sign in|Dashboard|How do you want to start/i, 60000);
    if (/How do you want to start/i.test(await bodyText())) throw new Error('the first-run wizard shows again');
    if (/sign in/i.test(await bodyText()) && !(await page.evaluate(() => localStorage.getItem('auth_token')))) {
      await signIn();
    }
    await expectCounts();
    // The Sales page lists the first sale
    await openSalesAllTime();
    await waitForText(new RegExp(String(firstSale)), 20000);
    await screenshot('second-run-sales');
    const current = await api('GET', '/licenses/current');
    const plan = PLANS.length ? PLANS[PLANS.length - 1] : null;
    if (plan && planOf(current) !== plan) throw new Error(`the plan is ${current?.plan_code} after the restart`);
    return `${expected.sales} sales, ${expected.stock} in stock${plan ? `, still ${plan}` : ''}`;
  });

  // 7. The Standard backup restored (Settings > Backup & Restore asks for the
  // file in Windows' file chooser, which can't be driven: the same request)
  if (backup) {
    await step('the Standard backup restored: its sales, stock and plan come back', async () => {
      await api('POST', '/backups/restore', { path: backup.path, password: ADMIN.password });
      // Everyone signs in again after a restore
      await page.evaluate(() => {
        window.location.hash = '#/';
      });
      await page.reload();
      await waitForText(/sign in|Dashboard/i, 60000);
      if (/sign in/i.test(await bodyText())) await signIn();
      expected.sales = backup.sales;
      expected.stock = backup.stock;
      await expectCounts();
      const current = await api('GET', '/licenses/current');
      if (planOf(current) !== backup.plan) throw new Error(`the plan is ${current?.plan_code}`);
      await go('/');
      if (ERROR_PAGE.test(await bodyText())) throw new Error('the error page shows');
      await screenshot('restored');
      return `${expected.sales} sales, ${expected.stock} in stock, ${backup.plan} again`;
    });
  }

  await step('no page threw an error', async () => {
    if (pageErrors.length) throw new Error(pageErrors.slice(0, 5).join(' | '));
  });

  await closeApp(app);
  app = null;
  copyLogs('second-run');
}

let failed = false;
const timer = setTimeout(() => {
  log('FAIL the test took longer than 30 minutes');
  process.exit(1);
}, 30 * 60 * 1000);
try {
  await main();
} catch (error) {
  failed = true;
  if (!(error instanceof StepFailed)) log(`FAIL ${error.stack || error.message}`);
} finally {
  clearTimeout(timer);
  // Stopped part way: the other PC's copy, then the app, are still running
  if (tillApp?.child && processRunning(tillApp.child.pid)) {
    tillApp.browser?.disconnect();
    killTree(tillApp.child.pid);
    copyLogs('other-pc-stopped', TILL_DATA);
  }
  if (app?.child && processRunning(app.child.pid)) {
    app.browser?.disconnect();
    killTree(app.child.pid);
    await sleep(2000);
    copyLogs('stopped');
  }
  if (consoleErrors.length) fs.writeFileSync(path.join(OUT, 'console-errors.txt'), consoleErrors.join('\n'));
  fs.writeFileSync(path.join(OUT, 'results.txt'), results.join('\n') + '\n');
  try {
    fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  } catch {
    // Windows can hold a file for a moment; the temp folder is cleaned later
  }
}
const failures = results.filter((line) => line.startsWith('FAIL')).length;
console.log(failed || failures ? `Real-app test failed (${OUT})` : `Real-app test passed (${results.filter((line) => line.startsWith('PASS')).length} steps)`);
process.exit(failed || failures ? 1 : 0);
