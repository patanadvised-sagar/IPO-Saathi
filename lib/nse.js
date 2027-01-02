// NSE eIPO connector: the exchange's member Web API (v1, "basic security") and the EIPO Query Server.
//
// Documents: "Protocol for WEB API - Initial Public Offer System" v1.20.7 (July 2026) and
// "API Document for NSE EIPO Query Server" v1.0.3.1 (June 2025). Access is issued by NSE to a
// trading member / bank: a member code, a login id and a password. NSE also whitelists the
// calling server's IP address.
//
// What IPO Saathi uses (bidding itself is driven by lib/nse-bids.js):
//   Web API   POST /v1/login            → Access-Token (expires after 1 hour idle)
//             GET  /v1/ipomaster        → open / upcoming issues: name, symbol, price band, lot, dates
//             GET  /v1/holidaymaster/.. → exchange holidays, to work out allotment / listing dates
//             GET  /v1/logout
//             POST /v1/transactions/add   → place / modify / cancel one application
//             POST /v1/transactions/fetch → one application as NSE holds it (bid, DP and UPI status)
//             POST /v1/changePassword   → NSE forces a change on first login and every 365 days
//   Query API GET  /mktdata/v1/catwise/{symbol} → category-wise demand → subscription (times)
//             GET  /mktdata/v1/demand/{symbol}  → demand at each price point (connection test only)
//
// Rate limits (Appendix C): login 2 per second per user. One sync logs in once and logs out at the end.
// Advanced security (v2: RSA + AES-GCM signed bodies) is not implemented; v1 is what NSE hosts for
// every member alongside v2.
//
// Secrets: the password is passed in by lib/integrations.js (decrypted from the database) and is
// never logged, put in a URL, or returned to the back office.
import { addDays, isIsoDate } from './dates.js';

export const NSE_BASE_URLS = {
  production: 'https://eipo.nseindia.com/eipo',
  uat: 'https://uat-ipo.nseindia.com/eipo',
};
export const DEFAULT_USER_AGENT = 'IPOSaathi/1.0';
const TIMEOUT_MS = 30000;

// ---------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------
const str = (v) => String(v ?? '').trim();

/** "dd-MM-yyyy" (NSE) → "yyyy-mm-dd", or null. Pure. */
export function nseDate(s) {
  const m = /^(\d{2})-(\d{2})-(\d{4})/.exec(str(s));
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  return isIsoDate(iso) ? iso : null;
}

/** "yyyy-mm-dd" → "dd-MM-yyyy". Pure. */
export function toNseDate(iso) {
  const [y, m, d] = String(iso).split('-');
  return `${d}-${m}-${y}`;
}

/** Basic credentials of the Query API: base64("{member}^{loginId}:{password}"). Pure. */
export function queryAuthHeader(member, loginId, password) {
  return 'Basic ' + Buffer.from(`${member}^${loginId}:${password}`, 'utf8').toString('base64');
}

/** Base URL for an environment ('production' | 'uat' | a custom https URL). Pure. */
export function baseUrlFor(envName, custom) {
  const c = str(custom).replace(/\/+$/, '');
  if (c) return c;
  return NSE_BASE_URLS[envName] || NSE_BASE_URLS.production;
}

/** n working days after iso, skipping Sat/Sun and the given holiday dates. Pure. */
export function addWorkingDays(iso, n, holidays = new Set()) {
  let d = iso;
  let left = n;
  while (left > 0) {
    d = addDays(d, 1);
    const dow = new Date(d + 'T00:00:00Z').getUTCDay();
    if (dow !== 0 && dow !== 6 && !holidays.has(d)) left--;
  }
  return d;
}

/** "ABC INFRA LIMITED" → "ABC Infra"; "Test Industries Ltd." → "Test Industries". Pure. */
export function prettyName(name) {
  let s = str(name).replace(/\s+/g, ' ');
  s = s.replace(/[\s,.-]*\b(limited|ltd\.?)\s*$/i, '').trim();
  if (s && s === s.toUpperCase() && /[A-Z]{3}/.test(s)) {
    const small = new Set(['and', 'of', 'the', 'for', 'in', 'on', 'pvt', 'co']);
    // very short words are usually initials (JK, JSW) and stay upper case; the admin can rename any IPO
    s = s.split(' ').map((w) => {
      const lw = w.toLowerCase();
      if (small.has(lw)) return lw === 'co' || lw === 'pvt' ? lw[0].toUpperCase() + lw.slice(1) : lw;
      if (/^[A-Z0-9&.]{1,2}$/.test(w) || /^[B-DF-HJ-NP-TV-Z0-9&]{3}$/.test(w)) return w;
      return lw.replace(/^([a-z])/, (c) => c.toUpperCase());
    }).join(' ').replace(/^([a-z])/, (c) => c.toUpperCase());
  }
  return s;
}

