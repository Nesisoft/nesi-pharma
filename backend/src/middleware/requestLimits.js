/**
 * The cloud server's limits on requests and the proxy in front of it (roadmap
 * section 8, phase 5: what hosting needs). cloud.js calls addRequestLimits
 * before anything else reads a request.
 *
 * TRUST_PROXY: the proxies in front of the cloud (Render's, or Caddy on the
 * same server), so req.ip is the visitor's address (audit entries, the log,
 * the limits) and not the proxy's: the number of proxies (1 behind one), or
 * their addresses (loopback, 10.0.0.0/8, ...: Express's 'trust proxy'). Not
 * set, 0 or false: none, the address the connection came from. Never true:
 * every request could then name its own address. /api/v1/health answers
 * req.ip, so the setting can be checked from outside: it should be your own
 * public address.
 *
 * The limits count per visitor address, in this process's memory (one cloud
 * process; several would each count their own). A whole shop shares one
 * public address, so they are generous:
 * - every request: RATE_LIMIT_PER_MINUTE a minute (default 1200);
 * - sign-ins that failed (POST /api/v1/auth/login answered 400 or more):
 *   SIGN_IN_FAILURES_PER_15_MIN (default 20), on top of each user's own
 *   lockout after 5 wrong passwords (services/signInLockout.js);
 * - joins with a code that failed (/api/v1/join: invites, branch PC codes):
 *   JOIN_FAILURES_PER_15_MIN (default 30).
 * Over a limit: 429 TOO_MANY_REQUESTS, TOO_MANY_SIGN_INS or TOO_MANY_JOIN_TRIES,
 * with Retry-After. The refused requests aren't logged one by one (a flood
 * would fill the log): one warning per address and window. A PC takes a 429
 * as "not sure", never as a refusal (isRefusal in services/cloudLink.js).
 */
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { errorResponse } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('requestLimits');

const MINUTE = 60 * 1000;
const FAILURES_WINDOW_MS = 15 * MINUTE;

export const DEFAULT_LIMITS = Object.freeze({ perMinute: 1200, signInFailures: 20, joinFailures: 30 });

const PROXY_HINT = 'give the number of proxies in front of the cloud (1), or their addresses (loopback, 10.0.0.0/8)';

/**
 * Express's 'trust proxy' from TRUST_PROXY: false (none), a number of proxies,
 * or a list of addresses. Throws on true or an address it can't read, so the
 * cloud doesn't start with a setting that does something else.
 */
export function trustProxySetting(text = process.env.TRUST_PROXY) {
  const value = String(text ?? '').trim();
  if (!value || value.toLowerCase() === 'false') return false;
  if (/^\d+$/.test(value)) return Number(value) || false;
  if (value.toLowerCase() === 'true') {
    throw new Error(`TRUST_PROXY=true would trust any address a request says it comes from: ${PROXY_HINT}`);
  }
  const addresses = value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  try {
    // Express reads the list here, and throws on an address it can't read
    express().set('trust proxy', addresses);
  } catch (error) {
    throw new Error(`TRUST_PROXY: ${error.message}: ${PROXY_HINT}`, { cause: error });
  }
  return addresses;
}

function positiveWhole(env, name, fallback) {
  const text = env[name];
  if (text === undefined || String(text).trim() === '') return fallback;
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a whole number of 1 or more (it is "${text}")`);
  return value;
}

/** The limits from the settings (defaults: DEFAULT_LIMITS); throws on one that isn't a whole number of 1 or more */
export function requestLimitSettings(env = process.env) {
  return {
    perMinute: positiveWhole(env, 'RATE_LIMIT_PER_MINUTE', DEFAULT_LIMITS.perMinute),
    signInFailures: positiveWhole(env, 'SIGN_IN_FAILURES_PER_15_MIN', DEFAULT_LIMITS.signInFailures),
    joinFailures: positiveWhole(env, 'JOIN_FAILURES_PER_15_MIN', DEFAULT_LIMITS.joinFailures),
  };
}

const msLeft = (req) => {
  const reset = req.rateLimit?.resetTime;
  return Math.max(1000, reset ? reset.getTime() - Date.now() : MINUTE);
};

function minutesLeft(req) {
  const minutes = Math.ceil(msLeft(req) / MINUTE);
  return minutes === 1 ? 'a minute' : `${minutes} minutes`;
}

function limiter({ windowMs, limit, code, message, failuresOnly = false }) {
  return rateLimit({
    windowMs,
    limit,
    // The RateLimit header tells of every request's limit; the failures'
    // limits would overwrite it with their own count
    standardHeaders: failuresOnly ? false : 'draft-7',
    legacyHeaders: false,
    // Only answers of 400 or more count
    skipSuccessfulRequests: failuresOnly,
    // proxyWarning says it once in the cloud's own log instead
    validate: { xForwardedForHeader: false },
    handler: (req, res, _next, options) => {
      if (req.rateLimit?.used === limit + 1) {
        log.warn({ ip: req.ip, method: req.method, path: req.originalUrl.split('?')[0], code }, 'Too many requests from one address');
      }
      res.set('Retry-After', String(Math.ceil(msLeft(req) / 1000)));
      res.status(options.statusCode).json(errorResponse(code, `${message} Try again in ${minutesLeft(req)}.`));
    },
  });
}

// Behind a proxy without TRUST_PROXY, every visitor is the proxy: they would
// all share one count (and one address in the audit log)
function proxyWarning(trustProxy) {
  let warned = Boolean(trustProxy);
  return (req, res, next) => {
    if (!warned && req.headers['x-forwarded-for']) {
      warned = true;
      log.warn(
        { ip: req.ip },
        "A request came through a proxy (X-Forwarded-For), but TRUST_PROXY isn't set: every visitor counts as the proxy's address. Set TRUST_PROXY to the number of proxies in front of the cloud."
      );
    }
    next();
  };
}

/**
 * The proxy setting and the limits on an Express app, before its routes and
 * body parsers. trustProxy: as trustProxySetting gives it; limits: as
 * requestLimitSettings gives it.
 */
export function addRequestLimits(app, { trustProxy = trustProxySetting(), limits = requestLimitSettings() } = {}) {
  app.set('trust proxy', trustProxy);
  app.use(proxyWarning(trustProxy));
  app.use(
    limiter({
      windowMs: MINUTE,
      limit: limits.perMinute,
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many requests came from this address.',
    })
  );
  app.use(
    '/api/v1/auth/login',
    limiter({
      windowMs: FAILURES_WINDOW_MS,
      limit: limits.signInFailures,
      failuresOnly: true,
      code: 'TOO_MANY_SIGN_INS',
      message: 'Too many sign-ins that failed came from this address.',
    })
  );
  app.use(
    '/api/v1/join',
    limiter({
      windowMs: FAILURES_WINDOW_MS,
      limit: limits.joinFailures,
      failuresOnly: true,
      code: 'TOO_MANY_JOIN_TRIES',
      message: "Too many codes that didn't work came from this address.",
    })
  );
  return app;
}
