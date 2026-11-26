/**
 * GET /settings/runtime: the settings the till and receipts need, for every
 * signed-in role (a cashier has no settings.view). Also the TIN that
 * Settings > Pharmacy Info saves (migration 027) and GET /settings/receipt.
 */
import { startTestServer } from './harness.js';
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import knex from 'knex';
import { makeTempDir, removeDir, buildPharmacyDatabase, migrationsFrom, queryFile, MIGRATIONS_DIR } from './backupFixtures.js';

const MIGRATION = '027_add_organization_tax_number.js';

let t;
let ROLE_DEFAULT_PERMISSIONS;
let helpers;

before(async () => {
  ({ ROLE_DEFAULT_PERMISSIONS } = await import('../src/constants/permissions.js'));
  t = await startTestServer({ roles: ['admin', 'pharmacist', 'technician', 'cashier', 'accountant', 'inventory_manager'] });
  helpers = await import('../src/utils/helpers.js');
  await storeLicence();
});

after(async () => {
  await t?.close();
});

// A licence whose plan includes cash-up and refunds: Settings > Features can
// only switch on what the licence allows
async function storeLicence() {
  const { status, body } = await t.request('POST', '/licenses/store', {
    // Signed for this PC, as activation answers it
    body: t.storeBody({
      licenseKey: 'PLAN-CASH-UP-TEST-0001',
      plan: 'standard',
      features: { cashReconciliation: true, salesRefund: true, maxUsers: -1, maxBranches: -1, maxProducts: -1 },
    }),
  });
  assert.equal(status, 201, JSON.stringify(body));
}

// Save a setting the way Settings does (POST /system-settings as an admin)
async function saveSetting(key, value, type = 'string') {
  const { status, body } = await t.request('POST', '/system-settings', {
    body: { setting_key: key, setting_value: value, setting_type: type },
  });
  assert.ok(status === 200 || status === 201, JSON.stringify(body));
}

async function setCashReconciliation(on) {
  await saveSetting('feature_config', { cashReconciliation: on, salesRefund: true }, 'json');
}

async function runtime(as = 'cashier') {
  const { status, body } = await t.request('GET', '/settings/runtime', { as });
  assert.equal(status, 200, JSON.stringify(body));
  return body.data;
}

async function clearSettings() {
  await t.db('system_settings').where('organization_id', t.organization.id).delete();
  await t.db('organizations').where('id', t.organization.id).update({ address: null, phone: null, email: null, tax_number: null });
}

