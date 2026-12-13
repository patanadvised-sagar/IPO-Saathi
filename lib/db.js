// Small PostgreSQL client: wire protocol v3 over node:net / node:tls, no packages.
//  - startup + auth: trust (AuthenticationOk), cleartext (3), md5 (5), SCRAM-SHA-256 (10/11/12)
//  - optional TLS (sslmode=disable|prefer|require|verify-ca|verify-full)
//  - extended query protocol (Parse/Bind/Describe/Execute/Sync) — parameters are ALWAYS bound,
//    never put into the SQL text
//  - simple query protocol only for multi-statement migration files (no parameters)
//  - text-format result parsing: int/numeric/bool/date ('YYYY-MM-DD' string)/timestamptz (Date)
//    /json/jsonb/int[]/text[]/uuid
//  - pool with acquire timeout, idle timeout, per-query timeout; tx(fn)
//
// Everything that is pure (message encoding/decoding, SCRAM math, type parsing, URL parsing)
// is exported so it can be unit-tested without a server.
import net from 'node:net';
import tls from 'node:tls';
import fs from 'node:fs';
import crypto from 'node:crypto';

// ---------------------------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------------------------
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

export function parseDatabaseUrl(url) {
  let u;
  try { u = new URL(url); } catch { throw new Error('DATABASE_URL is not a valid URL'); }
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') throw new Error('DATABASE_URL must start with postgres://');
  const q = u.searchParams;
  const user = decodeURIComponent(u.username || '') || 'postgres';
  const host = (u.hostname || 'localhost').replace(/^\[|\]$/g, '');
  const schema = q.get('schema') || null;
  if (schema && !IDENT_RE.test(schema)) throw new Error('DATABASE_URL schema must be a plain identifier');
  return {
    host,
    port: Number(u.port || 5432),
    user,
    password: decodeURIComponent(u.password || ''),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')) || user,
    sslmode: q.get('sslmode') || 'disable',
    schema,
    applicationName: q.get('application_name') || 'ipo-saathi',
    connectTimeoutMs: Number(q.get('connect_timeout') || 5) * 1000,
    statementTimeoutMs: Number(q.get('statement_timeout') || 30000),
    max: Number(q.get('pool_max') || 10),
  };
}

// ---------------------------------------------------------------------------------------------
// Message encoding (frontend → backend)
// ---------------------------------------------------------------------------------------------
class Writer {
  constructor() { this.parts = []; }
  byte(b) { this.parts.push(Buffer.from([b & 0xff])); return this; }
  int16(n) { const b = Buffer.alloc(2); b.writeInt16BE(n); this.parts.push(b); return this; }
  int32(n) { const b = Buffer.alloc(4); b.writeInt32BE(n); this.parts.push(b); return this; }
  cstr(s) { this.parts.push(Buffer.from(String(s), 'utf8'), Buffer.from([0])); return this; }
  bytes(b) { this.parts.push(Buffer.isBuffer(b) ? b : Buffer.from(b)); return this; }
  build(type) {
    const body = Buffer.concat(this.parts);
    if (type == null) {
      const h = Buffer.alloc(4); h.writeInt32BE(body.length + 4);
      return Buffer.concat([h, body]);
    }
    const h = Buffer.alloc(5); h[0] = type.charCodeAt(0); h.writeInt32BE(body.length + 4, 1);
    return Buffer.concat([h, body]);
  }
}

export function startupMessage(params) {
  const w = new Writer().int32(196608); // protocol 3.0
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') w.cstr(k).cstr(v);
  return w.byte(0).build(null);
}
export const sslRequest = () => new Writer().int32(80877103).build(null);
export const passwordMessage = (s) => new Writer().cstr(s).build('p');
export function saslInitialResponse(mech, data) {
  const d = Buffer.from(data);
  return new Writer().cstr(mech).int32(d.length).bytes(d).build('p');
}
export const saslResponse = (data) => new Writer().bytes(Buffer.from(data)).build('p');
export const parseMessage = (text, name = '') => new Writer().cstr(name).cstr(text).int16(0).build('P');
export function bindMessage(values, portal = '', stmt = '') {
  // values: array of Buffer | null (already serialized, text format)
  const w = new Writer().cstr(portal).cstr(stmt).int16(0).int16(values.length);
  for (const v of values) {
    if (v === null) w.int32(-1);
    else w.int32(v.length).bytes(v);
  }
  return w.int16(0).build('B');
}
export const describePortal = (portal = '') => new Writer().byte(0x50 /* P */).cstr(portal).build('D');
export const executeMessage = (portal = '', maxRows = 0) => new Writer().cstr(portal).int32(maxRows).build('E');
export const syncMessage = () => new Writer().build('S');
export const queryMessage = (text) => new Writer().cstr(text).build('Q');
export const terminateMessage = () => new Writer().build('X');

