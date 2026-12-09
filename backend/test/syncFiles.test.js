/**
 * Photos and scans travelling with sync, the cloud's side
 * (services/syncFiles.js, routes in routes/cloudJoin.js; cloud phase 5), on
 * the real cloud server: each pharmacy's files in a folder of its own, only
 * pictures that are what their names say, and a PC handed only the files of
 * records it may have (a prescription's scans stay with its branch's PCs).
 * A PC's side is test/cloudFiles.test.js.
 *
 * PostgreSQL only: the cloud runs on it.
 */
import './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { testsRunOnPostgres, postgresOnly, createPostgresTestDatabase } from './postgresTestDatabase.js';
import { licenceToken, FULL_PLAN, TEST_KID, TEST_PUBLIC_KEY } from './licenceSigning.js';

const DIR = testsRunOnPostgres() ? fs.mkdtempSync(path.join(os.tmpdir(), 'adurofie-sync-files-')) : null;
if (DIR) {
  process.env.TEST_PHARMACY_DIRECTORY_URL = process.env.TEST_DATABASE_URL;
  process.env.DATA_DIR = path.join(DIR, 'cloud');
  fs.mkdirSync(process.env.DATA_DIR);
}

const PASSWORD = 'Echo-password-1';
const MAIN_PC = 'echo-main-pc-0001';
const ACCRA_PC = 'echo-accra-pc-0001';
const LICENCE_KEY = 'ECHO-MAIN-PCKE-Y000-0001';

const png = (size = 300) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(size)]);
const jpeg = (size = 300) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(size)]);
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const nameOf = (bytes, ext = 'png') => `${sha(bytes)}.${ext}`;