describe('GET /settings/runtime', () => {
  beforeEach(clearSettings);

  it('answers every role, and no one who is not signed in', async () => {
    for (const role of Object.keys(ROLE_DEFAULT_PERMISSIONS)) {
      const { status, body } = await t.request('GET', '/settings/runtime', { as: role });
      assert.equal(status, 200, `${role}: ${JSON.stringify(body)}`);
    }
    // The cashier can't read the settings themselves
    assert.equal((await t.request('GET', '/system-settings/require_cash_session', { as: 'cashier' })).status, 403);
    const anonymous = await t.raw('GET', '/settings/runtime', { token: 'none' });
    assert.equal(anonymous.status, 401);
  });

  it('tells a cashier that a till is required when the setting is on and the plan has Cash Reconciliation', async () => {
    await saveSetting('require_cash_session', 'true', 'boolean');
    await setCashReconciliation(true);
    assert.equal((await runtime('cashier')).requireCashSession, true);
    assert.equal((await runtime('pharmacist')).requireCashSession, true);
  });

  it('does not require a till with the setting off, without the feature, or with no setting saved', async () => {
    assert.equal((await runtime()).requireCashSession, false, 'nothing saved');

    await setCashReconciliation(true);
    await saveSetting('require_cash_session', 'false', 'boolean');
    assert.equal((await runtime()).requireCashSession, false, "setting 'false'");

    await saveSetting('require_cash_session', 'true', 'boolean');
    await setCashReconciliation(false);
    assert.equal((await runtime()).requireCashSession, false, 'plan without Cash Reconciliation');

    await t.db('system_settings').where({ organization_id: t.organization.id, setting_key: 'feature_config' }).delete();
    assert.equal((await runtime()).requireCashSession, false, 'no feature config');
  });

  it('never sends the licence key, the feature config or other settings', async () => {
    await t.db('organizations').where('id', t.organization.id).update({ license_key: 'SECRET-LICENCE-KEY' });
    await setCashReconciliation(true);
    await saveSetting('tax_rate', '15');
    try {
      for (const role of ['cashier', 'admin']) {
        const data = await runtime(role);
        const text = JSON.stringify(data);
        assert.deepEqual(Object.keys(data).sort(), ['approvals', 'cashUp', 'receipt', 'requireCashSession', 'stock']);
        assert.deepEqual(Object.keys(data.cashUp).sort(), ['blindCount', 'varianceTolerance']);
        assert.deepEqual(Object.keys(data.approvals).sort(), ['discountPercent', 'refundAmount']);
        assert.deepEqual(Object.keys(data.stock).sort(), ['defaultReorderLevel', 'expiryAlertDays']);
        assert.ok(!text.includes('SECRET-LICENCE-KEY'), text);
        assert.ok(!/license|licence|feature_config|cashReconciliation|salesRefund/i.test(text), text);
      }
    } finally {
      await t.db('organizations').where('id', t.organization.id).update({ license_key: null });
    }
  });

  describe('receipt', () => {
    it('prints the pharmacy details and the header and footer saved in Settings, for a cashier too', async () => {
      await t.request('PUT', '/organizations/current', {
        body: { name: 'Test Pharmacy', address: '1 High St', phone: '0200000000', email: 'shop@example.com' },
      });
      await saveSetting('receipt_header', 'Open 24h - Licence PC/123');
      await saveSetting('receipt_footer', 'Get well soon');

      const { receipt } = await runtime('cashier');
      assert.equal(receipt.pharmacyName, 'Test Pharmacy');
      assert.equal(receipt.address, '1 High St');
      assert.equal(receipt.phone, '0200000000');
      assert.equal(receipt.email, 'shop@example.com');
      assert.equal(receipt.receiptHeader, 'Open 24h - Licence PC/123');
      assert.equal(receipt.receiptFooter, 'Get well soon');
    });

    it('uses the defaults when nothing is saved', async () => {
      const { receipt } = await runtime('cashier');
      assert.equal(receipt.pharmacyName, 'Test Pharmacy');
      assert.equal(receipt.receiptHeader, '');
      assert.equal(receipt.receiptFooter, 'Thank you for your patronage!');
      assert.equal(receipt.taxNumber, '');
      assert.equal(receipt.branchName, '');
      assert.equal(receipt.currency, 'GHS');
    });

    it('keeps GHS whatever currency is saved (the setting is not used anywhere yet)', async () => {
      await saveSetting('currency', 'USD');
      assert.equal((await runtime()).receipt.currency, 'GHS');
    });

    it('still honours an old receipt_settings override', async () => {
      await saveSetting('receipt_settings', { pharmacyName: 'Override Name', receiptFooter: 'Old footer' }, 'json');
      const { receipt } = await runtime();
      assert.equal(receipt.pharmacyName, 'Override Name');
      assert.equal(receipt.receiptFooter, 'Old footer');
      // The footer saved in Settings wins over the old override
      await saveSetting('receipt_footer', 'New footer');
      assert.equal((await runtime()).receipt.receiptFooter, 'New footer');
    });

    it('names the branch only when the pharmacy has more than one', async () => {
      assert.equal((await runtime()).receipt.branchName, '');
      const second = { id: helpers.generateId(), organization_id: t.organization.id, name: 'Second', is_main: 0, created_at: helpers.now() };
      await t.db('branches').insert(second);
      try {
        assert.equal((await runtime()).receipt.branchName, 'Main');
      } finally {
        await t.db('branches').where('id', second.id).delete();
      }
    });

    it('is the same as GET /settings/receipt', async () => {
      await saveSetting('receipt_header', 'Header');
      const { status, body } = await t.request('GET', '/settings/receipt');
      assert.equal(status, 200);
      assert.deepEqual(body.data, (await runtime('admin')).receipt);
    });
  });

  describe('tax number (TIN)', () => {
    it('is saved by Settings > Pharmacy Info and printed on receipts', async () => {
      const saved = await t.request('PUT', '/organizations/current', { body: { name: 'Test Pharmacy', tax_number: '  P0012345678 ' } });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      assert.equal(saved.body.data.tax_number, 'P0012345678');
      assert.equal((await t.request('GET', '/organizations/current')).body.data.tax_number, 'P0012345678');
      assert.equal((await runtime('cashier')).receipt.taxNumber, 'P0012345678');
      assert.equal((await t.request('GET', '/settings/receipt')).body.data.taxNumber, 'P0012345678');
    });

    it('is cleared with an empty value, kept when not sent, and refused when too long', async () => {
      await t.request('PUT', '/organizations/current', { body: { tax_number: 'C0001' } });
      await t.request('PUT', '/organizations/current', { body: { phone: '0201' } });
      assert.equal((await t.db('organizations').where('id', t.organization.id).first()).tax_number, 'C0001');

      const tooLong = await t.request('PUT', '/organizations/current', { body: { tax_number: 'X'.repeat(51) } });
      assert.equal(tooLong.status, 400);
      assert.equal(tooLong.body.error.code, 'VALIDATION_ERROR');
      assert.equal((await t.db('organizations').where('id', t.organization.id).first()).tax_number, 'C0001');

      const byId = await t.request('PUT', `/organizations/${t.organization.id}`, { body: { tax_number: '' } });
      assert.equal(byId.status, 200);
      assert.equal(byId.body.data.tax_number, null);
    });

    it('can only be changed with settings.edit_general', async () => {
      const { status } = await t.request('PUT', '/organizations/current', { as: 'cashier', body: { tax_number: 'C9' } });
      assert.equal(status, 403);
    });
  });
});

