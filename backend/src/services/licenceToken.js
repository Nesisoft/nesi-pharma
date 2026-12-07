/**
 * Signed licences (1.4.0). This PC's database can be edited by anyone at the
 * PC, so what a licence lets the pharmacy use comes only from what the
 * licence server signed (admin platform: server/src/utils/licenceToken.ts):
 *
 * - a licence token, answered by activation and by every valid licence
 *   check, kept in licenses.licence_token (migration 033). It is good only
 *   for this licence key, this PC (the device id in device-id.json, which a
 *   restored backup doesn't carry) and until its lease ends (`until`, 60 days
 *   after it was issued; each valid check brings a new one).
 * - a free-plan token: the free plan as the server listed it.
 *
 * Format: "v1.<payload>.<signature>": payload base64url JSON, signature
 * Ed25519 over "v1.<payload>", checked with a key in
 * constants/licencePublicKeys.js found by the payload's `kid`.
 */
import { createHash, createPublicKey, verify } from 'crypto';
import { LICENCE_PUBLIC_KEYS } from '../constants/licencePublicKeys.js';

export const TOKEN_VERSION = 1;
const PREFIX = 'v1';
// Admins are warned this long before a lease ends
export const LEASE_WARNING_MS = 14 * 24 * 60 * 60 * 1000;

let trustedKeys = LICENCE_PUBLIC_KEYS;
const keyObjects = new Map();

/**
 * Tests sign with keys of their own (test/harness.js, and the preload
 * test/trustTestLicenceKey.js for spawned backends). Deliberately no
 * environment variable: only code already running in this process can call
 * it, and nothing in the app does.
 */
export function trustLicencePublicKeysForTests(keys) {
  trustedKeys = keys ? Object.freeze({ ...keys }) : LICENCE_PUBLIC_KEYS;
  keyObjects.clear();
}

function publicKey(kid) {
  if (typeof kid !== 'string' || !Object.prototype.hasOwnProperty.call(trustedKeys, kid)) return null;
  if (!keyObjects.has(kid)) {
    keyObjects.set(kid, createPublicKey({ key: Buffer.from(trustedKeys[kid], 'base64'), format: 'der', type: 'spki' }));
  }
  return keyObjects.get(kid);
}

/** The hash of a licence key a token carries */
export function licenceKeyHash(licenseKey) {
  return createHash('sha256').update(String(licenseKey ?? '').trim().toUpperCase()).digest('hex');
}

/**
 * A token's claims if a trusted key signed it: { claims } or { reason }
 * (missing | malformed | unknown_key | bad_signature)
 */
export function readSignedToken(token) {
  if (typeof token !== 'string' || !token) return { reason: 'missing' };
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== PREFIX || !parts[1] || !parts[2]) return { reason: 'malformed' };
  let claims;
  try {
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return { reason: 'malformed' };
  }
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) return { reason: 'malformed' };
  const key = publicKey(claims.kid);
  if (!key) return { reason: 'unknown_key' };
  let good = false;
  try {
    good = verify(null, Buffer.from(`${PREFIX}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
  } catch {
    good = false;
  }
  return good ? { claims } : { reason: 'bad_signature' };
}

const time = (value) => {
  const ms = Date.parse(value ?? '');
  return Number.isFinite(ms) ? ms : null;
};

/**
 * Is this licence token good for this licence key on this PC now?
 * { valid: true, claims, until } or { valid: false, reason, claims?, until? }:
 * - missing | malformed | unknown_key | bad_signature: not signed by the
 *   licence server (or not at all);
 * - other_licence: signed for another licence key;
 * - other_device: signed for another PC (a backup restored here);
 * - lease_ended: this PC hasn't had a valid licence check since `until`.
 * A PC clock set before the token was issued counts as the time it was issued.
 *
 * anyDevice: good for whichever PC it was signed for (the cloud server, which
 * uses the main PC's licence: services/entitlement.js licenceTrust).
 */
export function checkLicenceToken(token, { licenseKey, deviceId, anyDevice = false, now = Date.now() } = {}) {
  const read = readSignedToken(token);
  if (!read.claims) return { valid: false, reason: read.reason };
  const { claims } = read;
  const until = time(claims.until);
  const issued = time(claims.iat);
  if (claims.typ !== 'licence' || until === null || issued === null || typeof claims.features !== 'object' || !claims.features) {
    return { valid: false, reason: 'malformed' };
  }
  const result = { claims, until: new Date(until).toISOString() };
  if (claims.khash !== licenceKeyHash(licenseKey)) return { ...result, valid: false, reason: 'other_licence' };
  if (!anyDevice && (!deviceId || claims.dev !== deviceId)) return { ...result, valid: false, reason: 'other_device' };
  const at = Math.max(Number(now instanceof Date ? now.getTime() : now), issued);
  if (at >= until) return { ...result, valid: false, reason: 'lease_ended' };
  return { ...result, valid: true };
}

/** The free plan out of a free-plan token ({ code, limits, features }), or null */
export function readFreePlanToken(token) {
  const { claims } = readSignedToken(token);
  if (!claims || claims.typ !== 'free_plan' || !claims.plan || typeof claims.plan !== 'object') return null;
  return claims.plan;
}
