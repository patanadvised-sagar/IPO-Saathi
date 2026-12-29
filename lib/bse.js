// BSE iBBS HTTP API client (JSON over HTTPS, API version "v1" = basic security).
//
// Documents (shared by the user 2026-12-28):
//   "BSE iBBS HTTP API Structure (With REST Endpoints)" v1.05.6, 05-Sep-2025       → ORDER service
//   "BSE iBBS HTTP Message API Structure (With REST Endpoints)" v1.03.7, 23-Apr-2026 → MESSAGE service
//
// Two services, each with its own base URL and its own login session (same credentials):
//   ORDER    <base>/v1/login · logout · changepwd · ipoorder (new / modify / cancel) · ipoorderbulk
//   MESSAGE  <base>/v1/login · logout · openissue_new · ipoappenquiry (status + DP/UPI) ·
//            Allocationdownload (.zip) · Allocationdownload_New (JSON)
//
// Every request carries the case-sensitive headers Membercode, Login, Token and Checksum.
// Checksum (v1, BSE's "Steps For Generation" + sample code, Dec 2026): SHA-256 of the payload (the JSON
// body for POST) as upper-case hex → AES-256-CBC with key/IV derived from BSE's key text (PBKDF2, salt
// rounds UAT 100000 / live 1000) → base64. Checked against BSE's worked sample in test/bse.test.js.
//
// Password rules (doc): exactly 8 characters with upper and lower case letters, a number and a special
// character; it expires every 15 days; 5 wrong logins in a row block the user.
//
// Secrets (password, checksum key) are passed in by lib/bse-integration.js and are never logged, put in
// a URL, or returned to the browser.
import crypto from 'node:crypto';

export const BSE_URLS = Object.freeze({
  production: {
    order: 'https://ibbsbidapi.bseindia.com/IBBSAPI/IBBSAPISERVICE.SVC',
    message: 'https://ibbsapi.bseindia.com/IBBSMSGAPI/IBBSWEBBROADCASTAPI.SVC',
  },
  uat: {
    order: 'https://uat.bseindia.in/ibbsapi/ibbsapiservice.svc',
    message: 'https://uat.bseindia.in/ibbsmsgapi/iBBSWebBroadcastApi.svc',
  },
});
export const API_VERSION = 'v1';
export const PASSWORD_DAYS = 15;
const TIMEOUT_MS = 30000;
const str = (v) => String(v ?? '').trim();

// ---------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------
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

export const isOkCode = (c) => c === undefined || c === null || str(c) === '' || Number(c) === 0;

/** BSE password rule: exactly 8 chars, upper + lower case letter, a number, a special character. Pure. */
export function bsePasswordProblem(pw) {
  const p = String(pw ?? '');
  if (p.length !== 8) return 'BSE passwords are exactly 8 characters.';
  if (/\s/.test(p)) return 'No spaces.';
  if (!/[a-z]/.test(p) || !/[A-Z]/.test(p)) return 'Use both upper and lower case letters.';
  if (!/[0-9]/.test(p)) return 'Add a number.';
  if (!/[^A-Za-z0-9]/.test(p)) return 'Add a special character such as @ # $ %.';
  return null;
}

/** Salt rounds BSE uses (their e-mail of 29 Dec 2026): UAT 100000, production 1000. */
export const CHECKSUM_ROUNDS = Object.freeze({ uat: 100000, production: 1000 });
const SALT = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
const derived = new Map();

/**
 * AES key + IV the way BSE's sample code makes them (VB.NET Rfc2898DeriveBytes): password bytes =
 * SHA256(UTF-8 key text), salt 1..8, PBKDF2-HMAC-SHA1 with `rounds`; first 32 bytes = key, next 16 = IV.
 * Cached, because 100000 rounds take a while. Pure apart from the cache.
 */
export function checksumKeyIv(keyText, rounds) {
  const id = `${rounds}:${crypto.createHash('sha256').update(String(keyText), 'utf8').digest('hex')}`;
  let d = derived.get(id);
  if (!d) {
    const pw = crypto.createHash('sha256').update(String(keyText), 'utf8').digest();
    d = crypto.pbkdf2Sync(pw, SALT, rounds, 48, 'sha1');
    if (derived.size > 8) derived.clear();
    derived.set(id, d);
  }
  return { key: d.subarray(0, 32), iv: d.subarray(32, 48) };
}

/**
 * Checksum header (BSE "Steps For Generation: V1"): SHA256 of the payload as UPPER-CASE hex,
 * AES-256-CBC (PKCS7) with the derived key / IV, base64. Pure.
 */
