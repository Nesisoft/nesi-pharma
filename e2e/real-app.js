/**
 * The real-app test: the packaged app (electron-builder's unpacked folder, the
 * same files the installer puts on a pharmacy's PC, fuses and all) started
 * the way a pharmacy starts it, and driven through its own screens.
 *
 *   npm run test:e2e [-- <unpacked app folder>] [--plan=professional]
 *   (default: release/win-unpacked, the free plan)
 *
 * 1. The fuses are as built, and a changed app.asar is refused.
 * 2. A fresh install: the first-run wizard sets up a pharmacy and its admin.
 * 3. Sign in; opening stock goes in through the product import (as a CSV).
 * 4. A cash sale at the till (POS): search, add, pay, receipt.
 * 5. Every main page opens without the error page; on a paid plan, the pages
 *    of its features open unlocked.
 * 6. Closed as Windows closes it, then started again: the same pharmacy (not
 *    the wizard), its sale and stock still there.
 * No page may throw an uncaught error at any point.
 *
 * --plan=<code> (basic, standard, professional, enterprise): the pharmacy
 * gets that plan from a test licence, signed on this PC with the licence
 * signing key (as scripts/verify-package.js signs its own) for this test
 * copy's PC id, for 2 hours. The key never leaves the PC and never goes to CI,
 * so CI tests the free plan. A paid plan adds: the plan shows as the licence,
 * the till adds a product by its barcode, and a backup is made (and one at
 * closing).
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
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { FuseV1Options, FuseVersion, getCurrentFuseWire } from '@electron/fuses';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const APP_DIR = path.resolve(args.find((arg) => !arg.startsWith('--')) || path.join(ROOT, 'release', 'win-unpacked'));
const PLAN_CODE = (args.find((arg) => arg.startsWith('--plan='))?.slice(7) || 'free').toUpperCase();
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
const PRODUCT = { name: 'E2E Paracetamol 500mg', barcode: '9900000000017', stock: 100, price: '10.00' };

// The pages of the side menu (src/router.jsx); a plan without a feature shows
// its upgrade page, which is fine: only the error page fails
const ROUTES = ['/', '/pos', '/products', '/inventory', '/sales', '/customers', '/prescriptions', '/suppliers',
  '/purchase-orders', '/goods-receiving', '/supplier-invoices', '/accounts-payable', '/expenses', '/cash-reconciliation',
  '/stock-take', '/stock-history', '/expiry-alerts', '/low-stock-alerts', '/recalls', '/reports', '/users',
  '/audit-trail', '/notifications', '/settings'];
const ERROR_PAGE = /Unexpected Application Error|Something went wrong|Oops/i;
// A feature the plan doesn't include: its upgrade prompt, or the backend's refusal shown
const LOCKED = /See plans|isn't included in this pharmacy's plan/i;

// A paid plan's features (the plans the app ships with) and the pages it
// leaves locked: the Enterprise-only suppliers and purchasing pages
const PLAN = PLAN_CODE === 'FREE'
  ? null
  : JSON.parse(fs.readFileSync(path.join(ROOT, 'backend', 'src', 'constants', 'plansSnapshot.json'), 'utf8'))
    .data.plans.find((plan) => plan.code === PLAN_CODE);
if (PLAN_CODE !== 'FREE' && !PLAN) throw new Error(`Unknown plan ${PLAN_CODE}`);
const LOCKED_ON_PLAN = {
  PROFESSIONAL: ['/suppliers', '/purchase-orders', '/goods-receiving', '/supplier-invoices', '/accounts-payable'],
  ENTERPRISE: [],
};
const SIGNING_KEY_FILE =
  process.env.ADUROFIE_LICENCE_SIGNING_KEY_FILE || path.join(os.homedir(), '.adurofie', 'licence-signing-key.pem');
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

async function screenshot(name) {
  if (!page) return;
  shotCount += 1;
  const file = path.join(OUT, `${String(shotCount).padStart(2, '0')}-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`);
  await page.screenshot({ path: file }).catch(() => {});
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
async function launch({ exe = EXE, dataDir = DATA, waitMs = 90000 } = {}) {
  const port = await freePort();
  const child = spawn(exe, [`--remote-debugging-port=${port}`, OFFLINE, ...KEEP_DRAWING], {
    env: { ...process.env, ADUROFIE_USER_DATA_DIR: dataDir },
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
function signTestLicence({ licenseKey, deviceId }) {
  if (!fs.existsSync(SIGNING_KEY_FILE)) {
    throw new Error(`--plan needs the licence signing key on this PC (${SIGNING_KEY_FILE}); CI tests the free plan`);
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
    plan: PLAN.code,
    tier: PLAN.code,
    features: { ...PLAN.features, ...PLAN.limits },
    exp: null,
    iat: now.toISOString(),
    until: new Date(now.getTime() + 2 * 60 * 60 * 1000).toISOString(),
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signature = crypto.sign(null, Buffer.from(`v1.${payload}`), privateKey).toString('base64url');
  return `v1.${payload}.${signature}`;
}

const bodyText = () => page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
const waitForText = (pattern, timeout = 30000) =>
  page.waitForFunction((source, flags) => new RegExp(source, flags).test(document.body.innerText), { timeout }, pattern.source, pattern.flags);
const fill = (placeholder, value) => page.locator(`input[placeholder="${placeholder}"]`).fill(value);
const clickButton = (text) => page.locator(`button::-p-text(${text})`).click();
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
  await page.locator('button[type="submit"]').click();
  await page.waitForFunction(() => Boolean(localStorage.getItem('auth_token')) && !/#\/login/.test(window.location.hash), { timeout: 30000 });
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

function copyLogs(label) {
  const logs = path.join(DATA, 'logs');
  if (!fs.existsSync(logs)) return;
  for (const name of fs.readdirSync(logs)) {
    fs.copyFileSync(path.join(logs, name), path.join(OUT, `${label}-${name}`));
  }
}

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  if (!fs.existsSync(EXE)) throw new Error(`No app at ${EXE}: build it first (electron-builder --win --dir)`);
  log(`App: ${APP_DIR}`);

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

  // 2. A fresh install: the first-run wizard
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
    await page.locator('input[placeholder="e.g., Main Branch"]').wait();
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

  // A paid plan: its test licence, stored as activation stores one
  if (PLAN) {
    await step(`the ${PLAN.name || PLAN.code} test licence is stored`, async () => {
      const { deviceId } = await api('GET', '/licenses/device');
      const licenseKey = 'E2E0-TEST-0000-0000-0001';
      await api('POST', '/licenses/store', {
        license_key: licenseKey,
        licence_token: signTestLicence({ licenseKey, deviceId }),
      });
      // The screens read the plan's features when they load
      await page.reload();
      await sleep(4000);
      const current = await api('GET', '/licenses/current');
      if (planOf(current) !== PLAN.code) throw new Error(`the licence's plan is ${current?.plan_code}`);
      return `plan ${planOf(current)}, for this test copy's PC only, 2 hours`;
    });

    await step('the licence server is out of reach (the test licence is never checked there)', async () => {
      const checked = await api('POST', '/licenses/check', { force: true });
      let result = checked?.result;
      for (let i = 0; i < 30 && !result; i += 1) {
        await sleep(1000);
        result = (await api('GET', '/licenses/check'))?.result;
      }
      if (result?.outcome !== 'unreachable') throw new Error(`the check's outcome: ${JSON.stringify(result)}`);
      const current = await api('GET', '/licenses/current');
      if (planOf(current) !== PLAN.code) throw new Error(`the plan changed to ${current?.plan_code}`);
      return `check outcome "${result.outcome}", still ${planOf(current)}`;
    });
  }

  // 3. Opening stock, as a CSV import sends it (Products > Import)
  await step('opening stock goes in through the product import', async () => {
    const expiry = `31/12/${new Date().getFullYear() + 2}`;
    await api('POST', '/products/bulk', {
      products: [{
        row: 2,
        name: PRODUCT.name,
        barcode: PRODUCT.barcode,
        quantity: String(PRODUCT.stock),
        batch_number: 'E2E-1',
        expiry_date: expiry,
        cost_price: '5.00',
        selling_price: PRODUCT.price,
      }],
    });
    const [product] = await api('GET', `/sales/pos-products?search=${encodeURIComponent(PRODUCT.name)}`);
    if (!product || Number(product.stock) !== PRODUCT.stock) throw new Error(`stock ${product?.stock}`);
    return `${product.name}, ${product.stock} in stock`;
  });

  // 4. A cash sale at the till
  const byBarcode = Boolean(PLAN?.features.barcodeScanning);
  await step(`a cash sale at the till${byBarcode ? ' (the product added by its barcode)' : ''}`, async () => {
    await go('/pos');
    if (byBarcode) {
      // A code typed (or scanned) into the search, then Enter: straight into the cart
      await fill('Search by name, barcode...', PRODUCT.barcode);
      await page.keyboard.press('Enter');
    } else {
      await fill('Search by name, barcode...', 'E2E Paracetamol');
      await page.locator(`h4::-p-text(${PRODUCT.name})`).click();
    }
    await page.waitForFunction(
      () => [...document.querySelectorAll('button')].some((button) => /Proceed to Payment/.test(button.innerText) && !button.disabled),
      { timeout: 15000 }
    );
    await clickButton('Proceed to Payment');
    // The payment dialog's Amount Tendered (the cart's discount box, on plans
    // with discounts, has the same placeholder)
    await page.locator('::-p-xpath(//label[contains(., "Amount Tendered")]/following::input[1])').fill('20');
    await clickButton('Complete Sale');
    await waitForText(/Sale completed successfully|Receipt/i, 30000);
    await screenshot('sale-done');
  });

  let saleNumber = null;
  await step('the sale is recorded and the stock went down', async () => {
    const sales = await api('GET', '/sales?limit=10');
    if (!Array.isArray(sales) || sales.length !== 1) throw new Error(`${sales?.length} sales`);
    saleNumber = sales[0].sale_number || sales[0].receipt_number || sales[0].id;
    const [product] = await api('GET', `/sales/pos-products?search=${encodeURIComponent(PRODUCT.name)}`);
    if (Number(product.stock) !== PRODUCT.stock - 1) throw new Error(`stock ${product.stock}, want ${PRODUCT.stock - 1}`);
    return `sale ${saleNumber}, ${product.stock} left`;
  });

  // 5. Every main page
  await step(`all ${ROUTES.length} main pages open`, async () => {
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
    // A paid plan: only the pages of features it doesn't include stay locked,
    // and each of those shows its upgrade page (not an empty page whose
    // requests are refused)
    const expected = PLAN && LOCKED_ON_PLAN[PLAN.code];
    const missing = expected ? expected.filter((route) => !locked.includes(route)) : [];
    if (missing.length) throw new Error(`no upgrade page on ${PLAN.code}: ${missing.join(', ')}`);
    const unexpected = expected ? locked.filter((route) => !expected.includes(route)) : [];
    if (unexpected.length) {
      for (const route of unexpected) {
        await go(route);
        await screenshot(`locked-${route}`);
      }
      throw new Error(`locked on ${PLAN.code}: ${unexpected.map((route) => `${route} ("...${lockedText[route]}...")`).join(', ')}`);
    }
    return locked.length ? `locked on this plan: ${locked.join(', ')}` : 'none locked';
  });

  // A paid plan with backups: one made now (Settings > Backups > Back up now)
  if (PLAN?.features.backupRestore) {
    await step('a backup is made', async () => {
      const made = await api('POST', '/backups');
      if (!made?.backup?.path || !fs.existsSync(made.backup.path)) throw new Error(`no backup file: ${JSON.stringify(made).slice(0, 200)}`);
      return `${made.backup.name}, ${made.backup.sizeBytes} bytes`;
    });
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

  await step('started again: the same pharmacy, its sale and stock kept', async () => {
    // Still signed in (the session outlives a restart) or the sign-in page;
    // never the first-run wizard
    await waitForText(/sign in|Dashboard|How do you want to start/i, 60000);
    if (/How do you want to start/i.test(await bodyText())) throw new Error('the first-run wizard shows again');
    if (/sign in/i.test(await bodyText()) && !(await page.evaluate(() => localStorage.getItem('auth_token')))) {
      await signIn();
    }
    const sales = await api('GET', '/sales?limit=10');
    if (sales?.length !== 1) throw new Error(`${sales?.length} sales`);
    const [product] = await api('GET', `/sales/pos-products?search=${encodeURIComponent(PRODUCT.name)}`);
    if (Number(product.stock) !== PRODUCT.stock - 1) throw new Error(`stock ${product.stock}`);
    // The Sales page lists it
    await go('/sales');
    await waitForText(new RegExp(String(saleNumber)), 20000);
    await screenshot('second-run-sales');
    let plan = '';
    if (PLAN) {
      const current = await api('GET', '/licenses/current');
      if (planOf(current) !== PLAN.code) throw new Error(`the plan is ${current?.plan_code} after the restart`);
      plan = `, still ${planOf(current)}`;
    }
    return `${saleNumber} on the Sales page, ${product.stock} in stock${plan}`;
  });

  await step('no page threw an error', async () => {
    if (pageErrors.length) throw new Error(pageErrors.slice(0, 5).join(' | '));
  });

  await closeApp(app);
  app = null;
  copyLogs('second-run');
}

let failed = false;
const timer = setTimeout(() => {
  log('FAIL the test took longer than 15 minutes');
  process.exit(1);
}, 15 * 60 * 1000);
try {
  await main();
} catch (error) {
  failed = true;
  if (!(error instanceof StepFailed)) log(`FAIL ${error.stack || error.message}`);
} finally {
  clearTimeout(timer);
  // Stopped part way: the app is still running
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
