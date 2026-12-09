/**
 * Attachments: photos and scans of records (1.5.0, services/attachments.js).
 *
 * GET    /api/v1/attachments?entity_type=&entity_id=   a record's attachments
 * POST   /api/v1/attachments                           { entity_type, entity_id,
 *        kind?, data (base64 image), thumbnail? (base64), file_name? }
 * GET    /api/v1/attachments/:id/file                  the image
 * GET    /api/v1/attachments/:id/thumbnail             its preview
 * DELETE /api/v1/attachments/:id                       remove it (the file stays)
 *
 * Who may do what follows the record (ENTITY_RULES). Audit entries name the
 * record and the attachment, never the image.
 */
import express from 'express';
import db, { isCloudServer } from '../config/database.js';
import { readLink } from '../services/cloudLink.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { loadPermissions } from '../middleware/permissions.js';
import { generateId, now, successResponse, createAuditLog, ApiError, handleRouteError } from '../utils/helpers.js';
import { queryText } from '../utils/listQuery.js';
import {
  MAX_THUMBNAIL_BYTES,
  attachmentToApi,
  decodeBase64,
  loadRecordFor,
  readStoredFile,
  rulesFor,
  storeImage,
} from '../services/attachments.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);
// Each request checks the permissions of the record it is about (ENTITY_RULES)
router.use(loadPermissions);

const audit = (req, row, action, description) =>
  createAuditLog(db, {
    organizationId: req.organizationId,
    userId: req.user.id,
    branchId: req.branchId || null,
    entityType: row.entity_type,
    entityId: row.entity_id,
    action,
    description,
    newValues: { attachment_id: row.id, kind: row.kind, size_bytes: Number(row.size_bytes) },
    ipAddress: req.ip || req.connection?.remoteAddress,
    userAgent: req.headers['user-agent'],
  });

// An attachment of the user's organization (removed ones only when asked)
async function findAttachment(req, { removed = false } = {}) {
  const row = await db('attachments').where({ id: req.params.id, organization_id: req.organizationId }).first();
  if (!row || (row.removed_at && !removed)) throw new ApiError(404, 'NOT_FOUND', 'That photo wasn\'t found.');
  return row;
}

router.get('/', async (req, res, next) => {
  try {
    const entityType = queryText(req.query.entity_type);
    const entityId = queryText(req.query.entity_id);
    await loadRecordFor(db, req, entityType, entityId);
    const rows = await db('attachments as a')
      .leftJoin('users as u', 'a.created_by', 'u.id')
      .where({ 'a.organization_id': req.organizationId, 'a.entity_type': entityType, 'a.entity_id': entityId })
      .modify((query) => {
        if (!['1', 'true'].includes(queryText(req.query.include_removed))) query.whereNull('a.removed_at');
      })
      .orderBy('a.created_at')
      .orderBy('a.id')
      .select('a.*', 'u.full_name as created_by_name');
    res.json(successResponse(rows.map(attachmentToApi)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const { entity_type: entityType, entity_id: entityId } = req.body || {};
    const rules = rulesFor(entityType);
    const kind = req.body?.kind || rules.kinds[0];
    if (!rules.kinds.includes(kind)) {
      throw new ApiError(400, 'VALIDATION_ERROR', `kind must be one of: ${rules.kinds.join(', ')}`);
    }
    const data = decodeBase64(req.body?.data, 'The photo');
    if (!data) throw new ApiError(400, 'VALIDATION_ERROR', 'Send the photo (data).');
    const thumbnailData = decodeBase64(req.body?.thumbnail, 'The preview');
    const fileName = typeof req.body?.file_name === 'string' ? req.body.file_name.trim().slice(0, 200) || null : null;

    // Allowed before anything is written
    await loadRecordFor(db, req, entityType, entityId, { change: true });
    const file = await storeImage(data);
    const thumbnail = thumbnailData ? await storeImage(thumbnailData, { maxBytes: MAX_THUMBNAIL_BYTES, what: 'The preview' }) : null;

    const { row, replaced, label } = await db.transaction(async (trx) => {
      const { record } = await loadRecordFor(trx, req, entityType, entityId, { change: true });
      const stamp = now();
      // One at a time (a product's photo, the logo): the new one replaces it
      const replaced = rules.single
        ? await trx('attachments')
            .where({ organization_id: req.organizationId, entity_type: entityType, entity_id: entityId, kind })
            .whereNull('removed_at')
            .update({ removed_at: stamp, removed_by: req.user.id })
        : 0;
      const row = {
        id: generateId(),
        organization_id: req.organizationId,
        entity_type: entityType,
        entity_id: entityId,
        kind,
        sha256: file.sha256,
        file_ext: file.ext,
        mime_type: file.mime,
        size_bytes: file.sizeBytes,
        thumb_sha256: thumbnail?.sha256 || null,
        thumb_ext: thumbnail?.ext || null,
        original_name: fileName,
        created_by: req.user.id,
        created_at: stamp,
      };
      await trx('attachments').insert(row);
      return { row, replaced, label: rules.label(record) };
    });
    await audit(req, row, 'attachment_added', `Photo added to ${label}${replaced ? ' (replacing the one before)' : ''}`);
    res.status(201).json(successResponse(attachmentToApi({ ...row, created_by_name: req.user.full_name || null })));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

async function sendStoredFile(req, res, { thumbnail }) {
  const row = await findAttachment(req);
  await loadRecordFor(db, req, row.entity_type, row.entity_id);
  const sha256 = thumbnail ? row.thumb_sha256 : row.sha256;
  const ext = thumbnail ? row.thumb_ext : row.file_ext;
  if (!sha256 || !ext) throw new ApiError(404, 'NOT_FOUND', 'This photo has no preview.');
  // On the cloud, or a PC joined to it, a missing file is on its way
  const bytes = await readStoredFile(sha256, ext, { syncing: isCloudServer || readLink()?.state === 'joined' });
  res.set('Content-Type', thumbnail ? `image/${ext === 'jpg' ? 'jpeg' : ext}` : row.mime_type);
  // A file never changes (its name is its contents), but it is the pharmacy's own
  res.set('Cache-Control', 'private, max-age=31536000, immutable');
  res.send(bytes);
}

router.get('/:id/file', async (req, res, next) => {
  try {
    await sendStoredFile(req, res, { thumbnail: false });
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.get('/:id/thumbnail', async (req, res, next) => {
  try {
    await sendStoredFile(req, res, { thumbnail: true });
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const found = await findAttachment(req);
    const label = await db.transaction(async (trx) => {
      const { rules, record } = await loadRecordFor(trx, req, found.entity_type, found.entity_id, { change: true });
      const locked = rules.removable(record);
      if (locked) throw new ApiError(409, 'ATTACHMENT_LOCKED', locked);
      const changed = await trx('attachments')
        .where({ id: found.id })
        .whereNull('removed_at')
        .update({ removed_at: now(), removed_by: req.user.id });
      if (changed === 0) throw new ApiError(404, 'NOT_FOUND', 'That photo wasn\'t found.');
      return rules.label(record);
    });
    await audit(req, found, 'attachment_removed', `Photo removed from ${label}`);
    res.json(successResponse({ removed: true }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
