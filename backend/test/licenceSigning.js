/**
 * Signed licences in tests (services/licenceToken.js). Each test process makes
 * its own Ed25519 key pair and signs as the licence server would:
 * - in-process backends trust it (harness.js calls trustLicencePublicKeysForTests);
 * - spawned backends (backendProcess.js) trust it through the preload
 *   trustTestLicenceKey.js and TEST_KEY_ENV.
 * No src imports with a database here: backendProcess.js uses this without
 * the harness.
 */
import { createHash, generateKeyPairSync, sign } from 'crypto';
import { APP_FEATURE_KEYS } from '../src/constants/features.js';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
export const TEST_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
export const TEST_KID = createHash('sha256').update(Buffer.from(TEST_PUBLIC_KEY, 'base64')).digest('hex').slice(0, 16);
export const TEST_KEY_ENV = Object.freeze({
  ADUROFIE_TEST_LICENCE_KID: TEST_KID,
  ADUROFIE_TEST_LICENCE_PUBLIC_KEY: TEST_PUBLIC_KEY,
});

const DAY = 24 * 60 * 60 * 1000;
export const LEASE_MS = 60 * DAY;

/** Every app feature on, no limits (as the licence server sends a plan) */
export const FULL_PLAN = Object.freeze({
  ...Object.fromEntries(APP_FEATURE_KEYS.map((key) => [key, true])),
  maxUsers: -1,
  maxBranches: -1,
  maxProducts: -1,
});

export const keyHash = (licenseKey) => createHash('sha256').update(String(licenseKey).trim().toUpperCase()).digest('hex');

/** A token signed by the test key (any claims) */
export function signTestToken(claims, { kid = TEST_KID } = {}) {
  const payload = Buffer.from(JSON.stringify({ kid, ...claims })).toString('base64url');
  const signature = sign(null, Buffer.from(`v1.${payload}`), privateKey).toString('base64url');
  return `v1.${payload}.${signature}`;
}

/** A licence token as the licence server signs one */
export function licenceToken({
  licenseKey,
  deviceId,
  features = FULL_PLAN,
  plan = 'standard',
  tier = 'STANDARD',
  exp = null,
  aid = 'activation-test',
  lid = 'licence-test',
  iat = new Date(),
  until = null,
} = {}) {
  const issued = iat instanceof Date ? iat : new Date(iat);
  return signTestToken({
    typ: 'licence',
    lid,
    khash: keyHash(licenseKey),
    aid,
    dev: deviceId,
    plan,
    tier,
    features,
    exp,
    iat: issued.toISOString(),
    until: until ? new Date(until).toISOString() : new Date(issued.getTime() + LEASE_MS).toISOString(),
  });
}

/** The free plan as GET /plans signs it ({ code, limits, features }) */
export function freePlanToken(plan) {
  return signTestToken({ typ: 'free_plan', plan, iat: new Date().toISOString() });
}