// ---------------------------------------------------------------------------------------------
// Message decoding (backend → frontend)
// ---------------------------------------------------------------------------------------------
export class Reader {
  constructor(buf) { this.buf = buf; this.off = 0; }
  byte() { return this.buf[this.off++]; }
  int16() { const v = this.buf.readInt16BE(this.off); this.off += 2; return v; }
  int32() { const v = this.buf.readInt32BE(this.off); this.off += 4; return v; }
  cstr() {
    const end = this.buf.indexOf(0, this.off);
    if (end < 0) throw new Error('Malformed message: missing string terminator');
    const s = this.buf.toString('utf8', this.off, end); this.off = end + 1; return s;
  }
  bytes(n) { const b = this.buf.subarray(this.off, this.off + n); this.off += n; return b; }
  rest() { const b = this.buf.subarray(this.off); this.off = this.buf.length; return b; }
}

/** Splits a byte stream into complete backend messages. Returns { messages, rest }. */
export function splitMessages(buf) {
  const messages = [];
  let off = 0;
  while (buf.length - off >= 5) {
    const len = buf.readInt32BE(off + 1);
    if (len < 4) throw new Error('Malformed message length');
    if (buf.length - off < 1 + len) break;
    messages.push({ type: String.fromCharCode(buf[off]), body: Buffer.from(buf.subarray(off + 5, off + 1 + len)) });
    off += 1 + len;
  }
  return { messages, rest: off === 0 ? buf : buf.subarray(off) };
}

export function parseRowDescription(body) {
  const r = new Reader(body);
  const n = r.int16();
  const fields = [];
  for (let i = 0; i < n; i++) {
    const name = r.cstr();
    const tableOid = r.int32();
    const column = r.int16();
    const typeOid = r.int32();
    const typeLen = r.int16();
    const typeMod = r.int32();
    const format = r.int16();
    fields.push({ name, tableOid, column, typeOid, typeLen, typeMod, format });
  }
  return fields;
}

/** Returns an array of (string | null) column values in text format. */
export function parseDataRow(body) {
  const r = new Reader(body);
  const n = r.int16();
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const len = r.int32();
    out[i] = len === -1 ? null : r.bytes(len).toString('utf8');
  }
  return out;
}

export function parseCommandComplete(body) {
  const tag = new Reader(body).cstr();
  const parts = tag.split(' ');
  const last = Number(parts[parts.length - 1]);
  return { tag, command: parts[0], rowCount: Number.isFinite(last) && parts.length > 1 ? last : 0 };
}

export class PgError extends Error {
  constructor(fields) {
    super(fields.M || 'Database error');
    this.name = 'PgError';
    this.severity = fields.V || fields.S;
    this.code = fields.C;
    this.detail = fields.D;
    this.hint = fields.H;
    this.position = fields.P;
    this.schema = fields.s; this.table = fields.t; this.column = fields.c; this.constraint = fields.n;
    // Server going away / overloaded → treat as "database unavailable".
    this.dbUnavailable = /^(57P0[123]|53300|08)/.test(fields.C || '');
  }
}

export function parseErrorFields(body) {
  const r = new Reader(body);
  const f = {};
  while (r.off < body.length) {
    const code = r.byte();
    if (code === 0) break;
    f[String.fromCharCode(code)] = r.cstr();
  }
  return f;
}

