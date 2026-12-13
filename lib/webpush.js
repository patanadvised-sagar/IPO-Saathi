// Web Push connector (phase 2, behind FEATURE_WEBPUSH=1): VAPID (RFC 8292, ES256 JWT) +
// message encryption (RFC 8291, aes128gcm content coding, RFC 8188), all with node:crypto.
// Settings (names only): VAPID_PUBLIC_KEY (base64url, 65-byte uncompressed P-256 point),
// VAPID_PRIVATE_KEY (base64url, 32 bytes), VAPID_SUBJECT (mailto: or https: URL), FEATURE_WEBPUSH.
import crypto from 'node:crypto';
import { log } from './log.js';

export const b64u = (buf) => Buffer.from(buf).toString('base64url');
export const fromB64u = (s) => Buffer.from(String(s).replace(/=+$/, ''), 'base64url');

export function isConfigured(env = process.env) {
  return Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
}
export function isEnabled(env = process.env) {
  return env.FEATURE_WEBPUSH === '1' && isConfigured(env);
}
/** Names of missing settings (shown by name only in the back office banner). */
export function missingSettings(env = process.env) {
  const out = [];
  if (env.FEATURE_WEBPUSH !== '1') out.push('FEATURE_WEBPUSH');
  if (!env.VAPID_PUBLIC_KEY) out.push('VAPID_PUBLIC_KEY');
  if (!env.VAPID_PRIVATE_KEY) out.push('VAPID_PRIVATE_KEY');
  return out;
}

// ---------------------------------------------------------------------------------------------
// VAPID
// ---------------------------------------------------------------------------------------------
export function vapidKeyObject(publicKeyB64u, privateKeyB64u) {
  const pub = fromB64u(publicKeyB64u);
  const d = fromB64u(privateKeyB64u);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error('VAPID_PUBLIC_KEY must be a 65-byte uncompressed P-256 point');
  if (d.length !== 32) throw new Error('VAPID_PRIVATE_KEY must be 32 bytes');
  return crypto.createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: b64u(d), x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) },
    format: 'jwk',
  });
}

/** ES256 JWT for the push service origin. */
export function vapidJwt({ audience, subject, publicKey, privateKey, expSec }) {
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud: audience, exp: expSec ?? Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
  const data = `${header}.${claims}`;
  const sig = crypto.sign('sha256', Buffer.from(data), { key: vapidKeyObject(publicKey, privateKey), dsaEncoding: 'ieee-p1363' });
  return `${data}.${b64u(sig)}`;
}

/** Generates a VAPID key pair (base64url). Used by tools / tests. */
export function generateVapidKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
}

// ---------------------------------------------------------------------------------------------
// RFC 8291 encryption
// ---------------------------------------------------------------------------------------------
const hkdf = (salt, ikm, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));

/**
 * Encrypts payload for one subscription. opts.asPrivateKey (32-byte Buffer) and opts.salt
 * (16-byte Buffer) are only for the RFC 8291 test vector; normally both are random.
 * Returns the full aes128gcm body: salt | rs | idlen | keyid(as_public) | ciphertext.
 */
export function encryptPayload(payload, p256dhB64u, authB64u, opts = {}) {
  const uaPublic = fromB64u(p256dhB64u);
  const authSecret = fromB64u(authB64u);
  if (uaPublic.length !== 65) throw new Error('Invalid p256dh key');
  if (authSecret.length !== 16) throw new Error('Invalid auth secret');
  const ecdh = crypto.createECDH('prime256v1');
  if (opts.asPrivateKey) ecdh.setPrivateKey(opts.asPrivateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const salt = opts.salt || crypto.randomBytes(16);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const plain = Buffer.concat([Buffer.from(payload), Buffer.from([2])]); // single last record, 0x02 delimiter
  const rs = 4096;
  if (plain.length + 16 > rs) throw new Error('Push payload is too large');
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ct = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0);
  head.writeUInt32BE(rs, 16);
  head[20] = asPublic.length;
  return Buffer.concat([head, asPublic, ct]);
}

/** Receiver side (for tests / a local mock push endpoint). uaPrivateKey: 32-byte Buffer. */
export function decryptPayload(body, uaPrivateKey, authB64u) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(uaPrivateKey);
  const uaPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = hkdf(fromB64u(authB64u), ecdhSecret, keyInfo, 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  let end = plain.length - 1;
  while (end >= 0 && plain[end] === 0) end--; // strip padding
  if (plain[end] !== 2) throw new Error('Bad padding delimiter');
  return plain.subarray(0, end);
}

// ---------------------------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------------------------
/**
 * Sends one notification. sub: { endpoint, p256dh, auth }. payload: object (JSON-encoded).
 * → { ok: boolean, status: number, gone: boolean } (gone = 404/410 → mark failed_at). Never throws.
 */
export async function sendNotification(sub, payload, env = process.env) {
  if (!isEnabled(env)) return { ok: false, status: 0, gone: false };
  try {
    const url = new URL(sub.endpoint);
    if (url.protocol !== 'https:') return { ok: false, status: 0, gone: true };
    const jwt = vapidJwt({
      audience: url.origin,
      subject: env.VAPID_SUBJECT || 'mailto:admin@localhost',
      publicKey: env.VAPID_PUBLIC_KEY,
      privateKey: env.VAPID_PRIVATE_KEY,
    });
    const body = encryptPayload(JSON.stringify(payload), sub.p256dh, sub.auth);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          authorization: `vapid t=${jwt}, k=${env.VAPID_PUBLIC_KEY}`,
          'content-encoding': 'aes128gcm',
          'content-type': 'application/octet-stream',
          ttl: '86400',
          urgency: 'normal',
        },
        body,
        signal: ctrl.signal,
      });
      await res.arrayBuffer().catch(() => {});
      return { ok: res.status >= 200 && res.status < 300, status: res.status, gone: res.status === 404 || res.status === 410 };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    log.warn('web push send failed', { err: err.message, host: safeHost(sub.endpoint) });
    return { ok: false, status: 0, gone: false };
  }
}

function safeHost(u) { try { return new URL(u).host; } catch { return ''; } }
