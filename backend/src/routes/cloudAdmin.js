/**
 * The admin platform's commands on the cloud (roadmap section 8, phase 5 step
 * 2; owner's decisions 2026-12-10): /api/v1/admin, signed commands only
 * (services/adminCommands.js), sent by the admin platform's server. They take
 * over the command line's list, invite, invites, devices, suspend and
 * activate (scripts/cloud-pharmacy.js keeps them, and add and update). The
 * directory is the only record of the cloud's pharmacies: the admin platform
 * keeps no copy, and its pages read these answers.
 *
 *   GET  /hello                     { cloud, serverTime, schema, admin }
 *   GET  /pharmacies[?adminPharmacyId=]   { pharmacies }
 *   GET  /pharmacies/:code          { pharmacy, pcs, invites }
 *   POST /pharmacies/:code/suspend  { pharmacy }   (its requests are refused)
 *   POST /pharmacies/:code/activate { pharmacy }
 *   POST /pharmacies/:code/pcs/:id/free  { pc, branches }: its tokens stop
 *                                   working and its branches have no PC
 *                                   (services/freePc.js; phase 5 step 3)
 *   GET  /invites[?adminPharmacyId=]      { invites }
 *   POST /invites { pharmacyCode, name?, days?, adminPharmacyId, licenceId }
 *                                   201 { code (shown once), pharmacyCode, ... }
 *   GET  /pharmacy-codes?name=&code=[&adminPharmacyId=]   { suggested, problem, taken }
 */
import express from 'express';
import { adminCommand, adminCommandKeys } from '../services/adminCommands.js';
import { openDirectory, listPharmacies, setPharmacyStatus } from '../db/directory/directory.js';
import { createInvite, openInvites } from '../db/directory/invites.js';
import { listDevices } from '../db/directory/devices.js';
import { freePc } from '../services/freePc.js';
import { borrowDatabase, preparationOutcome } from '../db/pharmacyDatabases.js';
import { normalizePharmacyCode, pharmacyCodeProblem, suggestPharmacyCode } from '../constants/pharmacyCodes.js';
import { lastMigrationName } from '../sync/schemaVersion.js';
import { ApiError, successResponse, handleRouteError } from '../utils/helpers.js';

const handle = (work) => async (req, res, next) => {
  try {
    await work(req, res);
  } catch (error) {
    handleRouteError(error, res, next);
  }
};

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

/**
 * A pharmacy as the admin platform sees it, never its database's name or
 * address. pcs: its devices (publicDevice's shape)
 */
function pharmacyView(row, pcs = []) {
  const working = pcs.filter((device) => !device.revokedAt);
  const stopped = working.filter((device) => device.stopped).length;
  const seen = working.map((device) => device.lastSeenAt).filter(Boolean).sort();
  return {
    code: row.code,
    name: row.name,
    status: row.status,
    adminPharmacyId: row.admin_pharmacy_id || null,
    licenceId: row.licence_id || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    // How this server last brought its database up to this version
    update: preparationOutcome(row.database_name),
    pcs: { count: working.length, stopped, lastSeenAt: seen.length ? seen[seen.length - 1] : null },
  };
}

const inviteView = (row) => ({
  pharmacyCode: row.pharmacy_code,
  name: row.name || null,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  adminPharmacyId: row.admin_pharmacy_id || null,
  licenceId: row.licence_id || null,
  madeBy: row.made_by || null,
});

// The directory's row now (never a look-up kept from before)
async function pharmacyOr404(code) {
  const normal = normalizePharmacyCode(code);
  const row = pharmacyCodeProblem(normal) ? null : await openDirectory()('pharmacies').where('code', normal).first();
  if (!row) throw new ApiError(404, 'PHARMACY_NOT_FOUND', 'No pharmacy on the cloud has that code');
  return row;
}

// The pharmacy's branches by id (names for its PCs), or null when its
// database can't be read now
async function branchNames(pharmacy) {
  const borrowed = borrowDatabase(pharmacy);
  try {
    const rows = await borrowed.database('branches').select('id', 'name', 'code');
    return new Map(rows.map((row) => [row.id, { id: row.id, name: row.name, code: row.code || null }]));
  } catch {
    return null;
  } finally {
    borrowed.release();
  }
}

