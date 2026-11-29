/**
 * Encrypted backups (1.5.0): the copies that leave the PC (the extra folder:
 * a USB drive, a network or cloud folder) are encrypted. Owner's decisions:
 * a backup password with a one-time recovery key, only those copies, and no
 * copy to the extra folder until a password is set. Backups on this PC and
 * safety copies stay plain .db files, like the live database beside them.
 *
 * Keys: one random 256-bit data key per PC, kept in backup-key.json in the
 * data folder (outside pharmacy.db, like session-secret.json), so this PC
 * makes and opens its encrypted copies without asking. The key travels in
 * each copy's header twice, wrapped (AES-256-GCM): with a key from the
 * backup password (scrypt), and with one from the recovery key (HKDF; it is
 * 160 random bits). Another PC opens a copy with either.
 *
 * File: "ADUROFIEBACKUP01" (16 bytes), the header's length (4 bytes), the
 * header (JSON), the database encrypted with AES-256-GCM (the bytes before
 * it are its additional data), and the 16-byte tag. Streamed both ways, so
 * a large database never has to fit in memory. A wrong key, a changed byte
 * or a cut-off file fails the tag: nothing decrypted is used before that.
 */
import fs from 'fs';
import fsp from 'fs/promises';
import crypto from 'crypto';
import { pipeline } from 'stream/promises';
import { Writable } from 'stream';
import { ApiError } from '../utils/helpers.js';
import { passwordProblem } from '../constants/passwordRules.js';

export const ENCRYPTED_MAGIC = Buffer.from('ADUROFIEBACKUP01', 'latin1');
export const ENCRYPTED_SUFFIX = '.enc';
const MAX_HEADER_BYTES = 64 * 1024;
const TAG_BYTES = 16;
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

// ---------------------------------------------------------------------------
// Keys

const scrypt = (secret, salt, params) =>
  new Promise((resolve, reject) =>
    crypto.scrypt(secret, salt, 32, { N: params.N, r: params.r, p: params.p, maxmem: SCRYPT.maxmem }, (error, key) =>
      error ? reject(error) : resolve(key)
    )
  );

const recoveryKek = (recoveryBytes, salt) => Buffer.from(crypto.hkdfSync('sha256', recoveryBytes, salt, 'adurofie backup recovery key', 32));

function seal(kek, dataKey) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', kek, iv);
  const wrapped = Buffer.concat([cipher.update(dataKey), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), key: wrapped.toString('base64') };
}

function open(kek, wrap) {
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', kek, Buffer.from(wrap.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(wrap.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(wrap.key, 'base64')), decipher.final()]);
  } catch {
    return null;
  }
}

async function wrapWithPassword(password, dataKey) {
  const salt = crypto.randomBytes(16);
  const kek = await scrypt(password, salt, SCRYPT);
  return { kdf: 'scrypt', N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, salt: salt.toString('base64'), ...seal(kek, dataKey) };
}

function wrapWithRecovery(recoveryBytes, dataKey) {
  const salt = crypto.randomBytes(16);
  return { kdf: 'hkdf-sha256', salt: salt.toString('base64'), ...seal(recoveryKek(recoveryBytes, salt), dataKey) };
}

async function openWithPassword(password, wrap) {
  if (!wrap || wrap.kdf !== 'scrypt' || typeof password !== 'string' || !password) return null;
  // Never more work than this app asks for: a crafted header can't stall the backend
  if (wrap.N > SCRYPT.N || wrap.r > SCRYPT.r || wrap.p > SCRYPT.p) return null;
  const kek = await scrypt(password, Buffer.from(wrap.salt, 'base64'), wrap);
  return open(kek, wrap);
}

function openWithRecovery(recoveryText, wrap) {
  const bytes = parseRecoveryKey(recoveryText);
  if (!bytes || !wrap || wrap.kdf !== 'hkdf-sha256') return null;
  return open(recoveryKek(bytes, Buffer.from(wrap.salt, 'base64')), wrap);
}

