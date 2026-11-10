/**
 * Maintenance mode for restoring a backup
 *
 * maintenanceGate counts the requests in flight. While runInMaintenance()
 * runs, every new request except the health check gets 503 MAINTENANCE, and
 * the job only starts once the requests already in flight have finished, so
 * nothing reads or writes the database while it is being replaced.
 */
import { ApiError, errorResponse } from '../utils/helpers.js';

const HEALTH_PATH = '/api/v1/health';

let inFlight = 0;
let active = false;

export function maintenanceGate(req, res, next) {
  if (active && req.path !== HEALTH_PATH) {
    return res.status(503).json(errorResponse(
      'MAINTENANCE',
      'A backup is being restored. Please wait a moment and try again.'
    ));
  }

  inFlight += 1;
  let finished = false;
  const done = () => {
    if (!finished) {
      finished = true;
      inFlight -= 1;
    }
  };
  res.on('finish', done);
  res.on('close', done);
  next();
}

export function isInMaintenance() {
  return active;
}

/**
 * Run fn with every other request kept out.
 * ownRequests: how many in-flight requests belong to the caller (the HTTP
 * request that asked for the restore counts as one; 0 when called outside a
 * request, e.g. at startup or in tests).
 */
export async function runInMaintenance(fn, { ownRequests = 0, drainTimeoutMs = 15000 } = {}) {
  if (active) {
    throw new ApiError(409, 'JOB_IN_PROGRESS', 'A restore is already in progress.');
  }
  active = true;
  try {
    const deadline = Date.now() + drainTimeoutMs;
    while (inFlight > ownRequests) {
      if (Date.now() > deadline) {
        throw new ApiError(503, 'BUSY', 'The app is busy with other work. Wait a moment and try again.');
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return await fn();
  } finally {
    active = false;
  }
}

// For tests
export function getInFlightCount() {
  return inFlight;
}