export function checksum(payload, keyText, rounds) {
  const hash = crypto.createHash('sha256').update(String(payload), 'utf8').digest('hex').toUpperCase();
  const { key, iv } = checksumKeyIv(keyText, rounds);
  const c = crypto.createCipheriv('aes-256-cbc', key, iv);
  return Buffer.concat([c.update(hash, 'utf8'), c.final()]).toString('base64');
}

/** "28 Dec 2026" style date the order downloads want. Pure. */
export function bseDate(d = new Date()) {
  const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${String(d.getUTCDate()).padStart(2, '0')} ${m[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "dd-mm-yyyy hh:mm:ss" (BSE) → "yyyy-mm-dd" or null. Pure. */
export function bseIsoDate(s) {
  const m = /^(\d{2})-(\d{2})-(\d{4})/.exec(str(s));
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

/** One Allocationdownload_New row → our shape, or null. Pure. */
export function mapAllotRow(r) {
  if (!r || typeof r !== 'object') return null;
  const n = (v) => { const x = Number(str(v).replace(/,/g, '')); return Number.isFinite(x) ? x : 0; };
  return {
    appNo: str(pick(r, 'applicationno', 'appno')),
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
    ok: isOkCode(pick(r, 'ResponseErrorcode', 'errorcode')),
    message: str(pick(r, 'ResponseMessage', 'message')),
  };
}

/** One ipoappenquiry row → status of an application at BSE. Pure. */
export function mapAppStatus(r) {
  if (!r || typeof r !== 'object') return null;
  const bids = (Array.isArray(pick(r, 'bids')) ? pick(r, 'bids') : []).map((b) => ({
    bidId: str(pick(b, 'bidid')), qty: Math.round(Number(str(pick(b, 'quantity')) || 0)), rate: Number(str(pick(b, 'rate')) || 0),
    cutoff: str(pick(b, 'cuttoffflag')) === '1', orderNo: str(pick(b, 'orderno')), status: str(pick(b, 'orderstatus')).toUpperCase(),
  }));
  return {
    appNo: str(pick(r, 'applicationno')),
    symbol: str(pick(r, 'scripid', 'symbol')).toUpperCase(),
    dpStatus: str(pick(r, 'dpstatus')).toUpperCase(),          // P pending · S success · R rejected
    dpRemarks: str(pick(r, 'dpremarks')),
    payStatus: str(pick(r, 'sponsorbankpaystatus')),         // see subStatusFrom
    amountBlocked: Number(str(pick(r, 'sponsorbankamtblocked')) || 0),
    reason: str(pick(r, 'rejectreason')),
    ok: isOkCode(pick(r, 'errorcode')),
    message: str(pick(r, 'message')),
    bids,
  };
}

/**
 * Our Bid status detail from BSE's DP status and sponsor bank (UPI) pay status. Pure.
 *   DP R → pan_dp_mismatch · 100 → mandate_accepted · 1 / 10 → mandate_pending · 31 → mandate_declined
 *   11 / 12 / 21 → mandate_rejected · 110 (released) → mandate_rejected · nothing yet → not_received
 */
export function subStatusFrom(s, payMode = 'upi') {
  if (!s) return 'not_received';
  if (s.dpStatus === 'R') return 'pan_dp_mismatch';
  if (payMode !== 'upi') return s.dpStatus === 'S' ? '' : 'not_received';
  const p = s.payStatus;
  if (p === '100') return 'mandate_accepted';
  if (p === '1' || p === '10') return 'mandate_pending';
  if (p === '31') return 'mandate_declined';
  if (['11', '12', '21', '110'].includes(p)) return 'mandate_rejected';
  return 'not_received';
}

export class BseError extends Error {
  constructor(message, code = '') { super(message); this.code = code; }
}

/** Plain message for a BSE login error code (doc: Rejection codes B). Pure. */
export function loginErrorText(code, message) {
  const c = str(code).padStart(3, '0');
  const known = {
    '006': 'This login id is not enabled for the API at BSE.',
    '008': 'The member is suspended at BSE.',
    '010': 'The user is disabled at BSE.',
    '011': 'BSE access is temporarily suspended.',
    '012': 'BSE asks for a password change. Use "Change password".',
    '013': 'The user is disabled at BSE.',
    '014': 'Wrong login id or password.',
    '015': 'Wrong login id or password.',
  };
  return `${known[c] || 'BSE login failed.'}${message ? ` (BSE: ${message})` : ''}`;
}

// ---------------------------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------------------------
/**
 * A session with ONE service. cfg: { baseUrl, apiVersion, member, loginId, password, ibbsId,
 * checksumKey, checksumRounds }. fetchImpl is injectable for tests.
 */
export function bseSession(cfg, { fetchImpl = fetch } = {}) {
  if (!str(cfg.baseUrl)) throw new BseError('BSE base URL is not set.', 'config');
  const key = String(cfg.checksumKey ?? '').trim();
  const rounds = Math.round(Number(cfg.checksumRounds) || CHECKSUM_ROUNDS.production);
  let token = '';
  const version = str(cfg.apiVersion) || API_VERSION;

  async function post(endpoint, body, { binary = false } = {}) {
    const payload = JSON.stringify(body ?? {});
    const headers = { 'Content-Type': 'application/json', Accept: binary ? '*/*' : 'application/json', Membercode: str(cfg.member), Login: str(cfg.loginId), Token: token };
    if (key) headers.Checksum = checksum(payload, key, rounds);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await fetchImpl(bseUrl(cfg.baseUrl, version, endpoint), { method: 'POST', headers, body: payload, signal: ctrl.signal });
    } catch (err) {
      if (err.name === 'AbortError') throw new BseError('BSE did not answer within 30 seconds.', 'timeout');
      throw new BseError(`Could not reach BSE: ${err.cause?.code || err.message}`, 'network');
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401 || res.status === 403) throw new BseError(`BSE refused the request (HTTP ${res.status}). Check that this server's IP is whitelisted.`, 'auth');
    if (res.status === 404) throw new BseError('BSE answered "not found" (HTTP 404). Check the base URL.', 'url');
    if (res.status >= 500 && !binary) {
      const t = await res.text().catch(() => '');
      let j = null; try { j = JSON.parse(t); } catch { /* not JSON */ }
      throw new BseError(`BSE answered HTTP ${res.status}${j ? `: ${str(pick(j, 'errormsg', 'message')) || ''}` : ''}.`, 'http');
    }
    if (!res.ok) throw new BseError(`BSE answered HTTP ${res.status}.`, 'http');
    if (binary) {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf[0] === 0x7b || buf[0] === 0x5b) {
        let j = null; try { j = JSON.parse(buf.toString('utf8')); } catch { /* not JSON */ }
        const first = Array.isArray(j) ? j[0] : j;
        throw new BseError(`BSE: ${str(pick(first, 'message', 'errormsg', 'ResponseMessage')) || 'no file returned'}`, 'nofile');
      }
      return buf;
    }
    const text = await res.text();
    let j;
    try { j = text ? JSON.parse(text) : null; } catch { throw new BseError('BSE sent a reply that is not JSON.', 'format'); }
    // Common error response (doc): { errorcode: 94..99, errormsg }
    const first = Array.isArray(j) ? j[0] : j;
    const ec = str(pick(first, 'errorcode'));
    if (['94', '95', '96', '97', '98', '99'].includes(ec)) {
      const msg = { 94: 'Checksum not valid (check the checksum key and salt rounds)', 95: 'Session not valid', 96: 'No record exists', 97: 'Token invalid', 98: 'BSE system error', 99: 'Message not in format' }[ec];
      if (ec === '96') return Array.isArray(j) ? [] : {};
      throw new BseError(`BSE: ${msg}${pick(first, 'errormsg', 'message') ? ` (${str(pick(first, 'errormsg', 'message'))})` : ''}`, `e${ec}`);
    }
    return j;
  }

  const rows = (r) => (Array.isArray(r) ? r : r && typeof r === 'object' ? [r] : []);

  return {
    get loggedIn() { return Boolean(token); },
    async login() {
      const r = await post('login', { membercode: str(cfg.member), loginid: str(cfg.loginId), password: String(cfg.password ?? ''), ibbsid: str(cfg.ibbsId) });
      const code = pick(r, 'errorcode');
      const t = str(pick(r, 'token'));
      if (!isOkCode(code) || !t) {
        const e = new BseError(loginErrorText(code, str(pick(r, 'message'))), str(code) === '012' ? 'passwordExpired' : 'login');
        throw e;
      }
      token = t;
      return { branchCode: str(pick(r, 'branchcode')), message: str(pick(r, 'message')) };
    },
    async logout() {
      if (!token) return;
      try { await post('logout', {}); } catch { /* best effort */ }
      token = '';
    },
    async changePassword(oldPw, newPw) {
      const r = await post('changepwd', { oldpwd: String(oldPw), newpwd: String(newPw), confirmpwd: String(newPw) });
      if (!isOkCode(pick(r, 'errorcode'))) throw new BseError(`BSE: ${str(pick(r, 'message')) || `error ${str(pick(r, 'errorcode'))}`}`, 'changepwd');
      return true;
    },
    /** ORDER: one application (new / modify / cancel). Returns the parsed response. */
    async order(app) { return post('ipoorder', app); },
    /** ORDER: up to 100 applications. */
    async orderBulk(reqId, issueType, apps) { return post('ipoorderbulk', { reqid: str(reqId), issuetype: str(issueType), orderrequest: apps }); },
    /** MESSAGE: active issues (optionally one symbol / issue type). */
    async openIssues(symbol = '', issueType = '') { return rows(await post('openissue_new', { scripid: str(symbol).toUpperCase(), issuetype: str(issueType) })); },
    /** MESSAGE: status of up to 300 applications of one issue. */
    async appEnquiry(symbol, appNos) {
      return rows(await post('ipoappenquiry', { scripid: str(symbol).toUpperCase(), appno: appNos.map(str) })).map(mapAppStatus).filter((x) => x && x.appNo);
    },
    /** MESSAGE: allotment rows of one issue, optionally only some application numbers. */
    async allotment(symbol, appNos = []) {
      const body = { symbol: str(symbol).toUpperCase() };
      if (appNos.length) body.appno = appNos.map(str);
      return rows(await post('Allocationdownload_New', body)).map(mapAllotRow).filter(Boolean);
    },
    /** MESSAGE: allotment .zip of an issue (Buffer). issueType per Annexure-I (BB, FP, DBT …). */
    async allotmentFile(symbol, issueType) {
      return post('Allocationdownload', { scripid: str(symbol).toUpperCase(), issuetype: str(issueType) }, { binary: true });
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Orders (pure)
// ---------------------------------------------------------------------------------------------
export const DEFAULT_CATEGORY_CODES = Object.freeze({ retail: 'IND', hni: 'NOH', employee: 'EMP' });

/**
 * One application in BSE's ipoorder shape. bid: a broker_bids row joined with the client's name and
 * decrypted PAN; ipo: { symbol, cutoffPrice }; action: N | M | D. Only member UPI bids (doc: bank 8888,
 * location UPIIDL, asba_upiid 1). Throws for what BSE would reject anyway. Pure.
 */
export function buildOrder(bid, ipo, action, codes = DEFAULT_CATEGORY_CODES) {
  if (bid.pay_mode !== 'upi') throw new BseError('Only UPI applications can be sent to BSE (member ASBA needs the bank\'s RBI and location codes).', 'asba');
  if (!['N', 'M', 'D'].includes(action)) throw new BseError('Bad action', 'action');
  if (action !== 'N' && !str(bid.exch_ref)) throw new BseError('No BSE bid id to modify or cancel.', 'bidid');
  const cdsl = bid.dp_type === 'CDSL';
  const rate = bid.cutoff ? Number(ipo.cutoffPrice || bid.price) : Number(bid.price);
  return {
    scripid: str(ipo.symbol).toUpperCase(),
    applicationno: str(bid.app_no),
    category: (codes && codes[bid.category]) || DEFAULT_CATEGORY_CODES[bid.category] || 'IND',
    applicantname: str(bid.client_name).replace(/[^A-Za-z0-9 .&'-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50),
    depository: cdsl ? 'CDSL' : 'NSDL',
    dpid: cdsl ? '0' : str(bid.dp_id).toUpperCase(),
    clientbenfid: cdsl ? `${str(bid.dp_id)}${str(bid.dp_client_id)}` : str(bid.dp_client_id),
    chequereceivedflag: 'N',
    chequeamount: (Number(bid.qty) * rate).toFixed(2),
    panno: str(bid.pan).toUpperCase(),
    bankname: '8888',
    location: 'UPIIDL',
    accountnumber_upiid: str(bid.upi),
    ifsccode: '',
    referenceno: '',
    asba_upiid: '1',
    bids: [{
      bidid: action === 'N' ? '' : str(bid.exch_ref),
      quantity: String(bid.qty),
      rate: rate.toFixed(2),
      cuttoffflag: bid.cutoff ? '1' : '0',
      orderno: str(bid.app_no).slice(-16),
      actioncode: action,
    }],
  };
}

/** Reads BSE's ipoorder answer. → { ok, bidId, message, code }. Pure. */
export function readOrderResponse(r) {
  const first = Array.isArray(r) ? r[0] : r;
  const bid = (Array.isArray(pick(first, 'bids')) ? pick(first, 'bids') : [])[0];
  const topCode = pick(first, 'errorcode');
  const topMsg = str(pick(first, 'errormessage', 'statusmessage', 'message'));
  if (!isOkCode(topCode) && !bid) return { ok: false, bidId: '', message: topMsg || `error ${str(topCode)}`, code: str(topCode) };
  if (!bid) return { ok: false, bidId: '', message: topMsg || 'BSE sent no bid result.', code: '' };
  const ok = isOkCode(pick(bid, 'errorcode'));
  const m = str(pick(bid, 'message'));
  return { ok, bidId: str(pick(bid, 'bidid')) || (/bid id\s*(\d+)/i.exec(m) || [])[1] || '', message: m || topMsg, code: str(pick(bid, 'errorcode')) };
}