describe(`Migration ${MIGRATION}`, () => {
  let root;

  before(() => {
    root = makeTempDir('adurofie-tin-');
  });

  after(() => {
    removeDir(root);
  });

  function openKnex(file) {
    return knex({
      client: 'better-sqlite3',
      connection: { filename: file },
      useNullAsDefault: true,
      migrations: { directory: MIGRATIONS_DIR },
    });
  }

  const columnsOf = (file) => queryFile(file, 'PRAGMA table_info(organizations)').map(({ name }) => name);

  it('adds an empty tax number to an existing pharmacy, and can be undone and done again', async () => {
    const file = path.join(root, 'before.db');
    await buildPharmacyDatabase(file, { name: 'Before 027', skipLastMigrations: migrationsFrom(MIGRATION) });
    assert.ok(!columnsOf(file).includes('tax_number'));

    const other = openKnex(file);
    try {
      await other.migrate.latest();
      assert.ok(columnsOf(file).includes('tax_number'));
      assert.deepEqual(queryFile(file, 'SELECT name, tax_number FROM organizations'), [{ name: 'Before 027', tax_number: null }]);

      await other('organizations').update({ tax_number: 'P001' });
      // Undone by name: later migrations may exist
      await other.migrate.down({ name: MIGRATION });
      assert.ok(!columnsOf(file).includes('tax_number'));
      assert.deepEqual(queryFile(file, 'SELECT name FROM organizations'), [{ name: 'Before 027' }]);
      await other.migrate.latest();
      assert.ok(columnsOf(file).includes('tax_number'));
    } finally {
      await other.destroy();
    }
  });

  it('leaves a database that already has the column as it is', async () => {
    const file = path.join(root, 'already.db');
    await buildPharmacyDatabase(file, { name: 'Already' });
    const other = openKnex(file);
    try {
      await other('organizations').update({ tax_number: 'KEEP-ME' });
      await other('knex_migrations').where('name', MIGRATION).delete();
      await other.migrate.latest();
      assert.ok((await other('knex_migrations').pluck('name')).includes(MIGRATION));
      assert.deepEqual(await other('organizations').pluck('tax_number'), ['KEEP-ME']);
    } finally {
      await other.destroy();
    }
  });
});
