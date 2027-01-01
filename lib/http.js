// Small HTTP helpers on node:http — no packages.
// Router, JSON body parsing with a size limit, cookies, JSON replies, static files, security headers.
import fs from 'node:fs';
import path from 'node:path';

export const JSON_LIMIT = 64 * 1024;

/** Throw from a handler to send `{ error, fields? }` with a status. */
export class HttpError extends Error {
  constructor(status, message, fields, extra) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.fields = fields || null;
    this.extra = extra || null;
  }
}

/** Return from a handler to choose the status / headers. Plain objects are sent as 200 JSON. */
export class Reply {
  constructor(status, body, headers) {
    this.status = status;
    this.body = body;
    this.headers = headers || {};
  }
}
export const reply = (status, body, headers) => new Reply(status, body, headers);

// ---------------------------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------------------------
export function compilePattern(pattern) {
  const keys = [];
  const src = pattern
    .split('/')
    .map((seg) => {
      if (seg.startsWith(':')) { keys.push(seg.slice(1)); return '([^/]+)'; }
      return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { re: new RegExp('^' + src + '/?$'), keys };
}

export class Router {
  constructor() { this.routes = []; }
  add(method, pattern, handler, opts = {}) {
    const { re, keys } = compilePattern(pattern);
    this.routes.push({ method: method.toUpperCase(), pattern, re, keys, handler, opts });
    return this;
  }
  get(p, h, o) { return this.add('GET', p, h, o); }
  post(p, h, o) { return this.add('POST', p, h, o); }
  put(p, h, o) { return this.add('PUT', p, h, o); }
  delete(p, h, o) { return this.add('DELETE', p, h, o); }

  /** → { route, params } | { allowed: [methods] } | null. HEAD matches GET routes. */
  match(method, pathname) {
    const m = method === 'HEAD' ? 'GET' : method;
    const allowed = [];
    for (const r of this.routes) {
      const hit = r.re.exec(pathname);
      if (!hit) continue;
      if (r.method !== m) { allowed.push(r.method); continue; }
      const params = {};
      try {
        r.keys.forEach((k, i) => { params[k] = decodeURIComponent(hit[i + 1]); });
      } catch {
        return null; // malformed % escape → treat as not found
      }
      return { route: r, params };
    }
    return allowed.length ? { allowed } : null;
  }
}

// ---------------------------------------------------------------------------------------------
// Request body
// ---------------------------------------------------------------------------------------------
export function readBody(req, limit = JSON_LIMIT) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      req.resume();
      reject(new HttpError(413, 'Request body is too large'));
      return;
    }
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > limit) {
        done = true;
        req.resume();
        reject(new HttpError(413, 'Request body is too large'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', (e) => { if (!done) { done = true; reject(e); } });
  });
}

export async function readJson(req, limit = JSON_LIMIT) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  let v;
  try { v = JSON.parse(buf.toString('utf8')); } catch { throw new HttpError(400, 'Invalid JSON'); }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'Request body must be a JSON object');
  return v;
}

// ---------------------------------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------------------------------
export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k || k in out) continue;
    let v = part.slice(i + 1).trim();
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

export function serializeCookie(name, value, opts = {}) {
  let s = `${name}=${encodeURIComponent(value)}`;
  s += `; Path=${opts.path || '/'}`;
  if (opts.maxAge != null) s += `; Max-Age=${Math.floor(opts.maxAge)}`;
  if (opts.maxAge === 0) s += '; Expires=Thu, 01 Jan 1970 00:00:00 GMT';
  if (opts.httpOnly !== false) s += '; HttpOnly';
  s += `; SameSite=${opts.sameSite || 'Lax'}`;
  if (opts.secure) s += '; Secure';
  return s;
}

/** Adds a Set-Cookie header without dropping earlier ones. */
export function appendCookie(res, cookie) {
  const prev = res.getHeader('Set-Cookie');
  if (!prev) res.setHeader('Set-Cookie', [cookie]);
  else res.setHeader('Set-Cookie', [...(Array.isArray(prev) ? prev : [prev]), cookie]);
}

