// BSE iBBS connection (back office → Integrations → BSE iBBS) and the jobs that use it.
//
// Settings live in integration_settings (name 'bse'), like NSE: ids and switches in config; the password
// and the checksum key AES-256-GCM encrypted in secrets (key from PAN_ENC_KEY, purpose
// "integration:bse"). The back office only sees whether each secret is saved.
//
// Jobs (scheduler, one PM2 instance), all off until "Use BSE" is on and every credential is saved:
//   sendBids     every minute, 10:00–17:00 IST: partners' UPI applications → BSE ipoorder
//                queued → N (new) · submitted (modified at BSE) → M · cancel_requested → D
//                Only when "Send partners' bids to BSE" is on as well.
//   syncStatus   every 5 minutes, 10:00–20:00 IST: ipoappenquiry → DP verification + UPI mandate status
//   allotment    hourly at :05, 10:00–21:00 IST: Allocationdownload_New → allotted / not allotted
// Each can also be run from the back office.
import * as db from './db.js';
import * as panCrypto from './crypto-pan.js';
import { HttpError } from './http.js';
import { log } from './log.js';
import { todayIST, addDays } from './dates.js';
import { claimBids, finishBid, markUnknown, markChecked } from './bid-routing.js';
import {
  BSE_URLS, API_VERSION, PASSWORD_DAYS, DEFAULT_CATEGORY_CODES, bseSession, buildOrder, readOrderResponse,
  subStatusFrom, bsePasswordProblem, CHECKSUM_ROUNDS,
} from './bse.js';

const NAME = 'bse';
const PURPOSE = 'integration:bse';
const SECRET_KEYS = ['password', 'checksumKey'];
const MAX_SEND_PER_RUN = 50;

export const BSE_DEFAULTS = Object.freeze({
  enabled: false,            // master switch
  environment: 'production', // production | uat | custom
  orderBaseUrl: '',          // custom only: ORDER service base (bids)
  messageBaseUrl: '',        // custom only: MESSAGE service base (status, allotment, active issues)
  member: '',                // Membercode
  loginId: '',               // API login id
  ibbsId: '',                // iBBS id (BBSID on the setup sheet)
  sendBids: false,           // send partners' UPI applications to BSE
  fetchStatus: true,         // DP / UPI mandate status of applications at BSE
  fetchAllotment: true,      // allotment for applications at BSE
  hniCode: DEFAULT_CATEGORY_CODES.hni, // BSE category code used for HNI bids (confirm with BSE)
  testSymbol: '',            // optional: symbol the connection test also asks about
  checksumRounds: 0,         // checksum salt rounds; 0 = BSE's value for the environment (UAT 100000, live 1000)
});

const str = (v) => String(v ?? '').trim();
const bool = (v, d) => (v === undefined || v === null || v === '' ? d : v === true || v === 'true' || v === '1' || v === 1 || v === 'on');
const URL_RE = /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~\/-]*)?$/;

/** Checksum salt rounds for these settings. Pure. */
export const roundsFor = (c) => Number(c.checksumRounds) > 0 ? Number(c.checksumRounds) : (c.environment === 'uat' ? CHECKSUM_ROUNDS.uat : CHECKSUM_ROUNDS.production);

/** Base URLs of both services for these settings. Pure. */
export function urlsFor(c) {
  if (c.environment === 'custom') return { order: c.orderBaseUrl, message: c.messageBaseUrl };
  return BSE_URLS[c.environment] || BSE_URLS.production;
}