/** 20 random bytes as 8 groups of 4 letters and digits: ABCD-EFGH-... */
function formatRecoveryKey(bytes) {
  let bits = '';
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
  let text = '';
  for (let i = 0; i < bits.length; i += 5) text += BASE32[parseInt(bits.slice(i, i + 5), 2)];
  return text.match(/.{4}/g).join('-');
}

/** A recovery key as typed (any case, spaces or dashes; 0, 1 and 8 read as O, I and B), or null */
export function parseRecoveryKey(text) {
  if (typeof text !== 'string') return null;
  const clean = text.toUpperCase().replace(/[\s-]/g, '').replace(/0/g, 'O').replace(/1/g, 'I').replace(/8/g, 'B');
  if (!/^[A-Z2-7]{32}$/.test(clean)) return null;
  let bits = '';
  for (const char of clean) bits += BASE32.indexOf(char).toString(2).padStart(5, '0');
  return Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
}

/** A new password must pass the app's password rule (constants/passwordRules.js) */
export function backupPasswordProblem(password) {
  return passwordProblem(password);
}

// ---------------------------------------------------------------------------
// This PC's key (backup-key.json)

async function writeKeyFile(file, key) {
  const temp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fsp.writeFile(temp, JSON.stringify(key, null, 2), { mode: 0o600 });
  await fsp.rename(temp, file);
}

/**
 * This PC's key: { version, keyId, dataKey (Buffer), passwordWrap,
 * recoveryWrap, passwordSetAt, recoveryKeyAt }, or null before a backup
 * password is set (or if the file is unreadable).
 */