function readCStrings(buf) {
  const out = [];
  const r = new Reader(buf);
  while (r.off < buf.length) {
    const s = r.cstr();
    if (s === '') break;
    out.push(s);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Types (text format)
// ---------------------------------------------------------------------------------------------
export function parseTimestamp(s, withTz) {
  if (s === 'infinity' || s === '-infinity') return s;
  let t = s.replace(' ', 'T');
  // Trim fractional seconds to milliseconds.
  t = t.replace(/(\.\d{3})\d+/, '$1');
  if (withTz) {
    t = t.replace(/([+-]\d{2})$/, '$1:00').replace(/([+-]\d{2})(\d{2})$/, '$1:$2').replace(/([+-]\d{2}:\d{2}):\d{2}$/, '$1');
  } else {
    t += 'Z';
  }
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? s : d;
}

export function parseArray(s, conv = (x) => x) {
  if (s == null) return null;
  let i = s.indexOf('{');
  if (i < 0) return [];
  const out = [];
  i++;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '}') break;
    if (ch === ',' || ch === ' ') { i++; continue; }
    if (ch === '"') {
      let val = '';
      i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\') i++;
        val += s[i];
        i++;
      }
      i++;
      out.push(conv(val));
    } else {
      let j = i;
      while (j < s.length && s[j] !== ',' && s[j] !== '}') j++;
      const raw = s.slice(i, j);
      i = j;
      out.push(raw === 'NULL' ? null : conv(raw));
    }
  }
  return out;
}

const toInt = (x) => parseInt(x, 10);
const toNum = (x) => Number(x);
const toBool = (x) => x === 't' || x === 'true';
const ident = (x) => x;

export const TYPE_PARSERS = {
  16: toBool,                     // bool
  20: toNum, 21: toInt, 23: toInt, 26: toInt, // int8 int2 int4 oid
  700: toNum, 701: toNum, 1700: toNum, // float4 float8 numeric
  114: JSON.parse, 3802: JSON.parse,   // json jsonb
  1082: ident,                         // date → 'YYYY-MM-DD'
  1114: (s) => parseTimestamp(s, false),
  1184: (s) => parseTimestamp(s, true),
  1000: (s) => parseArray(s, toBool),
  1005: (s) => parseArray(s, toInt), 1007: (s) => parseArray(s, toInt), 1016: (s) => parseArray(s, toNum),
  1021: (s) => parseArray(s, toNum), 1022: (s) => parseArray(s, toNum), 1231: (s) => parseArray(s, toNum),
  1009: (s) => parseArray(s), 1015: (s) => parseArray(s), 2951: (s) => parseArray(s),
  1182: (s) => parseArray(s),          // date[]
  3807: (s) => parseArray(s, JSON.parse), // jsonb[]
};

export function parseValue(text, typeOid) {
  if (text === null) return null;
  const p = TYPE_PARSERS[typeOid];
  return p ? p(text) : text;
}

function arrayLiteral(arr) {
  return '{' + arr.map((x) => {
    if (x === null || x === undefined) return 'NULL';
    if (Array.isArray(x)) return arrayLiteral(x);
    const s = serializeParam(x);
    return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  }).join(',') + '}';
}