describe('The cloud keeping and handing out photos and scans', { skip: postgresOnly('the cloud server runs on PostgreSQL') }, () => {
  let backend;
  let directory;
  let pharmacies;
  let server;
  let root;
  let pharmacy;
  const ids = {};
  const tokens = {};

  const conn = () => pharmacies.databaseFor(pharmacy);
  const pharmacyFolder = () => path.join(process.env.DATA_DIR, 'pharmacies', 'echo', 'attachments');
  const storedOnCloud = (bytes, ext = 'png') => path.join(pharmacyFolder(), sha(bytes).slice(0, 2), nameOf(bytes, ext));

  async function call(method, route, { token, body } = {}) {
    const headers = { 'content-type': 'application/json', 'x-pharmacy-code': 'echo' };
    if (token) headers.authorization = `Bearer ${token}`;
    const response = await fetch(`${root}/api/v1${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }

  // As a PC: its device token, JSON or a file's bytes
  async function asPc(pc, method, route, { json, bytes } = {}) {
    const headers = { authorization: `Bearer ${tokens[pc]}` };
    if (json !== undefined) headers['content-type'] = 'application/json';
    if (bytes !== undefined) headers['content-type'] = 'application/octet-stream';
    const response = await fetch(`${root}/api/v1/sync${route}`, { method, headers, body: json !== undefined ? JSON.stringify(json) : bytes });
    const type = response.headers.get('content-type') || '';
    if (type.includes('application/json')) return { status: response.status, body: await response.json() };
    return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()) };
  }

  const sendFile = (pc, bytes, name = nameOf(bytes)) => asPc(pc, 'PUT', `/files/${name}`, { bytes });

  // The pharmacy echo: Main (its main PC) and Accra (its own PC)
  async function makePharmacy() {
    const url = await createPostgresTestDatabase();
    const databaseName = new URL(url).pathname.slice(1);
    const { generateId, now } = backend.helpers;
    const db = pharmacies.databaseFor({ database_name: databaseName });
    await db.migrate.latest();
    const stamp = now();
    ids.org = generateId();
    await db('organizations').insert({ id: ids.org, name: 'Echo Pharmacy', created_at: stamp, updated_at: stamp });
    for (const [name, code] of [
      ['Main', 'MAI'],
      ['Accra', 'ACC'],
    ]) {
      ids[name] = generateId();
      await db('branches').insert({ id: ids[name], organization_id: ids.org, name, code, is_active: 1, is_main: name === 'Main' ? 1 : 0, created_at: stamp });
    }
    ids.admin = generateId();
    await db('users').insert({
      id: ids.admin,
      organization_id: ids.org,
      branch_id: ids.Main,
      username: 'admin',
      password_hash: await bcrypt.hash(PASSWORD, 4),
      full_name: 'admin',
      role: 'admin',
      is_active: 1,
      created_at: stamp,
      updated_at: stamp,
    });
    await db('licenses').insert({
      id: generateId(),
      organization_id: ids.org,
      license_key: LICENCE_KEY,
      tier: 'enterprise',
      plan_code: 'enterprise',
      status: 'active',
      activated_at: stamp,
      features: JSON.stringify(FULL_PLAN),
      limits: '{}',
      licence_token: licenceToken({ licenseKey: LICENCE_KEY, deviceId: MAIN_PC, plan: 'enterprise', tier: 'ENTERPRISE', features: FULL_PLAN }),
      created_at: stamp,
      updated_at: stamp,
    });
    await db('system_settings').insert({ id: generateId(), organization_id: ids.org, setting_key: 'currency', setting_value: 'GHS', setting_type: 'string', created_at: stamp, updated_at: stamp });
    ids.product = generateId();
    await db('products').insert({ id: ids.product, organization_id: ids.org, name: 'Amoxicillin 250mg', is_active: 1, created_at: stamp, updated_at: stamp });
    ids.accraRx = generateId();
    await db('prescriptions').insert({
      id: ids.accraRx,
      organization_id: ids.org,
      branch_id: ids.Accra,
      prescription_number: 'RX-ACC-2026-0001',
      status: 'pending',
      created_at: stamp,
      updated_at: stamp,
    });

    const row = await directory.addPharmacy({ code: 'echo', name: 'Echo Pharmacy', organizationId: ids.org, databaseName });
    const { addDevice } = await import('../src/db/directory/devices.js');
    tokens.main = (await addDevice(directory.openDirectory(), { pharmacyId: row.id, deviceId: MAIN_PC, name: 'MAIN-DESK', branchIds: [ids.Main] })).token;
    tokens.accra = (await addDevice(directory.openDirectory(), { pharmacyId: row.id, deviceId: ACCRA_PC, name: 'ACCRA-DESK', branchIds: [ids.Accra] })).token;
    return row;
  }

  // An attachment row naming these bytes
  async function attachmentRow(entityType, entityId, bytes, fields = {}) {
    const { generateId, now } = backend.helpers;
    const row = {
      id: generateId(),
      organization_id: ids.org,
      entity_type: entityType,
      entity_id: entityId,
      kind: entityType === 'prescription' ? 'scan' : 'photo',
      sha256: sha(bytes),
      file_ext: 'png',
      mime_type: 'image/png',
      size_bytes: bytes.length,
      created_at: now(),
      ...fields,
    };
    await conn()('attachments').insert(row);
    return row;
  }

  before(async () => {
    backend = {
      database: await import('../src/config/database.js'),
      helpers: await import('../src/utils/helpers.js'),
      cloud: await import('../src/cloud.js'),
    };
    (await import('../src/services/licenceToken.js')).trustLicencePublicKeysForTests({ [TEST_KID]: TEST_PUBLIC_KEY });
    directory = await import('../src/db/directory/directory.js');
    pharmacies = await import('../src/db/pharmacyDatabases.js');
    await directory.migrateDirectory();
    pharmacy = await makePharmacy();
    server = await new Promise((resolve) => {
      const listening = backend.cloud.createCloudApp({ webDir: null }).listen(0, '127.0.0.1', () => resolve(listening));
    });
    root = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (backend) await backend.database.closeConnections();
    if (DIR) fs.rmSync(DIR, { recursive: true, force: true });
  });

  it("keeps a PC's photos in the pharmacy's own folder, once", async () => {
    const photo = png();
    const preview = png(40);
    const asked = await asPc('main', 'POST', '/files/missing', { json: { files: [nameOf(photo), nameOf(preview), nameOf(photo)] } });
    assert.equal(asked.status, 200, JSON.stringify(asked.body));
    assert.deepEqual(asked.body.data.missing, [nameOf(photo), nameOf(preview)], 'each once');

    const sent = await sendFile('main', photo);
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    assert.deepEqual(sent.body.data, { name: nameOf(photo), stored: true });
    assert.ok(fs.readFileSync(storedOnCloud(photo)).equals(photo));
    assert.ok(!fs.existsSync(path.join(process.env.DATA_DIR, 'attachments')), 'never in a folder of every pharmacy');

    const again = await sendFile('accra', photo);
    assert.equal(again.status, 200);
    assert.equal(again.body.data.stored, false);
    assert.deepEqual((await asPc('main', 'POST', '/files/missing', { json: { files: [nameOf(photo), nameOf(preview)] } })).body.data.missing, [nameOf(preview)]);
  });

  it("refuses a file that isn't what its name says", async () => {
    const picture = png();
    const refusals = [
      [await sendFile('main', picture, 'not-a-name.png'), 400, 'VALIDATION_ERROR'],
      [await sendFile('main', picture, nameOf(png())), 400, 'ATTACHMENT_CORRUPT'],
      [await sendFile('main', jpeg(), nameOf(picture)), 415, 'ATTACHMENT_TYPE'],
      [await sendFile('main', png(5 * 1024 * 1024 + 2048), nameOf(picture)), 413, 'ATTACHMENT_TOO_LARGE'],
      [await asPc('main', 'POST', '/files/missing', { json: { files: ['../../pharmacy.db'] } }), 400, 'VALIDATION_ERROR'],
      [await asPc('main', 'POST', '/files/missing', { json: { files: Array.from({ length: 501 }, () => nameOf(png(12))) } }), 400, 'VALIDATION_ERROR'],
    ];
    for (const [answer, status, code] of refusals) {
      assert.equal(answer.status, status, JSON.stringify(answer.body));
      assert.equal(answer.body.error.code, code);
    }
    assert.ok(!fs.existsSync(storedOnCloud(picture)), 'nothing kept');

    const noToken = await fetch(`${root}/api/v1/sync/files/${nameOf(picture)}`, { method: 'PUT', body: picture, headers: { 'content-type': 'application/octet-stream' } });
    assert.equal(noToken.status, 401);
  });

  it('hands a PC only the files of the records it may have', async () => {
    const photo = png();
    const scan = png();
    const notSentYet = png();
    const nobodys = png();
    for (const bytes of [photo, scan, nobodys]) assert.equal((await sendFile('main', bytes)).status, 201);
    await attachmentRow('product', ids.product, photo);
    await attachmentRow('prescription', ids.accraRx, scan);
    await attachmentRow('product', ids.product, png(), { thumb_sha256: sha(notSentYet), thumb_ext: 'png' });

    const got = await asPc('main', 'GET', `/files/${nameOf(photo)}`);
    assert.equal(got.status, 200);
    assert.ok(got.bytes.equals(photo));

    // Accra's prescription: its scans for Accra's PC only
    const forMain = await asPc('main', 'GET', `/files/${nameOf(scan)}`);
    assert.equal(forMain.status, 404);
    assert.equal(forMain.body.error.code, 'NOT_FOUND');
    assert.ok((await asPc('accra', 'GET', `/files/${nameOf(scan)}`)).bytes.equals(scan));

    // A preview the cloud is still waiting for; a file no record names
    assert.equal((await asPc('accra', 'GET', `/files/${nameOf(notSentYet)}`)).body.error.code, 'FILE_NOT_HERE_YET');
    assert.equal((await asPc('accra', 'GET', `/files/${nameOf(nobodys)}`)).body.error.code, 'NOT_FOUND');
  });

  it("keeps the cloud's own pages' photos there too, and says when one is on its way", async () => {
    const admin = await call('POST', '/auth/login', { body: { username: 'admin', password: PASSWORD } });
    assert.equal(admin.status, 200, JSON.stringify(admin.body));
    const token = admin.body.data.token;

    const photo = png();
    const added = await call('POST', '/attachments', { token, body: { entity_type: 'product', entity_id: ids.product, data: photo.toString('base64') } });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.ok(fs.readFileSync(storedOnCloud(photo)).equals(photo), "in the pharmacy's folder");
    // A PC fetches it
    assert.ok((await asPc('accra', 'GET', `/files/${nameOf(photo)}`)).bytes.equals(photo));

    // A row whose file its PC hasn't sent yet
    const coming = png();
    const row = await attachmentRow('product', ids.product, coming);
    const shown = await call('GET', `/attachments/${row.id}/file`, { token });
    assert.equal(shown.status, 404);
    assert.equal(shown.body.error.code, 'ATTACHMENT_NOT_HERE_YET');
    assert.match(shown.body.error.message, /next sync of the PC/);

    assert.equal((await sendFile('main', coming)).status, 201);
    const response = await fetch(`${root}/api/v1/attachments/${row.id}/file`, { headers: { authorization: `Bearer ${token}`, 'x-pharmacy-code': 'echo' } });
    assert.equal(response.status, 200);
    assert.ok(Buffer.from(await response.arrayBuffer()).equals(coming));
  });
});
