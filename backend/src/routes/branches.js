import express from 'express';
import db, { isCloudServer } from '../config/database.js';
import { currentPharmacy } from '../db/requestDatabase.js';
import { makeBranchPcCode, branchPcList } from '../services/branchJoin.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import {
  ApiError,
  branchCodeInUse,
  createAuditLog,
  generateId,
  now,
  successResponse,
  errorResponse,
  paginatedResponse,
  handleRouteError,
} from '../utils/helpers.js';
import { nocase, parseListQuery, applySort, parseActiveFilter, whereSearch } from '../utils/listQuery.js';
import { assertWithinLimit } from '../services/planLimits.js';
import { isUniqueViolation, lockForUpdate } from '../db/dialect.js';
import { branchCodeProblem, normalizeBranchCode, suggestBranchCode } from '../constants/branchCodes.js';
import { throughCloud } from '../services/cloudFirst.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

const BRANCH_SORTS = {
  name: { columns: [nocase('name'), 'id'], order: 'asc' },
  created_at: { columns: ['created_at', 'id'], order: 'asc' },
};

const CODE_INDEX = { name: 'branches_organization_id_code_unique', columns: 'branches.organization_id, branches.code' };

const codeTaken = (code) =>
  new ApiError(409, 'BRANCH_CODE_TAKEN', `Another branch of your pharmacy already has the code ${code}. Choose another.`);

/**
 * A code sent in a request (constants/branchCodes.js): undefined when not
 * sent, null to have none, else the code in capitals. 400 when it can't be one.
 */
function requestedCode(body) {
  if (body.code === undefined) return undefined;
  if (body.code !== null && typeof body.code !== 'string') {
    throw new ApiError(400, 'VALIDATION_ERROR', 'The branch code must be text');
  }
  const code = normalizeBranchCode(body.code);
  const problem = branchCodeProblem(code);
  if (problem) throw new ApiError(400, 'VALIDATION_ERROR', problem);
  return code;
}

async function assertCodeFree(trx, organizationId, code, branchId = null) {
  if (!code) return;
  const query = trx('branches').where({ organization_id: organizationId, code });
  if (branchId) query.whereNot('id', branchId);
  if (await query.first('id')) throw codeTaken(code);
}

/**
 * A branch as the app gets it: `code_fixed` once a document number carries
 * its code (it can't change then), and while it has none a `suggested_code`
 * from its name that no other branch has
 */
async function withCodeInfo(knex, branch) {
  const result = { ...branch, code_fixed: await branchCodeInUse(knex, branch) };
  if (!branch.code) {
    const taken = await knex('branches')
      .where('organization_id', branch.organization_id)
      .whereNot('id', branch.id)
      .whereNotNull('code')
      .pluck('code');
    result.suggested_code = suggestBranchCode(branch.name, taken);
  }
  return result;
}