// ---------------------------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------------------------
export const CSP = [
  "default-src 'self'",
  "img-src 'self' data:",
  // The copied prototype markup uses style="" attributes, which 'self' alone blocks.
  // Scripts stay 'self' only (no inline scripts, no eval).
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "manifest-src 'self'",
  "worker-src 'self'",
].join('; ');

export function setSecurityHeaders(res) {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
}

export function sendJson(res, status, data, headers = {}) {
  if (res.headersSent) return;
  const body = status === 204 || data === undefined ? '' : JSON.stringify(data);
  res.statusCode = status;
  if (status !== 204) res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (!res.hasHeader('Cache-Control')) res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  if (status !== 204) res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(res.req && res.req.method === 'HEAD' ? undefined : body);
}

export function sendError(res, status, message, fields, extra) {
  const body = { error: message };
  if (fields && Object.keys(fields).length) body.fields = fields;
  if (extra) Object.assign(body, extra);
  sendJson(res, status, body);
}

export function sendText(res, status, text, headers = {}) {
  if (res.headersSent) return;
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(text));
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(res.req && res.req.method === 'HEAD' ? undefined : text);
}

/** Return this from a handler that has already written (or is streaming) its own response. */
export const SENT = Symbol('sent');

/** Sends whatever a handler returned (Reply, plain data, SENT, or undefined = 204). */
export function sendResult(res, result) {
  if (result === SENT || res.headersSent || res.writableEnded) return;
  if (result instanceof Reply) return sendJson(res, result.status, result.body, result.headers);
  if (result === undefined) return sendJson(res, 204);
  return sendJson(res, 200, result);
}

// ---------------------------------------------------------------------------------------------
// Static files
// ---------------------------------------------------------------------------------------------
export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.apk': 'application/vnd.android.package-archive',
  '.map': 'application/json; charset=utf-8',
};
export const mimeFor = (file) => MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';

/**
 * Resolves a URL path inside root. Returns an absolute file path or null when the path escapes
 * root, contains a dot-segment / dotfile, or a NUL byte.
 */
export function safeJoin(root, urlPath) {
  let p;
  try { p = decodeURIComponent(urlPath); } catch { return null; }
  if (p.includes('\0') || p.includes('\\')) return null;
  const segs = p.split('/').filter(Boolean);
  if (segs.some((s) => s.startsWith('.'))) return null;
  const abs = path.resolve(root, ...segs);
  const rootAbs = path.resolve(root);
  if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) return null;
  return abs;
}

export function statFile(abs) {
  try {
    const st = fs.statSync(abs);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

/** Streams a file. cache: 'no-cache' | 'no-store' | seconds (number). */
export function sendFile(req, res, abs, { status = 200, cache = 3600, headers = {}, type } = {}) {
  const st = statFile(abs);
  if (!st) return false;
  res.statusCode = status;
  res.setHeader('Content-Type', type || mimeFor(abs));
  res.setHeader('Content-Length', st.size);
  res.setHeader('Last-Modified', st.mtime.toUTCString());
  if (!res.hasHeader('Cache-Control')) {
    res.setHeader('Cache-Control', typeof cache === 'number' ? `public, max-age=${cache}` : cache);
  }
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  if (req.method === 'HEAD') { res.end(); return true; }
  const stream = fs.createReadStream(abs);
  stream.on('error', () => { if (!res.headersSent) res.statusCode = 500; res.destroy(); });
  stream.pipe(res);
  return true;
}

/** Client IP. X-Forwarded-For is only trusted when TRUST_PROXY=1 (nginx in front). */
export function clientIp(req) {
  if (process.env.TRUST_PROXY === '1') {
    const xff = req.headers['x-forwarded-for'];
    if (xff) return String(xff).split(',')[0].trim();
    if (req.headers['x-real-ip']) return String(req.headers['x-real-ip']).trim();
  }
  return req.socket.remoteAddress || '';
}
