/**
 * Attachments (1.5.0, migration 045, services/attachments.js,
 * routes/attachments.js): photos and scans kept as files beside the
 * database, named by their SHA-256. Owner's decisions: no plan feature of
 * their own (a prescription's scans come with Prescriptions), and a
 * prescription's scans are kept once anything is dispensed.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { startTestServer } from './harness.js';
import { makeTempDir, removeDir } from './backupFixtures.js';

// Pictures as the server recognises them: by their first bytes
const jpeg = (size = 300) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(size)]);
const png = (size = 300) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(size)]);
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

describe('Attachments', () => {
  let t;
  let dataDir;

  before(async () => {
    dataDir = makeTempDir('adurofie-attachments-');
    t = await startTestServer({ dataDir, roles: ['admin', 'pharmacist', 'technician', 'cashier'] });
  });

  after(async () => {
    await t?.close();
    removeDir(dataDir);
  });

  const as = (role, method, route, body) => t.request(method, route, { body, as: role });
  const storedFile = (bytes, ext) => path.join(dataDir, 'attachments', sha(bytes).slice(0, 2), `${sha(bytes)}.${ext}`);
  const upload = (role, body, bytes) => as(role, 'POST', '/attachments', { data: bytes.toString('base64'), ...body });

  async function prescription() {
    const product = await t.createProduct({ name: `Rx item ${crypto.randomBytes(3).toString('hex')}` });
    const batch = await t.createBatch(product, { quantity: 20, selling_price: 5 });
    const created = await as('pharmacist', 'POST', '/prescriptions', { prescriber_name: 'Dr Asante', items: [{ product_id: product.id, quantity: 4 }] });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return { rx: created.body.data, product, batch };
  }

  // The file and its preview, as the app would read them
  async function readBytes(route, role = 'pharmacist') {
    const response = await fetch(`${t.baseUrl}${route}`, { headers: { Authorization: `Bearer ${t.tokens[role]}` } });
    return { status: response.status, type: response.headers.get('content-type'), bytes: Buffer.from(await response.arrayBuffer()) };
  }

  it('keeps a prescription\'s scanned pages as files named by their contents', async () => {
    const { rx } = await prescription();
    const page1 = jpeg();
    const thumb = jpeg(60);
    const added = await upload('pharmacist', { entity_type: 'prescription', entity_id: rx.id, thumbnail: thumb.toString('base64'), file_name: 'page 1.jpg' }, page1);
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.deepEqual(
      [added.body.data.kind, added.body.data.mime_type, added.body.data.size_bytes, added.body.data.has_thumbnail, added.body.data.original_name],
      ['scan', 'image/jpeg', page1.length, true, 'page 1.jpg']
    );
    assert.deepEqual(fs.readFileSync(storedFile(page1, 'jpg')), page1);
    assert.ok(fs.existsSync(storedFile(thumb, 'jpg')), 'the preview is a file too');

    // A data: URL works too, and a second page is listed after the first
    const page2 = png();
    const second = await upload('pharmacist', { entity_type: 'prescription', entity_id: rx.id }, page2);
    assert.equal(second.status, 201);
    await as('pharmacist', 'POST', '/attachments', { entity_type: 'prescription', entity_id: rx.id, data: `data:image/png;base64,${png().toString('base64')}` });
    const listed = (await as('pharmacist', 'GET', `/attachments?entity_type=prescription&entity_id=${rx.id}`)).body.data;
    assert.deepEqual(listed.slice(0, 2).map((row) => row.mime_type), ['image/jpeg', 'image/png']);
    assert.equal(listed.length, 3);

    const file = await readBytes(`/attachments/${added.body.data.id}/file`);
    assert.deepEqual([file.status, file.type], [200, 'image/jpeg']);
    assert.deepEqual(file.bytes, page1);
    const preview = await readBytes(`/attachments/${added.body.data.id}/thumbnail`);
    assert.deepEqual(preview.bytes, thumb);
    assert.equal((await readBytes(`/attachments/${second.body.data.id}/thumbnail`)).status, 404, 'no preview sent');

    // The audit trail names the record, never the picture
    const entry = await t.db('audit_logs').where({ entity_id: rx.id, action: 'attachment_added' }).first();
    assert.match(entry.description, new RegExp(`prescription ${rx.prescription_number}`));
    assert.ok(!JSON.stringify(entry).includes(page1.toString('base64').slice(0, 40)));
  });

  it('keeps the same picture once, however often it is added', async () => {
    const { rx } = await prescription();
    const page = jpeg();
    await upload('pharmacist', { entity_type: 'prescription', entity_id: rx.id }, page);
    await upload('pharmacist', { entity_type: 'prescription', entity_id: rx.id }, page);
    assert.equal(await t.count('attachments', { sha256: sha(page) }), 2);
    assert.deepEqual(fs.readdirSync(path.dirname(storedFile(page, 'jpg'))).filter((name) => name.startsWith(sha(page))), [`${sha(page)}.jpg`]);
  });

  it('takes JPEG, PNG and WebP pictures only, up to 5 MB', async () => {
    const { rx } = await prescription();
    const refused = async (body, status, code) => {
      const answer = await as('pharmacist', 'POST', '/attachments', { entity_type: 'prescription', entity_id: rx.id, ...body });
      assert.equal(answer.status, status, JSON.stringify(answer.body));
      if (code) assert.equal(answer.body.error.code, code);
    };
    await refused({ data: Buffer.from('%PDF-1.7 not a picture').toString('base64') }, 415, 'ATTACHMENT_TYPE');
    await refused({ data: jpeg(5 * 1024 * 1024).toString('base64') }, 413, 'ATTACHMENT_TOO_LARGE');
    await refused({ data: 'not base64 at all!' }, 400);
    await refused({}, 400);
    await refused({ data: jpeg().toString('base64'), thumbnail: jpeg(300 * 1024).toString('base64') }, 413);
    await refused({ data: jpeg().toString('base64'), kind: 'logo' }, 400);
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), crypto.randomBytes(100)]);
    assert.equal((await upload('pharmacist', { entity_type: 'prescription', entity_id: rx.id }, webp)).body.data.mime_type, 'image/webp');
    // Refused requests leave nothing behind
    assert.equal(await t.count('attachments', { entity_id: rx.id }), 1);
  });

  it('follows the record: its organization, its permissions', async () => {
    const { rx } = await prescription();
    const page = jpeg();
    assert.equal((await upload('pharmacist', { entity_type: 'invoice', entity_id: rx.id }, page)).status, 400);
    assert.equal((await upload('pharmacist', { entity_type: 'prescription', entity_id: 'no-such-prescription' }, page)).status, 404);
    // A cashier has no prescription permissions: no scans to add or see
    assert.equal((await upload('cashier', { entity_type: 'prescription', entity_id: rx.id }, page)).status, 403);
    const added = await upload('pharmacist', { entity_type: 'prescription', entity_id: rx.id }, page);
    assert.equal((await as('cashier', 'GET', `/attachments?entity_type=prescription&entity_id=${rx.id}`)).status, 403);
    assert.equal((await readBytes(`/attachments/${added.body.data.id}/file`, 'cashier')).status, 403);
    // Another organization's prescription is never found
    const other = await t.db('organizations').whereNot('id', t.organization.id).first();
    if (other) assert.equal((await upload('pharmacist', { entity_type: 'organization', entity_id: other.id }, page)).status, 404);
  });

  it('lets a prescription\'s scans be removed only until something is dispensed', async () => {
    const { rx, product, batch } = await prescription();
    const first = (await upload('pharmacist', { entity_type: 'prescription', entity_id: rx.id }, jpeg())).body.data;
    const second = (await upload('pharmacist', { entity_type: 'prescription', entity_id: rx.id }, jpeg())).body.data;
    assert.equal((await as('pharmacist', 'DELETE', `/attachments/${first.id}`)).status, 200);
    assert.equal((await as('pharmacist', 'DELETE', `/attachments/${first.id}`)).status, 404, 'already removed');
    const listed = (await as('pharmacist', 'GET', `/attachments?entity_type=prescription&entity_id=${rx.id}`)).body.data;
    assert.deepEqual(listed.map((row) => row.id), [second.id]);
    // Removed, but its file stays: an older backup restored still finds it
    const row = await t.db('attachments').where({ id: first.id }).first();
    assert.ok(row.removed_at && row.removed_by);
    assert.ok(fs.existsSync(path.join(dataDir, 'attachments', row.sha256.slice(0, 2), `${row.sha256}.${row.file_ext}`)));
    const withRemoved = (await as('pharmacist', 'GET', `/attachments?entity_type=prescription&entity_id=${rx.id}&include_removed=1`)).body.data;
    assert.equal(withRemoved.length, 2);

    const sale = await as('pharmacist', 'POST', '/sales', {
      items: [{ product_id: product.id, batch_number: batch.batch_number, quantity: 2 }],
      payment_method: 'Cash',
      prescription_id: rx.id,
    });
    assert.equal(sale.status, 201, JSON.stringify(sale.body));
    const locked = await as('pharmacist', 'DELETE', `/attachments/${second.id}`);
    assert.equal(locked.status, 409);
    assert.equal(locked.body.error.code, 'ATTACHMENT_LOCKED');
    // Pages can still be added
    assert.equal((await upload('pharmacist', { entity_type: 'prescription', entity_id: rx.id }, jpeg())).status, 201);
  });

  it('keeps one photo per product and one receipt logo, the new one replacing the old', async () => {
    const product = await t.createProduct({ name: 'Photo product' });
    const first = await upload('technician', { entity_type: 'product', entity_id: product.id }, jpeg());
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.data.kind, 'photo');
    const second = await upload('technician', { entity_type: 'product', entity_id: product.id }, png());
    assert.equal(second.status, 201);
    const photos = (await as('cashier', 'GET', `/attachments?entity_type=product&entity_id=${product.id}`)).body.data;
    assert.deepEqual(photos.map((row) => row.id), [second.body.data.id], 'anyone who sees products sees its photo');
    assert.equal((await upload('cashier', { entity_type: 'product', entity_id: product.id }, jpeg())).status, 403);

    // The logo: Settings > Receipt, the user's own organization
    assert.equal((await upload('cashier', { entity_type: 'organization', entity_id: t.organization.id }, png())).status, 403);
    const logo = await upload('admin', { entity_type: 'organization', entity_id: t.organization.id }, png());
    assert.equal(logo.status, 201);
    assert.equal(logo.body.data.kind, 'logo');
    await upload('admin', { entity_type: 'organization', entity_id: t.organization.id }, png());
    assert.equal(await t.count('attachments', { entity_type: 'organization', removed_at: null }), 1);
    assert.equal((await readBytes(`/attachments/${logo.body.data.id}/file`, 'cashier')).status, 404, 'the replaced logo is gone');
  });

  it('counts a prescription\'s scanned pages in the list and the details', async () => {
    const { rx } = await prescription();
    const read = async () => [
      (await as('pharmacist', 'GET', `/prescriptions?search=${rx.prescription_number}&status=all`)).body.data.find((row) => row.id === rx.id)?.scan_count,
      (await as('pharmacist', 'GET', `/prescriptions/${rx.id}`)).body.data.scan_count,
    ];
    assert.deepEqual(await read(), [0, 0]);
    const first = (await upload('pharmacist', { entity_type: 'prescription', entity_id: rx.id }, jpeg())).body.data;
    await upload('pharmacist', { entity_type: 'prescription', entity_id: rx.id }, jpeg());
    assert.deepEqual(await read(), [2, 2]);
    await as('pharmacist', 'DELETE', `/attachments/${first.id}`);
    assert.deepEqual(await read(), [1, 1], 'removed pages don\'t count');
  });

  it('gives every user the receipt logo and the products\' photos', async () => {
    const logo = (await upload('admin', { entity_type: 'organization', entity_id: t.organization.id }, png())).body.data;
    const runtime = async () => (await as('cashier', 'GET', '/settings/runtime')).body.data.receipt;
    assert.deepEqual([(await runtime()).logoId, (await runtime()).showLogo], [logo.id, true]);

    const product = await t.createProduct({ name: `Photo till ${crypto.randomBytes(3).toString('hex')}` });
    await t.createBatch(product, { quantity: 5 });
    const photo = (await upload('admin', { entity_type: 'product', entity_id: product.id, thumbnail: jpeg(40).toString('base64') }, jpeg())).body.data;
    const listed = (await as('cashier', 'GET', `/products?search=${encodeURIComponent(product.name)}`)).body.data[0];
    assert.deepEqual(listed.photo, { id: photo.id, has_thumbnail: true });
    const till = (await as('cashier', 'GET', `/sales/pos-products?search=${encodeURIComponent(product.name)}`)).body.data[0];
    assert.deepEqual(till.photo, { id: photo.id, has_thumbnail: true });
    assert.deepEqual((await as('cashier', 'GET', `/products/${product.id}`)).body.data.photo, { id: photo.id, has_thumbnail: true });

    await as('admin', 'DELETE', `/attachments/${photo.id}`);
    assert.equal((await as('cashier', 'GET', `/products/${product.id}`)).body.data.photo, null);
    await as('admin', 'DELETE', `/attachments/${logo.id}`);
    assert.deepEqual([(await runtime()).logoId, (await runtime()).showLogo], [null, false]);
  });

  it('says so when a file isn\'t on this PC', async () => {
    const { rx } = await prescription();
    const page = jpeg();
    const added = (await upload('pharmacist', { entity_type: 'prescription', entity_id: rx.id }, page)).body.data;
    fs.rmSync(storedFile(page, 'jpg'));
    const response = await fetch(`${t.baseUrl}/attachments/${added.id}/file`, { headers: { Authorization: `Bearer ${t.tokens.pharmacist}` } });
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error.code, 'ATTACHMENT_FILE_MISSING');
  });
});
