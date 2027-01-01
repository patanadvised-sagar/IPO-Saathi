// Login & security: scrypt password hashes, TOTP (RFC 6238), opaque session tokens (only the
// sha256 is stored), CSRF tokens, and the DB-backed admin lockout (AC 16).
import crypto from 'node:crypto';
import * as db from './db.js';

// ---------------------------------------------------------------------------------------------
// scrypt — format: scrypt$N$r$p$saltB64$hashB64
// ---------------------------------------------------------------------------------------------
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function scryptAsync(password, salt, keylen, opts) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(password).normalize('NFKC'), salt, keylen, { ...opts, maxmem: 256 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export async function hashPassword(password, { N = SCRYPT.N, r = SCRYPT.r, p = SCRYPT.p } = {}) {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(password, salt, SCRYPT.keylen, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

/** Never throws: a malformed hash simply fails. */
export async function verifyPassword(password, stored) {
  try {
    const parts = String(stored || '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const N = Number(parts[1]); const r = Number(parts[2]); const p = Number(parts[3]);
    if (!(N >= 2 && r >= 1 && p >= 1) || N > 2 ** 20) return false;
    const salt = Buffer.from(parts[4], 'base64');
    const expected = Buffer.from(parts[5], 'base64');
    if (!expected.length) return false;
    const key = await scryptAsync(password, salt, expected.length, { N, r, p });
    return crypto.timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

// A real hash of a random string: used so a wrong email costs the same time as a wrong password.
let dummyHash = null;
export async function dummyVerify(password) {
  if (!dummyHash) dummyHash = await hashPassword(crypto.randomBytes(16).toString('hex'));
  await verifyPassword(password, dummyHash);
  return false;
}

// ---------------------------------------------------------------------------------------------
// Base32 (RFC 4648, no padding required)
// ---------------------------------------------------------------------------------------------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf) {
  let bits = 0; let value = 0; let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s) {
  const clean = String(s).toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0; let value = 0; const out = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('Invalid base32 character');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

// ---------------------------------------------------------------------------------------------
// TOTP (RFC 6238 / HOTP RFC 4226)
// ---------------------------------------------------------------------------------------------
export function hotp(key, counter, digits = 6, algo = 'sha1') {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac(algo, key).update(msg).digest();
  const off = h[h.length - 1] & 0x0f;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/** key: Buffer or base32 string. timeSec: unix seconds. */
export function totp(key, { timeSec = Math.floor(Date.now() / 1000), step = 30, digits = 6, algo = 'sha1' } = {}) {
  const k = Buffer.isBuffer(key) ? key : base32Decode(key);
  return hotp(k, Math.floor(timeSec / step), digits, algo);
}

/**
 * Finds which time step (counter) a code belongs to, accepting the current step and ±window
 * steps. Constant-time compare. Returns the matched counter, or -1 when the code is wrong.
 * The caller must then reject a counter that was already used (see consumeTotpStep) so a code
 * cannot be replayed inside its validity window.
 */
export function totpStep(key, code, { timeSec = Math.floor(Date.now() / 1000), step = 30, digits = 6, window = 1 } = {}) {
  const c = String(code || '').replace(/\s+/g, '');
  if (!new RegExp(`^\\d{${digits}}$`).test(c)) return -1;
  let k;
  try { k = Buffer.isBuffer(key) ? key : base32Decode(key); } catch { return -1; }
  if (!k.length) return -1;
  const now = Math.floor(timeSec / step);
  let matched = -1;
  for (let w = -window; w <= window; w++) {
    const exp = hotp(k, now + w, digits);
    if (crypto.timingSafeEqual(Buffer.from(exp), Buffer.from(c))) matched = now + w;
  }
  return matched;
}

/** Accepts the current step and ±window steps. Constant-time compare. (No replay check.) */
export function verifyTotp(key, code, opts = {}) {
  return totpStep(key, code, opts) >= 0;
}

/** Pure replay rule: a step is accepted only if it is newer than the last accepted step. */
export const isFreshTotpStep = (stepNo, lastStepNo) => Number.isInteger(stepNo) && stepNo >= 0 && (lastStepNo == null || stepNo > lastStepNo);

/** In-memory replay guard (per process). Used as a first line; the DB check below is authoritative. */
export class TotpReplayGuard {
  constructor() { this.last = new Map(); }
  /** → true if accepted (and remembered), false if this step (or an older one) was already used. */
  accept(subject, stepNo) {
    const key = String(subject);
    if (!isFreshTotpStep(stepNo, this.last.get(key))) return false;
    this.last.set(key, stepNo);
    return true;
  }
}
const replayGuard = new TotpReplayGuard();

/**
 * Remembers the last accepted TOTP step per admin in `meta` (shared by every PM2 worker) and
 * rejects reuse of that step or any older one. Atomic: one conditional upsert.
 * → true if the step is fresh (now consumed), false if it is a replay.
 */
export async function consumeTotpStep(subject, stepNo, q = db) {
  if (!replayGuard.accept(subject, stepNo)) return false;
  const r = await q.query(
    `INSERT INTO meta (key, value, updated_at) VALUES ($1, jsonb_build_object('step', $2::bigint), now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
     WHERE (meta.value->>'step')::bigint < $2::bigint
     RETURNING key`,
    ['totp_last_step:' + String(subject).toLowerCase(), stepNo],
  );
  return r.rows.length === 1;
}

// ---------------------------------------------------------------------------------------------
// Tokens & sessions
// ---------------------------------------------------------------------------------------------
export const newToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256hex = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

export const SESSION_TTL = {
  member: 30 * 24 * 3600 * 1000,
  admin: 8 * 3600 * 1000,
  admin_pending: 5 * 60 * 1000,
  broker: 7 * 24 * 3600 * 1000, // partner portal (work item 15)
  broker_applicant: 7 * 24 * 3600 * 1000, // signed up, waiting for approval: sees only their own request
};

/** Creates a session row. Returns { token, csrf, expiresAt }. q: db or a tx client. */
export async function createSession(kind, subject, q = db) {
  const token = newToken();
  const csrf = newToken(24);
  const expiresAt = new Date(Date.now() + SESSION_TTL[kind]);
  await q.query(
    'INSERT INTO sessions (token_hash, kind, subject, csrf, expires_at) VALUES ($1, $2, $3, $4, $5)',
    [sha256hex(token), kind, String(subject), csrf, expiresAt],
  );
  return { token, csrf, expiresAt };
}

/** → { kind, subject, csrf, tokenHash } or null. kinds: allowed kinds. */
export async function getSession(token, kinds) {
  if (!token || typeof token !== 'string' || token.length > 200) return null;
  const r = await db.query(
    'SELECT token_hash, kind, subject, csrf FROM sessions WHERE token_hash = $1 AND expires_at > now()',
    [sha256hex(token)],
  );
  const row = r.rows[0];
  if (!row || (kinds && !kinds.includes(row.kind))) return null;
  return { kind: row.kind, subject: row.subject, csrf: row.csrf, tokenHash: row.token_hash };
}

export async function deleteSession(token) {
  if (!token) return;
  await db.query('DELETE FROM sessions WHERE token_hash = $1', [sha256hex(token)]);
}

/** Constant-time compare for CSRF tokens. */
export function csrfMatches(expected, got) {
  if (typeof expected !== 'string' || typeof got !== 'string' || !expected || expected.length !== got.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(got));
}

// ---------------------------------------------------------------------------------------------
// Admin lockout (AC 16): 5 failures within 15 min (since the last success) ⇒ locked until the
// oldest of those 5 is 15 min old. Stored in login_attempts so it holds across PM2 workers.
// ---------------------------------------------------------------------------------------------
export const LOCK = { max: 5, windowMs: 15 * 60 * 1000 };

/** attempts: [{ ok, at: Date }] newest first. Pure. → { locked, until: Date|null, failures } */
export function lockState(attempts, now = new Date(), { max = LOCK.max, windowMs = LOCK.windowMs } = {}) {
  const since = now.getTime() - windowMs;
  const fails = [];
  for (const a of attempts) {
    const t = new Date(a.at).getTime();
    if (t <= since) break;
    if (a.ok) break;
    fails.push(t);
  }
  if (fails.length < max) return { locked: false, until: null, failures: fails.length };
  const until = new Date(fails[max - 1] + windowMs);
  return { locked: until.getTime() > now.getTime(), until, failures: fails.length };
}

export async function getLockState(scope = 'admin', now = new Date()) {
  const r = await db.query(
    "SELECT ok, at FROM login_attempts WHERE scope = $1 AND at > now() - interval '15 minutes' ORDER BY at DESC LIMIT 20",
    [scope],
  );
  return lockState(r.rows, now);
}

export async function recordAttempt(scope, ok) {
  await db.query('INSERT INTO login_attempts (scope, ok) VALUES ($1, $2)', [scope, Boolean(ok)]);
}
