/**
 * Customers' allergies and medical conditions (migration 037): the Customers
 * page always asked for them, and the server used to drop them.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';

describe('Customer allergies and medical conditions', () => {
  let t;

  before(async () => {
    t = await startTestServer();
  });

  after(async () => {
    await t?.close();
  });

  it('keeps what the Customers page sends, trimmed, and gives it back', async () => {
    const made = await t.request('POST', '/customers', {
      body: { full_name: 'Abena Health', phone: '0244000111', allergies: '  Penicillin - rash  ', medical_conditions: 'Asthma' },
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(made.body.data.allergies, 'Penicillin - rash');
    assert.equal(made.body.data.medical_conditions, 'Asthma');

    const read = await t.request('GET', `/customers/${made.body.data.id}`);
    assert.equal(read.body.data.allergies, 'Penicillin - rash');
    const listed = await t.request('GET', '/customers?search=Abena');
    assert.equal(listed.body.data[0].allergies, 'Penicillin - rash', 'the till picks customers from the list');

    const none = await t.request('POST', '/customers', { body: { full_name: 'No Allergies', allergies: '   ' } });
    assert.equal(none.body.data.allergies, null, 'blank means none recorded');
  });

  it('records who changed them, never what they are', async () => {
    const made = (await t.request('POST', '/customers', { body: { full_name: 'Kwame Health' } })).body.data;
    const updated = await t.request('PUT', `/customers/${made.id}`, { body: { allergies: 'Sulfa drugs', medical_conditions: 'Diabetes' } });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.data.allergies, 'Sulfa drugs');
    assert.equal(updated.body.data.medical_conditions, 'Diabetes');

    const entries = await t.db('audit_logs').where({ entity_id: made.id, action: 'health_details_update' });
    assert.equal(entries.length, 1);
    assert.equal(entries[0].description, 'Allergies and Medical conditions changed for Kwame Health');
    assert.ok(!JSON.stringify(entries).includes('Sulfa'), 'no medical details in the audit trail');

    // Saving the same again, or another field only, records nothing more
    await t.request('PUT', `/customers/${made.id}`, { body: { allergies: 'Sulfa drugs', phone: '0200000000' } });
    assert.equal(await t.count('audit_logs', { entity_id: made.id, action: 'health_details_update' }), 1);

    const cleared = await t.request('PUT', `/customers/${made.id}`, { body: { allergies: '' } });
    assert.equal(cleared.body.data.allergies, null);
  });

  it('refuses text that is too long or not text', async () => {
    const long = await t.request('POST', '/customers', { body: { full_name: 'Too Long', allergies: 'x'.repeat(1001) } });
    assert.equal(long.status, 400);
    const notText = await t.request('POST', '/customers', { body: { full_name: 'Not Text', medical_conditions: 42 } });
    assert.equal(notText.status, 400);
  });
});