/** Name key used to match the same company across sources (drops Limited/Ltd/Pvt/The, punctuation). Pure. */
export function nameKey(name) {
  return str(name).toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\b(limited|ltd|pvt|private|the|ipo|sme)\b\.?/g, ' ')
    .replace(/[^a-z0-9]+/g, '');
}

/**
 * NSE keeps dummy issues in the production IPO master for members to test bidding
 * (e.g. TESTSMEAPI, TESTSMEAPO). They must never reach the public app. Pure.
 */
export function isTestIssue(row) {
  const sym = str(row?.symbol).toUpperCase();
  const name = str(row?.name);
  return /^(TEST|DUMMY|MOCK)/.test(sym) || /\b(test|dummy|mock)\b/i.test(name);
}

/** Equity IPOs only (no debt, rights, REITs, InvITs, SSE, call money). Pure. */
export function isEquityIpo(row) {
  const t = str(row?.issueType).toUpperCase();
  const sub = str(row?.subType).toUpperCase();
  if (t && t !== 'EQUITY') return false;
  if (sub && sub !== 'SME') return false;
  return true;
}

/** NSE category / sub-category codes → our subscription keys. Pure. */
export function subsKeyFor(category) {
  const c = str(category).toUpperCase();
  if (c === 'QIB' || c.startsWith('QIB')) return 'qib';
  if (['NIB', 'NII', 'HNI', 'NON-INST', 'NONINST'].includes(c) || c.startsWith('NI')) return 'nii';
  if (['RETAIL', 'INDIV', 'RII', 'IND'].includes(c)) return 'retail';
  if (c.startsWith('EMP')) return 'employee';
  if (c.startsWith('SHA') || c.startsWith('SHR')) return 'shareholder';
  return null;
}

const DEFAULT_RESERVATION = { qib: 50, nii: 15, retail: 35 };

/**
 * Category-wise demand (catwise) → subscription times { qib, nii, retail, total } (pure).
 *   offeredShares: shares bid on the exchange: NSE's issueSize, which already leaves out the anchor
 *                  portion (checked against Transline Technologies, Dec 2026: 11,334,050 × ₹265 = 70%
 *                  of the ₹429.07 Cr issue).
 * Each category's book is its share of offeredShares in proportion to the reservation split.
 *   reservation:   { qib, nii, retail, employee?, shareholder? } in % (the IPO's details, or the
 *                  SEBI default 50/15/35 when not entered).
 *   excludeAnchor: true → 60% of the QIB portion goes to anchor investors before the issue opens and
 *                  is not bid on the exchange, so the QIB book is 40% of the QIB reservation (mainboard).
 * Returns null when nothing can be computed.
 */
export function subsFromCatwise(demand, { offeredShares, reservation, excludeAnchor = true } = {}) {
  if (!Array.isArray(demand) || !(Number(offeredShares) > 0)) return null;
  const qty = { qib: 0, nii: 0, retail: 0, employee: 0, shareholder: 0 };
  for (const d of demand) {
    const k = subsKeyFor(d?.category);
    const q = Number(d?.quantity);
    if (k && Number.isFinite(q) && q > 0) qty[k] += q;
  }
  const res = { ...DEFAULT_RESERVATION, ...(reservation && typeof reservation === 'object' ? reservation : {}) };
  const weight = {};
  for (const k of Object.keys(qty)) {
    let w = Number(res[k]) || 0;
    if (k === 'qib' && excludeAnchor) w *= 0.4;
    weight[k] = w;
  }
  const wSum = Object.values(weight).reduce((a, b) => a + b, 0);
  if (!(wSum > 0)) return null;
  const offered = {};
  for (const k of Object.keys(qty)) offered[k] = (Number(offeredShares) * weight[k]) / wSum;
  const times = (q, o) => (o > 0 ? Math.round((q / o) * 100) / 100 : 0);
  const offeredTotal = Object.values(offered).reduce((a, b) => a + b, 0);
  const demandTotal = Object.values(qty).reduce((a, b) => a + b, 0);
  if (!(offeredTotal > 0)) return null;
  return {
    qib: times(qty.qib, offered.qib),
    nii: times(qty.nii, offered.nii),
    retail: times(qty.retail, offered.retail),
    total: times(demandTotal, offeredTotal),
  };
}

/**
 * One IPO master row → our IPO shape (see lib/provider.js), or null when unusable (pure).
 *   holidays: Set of ISO dates the exchange is shut (IPO segment).
 *   opts.issueSizeUnit: 'shares' (default) | 'rupees'.
 * Allotment and listing dates are not in the IPO master; they follow SEBI's T+3 timeline:
 * allotment T+1, listing T+3 working days after the issue closes (admins can edit and lock them).
 */
