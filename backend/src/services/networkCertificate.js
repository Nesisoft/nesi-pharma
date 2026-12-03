/**
 * The main PC's own certificate for the shop network (LAN, the multiPc plan
 * feature): HTTPS between the PCs of a pharmacy without a certificate
 * authority. It is self-signed (ECDSA P-256, which Chromium and Node both
 * accept), made the first time it is needed and kept in the data folder
 * (network-certificate.json: the certificate and its private key, PEM).
 *
 * The other PCs pin its SHA-256 fingerprint when they pair
 * (services/networkPairing.js), so nobody can stand in for the main PC later.
 * A new certificate (the file deleted or damaged, or the data restored on
 * another PC: the file isn't in backups) means every PC pairs again.
 *
 * Node reads certificates but can't make them, so this writes the few DER
 * structures a self-signed certificate needs (RFC 5280).
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getDatabaseFile } from '../config/database.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('network-certificate');
export const CERTIFICATE_FILE = 'network-certificate.json';
const COMMON_NAME = 'Adurofie PMS main PC';

let cached = null;

function dataFolder() {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  const file = getDatabaseFile();
  return file ? path.dirname(file) : null;
}

// --- DER (just what a certificate needs) ---

function derLength(length) {
  if (length < 0x80) return Buffer.from([length]);
  const bytes = [];
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag, ...parts) {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}

const sequence = (...parts) => tlv(0x30, ...parts);
const set = (...parts) => tlv(0x31, ...parts);
const explicit = (number, ...parts) => tlv(0xa0 + number, ...parts);
const utf8String = (text) => tlv(0x0c, Buffer.from(text, 'utf8'));
const octetString = (bytes) => tlv(0x04, bytes);
const bitString = (bytes) => tlv(0x03, Buffer.from([0]), bytes);

function objectId(dotted) {
  const [first, second, ...rest] = dotted.split('.').map(Number);
  const bytes = [40 * first + second];
  for (const number of rest) {
    const chunk = [number & 0x7f];
    for (let value = number >>> 7; value > 0; value >>>= 7) chunk.unshift((value & 0x7f) | 0x80);
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}

// A positive INTEGER from big-endian bytes
function integer(bytes) {
  let value = bytes;
  while (value.length > 1 && value[0] === 0 && !(value[1] & 0x80)) value = value.subarray(1);
  if (value[0] & 0x80) value = Buffer.concat([Buffer.from([0]), value]);
  return tlv(0x02, value);
}

// UTCTime up to 2049, GeneralizedTime after (RFC 5280 4.1.2.5)
function time(date) {
  const digits = date.toISOString().slice(0, 19).replace(/[-:T]/g, '');
  return date.getUTCFullYear() < 2050
    ? tlv(0x17, Buffer.from(`${digits.slice(2)}Z`))
    : tlv(0x18, Buffer.from(`${digits}Z`));
}

const ECDSA_WITH_SHA256 = sequence(objectId('1.2.840.10045.4.3.2'));

/**
 * A new self-signed certificate: { certificate, privateKey } (PEM). No end
 * date (RFC 5280's 99991231235959Z): the PCs pin it, nothing checks a chain.
 */
export function makeCertificate({ commonName = COMMON_NAME } = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const name = sequence(set(sequence(objectId('2.5.4.3'), utf8String(commonName))));
  // A day back: the PCs' clocks may not agree
  const notBefore = new Date(Math.floor(Date.now() / 1000) * 1000 - 24 * 60 * 60 * 1000);
  const notAfter = new Date(Date.UTC(9999, 11, 31, 23, 59, 59));
  const extensions = explicit(
    3,
    sequence(
      // Basic constraints: not a certificate authority
      sequence(objectId('2.5.29.19'), octetString(sequence())),
      // Extended key usage: a TLS server
      sequence(objectId('2.5.29.37'), octetString(sequence(objectId('1.3.6.1.5.5.7.3.1'))))
    )
  );
  const toBeSigned = sequence(
    explicit(0, integer(Buffer.from([2]))), // version 3
    integer(crypto.randomBytes(16)),
    ECDSA_WITH_SHA256,
    name,
    sequence(time(notBefore), time(notAfter)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    extensions
  );
  const signature = crypto.sign('sha256', toBeSigned, privateKey);
  const der = sequence(toBeSigned, ECDSA_WITH_SHA256, bitString(signature));
  const lines = der.toString('base64').match(/.{1,64}/g).join('\n');
  return {
    certificate: `-----BEGIN CERTIFICATE-----\n${lines}\n-----END CERTIFICATE-----\n`,
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

/** A certificate's SHA-256 fingerprint: 64 lowercase hex digits */
export function fingerprintOf(certificatePem) {
  return crypto.createHash('sha256').update(new crypto.X509Certificate(certificatePem).raw).digest('hex');
}

/** AB12 CD34 ...: the fingerprint as people compare it */
export function formatFingerprint(fingerprint) {
  return String(fingerprint).toUpperCase().match(/.{1,4}/g).join(' ');
}

// { certificate, privateKey } when both are there and belong together
function usable(saved) {
  if (typeof saved?.certificate !== 'string' || typeof saved?.privateKey !== 'string') return null;
  const certificate = new crypto.X509Certificate(saved.certificate);
  if (!certificate.checkPrivateKey(crypto.createPrivateKey(saved.privateKey))) return null;
  return { certificate: saved.certificate, privateKey: saved.privateKey };
}

function withFingerprint(pair) {
  return { ...pair, fingerprint: fingerprintOf(pair.certificate) };
}

/**
 * This PC's certificate: { certificate, privateKey, fingerprint }, made and
 * saved the first time. With no data folder (an in-memory database: tests)
 * it lasts for this run.
 */
export function getNetworkIdentity() {
  if (cached) return cached;
  const folder = dataFolder();
  const file = folder ? path.join(folder, CERTIFICATE_FILE) : null;
  if (file && fs.existsSync(file)) {
    try {
      const saved = usable(JSON.parse(fs.readFileSync(file, 'utf8')));
      if (saved) {
        cached = withFingerprint(saved);
        return cached;
      }
      log.warn({ file }, 'The network certificate file is not usable: making a new one (the other PCs pair again)');
    } catch (error) {
      log.warn({ err: error, file }, 'Could not read the network certificate: making a new one (the other PCs pair again)');
    }
  }
  const made = makeCertificate();
  if (file) {
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify({ version: 1, createdAt: new Date().toISOString(), ...made }, null, 2), {
      mode: 0o600,
    });
    fs.renameSync(temporary, file);
    log.info({ file }, 'Made the network certificate');
  }
  cached = withFingerprint(made);
  return cached;
}

/** Forget the certificate read (tests) */
export function resetNetworkIdentityCache() {
  cached = null;
}
