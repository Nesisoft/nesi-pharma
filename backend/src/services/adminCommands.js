/**
 * Commands from the admin platform (roadmap section 8, phase 5 step 2;
 * owner's decisions 2026-12-10). The admin platform's SERVER sends them to
 * the cloud's /api/v1/admin routes (routes/cloudAdmin.js); a browser never
 * does. Each is signed with the admin platform's own Ed25519 key, not the
 * licence key: its private key is on the admin platform's server only, and
 * the cloud has the public keys (ADMIN_COMMAND_PUBLIC_KEYS: base64 SPKI DER,
 * separated by commas or spaces, so a new key can be added before the admin
 * platform switches to it). Someone who reads the cloud's settings still
 * can't send a command.
 *
 * The X-Admin-Command header is "v1.<payload>.<signature>": payload base64url
 * JSON { typ: 'cloud_command', kid, method, path, body, at, nonce, admin: { id,
 * email } } (path with its query, body the SHA-256 hex of the bytes sent),
 * signature Ed25519 over "v1.<payload>", base64url. The cloud refuses a
 * command signed more than 5 minutes before or after its own time, and one
 * whose nonce it has seen: each command is written to the directory's
 * admin_commands before it runs (the nonce is unique there), and its answer's
 * status once answered. That table is also the cloud's record of who did what.
 */
import crypto from 'crypto';
import { openDirectory } from '../db/directory/directory.js';
import { isUniqueViolation } from '../db/dialect.js';
import { ApiError, generateId, handleRouteError } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('admin-commands');

export const COMMAND_PREFIX = 'v1';
export const COMMAND_HEADER = 'X-Admin-Command';
export const COMMAND_TYPE = 'cloud_command';
export const MAX_SKEW_MS = 5 * 60 * 1000;
export const MAX_COMMAND_BYTES = 64 * 1024;
const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

/** A public key's id: the first 16 hex digits of sha256(SPKI DER), as the admin platform's */
export function keyId(publicKey) {
  return crypto.createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16);
}

/**
 * The admin platform's public keys this cloud trusts: Map kid -> KeyObject,
 * from ADMIN_COMMAND_PUBLIC_KEYS (empty: no commands are taken). Throws for a
 * key that can't be read or isn't Ed25519, so the server doesn't start with
 * a key it would ignore.
 */
export function adminCommandKeys(value = process.env.ADMIN_COMMAND_PUBLIC_KEYS) {
  const keys = new Map();
  for (const text of String(value || '').split(/[\s,]+/).filter(Boolean)) {
    let key;
    try {
      key = crypto.createPublicKey({ key: Buffer.from(text, 'base64'), format: 'der', type: 'spki' });
    } catch {
      throw new Error('ADMIN_COMMAND_PUBLIC_KEYS: a key is not a base64 SPKI public key');
    }
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('ADMIN_COMMAND_PUBLIC_KEYS: a key is not an Ed25519 key');
    keys.set(keyId(key), key);
  }
  return keys;
}

export const bodyHash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

const notSigned = (message) => new ApiError(401, 'COMMAND_NOT_SIGNED', message);

/**
 * The command a request carries, checked: its claims. Throws 401
 * COMMAND_NOT_SIGNED (missing, not signed by a key here, or not this
 * request's method, path or body) or 401 COMMAND_TOO_OLD (signed more than
 * MAX_SKEW_MS from the cloud's time either way).
 */
