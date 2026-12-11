/**
 * The cloud server's routes for a pharmacy's PCs (roadmap section 8, phase 3),
 * mounted by src/cloud.js before the pharmacy-code routes. A PC never signs
 * in: an invite code lets its main PC join, and then its device token is its
 * pass.
 *
 * Joining (services/cloudJoin.js says how), with an invite code:
 *   POST /api/v1/join/invite  { invite, deviceId, bytes? }: what it joins
 *                             (bytes: the database's size, refused if too big)
 *   PUT  /api/v1/join         the PC's database as the body
 *                             (application/octet-stream), with X-Invite-Code,
 *                             X-Device-Id and X-Device-Name
 *   POST /api/v1/join/again   { invite, deviceId, name }: a new device token
 *                             for a PC that never heard the answer
 *
 * A new branch's PC joining with a code made on the cloud's Settings >
 * Branches (services/branchJoin.js), from its first-run wizard:
 *   POST /api/v1/join/branch/check  { pharmacyCode, code, deviceId }: which
 *                                   pharmacy and branch it joins
 *   POST /api/v1/join/branch        { pharmacyCode, code, deviceId, name,
 *                                   schema }: joins, with its device token
 *   POST /api/v1/join/branch/again  { pharmacyCode, code, deviceId, name }: a
 *                                   new token for a PC that never heard it
 *
 * Syncing, with the PC's device token (middleware/deviceContext.js):
 *   GET  /api/v1/sync/hello   the pharmacy and this PC, as the cloud has them
 *   POST /api/v1/sync/stopped { code, at }: why this PC stopped syncing
 *                             (DATA_RESTORED), so support sees it (phase 5);
 *                             code null: it took the cloud's copy and syncs
 *                             again
 *   POST /api/v1/sync/push    a batch of the PC's changes (services/syncPush.js)
 *   GET  /api/v1/sync/pull    ?after=<cursor>&limit=: the changes made
 *                             elsewhere since (services/syncPull.js)
 *   GET  /api/v1/sync/first-copy  the data a PC that joined from the cloud
 *                             starts from, gzipped JSON lines
 *                             (services/firstCopy.js)
 *   *    /api/v1/sync/act/... products, packs, categories, settings, branches
 *                             and recalls changed on the PC, saved here first
 *                             as its signed-in user (routes/pcChanges.js)
 *   POST /api/v1/sync/files/missing  { files: [names] }: the photos and scans
 *                             the cloud doesn't have (services/syncFiles.js)
 *   PUT  /api/v1/sync/files/:name    one of them (application/octet-stream)
 *   GET  /api/v1/sync/files/:name    a photo or scan this PC may have
 */
import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { once } from 'events';
import { finished } from 'stream/promises';
import express from 'express';
import { checkInvite, joinWithInvite, rejoinWithInvite } from '../services/cloudJoin.js';
import { checkBranchCode, joinAsBranchPc, rejoinBranchPc } from '../services/branchJoin.js';
import { writeFirstCopy } from '../services/firstCopy.js';
import { receivePush, assertCloudSyncPlan } from '../services/syncPush.js';
import { changesForPc } from '../services/syncPull.js';
import { missingFiles, receiveFile, fileForDevice } from '../services/syncFiles.js';
import { MAX_ATTACHMENT_BYTES } from '../services/attachments.js';
import { keepLinkedPcBranches } from '../sync/branchPcs.js';
import { deviceContext } from '../middleware/deviceContext.js';
import { pcChangesRouter } from './pcChanges.js';
import db from '../config/database.js';
import { publicDevice, noteDeviceStopped, STOPPED_CODES } from '../db/directory/devices.js';
import { MigrateError } from '../db/postgres/pmsMigrate.js';
import { successResponse, errorResponse, handleRouteError, ApiError } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('cloud-join');

/** The largest database a PC may send: CLOUD_MAX_UPLOAD_MB, default 2 GB */
export function maxUploadBytes(env = process.env) {
  const megabytes = Number(env.CLOUD_MAX_UPLOAD_MB);
  return (Number.isFinite(megabytes) && megabytes > 0 ? megabytes : 2048) * 1024 * 1024;
}

function tooBig(maxBytes) {
  return new ApiError(413, 'UPLOAD_TOO_BIG', `The pharmacy's data is bigger than the cloud takes (${Math.round(maxBytes / 1024 / 1024)} MB). Contact Adurofie support.`);
}

/**
 * The request's body into `file`, refused past maxBytes. The body is always
 * read to its end, the part past maxBytes thrown away, so the PC hears the
 * answer: a connection closed while it is still sending reads as no answer
 * there, which it can't tell from a join that may have happened. The PC
 * says its size when it checks the invite, so this is rare.
 */
