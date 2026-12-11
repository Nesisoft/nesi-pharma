/**
 * Products, pack sizes, categories, the pharmacy's details and settings,
 * branches and recalls changed on a joined PC (cloud phase 3 step 4, second
 * part; owner's decision of 2026-12-08, roadmap section 8): the PC passes the
 * change to the cloud, which checks and saves it (routes/pcChanges.js: unique
 * barcodes, the plan's limits, recall numbers), then fetches it back with the
 * cloud's other changes (services/cloudSync.js waitForCloudChanges), so one
 * place decides. The screen gets the cloud's answer once the change is here
 * (at most 10 seconds; after that it comes with the next sync).
 *
 * While the PC can't reach the cloud, or has stopped syncing, these changes
 * are refused and nothing is saved; the screens say so beforehand (GET
 * /cloud/lock, cloudFirstState). Selling, stock and everything else of the
 * branch's own work on as before.
 *
 * Stays on the PC: what the route keeps here (keepHere: the settings each PC
 * keeps for itself), and a branch's own records, which the cloud leaves to
 * the branch's PC (services/cloudFirstProducts.js: the pack prices of the
 * user's branch, a CSV import's opening stock). A PC that hasn't joined, or is
 * still joining, saves everything itself as before.
 *
 * Used as a route's middleware after its permission check (the cloud checks
 * again, as that user):
 *   router.post('/', requirePermission(...), throughCloud(options), handler)
 * options:
 *   keepHere(req): true to save this one here (the handler runs)
 *   prepare(req): async, what to pass on: { here: true } (the handler runs),
 *     or { body } (instead of req.body) and after(answer, { here }), which
 *     returns the body to answer with once the cloud saved it (here: the
 *     change has reached this PC), or undefined for the cloud's own
 */
import { isCloudServer } from '../config/database.js';
import { readLink, cloudRequest } from './cloudLink.js';
import { waitForCloudChanges } from './cloudSync.js';
import { ApiError, handleRouteError } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('cloud-first');

const REQUEST_MS = 60 * 1000;

// Sent with a change passed on (the user it is made as), and answered by the
// cloud (routes/pcChanges.js)
export const ACTING_USER_HEADER = 'X-Acting-User';
export const COMMITTED_BEFORE_HEADER = 'X-Committed-Before';

const WHAT = 'Products, pack sizes, categories, branches, recalls and the pharmacy\'s settings';

// A change saved on the cloud that didn't come back within the wait
const SAVED_NOT_HERE_YET = 'Saved on the cloud. It will show on this PC within a minute.';

export const CLOUD_FIRST_MESSAGES = Object.freeze({
  CLOUD_UNREACHABLE: `This PC can't reach the cloud at the moment. ${WHAT} are saved on the cloud first, so they can't be changed here until it can. Selling and stock work as usual.`,
  CLOUD_SYNC_STOPPED: `This PC has stopped syncing with the cloud, so ${WHAT.toLowerCase()} can't be changed here. Settings > Cloud says why and how to start again.`,
  CLOUD_NOT_IN_PLAN: `Cloud Sync isn't in this pharmacy's plan at the moment, so ${WHAT.toLowerCase()} can't be changed here: they are saved on the cloud first.`,
});

/** Do this PC's changes to products, settings and the rest go to the cloud first? (joined, not the cloud itself) */
export function goesThroughCloud(link = readLink()) {
  return !isCloudServer && link?.state === 'joined';
}

/**
 * For the screens: { throughCloud, locked, code, message }. Locked while the
 * PC has stopped syncing, or its last sync couldn't reach the cloud or was
 * refused for the plan (the next sync, within 15 seconds, says otherwise).
 */
export function cloudFirstState(link = readLink()) {
  if (!goesThroughCloud(link)) return { throughCloud: false, locked: false, code: null, message: null };
  const locked = (code) => ({ throughCloud: true, locked: true, code, message: CLOUD_FIRST_MESSAGES[code] });
  if (link.sync?.stopped) return locked('CLOUD_SYNC_STOPPED');
  for (const error of [link.sync?.lastError, link.sync?.fetchError]) {
    if (error?.code === 'CLOUD_UNREACHABLE' || error?.code === 'CLOUD_NOT_IN_PLAN') return locked(error.code);
  }
  return { throughCloud: true, locked: false, code: null, message: null };
}

/**
 * Pass the request to the cloud as this user, and fetch the change back.
 * { status, body, here } (here: the change has reached this PC), or throws
 * an ApiError when nothing was saved because the cloud couldn't be asked.
 */
export async function passToCloud(req, { body } = {}) {
  const link = readLink();
  if (link.sync?.stopped) throw new ApiError(409, 'CLOUD_SYNC_STOPPED', `${CLOUD_FIRST_MESSAGES.CLOUD_SYNC_STOPPED} Nothing was saved.`);
  const apiPath = `/sync/act${req.originalUrl.replace(/^\/api\/v1/, '')}`;
  const result = await cloudRequest(link.cloudUrl, apiPath, {
    method: req.method,
    json: body ?? req.body ?? {},
    headers: {
      Authorization: `Bearer ${link.token}`,
      [ACTING_USER_HEADER]: req.user.id,
      ...(req.get('user-agent') ? { 'User-Agent': req.get('user-agent') } : {}),
    },
    timeoutMs: REQUEST_MS,
  });
  if (result.error) throw new ApiError(503, 'CLOUD_UNREACHABLE', `${CLOUD_FIRST_MESSAGES.CLOUD_UNREACHABLE} Nothing was saved.`);
  // The cloud no longer knows this PC: never a 401 to the screen, which
  // would sign the user out (the next sync stops, Settings > Cloud says why)
  if (result.status === 401) {
    throw new ApiError(409, 'DEVICE_NOT_LINKED', "This PC's link to the cloud doesn't work any more, so this change can't be saved. Join again in Settings > Cloud.");
  }
  if (!result.body || typeof result.body !== 'object') {
    throw new ApiError(502, 'CLOUD_ERROR', `The cloud answered ${result.status} without saying why. Nothing was saved here; try again in a minute.`);
  }
  const saved = result.status >= 200 && result.status < 300;
  let here = false;
  if (saved) {
    here = await waitForCloudChanges({ mark: result.headers?.get?.(COMMITTED_BEFORE_HEADER) ?? null });
    if (!here) (req.log || log).warn({ path: req.originalUrl }, "A change saved on the cloud hasn't reached this PC yet");
  }
  return { status: result.status, body: result.body, here };
}

/** The route's middleware (see the top of this file) */
export function throughCloud({ keepHere = null, prepare = null } = {}) {
  return async (req, res, next) => {
    try {
      if (!goesThroughCloud() || keepHere?.(req)) return next();
      const plan = (await prepare?.(req)) || {};
      if (plan.here) return next();
      const answer = await passToCloud(req, { body: plan.body });
      let body = answer.body;
      if (answer.status >= 200 && answer.status < 300) {
        if (plan.after) {
          const replaced = await plan.after(answer, { here: answer.here });
          if (replaced !== undefined) body = replaced;
        }
        // Shown by the screens (src/api/client.js)
        if (!answer.here && !body.notice) body = { ...body, notice: SAVED_NOT_HERE_YET };
      }
      res.status(answer.status).json(body);
    } catch (error) {
      handleRouteError(error, res, next);
    }
  };
}
