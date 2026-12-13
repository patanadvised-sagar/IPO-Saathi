// AES-256-GCM encryption for PANs (and the admin TOTP secret) + an HMAC lookup hash so
// duplicates can be found without decrypting. Key: PAN_ENC_KEY = 32 random bytes, base64.
// Stored format: base64( iv(12) | tag(16) | ciphertext ).
//
// Fail closed: without PAN_ENC_KEY nothing is encrypted or decrypted (an error with
// code 'PAN_KEY_MISSING' is thrown). The ONLY exception is NODE_ENV=test, where a fixed
// test-only key is used so unit tests can run without settings.
import crypto from 'node:crypto';

const TEST_KEY_SEED = 'ipo-saathi-test-only-pan-key';

function keyError(message, code) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/** Returns the 32-byte master key, or throws (code PAN_KEY_MISSING / PAN_KEY_INVALID). */
export function masterKey(env = process.env) {
  const raw = env.PAN_ENC_KEY;
  if (raw) {
    const s = String(raw).trim();
    if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(s)) throw keyError('PAN_ENC_KEY must be 32 bytes, base64-encoded', 'PAN_KEY_INVALID');
    const k = Buffer.from(s, 'base64');
    if (k.length !== 32) throw keyError('PAN_ENC_KEY must be 32 bytes, base64-encoded', 'PAN_KEY_INVALID');
    return k;
  }
  if (env.NODE_ENV === 'test') return crypto.createHash('sha256').update(TEST_KEY_SEED).digest();
  throw keyError('PAN_ENC_KEY is not set', 'PAN_KEY_MISSING');
}

/** → 'ok' | 'missing' | 'invalid' | 'test-key'. Never throws. */
export function keyStatus(env = process.env) {
  if (!env.PAN_ENC_KEY) return env.NODE_ENV === 'test' ? 'test-key' : 'missing';
  try { masterKey(env); return 'ok'; } catch { return 'invalid'; }
}
export const isKeyConfigured = (env = process.env) => keyStatus(env) === 'ok';

/** Separate sub-keys per purpose, derived with HKDF from the master key. */
export function subKey(purpose, env = process.env) {
  return Buffer.from(crypto.hkdfSync('sha256', masterKey(env), Buffer.alloc(0), Buffer.from('ipo-saathi:' + purpose), 32));
}

export function encrypt(plain, purpose = 'pan', env = process.env) {
  const key = subKey(purpose + ':enc', env);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}

export function decrypt(blob, purpose = 'pan', env = process.env) {
  const buf = Buffer.from(String(blob), 'base64');
  if (buf.length < 29) throw new Error('Encrypted value is too short');
  const key = subKey(purpose + ':enc', env);
  const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
}

/** HMAC-SHA256 of the normalized PAN (hex). Same PAN → same hash, so UNIQUE(user_id, pan_hash) dedupes. */
export function panHash(pan, env = process.env) {
  return crypto.createHmac('sha256', subKey('pan:hash', env)).update(String(pan).toUpperCase()).digest('hex');
}

export const encryptPan = (pan, env) => encrypt(pan, 'pan', env);
export const decryptPan = (blob, env) => decrypt(blob, 'pan', env);
export const encryptSecret = (s, env) => encrypt(s, 'totp', env);
export const decryptSecret = (blob, env) => decrypt(blob, 'totp', env);