/** JS value → text-format parameter (string) or null. Objects become JSON; arrays become PG arrays. */
export function serializeParam(v) {
  if (v === null || v === undefined) return null;
  if (Buffer.isBuffer(v)) return '\\x' + v.toString('hex');
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return arrayLiteral(v);
  if (typeof v === 'object') return JSON.stringify(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return String(v);
}

// ---------------------------------------------------------------------------------------------
// Auth math
// ---------------------------------------------------------------------------------------------
export function md5Password(user, password, salt) {
  const inner = crypto.createHash('md5').update(password + user, 'utf8').digest('hex');
  return 'md5' + crypto.createHash('md5').update(Buffer.concat([Buffer.from(inner, 'utf8'), salt])).digest('hex');
}

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const sha256 = (data) => crypto.createHash('sha256').update(data).digest();
function xor(a, b) { const o = Buffer.alloc(a.length); for (let i = 0; i < a.length; i++) o[i] = a[i] ^ b[i]; return o; }

export const scramNonce = () => crypto.randomBytes(18).toString('base64');

export function scramClientFirst(nonce, user = '') {
  const name = user.replace(/=/g, '=3D').replace(/,/g, '=2C');
  const bare = `n=${name},r=${nonce}`;
  return { bare, message: 'n,,' + bare };
}

export function parseScramAttrs(s) {
  const o = {};
  for (const part of String(s).split(',')) {
    if (part.length >= 2 && part[1] === '=') o[part[0]] = part.slice(2);
  }
  return o;
}

export function scramClientFinal(password, clientNonce, clientFirstBare, serverFirst) {
  const a = parseScramAttrs(serverFirst);
  if (a.e) throw new Error('SCRAM: server error ' + a.e);
  if (!a.r || !a.s || !a.i) throw new Error('SCRAM: malformed server-first-message');
  if (!a.r.startsWith(clientNonce) || a.r.length <= clientNonce.length) throw new Error('SCRAM: server nonce does not extend client nonce');
  const iterations = parseInt(a.i, 10);
  if (!(iterations >= 1)) throw new Error('SCRAM: bad iteration count');
  const salt = Buffer.from(a.s, 'base64');
  const salted = crypto.pbkdf2Sync(Buffer.from(String(password).normalize('NFKC'), 'utf8'), salt, iterations, 32, 'sha256');
  const clientKey = hmac(salted, 'Client Key');
  const storedKey = sha256(clientKey);
  const withoutProof = `c=biws,r=${a.r}`;
  const authMessage = `${clientFirstBare},${serverFirst},${withoutProof}`;
  const proof = xor(clientKey, hmac(storedKey, authMessage));
  const serverSignature = hmac(hmac(salted, 'Server Key'), authMessage).toString('base64');
  return { message: `${withoutProof},p=${proof.toString('base64')}`, serverSignature };
}

export function scramVerifyServerFinal(serverFinal, expectedSignature) {
  const a = parseScramAttrs(serverFinal);
  if (a.e) throw new Error('SCRAM: server error ' + a.e);
  const got = Buffer.from(a.v || '', 'base64');
  const exp = Buffer.from(expectedSignature, 'base64');
  if (!a.v || got.length !== exp.length || !crypto.timingSafeEqual(got, exp)) {
    throw new Error('SCRAM: server signature mismatch');
  }
}

// ---------------------------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------------------------
function unavailable(err) { err.dbUnavailable = true; return err; }

function readOneByte(sock, ms) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(t); sock.off('data', onData); sock.off('error', onErr); sock.pause(); };
    const onData = (d) => { cleanup(); if (d.length > 1) sock.unshift(d.subarray(1)); resolve(String.fromCharCode(d[0])); };
    const onErr = (e) => { cleanup(); reject(e); };
    const t = setTimeout(() => { cleanup(); reject(new Error('Timed out waiting for SSL response')); }, ms);
    sock.on('data', onData);
    sock.on('error', onErr);
  });
}

export class Connection {
  constructor(cfg) {
    this.cfg = { connectTimeoutMs: 5000, statementTimeoutMs: 30000, sslmode: 'disable', ...cfg };
    this.socket = null;
    this.buf = Buffer.alloc(0);
    this.queue = [];
    this.waiter = null;
    this.error = null;
    this.dead = false;
    this.params = {};
    this.txStatus = 'I';
    this.onDead = null;
    this._busy = Promise.resolve();
  }

  async connect() {
    const { host, port, connectTimeoutMs, sslmode } = this.cfg;
    try {
      let sock = await new Promise((resolve, reject) => {
        const s = net.connect({ host, port });
        const timer = setTimeout(() => { s.destroy(); reject(new Error('Timed out connecting to the database')); }, connectTimeoutMs);
        s.once('connect', () => { clearTimeout(timer); s.removeListener('error', onErr); resolve(s); });
        const onErr = (e) => { clearTimeout(timer); reject(e); };
        s.once('error', onErr);
      });
      sock.setNoDelay(true);
      sock.setKeepAlive(true, 30000);
      if (sslmode && sslmode !== 'disable') {
        sock.on('error', () => {}); // errors surface through readOneByte / tls
        sock.write(sslRequest());
        const answer = await readOneByte(sock, connectTimeoutMs);
        if (answer === 'S') {
          sock = await this._tls(sock);
        } else if (sslmode !== 'prefer' && sslmode !== 'allow') {
          sock.destroy();
          throw new Error('The database server does not accept SSL connections');
        }
      }
      this._attach(sock);
      const p = {
        user: this.cfg.user,
        database: this.cfg.database,
        application_name: this.cfg.applicationName || 'ipo-saathi',
        client_encoding: 'UTF8',
        TimeZone: 'UTC',
        DateStyle: 'ISO, MDY',
        statement_timeout: String(this.cfg.statementTimeoutMs ?? 30000),
      };
      if (this.cfg.schema) p.search_path = this.cfg.schema;
      this._write(startupMessage(p));
      const timer = setTimeout(() => this._fail(new Error('Timed out during database startup')), connectTimeoutMs);
      try { await this._startup(); } finally { clearTimeout(timer); }
      return this;
    } catch (err) {
      this.destroy(err);
      if (!(err instanceof PgError) || err.dbUnavailable) unavailable(err);
      else if (/^28/.test(err.code || '') || err.code === '3D000') unavailable(err); // auth failed / no db
      throw err;
    }
  }