// GET /api/v1/branches - the organization's branches, 100 per page by
// default. ?search= (name, address, phone, code), ?status=active|inactive|all
// or ?is_active=1|0
router.get('/', async (req, res, next) => {
  try {
    const list = parseListQuery(req.query, { sorts: BRANCH_SORTS, defaultSort: 'name', defaultLimit: 100 });

    const query = db('branches').where('organization_id', req.organizationId);
    const active = parseActiveFilter(req.query);
    if (active !== null) query.where('is_active', active);
    whereSearch(query, ['name', 'address', 'phone', 'code'], list.search);

    const { count } = await query.clone().count('* as count').first();
    const branches = await applySort(query, BRANCH_SORTS, list).limit(list.limit).offset(list.offset);

    res.json(paginatedResponse(branches, Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// The cloud's own: each branch's PC (services/branchJoin.js)
function cloudOnly(req, res, next) {
  if (!isCloudServer) {
    return res.status(404).json(errorResponse('CLOUD_ONLY', "A branch's PC joins with a code made on the Adurofie cloud (Settings > Branches)."));
  }
  next();
}

// GET /api/v1/branches/pcs - on the cloud: each branch's PCs syncing with it,
// and when its code for a new PC runs out (one that can still be used)
router.get('/pcs', cloudOnly, requireRole('admin'), async (req, res, next) => {
  try {
    const { pharmacy } = currentPharmacy();
    res.json(successResponse(await branchPcList(db, { pharmacy, organizationId: req.organizationId })));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/branches/:id/pc-code - on the cloud: a code the branch's new PC
// joins with, in its first-run wizard (shown once, used once, 24 hours)
router.post('/:id/pc-code', cloudOnly, requireRole('admin'), async (req, res, next) => {
  try {
    const { pharmacy } = currentPharmacy();
    const made = await makeBranchPcCode(db, {
      pharmacy,
      organizationId: req.organizationId,
      branchId: req.params.id,
      userId: req.user.id,
      ipAddress: req.ip,
    });
    res.status(201).json(successResponse({ ...made, pharmacyCode: pharmacy.code }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/branches/:id - with code_fixed and, without a code,
// suggested_code
router.get('/:id', async (req, res, next) => {
  try {
    const branch = await db('branches')
      .where('id', req.params.id)
      .where('organization_id', req.organizationId)
      .first();

    if (!branch) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Branch not found'));
    }

    res.json(successResponse(await withCodeInfo(db, branch)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/branches - { name, address, phone, email, is_main, code }
// On a joined PC, saved on the cloud first (services/cloudFirst.js)
router.post('/', requireRole('admin'), throughCloud(), async (req, res, next) => {
  try {
    const { name, address, phone, email, is_main } = req.body;

    if (!name) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Branch name is required'));
    }
    const code = requestedCode(req.body) ?? null;

    const branch = {
      id: generateId(),
      organization_id: req.organizationId,
      name,
      address: address || null,
      phone: phone || null,
      email: email || null,
      code,
      is_active: 1,
      is_main: is_main ? 1 : 0,
      created_at: now()
    };

    // Within the plan's branch limit, checked in the same transaction
    await db.transaction(async (trx) => {
      await assertWithinLimit(trx, req.organizationId, 'branches');
      await assertCodeFree(trx, req.organizationId, code);
      await trx('branches').insert(branch);
    });

    res.status(201).json(successResponse(await withCodeInfo(db, branch)));
  } catch (error) {
    // Two branches given the same code at the same moment: the index decides
    if (isUniqueViolation(error, CODE_INDEX)) {
      return handleRouteError(codeTaken(normalizeBranchCode(req.body.code)), res, next);
    }
    handleRouteError(error, res, next);
  }
});

// PUT /api/v1/branches/:id - { name, address, phone, email, is_active,
// is_main, code }. The code can change (or go) only until a document number
// carries it (409 BRANCH_CODE_FIXED).
router.put('/:id', requireRole('admin'), throughCloud(), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { name, address, phone, email, is_active, is_main } = req.body;
    const code = requestedCode(req.body);

    const existing = await db('branches')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Branch not found'));
    }

    const updates = {};
    if (name !== undefined) updates.name = name;
    if (address !== undefined) updates.address = address;
    if (phone !== undefined) updates.phone = phone;
    if (email !== undefined) updates.email = email;
    if (is_active !== undefined) updates.is_active = is_active ? 1 : 0;
    if (is_main !== undefined) updates.is_main = is_main ? 1 : 0;

    // Switching a branch back on counts against the plan's branch limit
    const reactivates = is_active !== undefined && Boolean(is_active) && Number(existing.is_active) !== 1;
    await db.transaction(async (trx) => {
      if (reactivates) await assertWithinLimit(trx, req.organizationId, 'branches');
      if (code !== undefined) {
        // Locked first: a document being numbered with the old code holds a
        // share lock on this row (nextDocumentNumber), so it is saved, and
        // seen below, before the code can change
        const current = await lockForUpdate(trx('branches').where('id', id)).first();
        if ((current.code || null) !== code) {
          if (await branchCodeInUse(trx, current)) {
            throw new ApiError(
              409,
              'BRANCH_CODE_FIXED',
              `This branch's document numbers already carry the code ${current.code}, so it can't change: printed numbers never change.`
            );
          }
          await assertCodeFree(trx, req.organizationId, code, id);
          updates.code = code;
          const was = current.code ? ` (was ${current.code})` : '';
          await createAuditLog(trx, {
            organizationId: req.organizationId,
            userId: req.user.id,
            branchId: id,
            entityType: 'branch',
            entityId: id,
            action: 'code_changed',
            description: code
              ? `Branch ${current.name}'s code set to ${code}${was}`
              : `Branch ${current.name}'s code ${current.code} removed`,
            oldValues: { code: current.code || null },
            newValues: { code },
          });
        }
      }
      if (Object.keys(updates).length > 0) await trx('branches').where('id', id).update(updates);
    });

    const branch = await db('branches').where('id', id).first();

    res.json(successResponse(await withCodeInfo(db, branch)));
  } catch (error) {
    if (isUniqueViolation(error, CODE_INDEX)) {
      return handleRouteError(codeTaken(normalizeBranchCode(req.body.code)), res, next);
    }
    handleRouteError(error, res, next);
  }
});

export default router;