export async function loadBackupKey(file) {
  let stored;
  try {
    stored = JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch {
    return null;
  }
  const dataKey = typeof stored?.dataKey === 'string' ? Buffer.from(stored.dataKey, 'base64') : null;
  if (!dataKey || dataKey.length !== 32 || typeof stored.keyId !== 'string' || !stored.passwordWrap || !stored.recoveryWrap) return null;
  return { ...stored, dataKey };
}

const toStored = (key) => ({ ...key, dataKey: key.dataKey.toString('base64') });

/**
 * Set the backup password the first time: a new data key and a recovery
 * key, shown once. Returns { key, recoveryKey }.
 */
export async function setUpBackupKey(file, password) {
  if (await loadBackupKey(file)) {
    throw new ApiError(409, 'BACKUP_PASSWORD_SET', 'A backup password is already set. Change it instead.');
  }
  const problem = backupPasswordProblem(password);
  if (problem) throw new ApiError(400, 'WEAK_PASSWORD', problem);
  const dataKey = crypto.randomBytes(32);
  const recoveryBytes = crypto.randomBytes(20);
  const at = new Date().toISOString();
  const key = {
    version: 1,
    keyId: crypto.randomBytes(8).toString('hex'),
    dataKey,
    passwordWrap: await wrapWithPassword(password, dataKey),
    recoveryWrap: wrapWithRecovery(recoveryBytes, dataKey),
    passwordSetAt: at,
    recoveryKeyAt: at,
  };
  await writeKeyFile(file, toStored(key));
  return { key, recoveryKey: formatRecoveryKey(recoveryBytes) };
}

// The key behind `secret` (the backup password or the recovery key), or null
async function unwrapWithSecret(secret, { passwordWrap, recoveryWrap }) {
  return (await openWithPassword(secret, passwordWrap)) || openWithRecovery(secret, recoveryWrap);
}

async function requireCurrent(file, secret) {
  const key = await loadBackupKey(file);
  if (!key) throw new ApiError(409, 'BACKUP_PASSWORD_NOT_SET', 'No backup password is set yet.');
  const opened = await unwrapWithSecret(secret, key);
  if (!opened || !crypto.timingSafeEqual(opened, key.dataKey)) {
    throw new ApiError(401, 'BACKUP_PASSWORD_WRONG', 'That isn\'t the backup password or the recovery key.');
  }
  return key;
}

/**
 * A new backup password, given the current one or the recovery key. Copies
 * made before keep opening with the old password (and the recovery key).
 */
export async function changeBackupPassword(file, { current, password }) {
  const key = await requireCurrent(file, current);
  const problem = backupPasswordProblem(password);
  if (problem) throw new ApiError(400, 'WEAK_PASSWORD', problem);
  const next = { ...key, passwordWrap: await wrapWithPassword(password, key.dataKey), passwordSetAt: new Date().toISOString() };
  await writeKeyFile(file, toStored(next));
  return next;
}

/** A new recovery key (the old one still opens copies made before), given the backup password */
export async function renewRecoveryKey(file, { password }) {
  const key = await loadBackupKey(file);
  if (!key) throw new ApiError(409, 'BACKUP_PASSWORD_NOT_SET', 'No backup password is set yet.');
  const opened = await openWithPassword(password, key.passwordWrap);
  if (!opened || !crypto.timingSafeEqual(opened, key.dataKey)) {
    throw new ApiError(401, 'BACKUP_PASSWORD_WRONG', 'That isn\'t the backup password.');
  }
  const recoveryBytes = crypto.randomBytes(20);
  const next = { ...key, recoveryWrap: wrapWithRecovery(recoveryBytes, key.dataKey), recoveryKeyAt: new Date().toISOString() };
  await writeKeyFile(file, toStored(next));
  return { key: next, recoveryKey: formatRecoveryKey(recoveryBytes) };
}

// ---------------------------------------------------------------------------
// Files

/** Does this file start like an encrypted backup? (first bytes of the file) */
export const isEncryptedHeader = (firstBytes) =>
  Buffer.isBuffer(firstBytes) && firstBytes.length >= ENCRYPTED_MAGIC.length && firstBytes.subarray(0, ENCRYPTED_MAGIC.length).equals(ENCRYPTED_MAGIC);

/** Encrypt `source` (a backup) into `target` with this PC's key */
export async function encryptBackupFile(source, target, key, { name = null } = {}) {
  const iv = crypto.randomBytes(12);
  const header = Buffer.from(
    JSON.stringify({
      v: 1,
      alg: 'aes-256-gcm',
      keyId: key.keyId,
      iv: iv.toString('base64'),
      name,
      createdAt: new Date().toISOString(),
      passwordWrap: key.passwordWrap,
      recoveryWrap: key.recoveryWrap,
    }),
    'utf8'
  );
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  const prefix = Buffer.concat([ENCRYPTED_MAGIC, length, header]);

  const cipher = crypto.createCipheriv('aes-256-gcm', key.dataKey, iv);
  cipher.setAAD(prefix);
  const out = fs.createWriteStream(target);
  await new Promise((resolve, reject) => out.write(prefix, (error) => (error ? reject(error) : resolve())));
  await pipeline(fs.createReadStream(source), cipher, out, { end: false });
  const tag = cipher.getAuthTag();
  await new Promise((resolve, reject) => out.end(tag, (error) => (error ? reject(error) : resolve())));
}

/**
 * The header of an encrypted backup: { prefixBytes, header }. Throws
 * NOT_A_BACKUP for a file that isn't one, BACKUP_INCOMPLETE for one cut short.
 */
export async function readEncryptedHeader(file) {
  const handle = await fsp.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const start = Buffer.alloc(ENCRYPTED_MAGIC.length + 4);
    await handle.read(start, 0, start.length, 0);
    if (!isEncryptedHeader(start)) throw new ApiError(400, 'NOT_A_BACKUP', 'This file isn\'t an encrypted Adurofie PMS backup.');
    const length = start.readUInt32BE(ENCRYPTED_MAGIC.length);
    if (length < 2 || length > MAX_HEADER_BYTES || start.length + length + TAG_BYTES > size) {
      throw new ApiError(400, 'BACKUP_INCOMPLETE', 'This backup is incomplete: it may not have finished copying. Copy it again, or choose another backup.');
    }
    const headerBytes = Buffer.alloc(length);
    await handle.read(headerBytes, 0, length, start.length);
    let header;
    try {
      header = JSON.parse(headerBytes.toString('utf8'));
    } catch {
      throw new ApiError(400, 'BACKUP_CORRUPT', 'This backup is damaged and can\'t be restored. Choose another backup.');
    }
    if (header?.v !== 1 || header.alg !== 'aes-256-gcm' || typeof header.iv !== 'string') {
      throw new ApiError(409, 'BACKUP_TOO_NEW', 'This backup was made by a newer version of Adurofie PMS. Update Adurofie on this PC, then try again.');
    }
    return { header, prefixBytes: start.length + length, size };
  } finally {
    await handle.close();
  }
}