  _tls(sock) {
    const { host, sslmode } = this.cfg;
    const verify = sslmode === 'verify-full' || sslmode === 'verify-ca';
    const opts = { socket: sock, rejectUnauthorized: verify };
    if (!net.isIP(host)) opts.servername = host;
    if (sslmode === 'verify-ca') opts.checkServerIdentity = () => undefined;
    if (process.env.PGSSLROOTCERT) opts.ca = fs.readFileSync(process.env.PGSSLROOTCERT);
    return new Promise((resolve, reject) => {
      const t = tls.connect(opts);
      const timer = setTimeout(() => { t.destroy(); reject(new Error('Timed out during TLS handshake')); }, this.cfg.connectTimeoutMs);
      t.once('secureConnect', () => { clearTimeout(timer); t.removeListener('error', onErr); resolve(t); });
      const onErr = (e) => { clearTimeout(timer); reject(e); };
      t.once('error', onErr);
    });
  }

  _attach(sock) {
    this.socket = sock;
    sock.on('data', (d) => this._onData(d));
    sock.on('error', (e) => this._fail(e));
    sock.on('close', () => this._fail(new Error('Database connection closed')));
    sock.resume();
  }

  _write(buf) {
    if (this.dead || !this.socket) throw unavailable(this.error || new Error('Database connection is closed'));
    this.socket.write(buf);
  }

  _onData(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    let res;
    try { res = splitMessages(this.buf); } catch (e) { this._fail(e); return; }
    this.buf = res.rest;
    for (const m of res.messages) this._push(m);
  }

  _push(m) {
    if (m.type === 'N' || m.type === 'A') return; // NoticeResponse, NotificationResponse
    if (m.type === 'S') { // ParameterStatus
      try { const r = new Reader(m.body); const k = r.cstr(); this.params[k] = r.cstr(); } catch { /* ignore */ }
      return;
    }
    if (this.waiter) { const w = this.waiter; this.waiter = null; w.resolve(m); } else this.queue.push(m);
  }

  _read() {
    if (this.queue.length) return Promise.resolve(this.queue.shift());
    if (this.dead) return Promise.reject(unavailable(this.error || new Error('Database connection is closed')));
    return new Promise((resolve, reject) => { this.waiter = { resolve, reject }; });
  }

  _fail(err) {
    if (this.dead) return;
    this.dead = true;
    this.error = err;
    if (this.waiter) { const w = this.waiter; this.waiter = null; w.reject(unavailable(err)); }
    try { this.socket?.destroy(); } catch { /* ignore */ }
    if (this.onDead) { try { this.onDead(this); } catch { /* ignore */ } }
  }

  destroy(err) { this._fail(err || new Error('Connection destroyed')); }

  async _startup() {
    const { user, password } = this.cfg;
    let scram = null;
    const needPw = () => { if (password == null || password === '') throw new Error('The database asked for a password but DATABASE_URL has none'); };
    for (;;) {
      const m = await this._read();
      if (m.type === 'R') {
        const code = m.body.readInt32BE(0);
        if (code === 0) continue;
        if (code === 3) { needPw(); this._write(passwordMessage(password)); continue; }
        if (code === 5) { needPw(); this._write(passwordMessage(md5Password(user, password, m.body.subarray(4, 8)))); continue; }
        if (code === 10) {
          needPw();
          const mechs = readCStrings(m.body.subarray(4));
          if (!mechs.includes('SCRAM-SHA-256')) throw new Error('Server offers no supported SASL mechanism: ' + mechs.join(', '));
          const nonce = scramNonce();
          const first = scramClientFirst(nonce);
          scram = { nonce, bare: first.bare, sig: null };
          this._write(saslInitialResponse('SCRAM-SHA-256', Buffer.from(first.message, 'utf8')));
          continue;
        }
        if (code === 11) {
          if (!scram) throw new Error('Unexpected SASLContinue');
          const fin = scramClientFinal(password, scram.nonce, scram.bare, m.body.subarray(4).toString('utf8'));
          scram.sig = fin.serverSignature;
          this._write(saslResponse(Buffer.from(fin.message, 'utf8')));
          continue;
        }
        if (code === 12) {
          if (!scram?.sig) throw new Error('Unexpected SASLFinal');
          scramVerifyServerFinal(m.body.subarray(4).toString('utf8'), scram.sig);
          scram.verified = true;
          continue;
        }
        throw new Error(`Unsupported database authentication method (${code})`);
      }
      if (m.type === 'K') { const r = new Reader(m.body); this.pid = r.int32(); this.secretKey = r.int32(); continue; }
      if (m.type === 'E') throw new PgError(parseErrorFields(m.body));
      if (m.type === 'Z') {
        if (scram && !scram.verified) throw new Error('SCRAM: server did not send its signature');
        this.txStatus = String.fromCharCode(m.body[0]);
        return;
      }
      if (m.type === 'v') continue; // NegotiateProtocolVersion — fine, we only use 3.0 features
    }
  }

