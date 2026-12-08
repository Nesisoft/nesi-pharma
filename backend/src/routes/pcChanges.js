/**
 * Changes a joined PC passes to the cloud first (cloud phase 3 step 4,
 * second part; owner's decision of 2026-12-08, roadmap section 8): products,
 * pack sizes, categories, the pharmacy's details and settings, branches and
 * recalls are saved by the cloud, which checks them as it does for its own
 * pages (one place decides: unique barcodes, the plan's limits, recall
 * numbers), then they come down to every PC with the cloud's other changes
 * (services/syncPull.js), the PC that asked too. The PC's side is
 * services/cloudFirst.js.
 *
 *   <method> /api/v1/sync/act/<path>   the PC's device token, and
 *                                       X-Acting-User: the signed-in user's id
 *
 * The PC has checked the user's session; the cloud runs the same route as its
 * own pages, as that user (their role and permissions in the pharmacy's
 * database: staff accounts sync both ways). The change is saved without the
 * PC's name as its origin, so it comes down to that PC too. Each answer
 * carries X-Committed-Before: every transaction of the request has a lower
 * id, so the PC has the change once a pull that isn't full reaches that far
 * (its upTo).
 *
 * 403 CLOUD_NOT_IN_PLAN, 403 USER_NOT_ON_CLOUD (no such active user here
 * yet: a new account reaches the cloud with the PC's next send), 404
 * NOT_THROUGH_CLOUD for any other path.
 */
import express from 'express';
import db from '../config/database.js';
import { API_ROUTES } from '../apiRoutes.js';
import { assertCloudSyncPlan } from '../services/syncPush.js';
import { ACTING_USER_HEADER, COMMITTED_BEFORE_HEADER } from '../services/cloudFirst.js';
import { errorResponse, handleRouteError } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('pc-changes');

// The API paths (under /api/v1) whose changes go through the cloud
export const CLOUD_FIRST_PATHS = Object.freeze(['products', 'product-categories', 'system-settings', 'organizations', 'branches', 'recalls']);

/** The next transaction id to be given out: every transaction ended before now has a lower one */
async function committedBefore(conn) {
  const [{ mark }] = await conn.raw('SELECT pg_snapshot_xmax(pg_current_snapshot())::text AS mark');
  return String(mark);
}

// The answer, once the route's writes are saved, with X-Committed-Before
function markAnswers(req, res) {
  const send = res.json.bind(res);
  res.json = (body) => {
    committedBefore(db)
      .then((mark) => res.set(COMMITTED_BEFORE_HEADER, mark))
      .catch((error) => (req.log || log).warn({ err: error }, "Couldn't read the transaction mark"))
      .finally(() => send(body));
    return res;
  };
}

export function pcChangesRouter() {
  const router = express.Router();

  router.use(async (req, res, next) => {
    try {
      await assertCloudSyncPlan(db, req.pharmacy.organizationId);
      const userId = String(req.get(ACTING_USER_HEADER) || '');
      const user = userId
        ? await db('users').where({ id: userId, organization_id: req.pharmacy.organizationId, is_active: 1 }).first()
        : null;
      if (!user) {
        return res
          .status(403)
          .json(errorResponse('USER_NOT_ON_CLOUD', "Your account hasn't reached the cloud yet, so this change can't be saved. Try again in a minute."));
      }
      // Taken by middleware/auth.js authenticate in place of a session
      req.actingForPc = {
        id: user.id,
        organization_id: user.organization_id,
        branch_id: user.branch_id,
        username: user.username,
        role: user.role,
      };
      markAnswers(req, res);
      next();
    } catch (error) {
      handleRouteError(error, res, next);
    }
  });

  for (const [path, routes] of API_ROUTES) {
    if (CLOUD_FIRST_PATHS.includes(path)) router.use(`/${path}`, routes);
  }

  router.use((req, res) => {
    res.status(404).json(errorResponse('NOT_THROUGH_CLOUD', `${req.method} ${req.path} isn't a change the cloud saves for a PC`));
  });

  return router;
}
