import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { startTestServer } from './harness.js';
import { documentRow, YEAR } from './documentFixtures.js';
import {
  branchCodeProblem,
  normalizeBranchCode,
  suggestBranchCode,
} from '../src/constants/branchCodes.js';

// Branch codes in document numbers (owner's decisions, 2026-12-04): optional,
// SL-ACC-2026-0001 once a branch has one, fixed once a number carries it

describe('Branch codes: the rules', () => {
  it('keeps a code in capitals without spaces, and empty as none', () => {
    assert.equal(normalizeBranchCode(' acc '), 'ACC');
    assert.equal(normalizeBranchCode('k s i 2'), 'KSI2');
    assert.equal(normalizeBranchCode('   '), null);
    assert.equal(normalizeBranchCode(''), null);
    assert.equal(normalizeBranchCode(null), null);
    assert.equal(normalizeBranchCode(undefined), null);
  });

  it('takes 2 to 5 letters or digits starting with a letter', () => {
    for (const good of ['AC', 'ACC', 'KSI2', 'TEMA1', null]) {
      assert.equal(branchCodeProblem(good), null, good);
    }
    for (const bad of ['A', 'ABCDEF', '2026', '1AB', 'A-B', 'AC_1', 'ÀCC']) {
      assert.match(branchCodeProblem(bad), /branch code/, bad);
    }
  });

  it('suggests the first three letters of the name, then other free codes', () => {
    assert.equal(suggestBranchCode('Accra Central'), 'ACC');
    assert.equal(suggestBranchCode('accra central', ['ACC']), 'AC2');
    assert.equal(suggestBranchCode('Accra', ['ACC', 'AC2', 'AC3', 'AC4', 'AC5', 'AC6', 'AC7', 'AC8', 'AC9']), 'ACC2');
    // Digits and signs before the first letter are left out
    assert.equal(suggestBranchCode('24/7 Pharmacy'), 'PHA');
    assert.equal(suggestBranchCode('Kumasi - Adum'), 'KUM');
    // Too short a name, or none
    assert.equal(suggestBranchCode('K'), 'BR');
    assert.equal(suggestBranchCode('', ['BR']), 'BR2');
    assert.equal(suggestBranchCode(null), 'BR');
    // Codes of the other branches are compared as codes
    assert.equal(suggestBranchCode('Tema', [' tem ']), 'TE2');
  });
});