export function adminRouter({ keys = adminCommandKeys() } = {}) {
  const router = express.Router();
  router.use(adminCommand({ keys }));

  // The admin platform's check of the link
  router.get(
    '/hello',
    handle(async (req, res) => {
      res.json(successResponse({ cloud: true, serverTime: new Date().toISOString(), schema: lastMigrationName(), admin: req.adminUser }));
    })
  );

  router.get(
    '/pharmacies',
    handle(async (req, res) => {
      const adminPharmacyId = text(req.query.adminPharmacyId);
      const rows = (await listPharmacies()).filter((row) => !adminPharmacyId || row.admin_pharmacy_id === adminPharmacyId);
      const devices = rows.length
        ? await openDirectory()('devices')
            .whereIn(
              'pharmacy_id',
              rows.map((row) => row.id)
            )
            .select('pharmacy_id', 'last_seen_at', 'revoked_at', 'stopped_code')
        : [];
      const pcsOf = (row) =>
        devices
          .filter((device) => device.pharmacy_id === row.id)
          .map((device) => ({ lastSeenAt: device.last_seen_at, revokedAt: device.revoked_at, stopped: device.stopped_code ? { code: device.stopped_code } : null }));
      res.json(successResponse({ pharmacies: rows.map((row) => pharmacyView(row, pcsOf(row))) }));
    })
  );

  router.get(
    '/pharmacies/:code',
    handle(async (req, res) => {
      const row = await pharmacyOr404(req.params.code);
      const devices = await listDevices(row.id);
      const branches = await branchNames(row);
      const pcs = devices.map((device) => ({
        ...device,
        branches: device.branchIds.map((id) => branches?.get(id) || { id, name: null, code: null }),
      }));
      const invites = row.admin_pharmacy_id ? (await openInvites({ adminPharmacyId: row.admin_pharmacy_id })).map(inviteView) : [];
      res.json(successResponse({ pharmacy: pharmacyView(row, devices), pcs, invites }));
    })
  );

  for (const [action, status] of [
    ['suspend', 'suspended'],
    ['activate', 'active'],
  ]) {
    router.post(
      `/pharmacies/:code/${action}`,
      handle(async (req, res) => {
        const row = await pharmacyOr404(req.params.code);
        await setPharmacyStatus(row.code, status);
        const changed = await openDirectory()('pharmacies').where('id', row.id).first();
        res.json(successResponse({ pharmacy: pharmacyView(changed, await listDevices(row.id)) }));
      })
    );
  }

  // Free a PC: support's answer to a dead or replaced PC (owner's decisions
  // 2026-12-10). Any PC, the main PC too; freeing one already freed answers
  // the same.
  router.post(
    '/pharmacies/:code/pcs/:id/free',
    handle(async (req, res) => {
      const row = await pharmacyOr404(req.params.code);
      const { pc } = await freePc(row, req.params.id, { by: req.adminUser.email || req.adminUser.id });
      const branches = await branchNames(row);
      res.json(successResponse({ pc, branches: pc.branchIds.map((id) => branches?.get(id) || { id, name: null, code: null }) }));
    })
  );

  router.get(
    '/invites',
    handle(async (req, res) => {
      const rows = await openInvites({ adminPharmacyId: text(req.query.adminPharmacyId) });
      res.json(successResponse({ invites: rows.map(inviteView) }));
    })
  );

  router.post(
    '/invites',
    handle(async (req, res) => {
      const { pharmacyCode, name, days, adminPharmacyId, licenceId } = req.body || {};
      if (!text(adminPharmacyId) || !text(licenceId)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'An invite from the admin platform names its pharmacy and the licence it joins with');
      }
      const made = await createInvite({
        pharmacyCode,
        name: text(name),
        days: days ?? undefined,
        adminPharmacyId: text(adminPharmacyId),
        licenceId: text(licenceId),
        madeBy: req.adminUser.email || req.adminUser.id,
      });
      res.status(201).json(successResponse(made));
    })
  );

  // The invite form: a free code made from the name, and whether the code
  // typed can be used (adminPharmacyId: that pharmacy's own invites don't
  // count, a new one replaces them)
  router.get(
    '/pharmacy-codes',
    handle(async (req, res) => {
      const conn = openDirectory();
      const adminPharmacyId = text(req.query.adminPharmacyId);
      const invited = (await openInvites()).filter((row) => !adminPharmacyId || row.admin_pharmacy_id !== adminPharmacyId);
      const taken = new Set([...(await conn('pharmacies').pluck('code')), ...invited.map((row) => row.pharmacy_code)]);
      const base = suggestPharmacyCode(text(req.query.name) || '');
      let suggested = null;
      if (base) {
        for (let n = 1; n <= 20 && !suggested; n += 1) {
          const candidate = n === 1 ? base : `${base.slice(0, 30 - String(n).length - 1).replace(/-+$/, '')}-${n}`;
          if (!taken.has(candidate) && !pharmacyCodeProblem(candidate)) suggested = candidate;
        }
      }
      const code = normalizePharmacyCode(req.query.code);
      res.json(successResponse({ suggested, problem: code ? pharmacyCodeProblem(code) : null, taken: code ? taken.has(code) : false }));
    })
  );

  return router;
}