/**
 * The data key that opens this encrypted backup: this PC's own key if it
 * made it, else the one `secret` (the backup password or the recovery key)
 * unwraps. Throws BACKUP_PASSWORD_NEEDED (409) or BACKUP_PASSWORD_WRONG (401).
 */
export async function keyForBackup(header, { localKey = null, secret = null } = {}) {
  if (localKey && header.keyId === localKey.keyId) return localKey.dataKey;
  if (typeof secret !== 'string' || !secret) {
    throw new ApiError(409, 'BACKUP_PASSWORD_NEEDED', 'This backup is encrypted. Enter the backup password, or the recovery key, of the pharmacy that made it.');
  }
  const dataKey = await unwrapWithSecret(secret, header);
  if (!dataKey) throw new ApiError(401, 'BACKUP_PASSWORD_WRONG', 'That isn\'t the backup password or the recovery key for this backup.');
  return dataKey;
}

/**
 * Decrypt `source` into `target` (a path or a Writable). A wrong key or a
 * damaged file throws BACKUP_CORRUPT and removes a target file.
 */
export async function decryptBackupFile(source, target, { dataKey, header, prefixBytes, size }) {
  const handle = await fsp.open(source, 'r');
  let tag;
  let prefix;
  try {
    tag = Buffer.alloc(TAG_BYTES);
    await handle.read(tag, 0, TAG_BYTES, size - TAG_BYTES);
    prefix = Buffer.alloc(prefixBytes);
    await handle.read(prefix, 0, prefixBytes, 0);
  } finally {
    await handle.close();
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', dataKey, Buffer.from(header.iv, 'base64'));
  decipher.setAAD(prefix);
  decipher.setAuthTag(tag);
  const toFile = typeof target === 'string';
  const sink = toFile ? fs.createWriteStream(target) : target;
  try {
    const input = size - TAG_BYTES > prefixBytes ? fs.createReadStream(source, { start: prefixBytes, end: size - TAG_BYTES - 1 }) : null;
    if (input) {
      await pipeline(input, decipher, sink);
    } else {
      decipher.final();
      if (toFile) await new Promise((resolve) => sink.end(resolve));
    }
  } catch (error) {
    if (toFile) await fsp.rm(target, { force: true }).catch(() => {});
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, 'BACKUP_CORRUPT', 'This encrypted backup is damaged or was changed, so it can\'t be restored. Choose another backup.');
  }
}

/** sha256 (hex) of what an encrypted backup decrypts to (checking a copy) */
export async function decryptedSha256(file, dataKey) {
  const { header, prefixBytes, size } = await readEncryptedHeader(file);
  const hash = crypto.createHash('sha256');
  const sink = new Writable({
    write(chunk, encoding, done) {
      hash.update(chunk);
      done();
    },
  });
  await decryptBackupFile(file, sink, { dataKey, header, prefixBytes, size });
  return hash.digest('hex');
}
