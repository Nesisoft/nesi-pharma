/**
 * Requests the server refused for want of a permission, a role or a plan
 * feature go into backend.log (1.5.0), so someone trying routes their role or
 * plan doesn't allow shows up there.
 *
 * Only who (user id and role), which route (method and path, never the query
 * string or the body: they can hold customers' names), and what was missing.
 */
import { createLogger } from './logger.js';

const log = createLogger('refused');

export function logRefusal(req, kind, details = {}) {
  log.warn(
    {
      kind,
      userId: req?.user?.id ?? null,
      role: req?.user?.role ?? null,
      method: req?.method ?? null,
      route: `${req?.baseUrl || ''}${req?.path || ''}` || null,
      ...details,
    },
    'Request refused'
  );
}

export default { logRefusal };