export function mapMasterRow(row, holidays = new Set(), opts = {}) {
  if (!row || typeof row !== 'object' || !isEquityIpo(row)) return null;
  if (isTestIssue(row) && !opts.includeTestIssues) return null;
  const symbol = str(row.symbol).toUpperCase();
  const name = prettyName(row.name);
  const open = nseDate(row.biddingStartDate);
  const close = nseDate(row.biddingEndDate);
  if (!symbol || !name || !open || !close || open > close) return null;
  const hi = Number(row.maxPrice ?? row.cutoffPrice);
  const lo = Number(row.minPrice ?? hi);
  if (!(hi > 0)) return null;
  const priceHigh = Math.round(hi);
  const priceLow = Math.min(Math.round(lo > 0 ? lo : hi), priceHigh);
  // lotSize is the market lot (SME: 1,600 with a 3,200 minimum bid); some issues use lotSize 1 and put the lot in minBidQuantity
  const lotSize = parseInt(row.lotSize, 10); const minBid = parseInt(row.minBidQuantity, 10);
  const lot = lotSize > 1 ? lotSize : minBid > 0 ? minBid : lotSize;
  if (!(lot > 0)) return null;
  const type = str(row.subType).toUpperCase() === 'SME' ? 'SME' : 'Mainboard';
  const size = Number(row.issueSize);
  let sizeCr = 0; let offeredShares = null;
  if (size > 0) {
    offeredShares = opts.issueSizeUnit === 'rupees' ? size / hi : size;
    // issueSize leaves out the anchor portion (mainboard: 60% of a 50% QIB quota = 30% of the issue),
    // so the full issue is issueSize / 0.7
    const onExchange = type === 'Mainboard' && opts.excludeAnchor !== false ? 0.7 : 1;
    sizeCr = (offeredShares / onExchange) * hi / 1e7;
  }
  const allot = addWorkingDays(close, 1, holidays);
  const list = addWorkingDays(close, 3, holidays);
  const details = { nseSymbol: symbol };
  if (Number(row.faceValue) > 0) details.faceValue = Math.round(Number(row.faceValue) * 100) / 100;
  return {
    source: 'nse',
    nseSymbol: symbol,
    name,
    type,
    exch: type === 'SME' ? 'NSE SME' : 'NSE · BSE',
    priceLow, priceHigh, lot,
    sizeCr: Math.round(sizeCr * 100) / 100,
    open, close, allot, list,
    registrar: str(row.registrar).slice(0, 200),
    isin: str(row.isin ?? row.Isin),
    offeredShares,
    details,
  };
}

// ---------------------------------------------------------------------------------------------
// HTTP client
// ---------------------------------------------------------------------------------------------
export class NseError extends Error {
  constructor(message, { status = null, code = null } = {}) {
    super(message);
    this.name = 'NseError';
    this.status = status;
    this.code = code;
  }
}

async function call(url, { method = 'GET', headers = {}, body, fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(url, {
      method,
      headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
      redirect: 'manual',
    });
  } catch (err) {
    const why = err.name === 'AbortError' ? `no answer within ${Math.round(timeoutMs / 1000)}s` : (err.cause?.code || err.message);
    throw new NseError(`Could not reach NSE (${why}). If this keeps happening, ask NSE to whitelist this server's IP address.`, { code: 'unreachable' });
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    const reason = data && (data.reason || data.message);
    const hint = res.status === 401 ? ' (login rejected)' : res.status === 403 ? ' (access denied: check the IP whitelist and field formats)' : '';
    throw new NseError(`NSE answered HTTP ${res.status}${hint}${reason ? `: ${String(reason).slice(0, 200)}` : ''}`, { status: res.status });
  }
  if (!data || typeof data !== 'object') throw new NseError('NSE sent a response that is not JSON', { status: res.status });
  return data;
}

function failed(data, what) {
  // NSE sometimes answers status "failed" with no reason: show what it did send so the admin can quote it to NSE
  const why = data?.reason || data?.message
    ? String(data.reason || data.message).slice(0, 200)
    : `NSE sent ${JSON.stringify(data).slice(0, 160)}`;
  return new NseError(`${what} failed: ${why}`, { code: data?.status || 'failed' });
}

/**
 * Web API session. cfg: { baseUrl, member, loginId, password, userAgent, version? }.
 * Usage: const s = nseSession(cfg); await s.login(); ... finally await s.logout().
 */