// ---------------------------------------------------------------------------------------------
// Pure: validation and the safe view
// ---------------------------------------------------------------------------------------------
export function validateBseInput(body, current = BSE_DEFAULTS) {
  const b = body && typeof body === 'object' ? body : {};
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
  const c = { ...BSE_DEFAULTS, ...current };
  const f = {};
  for (const k of ['enabled', 'sendBids', 'fetchStatus', 'fetchAllotment']) if (has(k)) c[k] = bool(b[k], BSE_DEFAULTS[k]);
  if (has('environment')) {
    const e = str(b.environment);
    if (!['production', 'uat', 'custom'].includes(e)) f.environment = 'Pick Production, UAT or Custom.';
    else c.environment = e;
  }
  for (const k of ['orderBaseUrl', 'messageBaseUrl']) {
    if (!has(k)) continue;
    const u = str(b[k]).replace(/\/+$/, '');
    if (u && !URL_RE.test(u)) f[k] = 'Enter a URL like https://uat.bseindia.in/ibbsapi/ibbsapiservice.svc';
    else c[k] = u;
  }
  if (c.environment === 'custom') {
    if (!c.orderBaseUrl && !f.orderBaseUrl) f.orderBaseUrl = 'Enter the bidding (order) API address.';
    if (!c.messageBaseUrl && !f.messageBaseUrl) f.messageBaseUrl = 'Enter the message API address.';
  }
  const id = (k, label, max, re) => {
    if (!has(k)) return;
    const v = str(b[k]);
    if (v && (v.length > max || !re.test(v))) f[k] = `${label}: up to ${max} letters or digits.`;
    else c[k] = v;
  };
  id('member', 'Member code', 10, /^[A-Za-z0-9_-]+$/);
  id('loginId', 'Login id', 15, /^[A-Za-z0-9._@-]+$/);
  id('ibbsId', 'iBBS id', 10, /^[A-Za-z0-9_-]+$/);
  if (has('hniCode')) {
    const v = str(b.hniCode).toUpperCase();
    if (!/^[A-Z]{2,5}$/.test(v)) f.hniCode = 'A BSE category code, 2 to 5 letters (e.g. NOH).';
    else c.hniCode = v;
  }
  if (has('testSymbol')) {
    const s = str(b.testSymbol).toUpperCase();
    if (s && !/^[A-Z0-9&_-]{1,12}$/.test(s)) f.testSymbol = 'Symbol: up to 12 letters or digits.';
    else c.testSymbol = s;
  }
  const secrets = {};
  if (has('password') && String(b.password ?? '')) {
    const p = String(b.password);
    if (p.length > 8 || /[\r\n]/.test(p)) f.password = 'BSE passwords are 8 characters.';
    else secrets.password = p;
  }
  if (has('checksumKey') && str(b.checksumKey)) {
    const k = str(b.checksumKey);
    if (k.length > 100 || /[\r\n]/.test(k)) f.checksumKey = 'The checksum key is the short text BSE gave (e.g. for UAT).';
    else secrets.checksumKey = k;
  }
  if (has('checksumRounds')) {
    const r = str(b.checksumRounds);
    const n = Number(r);
    if (r && (!Number.isInteger(n) || n < 1 || n > 1000000)) f.checksumRounds = 'A whole number, e.g. 1000 (live) or 100000 (UAT). Empty = BSE\'s value.';
    else c.checksumRounds = r ? n : 0;
  }
  const clear = { password: bool(b.clearPassword, false), checksumKey: bool(b.clearChecksumKey, false) };
  if (c.enabled && !Object.keys(f).length) {
    if (!c.member) f.member = 'Enter the member code to switch BSE on.';
    if (!c.loginId) f.loginId = 'Enter the login id to switch BSE on.';
    if (!c.ibbsId) f.ibbsId = 'Enter the iBBS id to switch BSE on.';
  }
  return { ok: Object.keys(f).length === 0, config: c, secrets, clear, fields: f };
}

export function passwordDaysLeft(changedAt, now = new Date()) {
  if (!changedAt) return null;
  const t = new Date(changedAt).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.floor((t + PASSWORD_DAYS * 86400000 - now.getTime()) / 86400000);
}

export function bseView(row, env = process.env) {
  const c = { ...BSE_DEFAULTS, ...(row?.config || {}) };
  const s = row?.secrets || {};
  const st = row?.status || {};
  const missing = [];
  if (!c.member) missing.push('Member code');
  if (!c.loginId) missing.push('Login id');
  if (!c.ibbsId) missing.push('iBBS id');
  if (!s.password) missing.push('Password');
  if (!s.checksumKey) missing.push('Checksum key');
  const urls = urlsFor(c);
  if (!urls.order || !urls.message) missing.push('API addresses');
  return {
    name: NAME,
    config: c,
    urls,
    defaults: { urls: BSE_URLS, apiVersion: API_VERSION, checksumRounds: CHECKSUM_ROUNDS },
    passwordSet: Boolean(s.password),
    checksumKeySet: Boolean(s.checksumKey),
    checksumRounds: roundsFor(c),
    ready: missing.length === 0,
    missing,
    active: c.enabled && missing.length === 0,
    encryption: panCrypto.keyStatus(env),
    lastTest: st.lastTest || null,
    lastSend: st.lastSend || null,
    lastStatus: st.lastStatus || null,
    lastAllotment: st.lastAllotment || null,
    passwordChangedAt: st.passwordChangedAt || null,
    passwordDaysLeft: passwordDaysLeft(st.passwordChangedAt),
    updatedAt: row?.updated_at || null,
    updatedBy: row?.updated_by || '',
  };
}