export function readCommand(header, { keys, method, path, body, at = Date.now() }) {
  const parts = String(header || '').split('.');
  if (parts.length !== 3 || parts[0] !== COMMAND_PREFIX || !parts[1] || !parts[2]) {
    throw notSigned("This request isn't a command signed by the admin platform.");
  }
  let claims;
  try {
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    throw notSigned("The command can't be read.");
  }
  const key = claims && typeof claims.kid === 'string' ? keys.get(claims.kid) : null;
  if (!key) throw notSigned("The command was signed with a key this cloud doesn't have.");
  const good = crypto.verify(null, Buffer.from(`${COMMAND_PREFIX}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
  if (!good) throw notSigned("The command's signature is wrong.");
  if (claims.typ !== COMMAND_TYPE) throw notSigned('Not a command for the cloud.');
  if (claims.method !== method || claims.path !== path) throw notSigned('The command was signed for another request.');
  if (typeof claims.body !== 'string' || !SHA256_HEX.test(claims.body) || claims.body !== bodyHash(body)) {
    throw notSigned('The command was signed for another body.');
  }
  if (typeof claims.nonce !== 'string' || !NONCE.test(claims.nonce)) throw notSigned('The command has no once-only number.');
  const admin = claims.admin;
  if (!admin || typeof admin.id !== 'string' || !admin.id || admin.id.length > 100) throw notSigned("The command doesn't name the admin user.");
  if (admin.email != null && (typeof admin.email !== 'string' || admin.email.length > 200)) throw notSigned("The admin user's email can't be one.");
  const signedAt = Date.parse(claims.at);
  if (!Number.isFinite(signedAt) || Math.abs(at - signedAt) > MAX_SKEW_MS) {
    throw new ApiError(
      401,
      'COMMAND_TOO_OLD',
      `The command was signed at ${claims.at}, but the cloud's time is ${new Date(at).toISOString()}: commands count for 5 minutes. Check both servers' clocks.`
    );
  }
  return { ...claims, admin: { id: admin.id, email: admin.email || null } };
}

/**
 * The middleware that lets only signed commands through, once each. The body
 * must reach it as bytes (express.raw, before express.json: cloud.js);
 * a JSON body is parsed once checked. Sets req.adminUser ({ id, email }) and
 * req.adminCommandId. 503 ADMIN_LINK_OFF while the cloud has no keys, 409
 * COMMAND_REPEATED for a nonce already used.
 */
export function adminCommand({ keys }) {
  return async (req, res, next) => {
    try {
      if (!keys?.size) {
        throw new ApiError(503, 'ADMIN_LINK_OFF', "This cloud doesn't take the admin platform's commands: it has no key for them (ADMIN_COMMAND_PUBLIC_KEYS).");
      }
      const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const claims = readCommand(req.get(COMMAND_HEADER), { keys, method: req.method, path: req.originalUrl, body: bytes });
      let body = {};
      if (bytes.length) {
        try {
          body = JSON.parse(bytes.toString('utf8'));
        } catch {
          throw new ApiError(400, 'VALIDATION_ERROR', 'The command body is not JSON');
        }
      }
      const id = generateId();
      try {
        await openDirectory()('admin_commands').insert({
          id,
          nonce: claims.nonce,
          key_id: claims.kid,
          admin_user_id: claims.admin.id,
          admin_email: claims.admin.email,
          method: req.method,
          path: req.originalUrl.slice(0, 500),
          signed_at: new Date(Date.parse(claims.at)).toISOString(),
          received_at: new Date().toISOString(),
        });
      } catch (error) {
        if (isUniqueViolation(error, { name: 'admin_commands_nonce_unique' })) {
          throw new ApiError(409, 'COMMAND_REPEATED', 'This command was sent before: each one is carried out once.');
        }
        throw error;
      }
      res.on('finish', () => {
        log.info({ admin: claims.admin.email || claims.admin.id, method: req.method, path: req.originalUrl, status: res.statusCode }, 'Admin command');
        openDirectory()('admin_commands')
          .where('id', id)
          .update({ status: res.statusCode })
          .catch((error) => log.warn({ err: error }, "Could not save an admin command's answer"));
      });
      req.body = body;
      req.adminUser = claims.admin;
      req.adminCommandId = id;
      next();
    } catch (error) {
      handleRouteError(error, res, next);
    }
  };
}

/** The commands received, newest first (the command line's list) */
export function recentCommands({ since }) {
  return openDirectory()('admin_commands').where('received_at', '>=', since).orderBy('received_at', 'desc');
}