describe('Branch codes', () => {
  let t;
  let helpers;

  before(async () => {
    t = await startTestServer();
    helpers = await import('../src/utils/helpers.js');
  });

  after(async () => {
    await t?.close();
  });

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const stamp = () => new Date().toISOString();

  // A pharmacy of its own (a branch, an admin and a cashier), so each test
  // starts with empty sequences and codes
  async function newPharmacy(branchName = 'Accra Central') {
    const organizationId = crypto.randomUUID();
    await t.db('organizations').insert({ id: organizationId, name: 'Codes Pharmacy', created_at: stamp(), updated_at: stamp() });
    await t.fullPlanFor(organizationId);
    const pharmacy = { organizationId, tokens: {}, users: {} };
    pharmacy.addBranch = async (name, code = null) => {
      const id = crypto.randomUUID();
      await t.db('branches').insert({ id, organization_id: organizationId, name, code, is_main: 0, created_at: stamp() });
      return id;
    };
    pharmacy.branchId = await pharmacy.addBranch(branchName);
    pharmacy.addUser = async (name, role, branchId = pharmacy.branchId) => {
      const user = {
        id: crypto.randomUUID(),
        organization_id: organizationId,
        branch_id: branchId,
        username: `${name}-${organizationId.slice(0, 8)}`,
        password_hash: 'not used',
        full_name: `Codes ${name}`,
        role,
        created_at: stamp(),
        updated_at: stamp(),
      };
      await t.db('users').insert(user);
      pharmacy.users[name] = user;
      pharmacy.tokens[name] = await t.tokenFor(user);
      return user;
    };
    await pharmacy.addUser('admin', 'admin');
    await pharmacy.addUser('cashier', 'cashier');
    pharmacy.owner = { organizationId, branchId: pharmacy.branchId, userId: pharmacy.users.admin.id };
    pharmacy.request = (method, path, { as = 'admin', ...options } = {}) =>
      t.request(method, path, { ...options, token: pharmacy.tokens[as] });
    pharmacy.setCode = (code, branchId = pharmacy.branchId, as = 'admin') =>
      pharmacy.request('PUT', `/branches/${branchId}`, { as, body: { code } });

    pharmacy.stock = async (branchId = pharmacy.branchId) => {
      const productId = crypto.randomUUID();
      await t.db('products').insert({
        id: productId,
        organization_id: organizationId,
        name: `Product ${productId.slice(0, 6)}`,
        is_active: 1,
        created_at: stamp(),
        updated_at: stamp(),
      });
      const batchNumber = `B-${productId.slice(0, 6)}`;
      await t.db('inventory').insert({
        id: crypto.randomUUID(),
        branch_id: branchId,
        product_id: productId,
        batch_number: batchNumber,
        expiry_date: '2099-12-31',
        quantity_in_stock: 10,
        cost_price: t.stored(5),
        selling_price: t.stored(10),
        is_active: 1,
        created_at: stamp(),
        updated_at: stamp(),
      });
      return { product_id: productId, batch_number: batchNumber };
    };
    pharmacy.sell = async (as = 'admin') => {
      const line = await pharmacy.stock(pharmacy.users[as].branch_id);
      const response = await pharmacy.request('POST', '/sales', { as, body: { payment_method: 'Cash', items: [{ ...line, quantity: 1 }] } });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      return response.body.data;
    };
    pharmacy.supplier = async () => {
      const supplierId = crypto.randomUUID();
      await t.db('suppliers').insert({ id: supplierId, organization_id: organizationId, name: 'Supplier', created_at: stamp(), updated_at: stamp() });
      return supplierId;
    };
    pharmacy.order = async (body = {}) => {
      const supplierId = await pharmacy.supplier();
      const { product_id: productId } = await pharmacy.stock();
      const response = await pharmacy.request('POST', '/purchase-orders', {
        body: { supplier_id: supplierId, items: [{ product_id: productId, expected_quantity: 1, unit_cost: 1 }], ...body },
      });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      return response.body.data;
    };
    return pharmacy;
  }

  describe('in document numbers', () => {
    it('leave a branch without a code numbering as before', async () => {
      const pharmacy = await newPharmacy();
      assert.equal((await pharmacy.sell()).sale_number, `SL-${YEAR}-0001`);
      assert.equal((await pharmacy.order()).po_number, `PO-${YEAR}-0001`);
    });

    it('start a series of their own at 0001 once the branch has one', async () => {
      const pharmacy = await newPharmacy();
      assert.equal((await pharmacy.sell()).sale_number, `SL-${YEAR}-0001`);
      assert.equal((await pharmacy.sell()).sale_number, `SL-${YEAR}-0002`);

      assert.equal((await pharmacy.setCode('acc')).status, 200);
      assert.equal((await pharmacy.sell()).sale_number, `SL-ACC-${YEAR}-0001`);
      assert.equal((await pharmacy.sell('cashier')).sale_number, `SL-ACC-${YEAR}-0002`);

      const counters = await t
        .db('document_counters')
        .where({ scope_id: pharmacy.branchId, year: YEAR })
        .orderBy('document_type')
        .select('document_type', 'last_number');
      assert.deepEqual(
        counters.map((row) => [row.document_type, Number(row.last_number)]),
        [
          ['sale', 2],
          ['sale:ACC', 2],
        ]
      );
    });

    it('carry the code of the branch a document numbered per organization is made in', async () => {
      const pharmacy = await newPharmacy();
      const tema = await pharmacy.addBranch('Tema', 'TEM');
      assert.equal((await pharmacy.order()).po_number, `PO-${YEAR}-0001`);
      assert.equal((await pharmacy.order({ branch_id: tema })).po_number, `PO-TEM-${YEAR}-0001`);
      assert.equal((await pharmacy.order({ branch_id: tema })).po_number, `PO-TEM-${YEAR}-0002`);
      assert.equal((await pharmacy.order()).po_number, `PO-${YEAR}-0002`);

      assert.equal((await pharmacy.setCode('ACC')).status, 200);
      assert.equal((await pharmacy.order()).po_number, `PO-ACC-${YEAR}-0001`);
    });

    it('take a date or { date, branchId }, and never another pharmacy\'s branch', async () => {
      const pharmacy = await newPharmacy();
      const other = await newPharmacy('Kumasi');
      await t.db('branches').where('id', pharmacy.branchId).update({ code: 'ACC' });
      await t.db('branches').where('id', other.branchId).update({ code: 'KUM' });

      const numbers = await t.db.transaction(async (trx) => [
        await helpers.nextDocumentNumber(trx, 'sale', pharmacy.branchId, new Date(2030, 5, 1)),
        await helpers.nextDocumentNumber(trx, 'purchase_order', pharmacy.organizationId, new Date(2030, 5, 1)),
        await helpers.nextDocumentNumber(trx, 'purchase_order', pharmacy.organizationId, { date: new Date(2030, 5, 1), branchId: pharmacy.branchId }),
        await helpers.nextDocumentNumber(trx, 'purchase_order', pharmacy.organizationId, { branchId: other.branchId }),
      ]);
      assert.deepEqual(numbers, ['SL-ACC-2030-0001', 'PO-2030-0001', 'PO-ACC-2030-0001', `PO-${YEAR}-0001`]);
    });

    it('skip coded numbers already used, and plain numbers never count', async () => {
      const pharmacy = await newPharmacy();
      await t.db('branches').where('id', pharmacy.branchId).update({ code: 'ACC' });
      const row = (number) => documentRow('sale', pharmacy.owner, number, { createdAt: stamp() });
      await t.db('sales').insert([row(`SL-${YEAR}-0040`), row(`SL-ACC-${YEAR}-0007`), row(`SL-ACCX-${YEAR}-0090`)]);

      assert.equal((await pharmacy.sell()).sale_number, `SL-ACC-${YEAR}-0008`);
    });

    it('make an administrator\'s code change wait for a document being numbered with the old code', async () => {
      const pharmacy = await newPharmacy();
      assert.equal((await pharmacy.setCode('ACC')).status, 200);

      const trx = await t.db.transaction();
      let change;
      try {
        assert.equal(await helpers.nextDocumentNumber(trx, 'sale', pharmacy.branchId), `SL-ACC-${YEAR}-0001`);
        change = pharmacy.setCode('ACX');
        await sleep(300);
      } finally {
        await trx.commit();
      }
      const { status, body } = await change;
      assert.equal(status, 409, JSON.stringify(body));
      assert.equal(body.error.code, 'BRANCH_CODE_FIXED');
      assert.equal((await t.db('branches').where('id', pharmacy.branchId).first('code')).code, 'ACC');
    });
  });

  describe('on the branches routes', () => {
    it('suggest a code for a branch without one, which an admin can save', async () => {
      const pharmacy = await newPharmacy();
      await pharmacy.addBranch('Accra Mall', 'ACC');

      const read = await pharmacy.request('GET', `/branches/${pharmacy.branchId}`);
      assert.equal(read.status, 200);
      assert.equal(read.body.data.code, null);
      assert.equal(read.body.data.code_fixed, false);
      assert.equal(read.body.data.suggested_code, 'AC2');

      const saved = await pharmacy.setCode(' ac2 ');
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      assert.equal(saved.body.data.code, 'AC2');
      assert.equal(saved.body.data.code_fixed, false);
      assert.equal(saved.body.data.suggested_code, undefined);

      const audit = await t.db('audit_logs').where({ organization_id: pharmacy.organizationId, entity_type: 'branch', action: 'code_changed' });
      assert.equal(audit.length, 1);
      assert.match(audit[0].description, /code set to AC2/);

      const list = await pharmacy.request('GET', '/branches?search=ac2');
      assert.deepEqual(list.body.data.map((branch) => branch.code), ['AC2']);
    });

    it('refuse a code that is not one, or that another branch has', async () => {
      const pharmacy = await newPharmacy();
      const tema = await pharmacy.addBranch('Tema', 'TEM');

      for (const bad of ['A', '1AB', 'TOOLONG', 'A-B', 12]) {
        const { status, body } = await pharmacy.setCode(bad);
        assert.equal(status, 400, `${bad}: ${JSON.stringify(body)}`);
      }
      const taken = await pharmacy.setCode('tem');
      assert.equal(taken.status, 409);
      assert.equal(taken.body.error.code, 'BRANCH_CODE_TAKEN');

      // Another pharmacy's branch may have the same code
      const other = await newPharmacy('Accra');
      assert.equal((await other.setCode('TEM')).status, 200);
      // And a branch keeps its own code when saved again
      assert.equal((await pharmacy.setCode('TEM', tema)).status, 200);
    });

    it('fix the code once a number carries it, while the rest can still change', async () => {
      const pharmacy = await newPharmacy();
      assert.equal((await pharmacy.setCode('ACC')).status, 200);
      // Changed again before any number carries it
      assert.equal((await pharmacy.setCode('ACR')).status, 200);
      assert.equal((await pharmacy.sell()).sale_number, `SL-ACR-${YEAR}-0001`);

      const read = await pharmacy.request('GET', `/branches/${pharmacy.branchId}`);
      assert.equal(read.body.data.code_fixed, true);
      for (const code of ['ACC', null, '']) {
        const { status, body } = await pharmacy.setCode(code);
        assert.equal(status, 409, `${code}: ${JSON.stringify(body)}`);
        assert.equal(body.error.code, 'BRANCH_CODE_FIXED');
      }
      // The same code again, and other details, are fine
      const renamed = await pharmacy.request('PUT', `/branches/${pharmacy.branchId}`, { body: { name: 'Accra Ring Road', code: 'acr' } });
      assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
      assert.equal(renamed.body.data.name, 'Accra Ring Road');
      assert.equal(renamed.body.data.code, 'ACR');
    });

    it('fix the code once a document numbered per organization carries it', async () => {
      const pharmacy = await newPharmacy();
      const tema = await pharmacy.addBranch('Tema', 'TEM');
      assert.equal((await pharmacy.order({ branch_id: tema })).po_number, `PO-TEM-${YEAR}-0001`);
      const { status, body } = await pharmacy.setCode('TMA', tema);
      assert.equal(status, 409);
      assert.equal(body.error.code, 'BRANCH_CODE_FIXED');
      // The pharmacy's other branch is not held by it
      assert.equal((await pharmacy.setCode('ACC')).status, 200);
    });

    it('let a new branch start with a code, and only admins set one', async () => {
      const pharmacy = await newPharmacy();
      const created = await pharmacy.request('POST', '/branches', { body: { name: 'Kasoa', code: 'ksa' } });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.data.code, 'KSA');
      assert.equal(created.body.data.code_fixed, false);

      const again = await pharmacy.request('POST', '/branches', { body: { name: 'Kasoa 2', code: 'KSA' } });
      assert.equal(again.status, 409);
      assert.equal(again.body.error.code, 'BRANCH_CODE_TAKEN');

      const none = await pharmacy.request('POST', '/branches', { body: { name: 'Madina' } });
      assert.equal(none.status, 201);
      assert.equal(none.body.data.code, null);
      assert.equal(none.body.data.suggested_code, 'MAD');

      assert.equal((await pharmacy.setCode('XYZ', pharmacy.branchId, 'cashier')).status, 403);
    });
  });

  describe('in the Sales search', () => {
    it('find coded receipt numbers as printed, as typed, by prefix and by number alone', async () => {
      const pharmacy = await newPharmacy();
      const plain = await pharmacy.sell();
      assert.equal((await pharmacy.setCode('ACC')).status, 200);
      const coded = await pharmacy.sell();
      const second = await pharmacy.sell();

      const search = async (text) => {
        const { status, body } = await pharmacy.request('GET', `/sales?search=${encodeURIComponent(text)}`);
        assert.equal(status, 200, JSON.stringify(body));
        return body.data.map((sale) => sale.sale_number).sort();
      };
      assert.deepEqual(await search(`SL-ACC-${YEAR}-0001`), [coded.sale_number]);
      assert.deepEqual(await search(`sl-acc-${YEAR}-2`), [second.sale_number]);
      assert.deepEqual(await search('SL-ACC'), [coded.sale_number, second.sale_number].sort());
      assert.deepEqual(await search(`sl-acc-${YEAR}`), [coded.sale_number, second.sale_number].sort());
      assert.deepEqual(await search('1'), [coded.sale_number, plain.sale_number].sort());
      assert.deepEqual(await search(`SL-${YEAR}-1`), [plain.sale_number]);
    });
  });
});