export function nseSession(cfg, { fetchImpl = fetch } = {}) {
  const base = `${str(cfg.baseUrl).replace(/\/+$/, '')}/${cfg.version || 'v1'}`;
  const ua = str(cfg.userAgent) || DEFAULT_USER_AGENT;
  let token = null;
  const hdr = () => ({ 'user-agent': ua, ...(token ? { 'access-token': token } : {}) });
  return {
    get loggedIn() { return Boolean(token); },
    async login() {
      const data = await call(`${base}/login`, {
        method: 'POST', fetchImpl, headers: hdr(),
        body: { member: str(cfg.member), loginId: str(cfg.loginId), password: str(cfg.password) },
      });
      if (data.status === 'passwordExpired') throw new NseError('NSE says the password has expired. Change it from Integrations → NSE → Change password.', { code: 'passwordExpired' });
      if (data.status !== 'success' || !data.token) {
        const e = failed(data, 'NSE login');
        e.code = 'loginRejected'; // wrong id / password, locked or disabled user: retrying only adds failed attempts
        throw e;
      }
      token = String(data.token);
      return { currentTime: data.currentTime || null };
    },
    async logout() {
      if (!token) return;
      try { await call(`${base}/logout`, { fetchImpl, headers: hdr(), timeoutMs: 10000 }); } catch { /* session expires on its own */ }
      token = null;
    },
    async heartbeat() {
      const data = await call(`${base}/heartbeat`, { fetchImpl, headers: hdr() });
      if (data.status !== 'success') throw failed(data, 'NSE heartbeat');
      return data;
    },
    async ipoMaster() {
      const data = await call(`${base}/ipomaster`, { fetchImpl, headers: hdr() });
      if (data.status && data.status !== 'success') throw failed(data, 'NSE IPO master');
      return Array.isArray(data.data) ? data.data : [];
    },
    /** → Set of ISO dates that are holidays for the IPO segment between from and to (ISO). */
    async holidays(from, to) {
      const url = `${base}/holidaymaster/${encodeURIComponent(toNseDate(from))}/${encodeURIComponent(toNseDate(to))}`;
      const data = await call(url, { fetchImpl, headers: hdr() });
      const out = new Set();
      for (const h of Array.isArray(data.data) ? data.data : []) {
        const seg = Array.isArray(h?.segmentEligibility) ? h.segmentEligibility.map((x) => str(x).toUpperCase()) : ['IPO'];
        const d = nseDate(h?.date);
        if (d && (seg.includes('IPO') || seg.length === 0)) out.add(d);
      }
      return out;
    },
    /** One application (new / modify / cancel). NSE's answer is returned as is: "failed" is a business reply, not an error. */
    async addTransaction(payload) {
      return call(`${base}/transactions/add`, { method: 'POST', fetchImpl, headers: hdr(), body: payload });
    },
    /** The application as NSE holds it, or null when NSE has no record of it. */
    async fetchTransaction(symbol, applicationNumber) {
      const data = await call(`${base}/transactions/fetch`, { method: 'POST', fetchImpl, headers: hdr(), body: { symbol: str(symbol), applicationNumber: str(applicationNumber) } });
      if (data.status && data.status !== 'success') {
        if (/no records? found/i.test(str(data.reason || data.message))) return null;
        throw failed(data, 'NSE application lookup');
      }
      const list = Array.isArray(data.transactions) ? data.transactions : [];
      return list.find((t) => str(t?.applicationNumber) === str(applicationNumber)) || null;
    },
    async changePassword(newPassword) {
      const data = await call(`${base}/changePassword`, {
        method: 'POST', fetchImpl, headers: hdr(),
        body: { member: str(cfg.member), loginId: str(cfg.loginId), password: str(cfg.password), newPassword: str(newPassword) },
      });
      if (data.status !== 'success') throw failed(data, 'NSE password change');
      return data;
    },
  };
}

/**
 * Query Server client. cfg: { baseUrl, member, loginId, password, userAgent }.
 * The document lists GET in the heading and POST in the table; GET is tried first and POST is used
 * when the server answers 405 (method not allowed).
 */
export function nseQuery(cfg, { fetchImpl = fetch } = {}) {
  const base = `${str(cfg.baseUrl).replace(/\/+$/, '')}/mktdata/v1`;
  const headers = { authorization: queryAuthHeader(str(cfg.member), str(cfg.loginId), str(cfg.password)), 'user-agent': str(cfg.userAgent) || DEFAULT_USER_AGENT };
  let method = 'GET';
  async function get(kind, symbol) {
    const url = `${base}/${kind}/${encodeURIComponent(str(symbol).toUpperCase())}`;
    let data;
    try {
      data = await call(url, { method, fetchImpl, headers });
    } catch (err) {
      if (err instanceof NseError && err.status === 405 && method === 'GET') {
        method = 'POST';
        data = await call(url, { method, fetchImpl, headers, body: {} });
      } else throw err;
    }
    if (data.status && data.status !== 'success') throw failed(data, `NSE ${kind} for ${symbol}`);
    return Array.isArray(data.demand) ? data.demand : [];
  }
  return {
    catwise: (symbol) => get('catwise', symbol),
    demand: (symbol) => get('demand', symbol),
  };
}