/** "IN301983" + "10920279" → "IN30198310920279"; CDSL 8+8 digits the same way. Pure. */
export const dematKey = (dpId, clientId) => (str(dpId) + str(clientId)).toUpperCase().replace(/\s+/g, '');

/** Allotment rows → bid changes (by application number, then demat). Pure. */
export function planAllotment(bids, rows) {
  const byApp = new Map(); const byDemat = new Map();
  for (const r of rows) {
    if (!r.ok) continue;
    if (r.appNo) byApp.set(r.appNo, r);
    const k = dematKey(r.dpId === '0' ? '' : r.dpId, r.clientId);
    if (k) byDemat.set(k, r);
  }
  const out = [];
  for (const b of bids) {
    if (['cancelled', 'rejected', 'cancel_requested'].includes(b.status)) continue;
    const r = byApp.get(b.appNo) || byDemat.get(dematKey(b.dpId, b.dpClientId));
    if (!r) continue;
    const status = r.allottedQty > 0 ? 'allotted' : 'not_allotted';
    if (status === b.status && r.allottedQty === b.allottedQty) continue;
    out.push({ id: b.id, status, allottedQty: r.allottedQty, orderNo: r.orderNo, appNo: r.appNo });
  }
  return out;
}


/** Status / message / history entry after BSE answered one order. Pure. */
export function afterOrder(action, res) {
  if (action === 'N') return res.ok
    ? { status: 'accepted', exchRef: res.bidId, subStatus: 'not_received', msg: res.message || 'Bid accepted by BSE', event: 'bse_accepted' }
    : { status: 'rejected', exchRef: '', subStatus: '', msg: `BSE: ${res.message || 'rejected'}`, event: 'bse_rejected' };
  if (action === 'M') return res.ok
    ? { status: 'accepted', exchRef: res.bidId || null, subStatus: null, msg: res.message || 'Change accepted by BSE', event: 'bse_modified' }
    : { status: 'accepted', exchRef: null, subStatus: null, msg: `Change not accepted by BSE: ${res.message || 'rejected'}`, event: 'bse_modify_rejected' };
  return res.ok
    ? { status: 'cancelled', exchRef: null, subStatus: null, msg: res.message || 'Cancelled at BSE', event: 'bse_cancelled' }
    : { status: 'accepted', exchRef: null, subStatus: null, msg: `Cancel not accepted by BSE: ${res.message || 'rejected'}`, event: 'bse_cancel_rejected' };
}

/** IST clock helpers. Pure. */
function ist(at) { const d = new Date(at.getTime() + 330 * 60000); return { h: d.getUTCHours(), m: d.getUTCMinutes(), dow: d.getUTCDay() }; }
export const isSendWindow = (at = new Date()) => { const t = ist(at); return t.dow >= 1 && t.dow <= 5 && t.h >= 10 && t.h < 17; };
export const isStatusSlot = (at = new Date()) => { const t = ist(at); return t.m % 5 === 2 && t.h >= 10 && t.h < 20; };
export const isAllotmentSlot = (at = new Date()) => { const t = ist(at); return t.m === 5 && t.h >= 10 && t.h <= 21; };

// ---------------------------------------------------------------------------------------------
// DB
// ---------------------------------------------------------------------------------------------
async function loadRow(q = db) {
  const r = await q.query('SELECT name, config, secrets, status, updated_at, updated_by FROM integration_settings WHERE name = $1', [NAME]);
  return r.rows[0] || null;
}