async function receiveUpload(req, file, maxBytes) {
  let received = 0;
  const out = fs.createWriteStream(file, { mode: 0o600 });
  try {
    for await (const chunk of req) {
      received += chunk.length;
      if (received > maxBytes) continue;
      if (!out.write(chunk)) await once(out, 'drain');
    }
  } finally {
    out.end();
    await finished(out).catch(() => {});
  }
  if (received > maxBytes) throw tooBig(maxBytes);
  if (received === 0) throw new ApiError(400, 'NO_DATA', "No data came with the request: the PC's database is the body");
  return received;
}

// Read and throw away the rest of a refused request, for the same reason
async function drain(req) {
  if (req.complete) return;
  for await (const _chunk of req);
}

// pms-migrate's refusals of the data itself (damaged, not a database, checks
// that didn't match)
function asJoinError(error) {
  if (error instanceof MigrateError) {
    return new ApiError(422, 'DATA_NOT_USABLE', `The cloud couldn't use this PC's data: ${error.message}`);
  }
  return error;
}

export function joinRouter({ maxBytes = maxUploadBytes() } = {}) {
  const router = express.Router();

  // bytes (optional): the size of the PC's database, so data too big is
  // refused before it is sent
  router.post('/invite', async (req, res, next) => {
    try {
      const { invite, deviceId, bytes, licenceId } = req.body || {};
      const answer = await checkInvite({ invite, deviceId, licenceId });
      if (!answer.joined && Number(bytes) > maxBytes) throw tooBig(maxBytes);
      res.json(successResponse(answer));
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  router.put('/', async (req, res, next) => {
    const invite = req.get('X-Invite-Code');
    const deviceId = req.get('X-Device-Id');
    const deviceName = req.get('X-Device-Name') || null;
    let folder = null;
    try {
      // Refused before any data is kept: a wrong or used invite, a PC that
      // joined already (it asks for its token again instead), data said to
      // be too big
      const answer = await checkInvite({ invite, deviceId });
      if (answer.joined) throw new ApiError(409, 'ALREADY_JOINED', 'This PC has joined with that invite already: ask for its token again (POST /join/again).');
      if (Number(req.get('Content-Length')) > maxBytes) throw tooBig(maxBytes);
      folder = await fsp.mkdtemp(path.join(os.tmpdir(), 'adurofie-join-'));
      const file = path.join(folder, 'pharmacy.db');
      const bytes = await receiveUpload(req, file, maxBytes);
      (req.log || log).info({ pharmacy: answer.pharmacyCode, bytes }, 'A pharmacy is joining the cloud');
      const joined = await joinWithInvite({ invite, deviceId, deviceName, source: file });
      (req.log || log).info({ pharmacy: joined.pharmacy.code, plan: joined.plan.planCode }, 'A pharmacy joined the cloud');
      res.status(201).json(successResponse(joined));
    } catch (error) {
      await drain(req).catch(() => {});
      handleRouteError(asJoinError(error), res, next);
    } finally {
      if (folder) await fsp.rm(folder, { recursive: true, force: true }).catch(() => {});
    }
  });

  router.post('/again', async (req, res, next) => {
    try {
      const { invite, deviceId, name } = req.body || {};
      res.json(successResponse(await rejoinWithInvite({ invite, deviceId, deviceName: name || null })));
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  // A new branch's PC (services/branchJoin.js)
  router.post('/branch/check', async (req, res, next) => {
    try {
      const { pharmacyCode, code, deviceId } = req.body || {};
      res.json(successResponse(await checkBranchCode({ pharmacyCode, code, deviceId })));
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  router.post('/branch', async (req, res, next) => {
    try {
      const { pharmacyCode, code, deviceId, name, schema } = req.body || {};
      const joined = await joinAsBranchPc({ pharmacyCode, code, deviceId, deviceName: name || null, schema });
      (req.log || log).info({ pharmacy: joined.pharmacy.code, branch: joined.branch.code }, "A branch's PC joined the cloud");
      res.status(201).json(successResponse(joined));
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  router.post('/branch/again', async (req, res, next) => {
    try {
      const { pharmacyCode, code, deviceId, name } = req.body || {};
      res.json(successResponse(await rejoinBranchPc({ pharmacyCode, code, deviceId, deviceName: name || null })));
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  return router;
}

/**
 * GET /sync/first-copy: services/firstCopy.js writes the records, sent here as
 * gzipped JSON lines as they are read. An error before the first record is
 * the answer; after it, the connection is cut, so the PC, which waits for the
 * 'end' record, knows the copy isn't whole and asks again.
 */
async function sendFirstCopy(req, res, next) {
  let gzip = null;
  let closed = false;
  const closing = once(res, 'close')
    .catch(() => {})
    .then(() => {
      closed = true;
    });
  const write = async (record) => {
    if (closed) throw new Error('The PC stopped reading the first copy');
    if (!gzip) {
      res.status(200);
      res.set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store' });
      gzip = zlib.createGzip();
      gzip.pipe(res);
    }
    if (!gzip.write(`${JSON.stringify(record)}
`)) await Promise.race([once(gzip, 'drain'), closing]);
  };
  try {
    await assertCloudSyncPlan(db, req.pharmacy.organizationId);
    await keepLinkedPcBranches(db, req.device);
    const copied = await writeFirstCopy(db, { device: req.device, pharmacy: req.pharmacy, organizationId: req.pharmacy.organizationId, write });
    gzip.end();
    (req.log || log).info({ pharmacy: req.pharmacy.code, device: req.device.id, rows: copied.rows }, 'Sent a first copy to a PC');
  } catch (error) {
    if (!gzip) return handleRouteError(error, res, next);
    (req.log || log).error({ err: error, pharmacy: req.pharmacy.code }, "A first copy couldn't be finished");
    res.destroy();
  }
}

// A photo's bytes, read before the device's pharmacy is chosen: a stream's
// events don't carry the request's pharmacy (db/requestDatabase.js)
const rawFile = express.raw({ type: () => true, limit: MAX_ATTACHMENT_BYTES + 1024 });
function readFileBody(req, res, next) {
  rawFile(req, res, (error) => {
    if (!error) return next();
    if (error.type === 'entity.too.large') {
      return res.status(413).json(errorResponse('ATTACHMENT_TOO_LARGE', `A photo can be at most ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`));
    }
    return next(error);
  });
}

export function syncRouter() {
  const router = express.Router();
  router.put('/files/:name', readFileBody);
  router.use(deviceContext());

  router.get('/hello', (req, res) => {
    res.json(
      successResponse({
        pharmacy: { code: req.pharmacy.code, name: req.pharmacy.name },
        device: publicDevice(req.device),
        serverTime: new Date().toISOString(),
      })
    );
  });

  // A PC that stopped syncing says why when it stops and every hour after
  // (services/cloudSync.js on the PC), so the admin platform shows it; null
  // once it took the cloud's copy (services/cloudCopy.js on the PC)
  router.post('/stopped', async (req, res, next) => {
    try {
      const code = req.body?.code;
      if (code === null) {
        await noteDeviceStopped(req.device, null);
        return res.json(successResponse({ stopped: null }));
      }
      if (!STOPPED_CODES.includes(code)) throw new ApiError(400, 'VALIDATION_ERROR', 'Say why this PC stopped syncing');
      const said = Date.parse(req.body?.at);
      const at = new Date(Number.isFinite(said) && said <= Date.now() ? said : Date.now()).toISOString();
      await noteDeviceStopped(req.device, { code, at });
      res.json(successResponse({ stopped: { code, at } }));
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  router.post('/push', async (req, res, next) => {
    try {
      const answer = await receivePush(db, {
        pharmacyCode: req.pharmacy.code,
        organizationId: req.pharmacy.organizationId,
        device: req.device,
        body: req.body,
      });
      // It syncs again: no longer stopped
      if (req.device.stopped_code) await noteDeviceStopped(req.device, null);
      if (answer.refusedCount) {
        (req.log || log).warn({ pharmacy: req.pharmacy.code, refused: answer.refusedCount }, "Some of a PC's changes were refused");
      }
      res.json(successResponse(answer));
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  router.get('/first-copy', sendFirstCopy);

  router.get('/pull', async (req, res, next) => {
    try {
      await assertCloudSyncPlan(db, req.pharmacy.organizationId);
      await keepLinkedPcBranches(db, req.device);
      const after = typeof req.query.after === 'string' ? req.query.after : '';
      res.json(successResponse(await changesForPc(db, { device: req.device, after, limit: req.query.limit })));
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  // Photos and scans (services/syncFiles.js)
  router.post('/files/missing', async (req, res, next) => {
    try {
      await assertCloudSyncPlan(db, req.pharmacy.organizationId);
      res.json(successResponse({ missing: await missingFiles(req.body?.files) }));
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  router.put('/files/:name', async (req, res, next) => {
    try {
      await assertCloudSyncPlan(db, req.pharmacy.organizationId);
      const answer = await receiveFile(req.params.name, req.body);
      res.status(answer.stored ? 201 : 200).json(successResponse(answer));
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  router.get('/files/:name', async (req, res, next) => {
    try {
      await assertCloudSyncPlan(db, req.pharmacy.organizationId);
      const file = await fileForDevice(db, { device: req.device, name: req.params.name });
      res.set('Content-Type', 'application/octet-stream');
      res.set('Cache-Control', 'no-store');
      res.send(await fsp.readFile(file));
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  // Products, packs, categories, settings, branches and recalls changed on
  // the PC: saved here first (routes/pcChanges.js)
  router.use('/act', pcChangesRouter());

  return router;
}