  async _collect(timeoutMs) {
    const timer = timeoutMs ? setTimeout(() => this._fail(new Error(`Query timed out after ${timeoutMs} ms`)), timeoutMs) : null;
    try {
      const results = [];
      let fields = null;
      let rows = [];
      let error = null;
      for (;;) {
        const m = await this._read();
        switch (m.type) {
          case '1': case '2': case '3': case 'n': case 't': case 's':
            break; // ParseComplete, BindComplete, CloseComplete, NoData, ParameterDescription, PortalSuspended
          case 'T':
            fields = parseRowDescription(m.body);
            rows = [];
            break;
          case 'D': {
            const vals = parseDataRow(m.body);
            const row = {};
            const f = fields || [];
            for (let i = 0; i < vals.length; i++) {
              const fd = f[i] || { name: 'col' + i, typeOid: 25 };
              row[fd.name] = parseValue(vals[i], fd.typeOid);
            }
            rows.push(row);
            break;
          }
          case 'C': {
            const c = parseCommandComplete(m.body);
            results.push({ command: c.command, rowCount: c.rowCount, rows, fields: fields || [] });
            fields = null; rows = [];
            break;
          }
          case 'I':
            results.push({ command: null, rowCount: 0, rows: [], fields: [] });
            break;
          case 'E':
            error = new PgError(parseErrorFields(m.body));
            break;
          case 'Z':
            this.txStatus = String.fromCharCode(m.body[0]);
            if (error) throw error;
            return results;
          default:
            break;
        }
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  _serial(fn) {
    const p = this._busy.then(fn, fn);
    this._busy = p.catch(() => {});
    return p;
  }

  /** Extended protocol, parameters bound. Returns { rows, rowCount, command, fields }. */
  query(text, params = [], opts = {}) {
    return this._serial(async () => {
      const values = params.map((v) => { const s = serializeParam(v); return s === null ? null : Buffer.from(s, 'utf8'); });
      this._write(Buffer.concat([parseMessage(text), bindMessage(values), describePortal(), executeMessage(), syncMessage()]));
      const results = await this._collect(opts.timeoutMs ?? this.cfg.queryTimeoutMs ?? 30000);
      return results[results.length - 1] || { command: null, rowCount: 0, rows: [], fields: [] };
    });
  }

  /** Simple protocol: several statements, NO parameters. Only for migration files. */
  simple(text, opts = {}) {
    return this._serial(async () => {
      this._write(queryMessage(text));
      return this._collect(opts.timeoutMs ?? 0);
    });
  }

  async end() {
    if (this.dead) return;
    try { this.socket.write(terminateMessage()); this.socket.end(); } catch { /* ignore */ }
    this.dead = true;
    this.error = new Error('Database connection is closed');
    if (this.onDead) { try { this.onDead(this); } catch { /* ignore */ } }
  }
}

// ---------------------------------------------------------------------------------------------
// Pool
// ---------------------------------------------------------------------------------------------
export class Pool {
  constructor(cfg) {
    this.cfg = { max: 10, idleMs: 30000, acquireMs: 5000, queryTimeoutMs: 30000, ...cfg };
    this.idle = [];
    this.all = new Set();
    this.waiters = [];
    this.pending = 0;
    this.closed = false;
  }

  _forget(c) {
    this.all.delete(c);
    const i = this.idle.indexOf(c);
    if (i >= 0) { this.idle.splice(i, 1); clearTimeout(c._idleTimer); }
  }

  async _open() {
    this.pending++;
    try {
      const c = new Connection(this.cfg);
      c.onDead = () => { this._forget(c); this._serveWaiter(); };
      await c.connect();
      this.all.add(c);
      return c;
    } finally {
      this.pending--;
    }
  }

  connect() {
    if (this.closed) return Promise.reject(unavailable(new Error('Database pool is closed')));
    while (this.idle.length) {
      const c = this.idle.pop();
      clearTimeout(c._idleTimer);
      if (!c.dead) return Promise.resolve(c);
      this.all.delete(c);
    }
    if (this.all.size + this.pending < this.cfg.max) return this._open();
    return new Promise((resolve, reject) => {
      const w = { resolve, reject };
      w.timer = setTimeout(() => {
        const i = this.waiters.indexOf(w);
        if (i >= 0) this.waiters.splice(i, 1);
        reject(unavailable(new Error('Timed out waiting for a database connection')));
      }, this.cfg.acquireMs);
      this.waiters.push(w);
    });
  }

  _serveWaiter() {
    if (!this.waiters.length || this.closed) return;
    if (this.all.size + this.pending >= this.cfg.max) return;
    const w = this.waiters.shift();
    clearTimeout(w.timer);
    this._open().then(w.resolve, w.reject);
  }

  release(c) {
    if (c.dead || this.closed || c.txStatus !== 'I') {
      this._forget(c);
      if (!c.dead) c.end();
      this._serveWaiter();
      return;
    }
    const w = this.waiters.shift();
    if (w) { clearTimeout(w.timer); w.resolve(c); return; }
    c._idleTimer = setTimeout(() => { this._forget(c); c.end(); }, this.cfg.idleMs);
    c._idleTimer.unref?.();
    this.idle.push(c);
  }

  async query(text, params = [], opts = {}) {
    const c = await this.connect();
    try { return await c.query(text, params, { timeoutMs: opts.timeoutMs ?? this.cfg.queryTimeoutMs }); } finally { this.release(c); }
  }

  async simple(text, opts = {}) {
    const c = await this.connect();
    try { return await c.simple(text, opts); } finally { this.release(c); }
  }

  /** Runs fn(client) inside BEGIN/COMMIT; rolls back on any error. */
  async tx(fn) {
    const c = await this.connect();
    const client = { query: (t, p, o) => c.query(t, p, o) };
    try {
      await c.query('BEGIN');
      const out = await fn(client);
      await c.query('COMMIT');
      return out;
    } catch (err) {
      if (!c.dead) { try { await c.query('ROLLBACK'); } catch { /* connection will be dropped */ } }
      throw err;
    } finally {
      this.release(c);
    }
  }

  async end() {
    this.closed = true;
    for (const w of this.waiters.splice(0)) { clearTimeout(w.timer); w.reject(unavailable(new Error('Database pool is closed'))); }
    await Promise.all([...this.all].map((c) => c.end()));
    this.all.clear();
    this.idle = [];
  }
}

// ---------------------------------------------------------------------------------------------
// Default pool from DATABASE_URL
// ---------------------------------------------------------------------------------------------
let defaultPool = null;

export const isConfigured = () => Boolean(process.env.DATABASE_URL);

export function getPool() {
  if (!defaultPool) {
    if (!process.env.DATABASE_URL) throw unavailable(new Error('DATABASE_URL is not set'));
    defaultPool = new Pool(parseDatabaseUrl(process.env.DATABASE_URL));
  }
  return defaultPool;
}

export const query = (text, params, opts) => getPool().query(text, params, opts);
export const tx = (fn) => getPool().tx(fn);
export const one = async (text, params) => (await query(text, params)).rows[0] || null;
export const many = async (text, params) => (await query(text, params)).rows;

/** Health check: true if `SELECT 1` answers within ms. Never throws. */
export async function ping(ms = 500) {
  if (!isConfigured()) return false;
  let timer;
  try {
    const r = await Promise.race([
      getPool().query('SELECT 1 AS ok', [], { timeoutMs: ms + 1000 }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('ping timeout')), ms); }),
    ]);
    return r.rows[0]?.ok === 1;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function closePool() {
  if (defaultPool) { const p = defaultPool; defaultPool = null; await p.end(); }
}

export const isUnavailable = (err) => Boolean(err && err.dbUnavailable);
