/**
 * The admin platform's commands on the cloud (routes/cloudAdmin.js,
 * services/adminCommands.js; cloud phase 5 step 2, owner's decisions
 * 2026-12-10): only commands signed with the admin platform's key, for this
 * request, within 5 minutes and once each; then the pharmacies, their PCs and
 * invites, suspending and allowing again. Support's view of each PC (phase 5
 * step 3): a PC says why it stopped, and support frees a PC.
 *
 * The keys' rules run on both databases; the server parts on PostgreSQL only
 * (the cloud runs on it).
 */
import './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { testsRunOnPostgres, postgresOnly, createPostgresTestDatabase } from './postgresTestDatabase.js';

if (testsRunOnPostgres()) process.env.TEST_PHARMACY_DIRECTORY_URL = process.env.TEST_DATABASE_URL;

const { adminCommandKeys, keyId, bodyHash, COMMAND_HEADER } = await import('../src/services/adminCommands.js');

const newKey = () => crypto.generateKeyPairSync('ed25519');
const publicText = (pair) => pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const ADMIN = { id: 'admin-user-1', email: 'support@adurofie.test' };

/** A command signed as the admin platform signs it; any part can be changed */
function signCommand({ pair, method, path, body = '', at = new Date(), nonce = crypto.randomBytes(16).toString('base64url'), admin = ADMIN, ...rest }) {
  const claims = {
    typ: 'cloud_command',
    kid: keyId(pair.publicKey),
    method,
    path,
    body: bodyHash(Buffer.from(body)),
    at: new Date(at).toISOString(),
    nonce,
    admin,
    ...rest,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signature = crypto.sign(null, Buffer.from(`v1.${payload}`), pair.privateKey).toString('base64url');
  return `v1.${payload}.${signature}`;
}

describe("The cloud's keys for the admin platform's commands", () => {
  it('reads base64 SPKI Ed25519 keys, separated by commas or spaces, and stops at one it can\'t use', () => {
    const first = newKey();
    const second = newKey();
    const keys = adminCommandKeys(`${publicText(first)}, ${publicText(second)}\n`);
    assert.deepEqual([...keys.keys()].sort(), [keyId(first.publicKey), keyId(second.publicKey)].sort());
    assert.equal(adminCommandKeys('').size, 0);
    assert.equal(adminCommandKeys(undefined).size, 0);
    assert.throws(() => adminCommandKeys('not-a-key'), /not a base64 SPKI public key/);
    const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    assert.throws(() => adminCommandKeys(rsa), /not an Ed25519 key/);
  });
});

describe("The admin platform's commands on the cloud", { skip: postgresOnly('the cloud server runs on PostgreSQL') }, () => {
  const pair = newKey();
  let backend;
  let directory;
  let pharmacies;
  let server;
  let root;
  let unlinked;
  let pharmacy;
  const ids = {};

  /** A request; sign: false sends none, or a header to send as it is */
  async function command(method, path, { body, sign = true, header, url = root, ...signing } = {}) {
    const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
    const headers = {};
    if (text) headers['content-type'] = 'application/json';
    if (header !== undefined) headers[COMMAND_HEADER] = header;
    else if (sign) headers[COMMAND_HEADER] = signCommand({ pair, method, path: `/api/v1/admin${path}`, body: text, ...signing });
    const response = await fetch(`${url}/api/v1/admin${path}`, { method, headers, body: text || undefined });
    return { status: response.status, body: await response.json() };
  }

  // The pharmacy kofi: its own database with two branches, two PCs (one
  // revoked), linked to the admin platform's pharmacy admin-pharmacy-kofi
  async function makePharmacy() {
    const url = await createPostgresTestDatabase();
    const databaseName = new URL(url).pathname.slice(1);
    const { generateId, now } = backend.helpers;
    const db = pharmacies.databaseFor({ database_name: databaseName });
    await db.migrate.latest();
    const stamp = now();
    ids.org = generateId();
    await db('organizations').insert({ id: ids.org, name: 'Kofi Pharmacy', created_at: stamp, updated_at: stamp });
    for (const [name, code] of [
      ['Main', 'MAI'],
      ['Takoradi', 'TAK'],
    ]) {
      ids[name] = generateId();
      await db('branches').insert({ id: ids[name], organization_id: ids.org, name, code, is_active: 1, is_main: name === 'Main' ? 1 : 0, created_at: stamp });
    }
    const row = await directory.addPharmacy({ code: 'kofi', name: 'Kofi Pharmacy', organizationId: ids.org, databaseName });
    await directory.openDirectory()('pharmacies').where('id', row.id).update({ admin_pharmacy_id: 'admin-pharmacy-kofi', licence_id: 'licence-kofi' });
    const { addDevice } = await import('../src/db/directory/devices.js');
    await addDevice(directory.openDirectory(), { pharmacyId: row.id, deviceId: 'kofi-main-pc-01', name: 'MAIN-DESK', branchIds: [ids.Main] });
    const old = await addDevice(directory.openDirectory(), { pharmacyId: row.id, deviceId: 'kofi-old-pc-001', name: 'OLD-DESK', branchIds: [ids.Takoradi] });
    await directory.openDirectory()('devices').where('id', old.device.id).update({ revoked_at: now() });
    ids.seen = new Date(Date.now() - 60 * 1000).toISOString();
    await directory.openDirectory()('devices').where('device_id', 'kofi-main-pc-01').update({ last_seen_at: ids.seen });
    return row;
  }

  // The answer's status is saved once it is sent
  async function savedCommand(nonce) {
    for (let tries = 0; tries < 50; tries += 1) {
      const row = await directory.openDirectory()('admin_commands').where('nonce', nonce).first();
      if (row?.status) return row;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return directory.openDirectory()('admin_commands').where('nonce', nonce).first();
  }

  const listen = (app) =>
    new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });

  before(async () => {
    backend = {
      database: await import('../src/config/database.js'),
      helpers: await import('../src/utils/helpers.js'),
      cloud: await import('../src/cloud.js'),
    };
    directory = await import('../src/db/directory/directory.js');
    pharmacies = await import('../src/db/pharmacyDatabases.js');
    await directory.migrateDirectory();
    pharmacy = await makePharmacy();
    server = await listen(backend.cloud.createCloudApp({ webDir: null, adminKeys: adminCommandKeys(publicText(pair)) }));
    root = `http://127.0.0.1:${server.address().port}`;
    unlinked = await listen(backend.cloud.createCloudApp({ webDir: null, adminKeys: new Map() }));
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (unlinked) await new Promise((resolve) => unlinked.close(resolve));
    if (backend) await backend.database.closeConnections();
  });

  it('takes only commands signed with its key, for this request, within 5 minutes and once each', async () => {
    const nonce = crypto.randomBytes(16).toString('base64url');
    const hello = await command('GET', '/hello', { nonce });
    assert.equal(hello.status, 200, JSON.stringify(hello.body));
    assert.equal(hello.body.data.cloud, true);
    assert.deepEqual(hello.body.data.admin, ADMIN);
    assert.ok(hello.body.data.schema);
    assert.ok(Math.abs(Date.parse(hello.body.data.serverTime) - Date.now()) < 60 * 1000);

    // Once only, and recorded with who sent it and the answer
    const again = await command('GET', '/hello', { nonce });
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'COMMAND_REPEATED');
    const saved = await savedCommand(nonce);
    assert.equal(saved.admin_user_id, ADMIN.id);
    assert.equal(saved.admin_email, ADMIN.email);
    assert.equal(saved.method, 'GET');
    assert.equal(saved.path, '/api/v1/admin/hello');
    assert.equal(saved.status, 200);
    assert.equal(saved.key_id, keyId(pair.publicKey));

    const refused = async (answer, code = 'COMMAND_NOT_SIGNED') => {
      assert.equal(answer.status, 401, JSON.stringify(answer.body));
      assert.equal(answer.body.error.code, code);
    };
    await refused(await command('GET', '/hello', { sign: false }));
    await refused(await command('GET', '/hello', { header: 'Bearer something' }));
    await refused(await command('GET', '/hello', { pair: newKey() }));
    await refused(await command('GET', '/hello', { path: '/api/v1/admin/pharmacies' }));
    await refused(await command('GET', '/hello', { method: 'POST' }));
    await refused(await command('GET', '/hello', { typ: 'licence' }));
    await refused(await command('GET', '/hello', { admin: { email: 'no-id@adurofie.test' } }));
    await refused(await command('GET', '/hello', { nonce: 'short' }));
    await refused(await command('GET', '/hello', { at: Date.now() - 6 * 60 * 1000 }), 'COMMAND_TOO_OLD');
    await refused(await command('GET', '/hello', { at: Date.now() + 6 * 60 * 1000 }), 'COMMAND_TOO_OLD');
    // Signed for one body, sent with another
    const pharmacyCode = 'tampered-one';
    const body = JSON.stringify({ pharmacyCode, adminPharmacyId: 'admin-pharmacy-t', licenceId: 'licence-t' });
    const header = signCommand({ pair, method: 'POST', path: '/api/v1/admin/invites', body });
    await refused(await command('POST', '/invites', { header, body: body.replace('tampered-one', 'tampered-two') }));
    // Its signature, changed
    const good = signCommand({ pair, method: 'GET', path: '/api/v1/admin/hello' });
    await refused(await command('GET', '/hello', { header: `${good.slice(0, -4)}AAAA` }));
    assert.equal(await directory.openDirectory()('invites').where('pharmacy_code', 'like', 'tampered-%').first(), undefined);

    // A command too big for one
    const big = await command('POST', '/invites', { body: { pharmacyCode: 'big', padding: 'x'.repeat(70 * 1024) } });
    assert.equal(big.status, 413);

    // A cloud without the admin platform's key takes none
    const off = await command('GET', '/hello', { url: `http://127.0.0.1:${unlinked.address().port}` });
    assert.equal(off.status, 503);
    assert.equal(off.body.error.code, 'ADMIN_LINK_OFF');
  });

  it("lists the pharmacies and a pharmacy's PCs, never its database", async () => {
    await pharmacies.preparePharmacyDatabase(pharmacy);
    const listed = await command('GET', '/pharmacies');
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    const kofi = listed.body.data.pharmacies.find((row) => row.code === 'kofi');
    assert.equal(kofi.name, 'Kofi Pharmacy');
    assert.equal(kofi.status, 'active');
    assert.equal(kofi.adminPharmacyId, 'admin-pharmacy-kofi');
    assert.equal(kofi.licenceId, 'licence-kofi');
    assert.deepEqual(kofi.pcs, { count: 1, stopped: 0, lastSeenAt: ids.seen }, 'the revoked PC left out');
    assert.equal(kofi.update.ok, true);
    assert.ok(!JSON.stringify(listed.body).includes(pharmacy.database_name), "never its database's name");

    const mine = await command('GET', '/pharmacies?adminPharmacyId=admin-pharmacy-kofi');
    assert.deepEqual(
      mine.body.data.pharmacies.map((row) => row.code),
      ['kofi']
    );
    assert.deepEqual((await command('GET', '/pharmacies?adminPharmacyId=admin-pharmacy-other')).body.data.pharmacies, []);

    const one = await command('GET', '/pharmacies/KOFI');
    assert.equal(one.status, 200, JSON.stringify(one.body));
    assert.equal(one.body.data.pharmacy.code, 'kofi');
    const byName = Object.fromEntries(one.body.data.pcs.map((pc) => [pc.name, pc]));
    assert.deepEqual(byName['MAIN-DESK'].branches, [{ id: ids.Main, name: 'Main', code: 'MAI' }]);
    assert.equal(byName['MAIN-DESK'].lastSeenAt, ids.seen);
    assert.ok(byName['OLD-DESK'].revokedAt);
    assert.ok(!JSON.stringify(one.body).includes('token_hash'));
    assert.equal((await command('GET', '/pharmacies/nobody-here')).body.error.code, 'PHARMACY_NOT_FOUND');
  });

  it('suspends a pharmacy (its requests are refused) and allows it again', async () => {
    const ask = () => fetch(`${root}/api/v1/auth/me`, { headers: { 'x-pharmacy-code': 'kofi' } });
    assert.equal((await ask()).status, 401, 'signed out, but its database answers');

    const suspended = await command('POST', '/pharmacies/kofi/suspend');
    assert.equal(suspended.status, 200, JSON.stringify(suspended.body));
    assert.equal(suspended.body.data.pharmacy.status, 'suspended');
    const refused = await ask();
    assert.equal(refused.status, 403);
    assert.equal((await refused.json()).error.code, 'PHARMACY_SUSPENDED');

    const active = await command('POST', '/pharmacies/kofi/activate');
    assert.equal(active.body.data.pharmacy.status, 'active');
    assert.equal((await ask()).status, 401);
    assert.equal((await command('POST', '/pharmacies/nobody-here/suspend')).status, 404);
  });

  it('makes invites for one pharmacy and licence, suggests free codes, and lists the waiting ones', async () => {
    const codes = await command('GET', `/pharmacy-codes?name=${encodeURIComponent('Cape Coast Pharmacy & Sons')}&code=Bad_Code`);
    assert.equal(codes.status, 200, JSON.stringify(codes.body));
    assert.equal(codes.body.data.suggested, 'cape-coast-pharmacy-sons');
    assert.match(codes.body.data.problem, /lowercase letters/);
    assert.equal((await command('GET', '/pharmacy-codes?name=Kofi&code=kofi')).body.data.taken, true);
    assert.equal((await command('GET', '/pharmacy-codes?name=Kofi')).body.data.suggested, 'kofi-2', 'kofi is taken');

    assert.equal((await command('POST', '/invites', { body: { pharmacyCode: 'cape-coast' } })).status, 400, 'names its pharmacy and licence');
    const made = await command('POST', '/invites', {
      body: { pharmacyCode: 'Cape-Coast', name: 'Cape Coast Pharmacy', days: 3, adminPharmacyId: 'admin-pharmacy-cape', licenceId: 'licence-cape' },
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.match(made.body.data.code, /^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/);
    assert.equal(made.body.data.pharmacyCode, 'cape-coast');
    assert.equal(made.body.data.adminPharmacyId, 'admin-pharmacy-cape');
    const row = await directory.openDirectory()('invites').where('pharmacy_code', 'cape-coast').first();
    assert.equal(row.made_by, ADMIN.email);
    assert.equal(row.licence_id, 'licence-cape');
    assert.ok(!JSON.stringify(row).includes(made.body.data.code), 'only its hash is kept');

    const waiting = await command('GET', '/invites?adminPharmacyId=admin-pharmacy-cape');
    assert.deepEqual(
      waiting.body.data.invites.map((invite) => [invite.pharmacyCode, invite.madeBy, invite.licenceId]),
      [['cape-coast', ADMIN.email, 'licence-cape']]
    );
    assert.ok(!JSON.stringify(waiting.body).includes(made.body.data.code), 'the code is shown once');
    // The pharmacy's own invite doesn't make its code taken for it
    assert.equal((await command('GET', '/pharmacy-codes?code=cape-coast')).body.data.taken, true);
    assert.equal((await command('GET', '/pharmacy-codes?code=cape-coast&adminPharmacyId=admin-pharmacy-cape')).body.data.taken, false);

    // Another pharmacy can't take the code while the invite waits; a
    // pharmacy on the cloud gets none
    const other = await command('POST', '/invites', { body: { pharmacyCode: 'cape-coast', adminPharmacyId: 'admin-pharmacy-x', licenceId: 'licence-x' } });
    assert.equal(other.status, 409);
    assert.equal(other.body.error.code, 'CODE_INVITED');
    const onCloud = await command('POST', '/invites', { body: { pharmacyCode: 'kofi-again', adminPharmacyId: 'admin-pharmacy-kofi', licenceId: 'licence-kofi' } });
    assert.equal(onCloud.status, 409);
    assert.equal(onCloud.body.error.code, 'ALREADY_ON_CLOUD');
    assert.match(onCloud.body.error.message, /as kofi/);
    assert.equal((await command('POST', '/invites', { body: { pharmacyCode: 'kofi', adminPharmacyId: 'admin-pharmacy-y', licenceId: 'licence-y' } })).body.error.code, 'PHARMACY_TAKEN');

    // A new invite for the pharmacy, under another code, replaces the first
    const renamed = await command('POST', '/invites', { body: { pharmacyCode: 'cape-coast-two', adminPharmacyId: 'admin-pharmacy-cape', licenceId: 'licence-cape' } });
    assert.equal(renamed.status, 201);
    assert.deepEqual(
      (await command('GET', '/invites?adminPharmacyId=admin-pharmacy-cape')).body.data.invites.map((invite) => invite.pharmacyCode),
      ['cape-coast-two']
    );
  });

  it('shows a PC that says it stopped; frees a PC, whose branches then have no PC', async () => {
    const { addDevice } = await import('../src/db/directory/devices.js');
    const { keepDeviceBranches, branchesWithPc } = await import('../src/sync/branchPcs.js');
    const db = pharmacies.databaseFor(pharmacy);
    const { device, token } = await addDevice(directory.openDirectory(), { pharmacyId: pharmacy.id, deviceId: 'kofi-tako-pc-01', name: 'TAKO-DESK', branchIds: [ids.Takoradi] });
    await keepDeviceBranches(db, { deviceId: 'kofi-tako-pc-01', branchIds: [ids.Takoradi] });
    const asPc = (method, path, body) =>
      fetch(`${root}/api/v1/sync${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });

    // The PC says why it stopped; support sees it
    assert.equal((await asPc('POST', '/stopped', { code: 'SOMETHING_ELSE' })).status, 400);
    const stoppedAt = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const said = await asPc('POST', '/stopped', { code: 'DATA_RESTORED', at: stoppedAt });
    assert.equal(said.status, 200);
    assert.deepEqual((await said.json()).data.stopped, { code: 'DATA_RESTORED', at: stoppedAt });
    const future = await (await asPc('POST', '/stopped', { code: 'DATA_RESTORED', at: '2099-01-01T00:00:00.000Z' })).json();
    assert.ok(Date.parse(future.data.stopped.at) <= Date.now(), 'never a time in the future');
    const kofi = (await command('GET', '/pharmacies')).body.data.pharmacies.find((row) => row.code === 'kofi');
    assert.equal(kofi.pcs.stopped, 1);
    const tako = () => command('GET', '/pharmacies/kofi').then((answer) => answer.body.data.pcs.find((pc) => pc.id === device.id));
    assert.equal((await tako()).stopped.code, 'DATA_RESTORED');

    // Freed: its token stops working and its branch has no PC
    assert.ok((await branchesWithPc(db)).includes(ids.Takoradi));
    const freed = await command('POST', `/pharmacies/kofi/pcs/${device.id}/free`);
    assert.equal(freed.status, 200, JSON.stringify(freed.body));
    assert.ok(freed.body.data.pc.revokedAt);
    assert.equal(freed.body.data.pc.revokedBy, ADMIN.email);
    assert.deepEqual(freed.body.data.branches, [{ id: ids.Takoradi, name: 'Takoradi', code: 'TAK' }]);
    assert.ok(!(await branchesWithPc(db)).includes(ids.Takoradi));
    const refused = await asPc('GET', '/hello');
    assert.equal(refused.status, 401);
    assert.equal((await refused.json()).error.code, 'DEVICE_NOT_LINKED');
    assert.ok((await tako()).revokedAt);
    assert.equal((await command('GET', '/pharmacies')).body.data.pharmacies.find((row) => row.code === 'kofi').pcs.stopped, 0, 'a freed PC is no longer counted');

    // Again: the same answer; another id: none
    const again = await command('POST', `/pharmacies/kofi/pcs/${device.id}/free`);
    assert.equal(again.status, 200);
    assert.equal(again.body.data.pc.revokedAt, freed.body.data.pc.revokedAt);
    assert.equal((await command('POST', '/pharmacies/kofi/pcs/no-such-pc/free')).body.error.code, 'PC_NOT_FOUND');
    assert.equal((await command('POST', `/pharmacies/nobody-here/pcs/${device.id}/free`)).status, 404);
  });

  it("a sync request already under way can't claim a freed PC's branches again", async () => {
    const { addDevice } = await import('../src/db/directory/devices.js');
    const { keepDeviceBranches, keepLinkedPcBranches, branchesWithPc } = await import('../src/sync/branchPcs.js');
    const db = pharmacies.databaseFor(pharmacy);
    const pcOf = async (deviceId) => {
      const { device } = await addDevice(directory.openDirectory(), { pharmacyId: pharmacy.id, deviceId, name: deviceId, branchIds: [ids.Takoradi] });
      await keepDeviceBranches(db, { deviceId, branchIds: [ids.Takoradi] });
      return directory.openDirectory()('devices').where('id', device.id).first();
    };

    // A request that read the token before the freeing writes nothing after it
    const late = await pcOf('kofi-late-pc-01');
    await command('POST', `/pharmacies/kofi/pcs/${late.id}/free`);
    await assert.rejects(keepLinkedPcBranches(db, late), (error) => error.status === 401 && error.code === 'DEVICE_NOT_LINKED');
    assert.equal(await db('sync_devices').where('device_id', 'kofi-late-pc-01').first(), undefined);

    // A push under way holds the PC's lock: the freeing waits for it, then removes the row
    const busy = await pcOf('kofi-busy-pc-01');
    let release;
    const holding = db.transaction(async (trx) => {
      await keepLinkedPcBranches(trx, busy);
      await new Promise((resolve) => {
        release = resolve;
      });
    });
    while (!release) await new Promise((resolve) => setTimeout(resolve, 10));
    let done = false;
    const freeing = command('POST', `/pharmacies/kofi/pcs/${busy.id}/free`).then((answer) => {
      done = true;
      return answer;
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(done, false, 'waits for the push');
    release();
    await holding;
    assert.equal((await freeing).status, 200);
    assert.ok(!(await branchesWithPc(db)).includes(ids.Takoradi));
  });
});
