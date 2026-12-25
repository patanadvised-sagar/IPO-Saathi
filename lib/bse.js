// BSE iBBS Web API client (JSON over HTTPS).
//
// Source: BSE's mail "Attached latest API & allotment API" (Message API document, p.119–120), shared
// by the user on 2026-12-25. It defines:
//   POST <baseUrl>/<api version>/Allocationdownload      → allotment file of an IPO / debt issue (.zip)
//   POST <baseUrl>/<api version>/Allocationdownload_New  → allotment rows as JSON, filter by symbol / appno
//   Headers on both: MEMBERCODE, LOGIN, TOKEN ("token generated for successful login"), Content-Type JSON.
//
// The login call itself is NOT in the pages we have. login() follows BSE's iBBS API family as published
// for India INX (a BSE group exchange, "iBBS API Guide" v1.1): POST <baseUrl>/<api version>/login with
// { membercode, loginid, password, ibbsid } → { token, errorcode: 0, message }. Base URL and API version
// are entered by the admin (BSE / JM Financial give them). Confirm against the full Message API document
// when it arrives; field names are matched case-insensitively to absorb small differences.
//
// Secrets: the password comes from lib/bse-integration.js (decrypted) and is never logged, put in a URL,
// or returned to the browser.

const TIMEOUT_MS = 30000;
const str = (v) => String(v ?? '').trim();

/** "<base>/<version>/<endpoint>", tolerant of extra slashes. Pure. */
export function bseUrl(baseUrl, apiVersion, endpoint) {
  const b = str(baseUrl).replace(/\/+$/, '');
  const v = str(apiVersion).replace(/^\/+|\/+$/g, '');
  return [b, v, str(endpoint).replace(/^\/+/, '')].filter(Boolean).join('/');
}

/** Case-insensitive property read: pick(obj, 'token') finds Token / TOKEN too. Pure. */
export function pick(obj, ...names) {
  if (!obj || typeof obj !== 'object') return undefined;
  const keys = Object.keys(obj);
  for (const n of names) {
    const k = keys.find((x) => x.toLowerCase() === n.toLowerCase());
    if (k !== undefined && obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return undefined;
}

const isOkCode = (c) => c === undefined || c === null || c === '' || Number(c) === 0;

/** One Allocationdownload_New row → our shape, or null. Pure. */
export function mapAllotRow(r) {
  if (!r || typeof r !== 'object') return null;
  const appNo = str(pick(r, 'applicationno', 'appno'));
  const errorCode = str(pick(r, 'ResponseErrorcode', 'errorcode'));
  const n = (v) => { const x = Number(str(v).replace(/,/g, '')); return Number.isFinite(x) ? x : 0; };
  return {
    appNo,
    symbol: str(pick(r, 'symbol', 'scripid')).toUpperCase(),
    member: str(pick(r, 'membercode')),
    orderNo: str(pick(r, 'orderno')),
    pan: str(pick(r, 'panno')).toUpperCase(),
    dpId: str(pick(r, 'dpid')).toUpperCase(),
    clientId: str(pick(r, 'client_BeneFeciary_ID', 'client_beneficiary_id', 'clientbenfid')),
    bidQty: Math.round(n(pick(r, 'TradeQty'))),
    bidPrice: n(pick(r, 'TradePrice')),
    allottedQty: Math.round(n(pick(r, 'AllotedQty', 'AllottedQty'))),
    allottedPrice: n(pick(r, 'AllotedPrice', 'AllottedPrice')),
    ok: isOkCode(errorCode),
    message: str(pick(r, 'ResponseMessage', 'message')),
  };
}

class BseError extends Error {
  constructor(message, code = '') { super(message); this.code = code; }
}

/**
 * A logged-in session. cfg: { baseUrl, apiVersion, member, loginId, password, ibbsId }.
 * fetchImpl is injectable for tests.
 */
export function bseSession(cfg, { fetchImpl = fetch } = {}) {
  let token = null;
  if (!str(cfg.baseUrl)) throw new BseError('BSE base URL is not set.', 'config');

  async function post(endpoint, body, { headers = {}, binary = false } = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await fetchImpl(bseUrl(cfg.baseUrl, cfg.apiVersion, endpoint), {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: binary ? '*/*' : 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch (err) {
      if (err.name === 'AbortError') throw new BseError('BSE did not answer within 30 seconds.', 'timeout');
      throw new BseError(`Could not reach BSE: ${err.cause?.code || err.message}`, 'network');
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401 || res.status === 403) throw new BseError(`BSE refused the request (HTTP ${res.status}). Check the login, or ask BSE to whitelist this server's IP.`, 'auth');
    if (res.status === 404) throw new BseError('BSE answered "not found" (HTTP 404). Check the base URL and API version.', 'url');
    if (!res.ok) throw new BseError(`BSE answered HTTP ${res.status}.`, 'http');
    if (binary) {
      const type = String(res.headers.get('content-type') || '');
      const buf = Buffer.from(await res.arrayBuffer());
      if (type.includes('json') || (buf[0] === 0x7b || buf[0] === 0x5b)) {
        let j = null; try { j = JSON.parse(buf.toString('utf8')); } catch { /* not JSON */ }
        const first = Array.isArray(j) ? j[0] : j;
        throw new BseError(`BSE: ${str(pick(first, 'message', 'ResponseMessage', 'statusmessage')) || 'no file returned'}`, 'nofile');
      }
      return buf;
    }
    const text = await res.text();
    try { return text ? JSON.parse(text) : null; } catch { throw new BseError('BSE sent a reply that is not JSON.', 'format'); }
  }

  const authHeaders = () => {
    if (!token) throw new BseError('Not logged in to BSE.', 'auth');
    return { MEMBERCODE: str(cfg.member), LOGIN: str(cfg.loginId), TOKEN: token };
  };

  return {
    async login() {
      const r = await post('login', { membercode: str(cfg.member), loginid: str(cfg.loginId), password: String(cfg.password ?? ''), ibbsid: str(cfg.ibbsId) });
      const code = pick(r, 'errorcode', 'statuscode');
      const t = str(pick(r, 'token'));
      if (!isOkCode(code) || !t) throw new BseError(`BSE login failed: ${str(pick(r, 'message', 'statusmessage')) || `error ${code ?? 'unknown'}`}`, 'login');
      token = t;
      return { branchCode: str(pick(r, 'branchcode')), message: str(pick(r, 'message')) };
    },
    /** Allotment rows for one issue symbol, optionally only some application numbers. */
    async allotment(symbol, appNos = []) {
      const body = { symbol: str(symbol).toUpperCase() };
      if (appNos.length) body.appno = appNos.map(str);
      const r = await post('Allocationdownload_New', body, { headers: authHeaders() });
      const rows = Array.isArray(r) ? r : Array.isArray(pick(r, 'data')) ? pick(r, 'data') : r ? [r] : [];
      return rows.map(mapAllotRow).filter(Boolean);
    },
    /** The allotment .zip of an issue (Buffer). issueType per BSE Annexure-I. */
    async allotmentFile(symbol, issueType) {
      return post('Allocationdownload', { scripid: str(symbol).toUpperCase(), issuetype: str(issueType) }, { headers: authHeaders(), binary: true });
    },
  };
}