async function writeRow(row, actor, q = db) {
  await q.query(
    `INSERT INTO integration_settings (name, config, secrets, status, updated_at, updated_by) VALUES ($1, $2, $3, $4, now(), $5)
     ON CONFLICT (name) DO UPDATE SET config = EXCLUDED.config, secrets = EXCLUDED.secrets, status = EXCLUDED.status, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [NAME, row.config || {}, row.secrets || {}, row.status || {}, String(actor || '').slice(0, 120)],
  );
}

const setStatus = (patch) => db.query('UPDATE integration_settings SET status = status || $2::jsonb WHERE name = $1', [NAME, patch]);
const auditRow = (actor, action, detail) => db.query('INSERT INTO audit_log (actor, action, target, detail) VALUES ($1, $2, $3, $4)', [String(actor || 'admin').slice(0, 120), action, NAME, String(detail).slice(0, 500)]);

export async function loadBseConfig(env = process.env) {
  let row;
  try { row = await loadRow(); } catch (err) {
    if (err && err.code === '42P01') return null;
    throw err;
  }
  if (!row) return null;
  const out = { ...BSE_DEFAULTS, ...(row.config || {}) };
  for (const k of SECRET_KEYS) {
    out[k] = '';
    if (!row.secrets?.[k]) continue;
    try { out[k] = panCrypto.decrypt(row.secrets[k], PURPOSE, env); } catch (err) {
      log.warn('BSE secret could not be decrypted (PAN_ENC_KEY changed?)', { key: k, err: err.code || 'decrypt failed' });
    }
  }
  return out;
}

const isReady = (cfg) => Boolean(cfg && cfg.member && cfg.loginId && cfg.ibbsId && cfg.password && cfg.checksumKey && urlsFor(cfg).order && urlsFor(cfg).message);

export async function getBse(env = process.env) {
  return bseView(await loadRow(), env);
}

/** PUT <crm>/api/integrations/bse */
export async function saveBse(body, actor, env = process.env) {
  return db.tx(async (q) => {
    const row = (await loadRow(q)) || { config: {}, secrets: {}, status: {} };
    const v = validateBseInput(body, row.config);
    if (!v.ok) throw new HttpError(400, 'Please fix the highlighted fields.', v.fields);
    if (Object.keys(v.secrets).length && !panCrypto.isKeyConfigured(env) && env.NODE_ENV !== 'test') {
      throw new HttpError(503, 'PAN_ENC_KEY is not set on the server, so secrets cannot be stored safely.');
    }
    const secrets = { ...(row.secrets || {}) };
    for (const [k, val] of Object.entries(v.secrets)) secrets[k] = panCrypto.encrypt(val, PURPOSE, env);
    for (const [k, on] of Object.entries(v.clear)) if (on) delete secrets[k];
    const status = { ...(row.status || {}) };
    if (v.secrets.password) { delete status.lastTest; status.passwordChangedAt = status.passwordChangedAt || null; }
    const changed = Object.keys(v.config).filter((k) => JSON.stringify(v.config[k]) !== JSON.stringify((row.config || {})[k] ?? BSE_DEFAULTS[k]));
    const secretNote = [...Object.keys(v.secrets).map((k) => `${k} updated`), ...Object.entries(v.clear).filter(([, on]) => on).map(([k]) => `${k} removed`)];
    await writeRow({ config: v.config, secrets, status }, actor, q);
    await q.query('INSERT INTO audit_log (actor, action, target, detail) VALUES ($1, $2, $3, $4)', [
      String(actor || 'admin').slice(0, 120), 'integration_update', NAME,
      [...changed.map((k) => `${k}${['enabled', 'sendBids'].includes(k) ? `=${v.config[k]}` : ''}`), ...secretNote].join(', ').slice(0, 500) || 'no changes',
    ]);
    return bseView(await loadRow(q), env);
  });
}

function sessionFor(cfg, service, fetchImpl) {
  return bseSession({
    baseUrl: urlsFor(cfg)[service], apiVersion: API_VERSION, member: cfg.member, loginId: cfg.loginId,
    password: cfg.password, ibbsId: cfg.ibbsId, checksumKey: cfg.checksumKey, checksumRounds: roundsFor(cfg),
  }, { fetchImpl });
}

async function readyConfig(env) {
  const cfg = await loadBseConfig(env);
  if (!isReady(cfg)) throw new HttpError(400, 'Save the member code, login id, iBBS id, password and checksum key first.');
  return cfg;
}

/** POST <crm>/api/integrations/bse/test — both services: login, read something harmless, logout. */
export async function testBse(body, actor, env = process.env, { fetchImpl = fetch } = {}) {
  const cfg = await readyConfig(env);
  const symbol = str(body?.symbol || cfg.testSymbol).toUpperCase();
  const steps = [];
  const step = async (label, fn) => {
    const t0 = Date.now();
    try { steps.push({ label, ok: true, detail: (await fn()) || '', ms: Date.now() - t0 }); return true; } catch (err) {
      steps.push({ label, ok: false, detail: String(err.message || err).slice(0, 300), ms: Date.now() - t0 });
      return false;
    }
  };
  let order; let msg;
  try { order = sessionFor(cfg, 'order', fetchImpl); msg = sessionFor(cfg, 'message', fetchImpl); } catch (err) { throw new HttpError(400, err.message); }
  if (await step('Bidding API login', async () => { const r = await order.login(); return `Logged in${r.branchCode ? `, branch ${r.branchCode}` : ''}`; })) {
    await step('Bidding API logout', async () => { await order.logout(); return 'Session closed'; });
  }
  if (await step('Message API login', async () => { await msg.login(); return 'Logged in'; })) {
    await step('Active issues', async () => {
      const rows = (await msg.openIssues()).filter((r) => r && r.symbol);
      const syms = [...new Set(rows.map((r) => String(r.symbol).toUpperCase()))];
      return `${syms.length} issue${syms.length === 1 ? '' : 's'} open for bidding${syms.length ? `: ${syms.slice(0, 6).join(', ')}` : ''}`;
    });
    if (symbol && /^[A-Z0-9&_-]{1,12}$/.test(symbol)) {
      await step(`Allotment for ${symbol}`, async () => { const rows = await msg.allotment(symbol); return `${rows.filter((r) => r.ok).length} application(s)`; });
    }
    await msg.logout();
  }
  const ok = steps.every((x) => x.ok !== false);
  const lastTest = { at: new Date().toISOString(), ok, steps };
  await setStatus({ lastTest });
  await auditRow(actor, 'integration_test', steps.map((x) => `${x.label}: ${x.ok === false ? 'failed' : 'ok'}`).join(' · '));
  return lastTest;
}

/** POST <crm>/api/integrations/bse/password { newPassword } — changes it at BSE; saves only if BSE accepts. */
export async function changeBsePassword(body, actor, env = process.env, { fetchImpl = fetch } = {}) {
  const np = String(body?.newPassword ?? '');
  const problem = bsePasswordProblem(np);
  if (problem) throw new HttpError(400, problem, { newPassword: problem });
  const cfg = await readyConfig(env);
  if (np === cfg.password) throw new HttpError(400, 'The new password must be different.', { newPassword: 'The new password must be different.' });
  let s;
  try { s = sessionFor(cfg, 'order', fetchImpl); } catch (err) { throw new HttpError(400, err.message); }
  try {
    try { await s.login(); } catch (err) { if (err.code !== 'passwordExpired') throw err; }
    await s.changePassword(cfg.password, np);
  } catch (err) {
    await auditRow(actor, 'integration_password', `failed: ${String(err.message).slice(0, 300)}`);
    throw new HttpError(502, `BSE did not accept the change: ${err.message}`);
  } finally {
    await s.logout();
  }
  await db.tx(async (q) => {
    const row = await loadRow(q);
    const secrets = { ...(row?.secrets || {}), password: panCrypto.encrypt(np, PURPOSE, env) };
    await writeRow({ config: row?.config || {}, secrets, status: { ...(row?.status || {}), passwordChangedAt: new Date().toISOString() } }, actor, q);
    await q.query('INSERT INTO audit_log (actor, action, target, detail) VALUES ($1, $2, $3, $4)', [String(actor || 'admin').slice(0, 120), 'integration_password', NAME, 'changed at BSE and saved']);
  });
  return getBse(env);
}

const symbolOf = (details) => str(details?.bseSymbol || details?.nseSymbol).toUpperCase();
const histJson = (event, by, extra = {}) => JSON.stringify([{ at: new Date().toISOString(), action: event, by, source: 'BSE', ...extra }]);

// ---------------------------------------------------------------------------------------------
// Sending bids (through the shared outbox, lib/bid-routing.js)
// ---------------------------------------------------------------------------------------------
/** Values before the last partner modification (from history), to restore after BSE refuses it. Pure. */
export function valuesBeforeModify(b) {
  const h = [...(b.history || [])].reverse().find((x) => x.action === 'modified' && x.from);
  if (!h) return null;
  const f = h.from;
  const price = Number(f.price ?? b.price); const qty = Number(f.qty ?? b.qty);
  return { qty, price, cutoff: f.cutoff ?? b.cutoff, category: f.category ?? b.category, amount: qty * price };
}

/** Sends pending BSE applications. → { at, trigger, sent, accepted, rejected, errors[] } | null */
export async function sendBids(env = process.env, { fetchImpl = fetch, trigger = 'scheduled', actor = 'system:bse' } = {}) {
  const cfg = await loadBseConfig(env);
  if (!isReady(cfg) || !cfg.enabled || !cfg.sendBids) return null;
  const bids = await claimBids('BSE', { today: todayIST(env), limit: MAX_SEND_PER_RUN });
  if (!bids.length) return null;
  const out = { at: new Date().toISOString(), trigger, sent: 0, accepted: 0, rejected: 0, errors: [] };
  const codes = { ...DEFAULT_CATEGORY_CODES, hni: cfg.hniCode || DEFAULT_CATEGORY_CODES.hni };
  const order = sessionFor(cfg, 'order', fetchImpl);
  let msg = null;
  const pending = new Set(bids.map((b) => b.id)); // claims still to end
  const done = async (id, patch) => { pending.delete(id); await finishBid(id, patch); };
  try {
    await order.login();
    for (const b of bids) {
      const action = b.action;
      const symbol = symbolOf(b.details);
      if (!action || !symbol) {
        await done(b.id, { msg: symbol ? null : 'The IPO has no BSE / NSE symbol' });
        if (!symbol) out.errors.push(`${b.app_no}: the IPO has no BSE / NSE symbol`);
        continue;
      }
      // An earlier send got no answer: ask BSE first so nothing is entered twice.
      if (b.unknown) {
        try {
          if (!msg) { msg = sessionFor(cfg, 'message', fetchImpl); await msg.login(); }
          const [found] = await msg.appEnquiry(symbol, [b.app_no]);
          const live = found && found.bids.find((x) => x.status !== 'D');
          if (action === 'N' && live) {
            await done(b.id, { status: 'accepted', exchRef: live.bidId, subStatus: subStatusFrom(found, b.pay_mode), msg: 'Found at BSE', history: { action: 'bse_accepted', by: actor, source: 'BSE', bidId: live.bidId } });
            out.accepted++; continue;
          }
          if (action === 'D' && !live) {
            await done(b.id, { status: 'cancelled', msg: 'Cancelled at BSE', history: { action: 'bse_cancelled', by: actor, source: 'BSE' } });
            out.accepted++; continue;
          }
          // N not found / D still live / M: safe to (re)send below. (A modify is idempotent.)
        } catch (err) {
          await markUnknown(b.id, `Waiting for BSE: ${err.message}`, actor, { source: 'BSE' }); pending.delete(b.id);
          out.errors.push(`${b.app_no}: ${err.message}`); continue;
        }
      }
      let pan = '';
      try { pan = panCrypto.decryptPan(b.pan_enc, env); } catch { await done(b.id, { msg: 'PAN could not be read' }); out.errors.push(`${b.app_no}: PAN could not be read`); continue; }
      let body;
      try { body = buildOrder({ ...b, pan }, { symbol, cutoffPrice: b.price_high }, action, codes); } catch (err) {
        await done(b.id, { msg: err.message }); out.errors.push(`${b.app_no}: ${err.message}`); continue;
      }
      let res;
      try {
        res = readOrderResponse(await order.order(body));
      } catch (err) {
        if (['timeout', 'network', 'http'].includes(err.code)) {
          await markUnknown(b.id, `Waiting for BSE: ${err.message}`, actor, { source: 'BSE', actionCode: action }); pending.delete(b.id);
          out.errors.push(`${b.app_no}: ${err.message}`);
          break; // BSE is not answering: stop this run
        }
        await done(b.id, { msg: `BSE: ${err.message}` });
        out.errors.push(`${b.app_no}: ${err.message}`);
        if (['e95', 'e97', 'e94'].includes(err.code)) break;
        continue;
      }
      out.sent++;
      const n = afterOrder(action, res);
      const failed = n.status === 'rejected' || /not accepted/.test(n.msg);
      if (failed) out.rejected++; else out.accepted++;
      const patch = { status: n.status, exchRef: n.exchRef, subStatus: n.subStatus, msg: n.msg, history: { action: n.event, by: actor, source: 'BSE', actionCode: action, bidId: res.bidId || undefined, code: res.code || undefined } };
      if (action === 'M' && failed) Object.assign(patch, valuesBeforeModify(b) || {});
      await done(b.id, patch);
    }
  } catch (err) {
    out.errors.push(err.message);
  } finally {
    for (const id of pending) await finishBid(id, {}).catch(() => {}); // never leave a claim behind
    await order.logout();
    if (msg) await msg.logout();
  }
  out.errors = out.errors.slice(0, 20);
  await setStatus({ lastSend: out });
  if (out.sent || out.errors.length) log.info('BSE bids sent', { sent: out.sent, accepted: out.accepted, rejected: out.rejected, errors: out.errors.length });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Status (DP verification + UPI mandate)
// ---------------------------------------------------------------------------------------------
export async function syncStatus(env = process.env, { fetchImpl = fetch, trigger = 'scheduled' } = {}) {
  const cfg = await loadBseConfig(env);
  if (!isReady(cfg) || !cfg.enabled || cfg.fetchStatus === false) return null;
  const t = todayIST(env);
  const rows = (await db.query(
    `SELECT b.id, b.app_no, b.pay_mode, b.sub_status, b.exch_ref, i.details
       FROM broker_bids b JOIN ipos i ON i.id = b.ipo_id
      WHERE b.exchange = 'BSE' AND b.status IN ('accepted','submitted') AND b.exch_ref <> '' AND i.open_date <= $1 AND i.close_date >= $2`,
    [t, addDays(t, -2)],
  )).rows;
  if (!rows.length) return null;
  const bySym = new Map();
  for (const r of rows) { const s = symbolOf(r.details); if (s) (bySym.get(s) || bySym.set(s, []).get(s)).push(r); }
  const out = { at: new Date().toISOString(), trigger, checked: 0, updated: 0, errors: [] };
  const msg = sessionFor(cfg, 'message', fetchImpl);
  try {
    await msg.login();
    for (const [sym, list] of bySym) {
      for (let i = 0; i < list.length; i += 300) {
        const chunk = list.slice(i, i + 300);
        let res;
        try { res = await msg.appEnquiry(sym, chunk.map((r) => r.app_no)); } catch (err) { out.errors.push(`${sym}: ${err.message}`); continue; }
        await markChecked(chunk.map((r) => r.id));
        const byApp = new Map(res.map((x) => [x.appNo, x]));
        for (const r of chunk) {
          const s = byApp.get(r.app_no);
          out.checked++;
          if (!s) continue;
          const sub = subStatusFrom(s, r.pay_mode);
          if (sub === r.sub_status) continue;
          const note = s.dpStatus === 'R' ? `DP: ${s.dpRemarks || 'rejected'}` : (s.reason || '').slice(0, 200);
          await db.query(`UPDATE broker_bids SET sub_status=$2, exch_msg = CASE WHEN $3 = '' THEN exch_msg ELSE $3 END, history = history || $4::jsonb, updated_at=now() WHERE id=$1`,
            [r.id, sub, note, histJson('bse_status', 'system:bse', { subStatus: sub, dp: s.dpStatus || undefined, upi: s.payStatus || undefined })]);
          out.updated++;
        }
      }
    }
  } catch (err) {
    out.errors.push(err.message);
  } finally {
    await msg.logout();
  }
  out.errors = out.errors.slice(0, 20);
  await setStatus({ lastStatus: out });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Allotment
// ---------------------------------------------------------------------------------------------
async function applyAllotmentFor(session, ipo, actor) {
  const symbol = symbolOf(ipo.details);
  if (!symbol) return { ipo: ipo.name, symbol: '', rows: 0, updated: 0, skipped: 'no BSE / NSE symbol on the IPO' };
  const rows = await session.allotment(symbol);
  const bids = (await db.query(
    `SELECT id, app_no, dp_id, dp_client_id, status, allotted_qty FROM broker_bids WHERE ipo_id = $1 AND exchange = 'BSE' AND status NOT IN ('cancelled','rejected','cancel_requested')`,
    [ipo.id],
  )).rows.map((r) => ({ id: r.id, appNo: r.app_no, dpId: r.dp_id, dpClientId: r.dp_client_id, status: r.status, allottedQty: r.allotted_qty }));
  const plan = planAllotment(bids, rows);
  for (const p of plan) {
    await db.query(
      `UPDATE broker_bids SET status = $2, allotted_qty = $3, exch_msg = $4, history = history || $5::jsonb, updated_at = now() WHERE id = $1`,
      [p.id, p.status, p.allottedQty, p.status === 'allotted' ? `Allotted ${p.allottedQty} (BSE)` : 'Not allotted (BSE)', histJson(p.status, actor, { allottedQty: p.allottedQty, bseAppNo: p.appNo || undefined })],
    );
  }
  return { ipo: ipo.name, symbol, rows: rows.length, updated: plan.length };
}

async function ipoRows(where, params) {
  return (await db.query(`SELECT id, name, details, allot_date::text AS allot FROM ipos WHERE ${where}`, params)).rows;
}

async function recentAllotmentIpos(env) {
  const t = todayIST(env);
  return ipoRows(
    `allot_date BETWEEN $1 AND $2 AND EXISTS (SELECT 1 FROM broker_bids b WHERE b.ipo_id = ipos.id AND b.exchange = 'BSE' AND b.status NOT IN ('cancelled','rejected','cancel_requested','allotted','not_allotted'))`,
    [addDays(t, -7), t],
  );
}

async function runAllotment(cfg, ipos, actor, trigger, fetchImpl) {
  const s = sessionFor(cfg, 'message', fetchImpl);
  const results = [];
  try {
    await s.login();
    for (const i of ipos) {
      try { results.push(await applyAllotmentFor(s, i, actor)); } catch (err) { results.push({ ipo: i.name, symbol: symbolOf(i.details), error: String(err.message).slice(0, 200) }); }
    }
  } catch (err) {
    results.push({ ipo: '-', error: String(err.message).slice(0, 200) });
  } finally {
    await s.logout();
  }
  const lastAllotment = { at: new Date().toISOString(), trigger, results };
  await setStatus({ lastAllotment });
  return lastAllotment;
}

/** POST <crm>/api/integrations/bse/allotment { ipoId? } */
export async function fetchAllotmentNow(body, actor, env = process.env, { fetchImpl = fetch } = {}) {
  const cfg = await readyConfig(env);
  const ipoId = str(body?.ipoId);
  const ipos = ipoId ? await ipoRows('id = $1', [ipoId]) : await recentAllotmentIpos(env);
  if (!ipos.length) throw new HttpError(404, ipoId ? 'IPO not found.' : 'No IPO with allotment in the last 7 days has applications waiting.');
  const r = await runAllotment(cfg, ipos, `admin:${actor}`, 'manual', fetchImpl);
  await auditRow(actor, 'integration_allotment', r.results.map((x) => `${x.ipo}: ${x.error ? 'failed' : `${x.updated} updated`}`).join(' · '));
  return r;
}

/** POST <crm>/api/integrations/bse/send — send pending applications now (needs "Send partners' bids"). */
export async function sendBidsNow(actor, env = process.env, { fetchImpl = fetch } = {}) {
  const cfg = await readyConfig(env);
  if (!cfg.enabled || !cfg.sendBids) throw new HttpError(409, 'Switch on "Use BSE" and "Send partners\' bids to BSE" first.');
  const r = await sendBids(env, { fetchImpl, trigger: 'manual', actor: `admin:${actor}` });
  if (r) await auditRow(actor, 'integration_send', `${r.sent} sent, ${r.accepted} accepted, ${r.rejected} rejected${r.errors.length ? `, ${r.errors.length} errors` : ''}`);
  return r || { at: new Date().toISOString(), trigger: 'manual', sent: 0, accepted: 0, rejected: 0, errors: [], note: 'Nothing waiting to be sent.' };
}

/** POST <crm>/api/integrations/bse/status — refresh DP / UPI status now. */
export async function syncStatusNow(actor, env = process.env, { fetchImpl = fetch } = {}) {
  await readyConfig(env);
  const r = await syncStatus(env, { fetchImpl, trigger: 'manual' });
  return r || { at: new Date().toISOString(), trigger: 'manual', checked: 0, updated: 0, errors: [], note: 'No application at BSE to check (or BSE / status updates are off).' };
}

/** GET-like: POST <crm>/api/integrations/bse/allotment-file { symbol, issueType } → { name, buffer } */
export async function allotmentFile(symbol, issueType, actor, env = process.env, { fetchImpl = fetch } = {}) {
  const sym = str(symbol).toUpperCase();
  const it = str(issueType).toUpperCase();
  const f = {};
  if (!/^[A-Z0-9&_-]{1,12}$/.test(sym)) f.symbol = 'Symbol: up to 12 letters or digits.';
  if (!/^[A-Z-]{2,10}$/.test(it)) f.issueType = 'Issue type, e.g. BB (book building), FP (fixed price), DBT (debt).';
  if (Object.keys(f).length) throw new HttpError(400, 'Please fix the highlighted fields.', f);
  const cfg = await readyConfig(env);
  const s = sessionFor(cfg, 'message', fetchImpl);
  try {
    await s.login();
    const buffer = await s.allotmentFile(sym, it);
    await auditRow(actor, 'integration_allotment', `allotment file ${sym} (${buffer.length} bytes)`);
    return { name: `bse-allotment-${sym.replace(/[^A-Z0-9_-]/g, '')}.zip`, buffer };
  } catch (err) {
    throw new HttpError(502, err.message);
  } finally {
    await s.logout();
  }
}

/** Scheduler entry (every minute). */
export async function bseTick(env = process.env, { fetchImpl = fetch, at = new Date() } = {}) {
  const cfg = await loadBseConfig(env);
  if (!isReady(cfg) || !cfg.enabled) return;
  if (cfg.sendBids && isSendWindow(at)) await sendBids(env, { fetchImpl });
  if (cfg.fetchStatus !== false && isStatusSlot(at)) await syncStatus(env, { fetchImpl });
  if (cfg.fetchAllotment !== false && isAllotmentSlot(at)) {
    const ipos = await recentAllotmentIpos(env);
    if (ipos.length) {
      const r = await runAllotment(cfg, ipos, 'system:bse', 'scheduled', fetchImpl);
      log.info('BSE allotment fetch', { results: r.results.map((x) => ({ ipo: x.ipo, updated: x.updated, error: x.error })) });
    }
  }
}
