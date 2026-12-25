// BSE iBBS connection settings (back office → Integrations → BSE) and the allotment fetch.
//
// Same storage as NSE (lib/integrations.js): one row in integration_settings, name 'bse'. Ids and URLs in
// config, the password AES-256-GCM encrypted in secrets (key from PAN_ENC_KEY, purpose
// "integration:bse"). The back office only ever sees whether a password is saved.
//
// What it does today (see lib/bse.js for the API):
//   - Test connection: login, and optionally the allotment of one symbol.
//   - Allotment: for IPOs whose allotment date has come, fetch BSE's allotment rows for the member and
//     update the partners' applications (broker_bids) to allotted / not allotted, with the allotted qty.
//     Matched by application number, then by demat account (DP id + client id).
//   - Allotment file: the .zip BSE makes for an issue, downloadable from the back office.
// Bid placement is not built: the bidding calls are not in the pages BSE sent.
import * as db from './db.js';
import * as panCrypto from './crypto-pan.js';
import { HttpError } from './http.js';
import { log } from './log.js';
import { todayIST, addDays } from './dates.js';
import { bseSession } from './bse.js';

const NAME = 'bse';
const PURPOSE = 'integration:bse';

export const BSE_DEFAULTS = Object.freeze({
  enabled: false,          // master switch for scheduled allotment fetches
  environment: 'production', // production | uat (label; both use the base URL below)
  baseUrl: '',             // from BSE / JM Financial, without the version
  apiVersion: 'v1',
  member: '',              // MEMBERCODE
  loginId: '',             // API login id
  ibbsId: '',              // BBS ID from the iBBS setup sheet
  fetchAllotment: true,    // scheduled allotment updates for partners' applications
  testSymbol: '',          // optional: symbol whose allotment the connection test reads
});

const str = (v) => String(v ?? '').trim();
const bool = (v, d) => (v === undefined || v === null || v === '' ? d : v === true || v === 'true' || v === '1' || v === 1 || v === 'on');

// ---------------------------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------------------------
export function validateBseInput(body, current = BSE_DEFAULTS) {
  const b = body && typeof body === 'object' ? body : {};
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
  const c = { ...BSE_DEFAULTS, ...current };
  const f = {};
  for (const k of ['enabled', 'fetchAllotment']) if (has(k)) c[k] = bool(b[k], BSE_DEFAULTS[k]);
  if (has('environment')) {
    const e = str(b.environment);
    if (!['production', 'uat'].includes(e)) f.environment = 'Pick Production or UAT.';
    else c.environment = e;
  }
  if (has('baseUrl')) {
    const u = str(b.baseUrl).replace(/\/+$/, '');
    if (u && !/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~\/-]*)?$/.test(u)) f.baseUrl = 'Enter a URL like https://example.bseindia.com/api';
    else if (u.startsWith('http://') && c.environment === 'production') f.baseUrl = 'Use https:// for production.';
    else c.baseUrl = u;
  }
  if (has('apiVersion')) {
    const v = str(b.apiVersion).replace(/^\/+|\/+$/g, '');
    if (v && !/^[A-Za-z0-9._-]{1,20}$/.test(v)) f.apiVersion = 'Like v1 (letters, digits, dots).';
    else c.apiVersion = v;
  }
  const id = (k, label, max, re) => {
    if (!has(k)) return;
    const v = str(b[k]);
    if (v && (v.length > max || !re.test(v))) f[k] = `${label}: up to ${max} letters or digits.`;
    else c[k] = v;
  };
  id('member', 'Member code', 10, /^[A-Za-z0-9_-]+$/);
  id('loginId', 'Login id', 30, /^[A-Za-z0-9._@-]+$/);
  id('ibbsId', 'iBBS id', 20, /^[A-Za-z0-9_-]+$/);
  if (has('testSymbol')) {
    const s = str(b.testSymbol).toUpperCase();
    if (s && !/^[A-Z0-9&_-]{1,12}$/.test(s)) f.testSymbol = 'Symbol: up to 12 letters or digits.';
    else c.testSymbol = s;
  }
  const secrets = {};
  if (has('password')) {
    const v = String(b.password ?? '');
    if (v && (v.length > 64 || /[\r\n]/.test(v))) f.password = 'Password is too long.';
    else if (v) secrets.password = v;
  }
  const clear = { password: bool(b.clearPassword, false) };
  if (c.enabled && !Object.keys(f).length) {
    if (!c.baseUrl) f.baseUrl = 'Enter the base URL to switch BSE on.';
    if (!c.member) f.member = 'Enter the member code to switch BSE on.';
    if (!c.loginId) f.loginId = 'Enter the login id to switch BSE on.';
  }
  return { ok: Object.keys(f).length === 0, config: c, secrets, clear, fields: f };
}

export function bseView(row, env = process.env) {
  const c = { ...BSE_DEFAULTS, ...(row?.config || {}) };
  const s = row?.secrets || {};
  const st = row?.status || {};
  const missing = [];
  if (!c.baseUrl) missing.push('Base URL');
  if (!c.member) missing.push('Member code');
  if (!c.loginId) missing.push('Login id');
  if (!s.password) missing.push('Password');
  return {
    name: NAME,
    config: c,
    passwordSet: Boolean(s.password),
    ready: missing.length === 0,
    missing,
    active: c.enabled && missing.length === 0,
    encryption: panCrypto.keyStatus(env),
    lastTest: st.lastTest || null,
    lastAllotment: st.lastAllotment || null,
    updatedAt: row?.updated_at || null,
    updatedBy: row?.updated_by || '',
  };
}

/** "IN301983" + "10920279" → "IN30198310920279"; CDSL 8+8 digits the same way. Pure. */
export const dematKey = (dpId, clientId) => (str(dpId) + str(clientId)).toUpperCase().replace(/\s+/g, '');

/**
 * Decides what each bid becomes from BSE's allotment rows. bids: [{ id, appNo, dpId, dpClientId,
 * status, allottedQty }], rows: mapAllotRow output. → [{ id, status, allottedQty, orderNo, appNo }]
 * only for bids that change. Pure.
 */
export function planAllotment(bids, rows) {
  const byApp = new Map(); const byDemat = new Map();
  for (const r of rows) {
    if (!r.ok) continue;
    if (r.appNo) byApp.set(r.appNo, r);
    const k = dematKey(r.dpId, r.clientId);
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
  let password = '';
  if (row.secrets?.password) {
    try { password = panCrypto.decrypt(row.secrets.password, PURPOSE, env); } catch (err) {
      log.warn('BSE password could not be decrypted (PAN_ENC_KEY changed?)', { err: err.code || 'decrypt failed' });
    }
  }
  return { ...BSE_DEFAULTS, ...(row.config || {}), password };
}

export async function getBse(env = process.env) {
  return bseView(await loadRow(), env);
}

/** PUT <crm>/api/integrations/bse */
export async function saveBse(body, actor, env = process.env) {
  return db.tx(async (q) => {
    const row = (await loadRow(q)) || { config: {}, secrets: {}, status: {} };
    const v = validateBseInput(body, row.config);
    if (!v.ok) throw new HttpError(400, 'Please fix the highlighted fields.', v.fields);
    const secrets = { ...(row.secrets || {}) };
    if (v.secrets.password && !panCrypto.isKeyConfigured(env) && env.NODE_ENV !== 'test') {
      throw new HttpError(503, 'PAN_ENC_KEY is not set on the server, so passwords cannot be stored safely.');
    }
    if (v.secrets.password) secrets.password = panCrypto.encrypt(v.secrets.password, PURPOSE, env);
    if (v.clear.password) delete secrets.password;
    const status = { ...(row.status || {}) };
    if (v.secrets.password) delete status.lastTest;
    const changed = Object.keys(v.config).filter((k) => JSON.stringify(v.config[k]) !== JSON.stringify((row.config || {})[k] ?? BSE_DEFAULTS[k]));
    await writeRow({ config: v.config, secrets, status }, actor, q);
    await q.query('INSERT INTO audit_log (actor, action, target, detail) VALUES ($1, $2, $3, $4)', [
      String(actor || 'admin').slice(0, 120), 'integration_update', NAME,
      [...changed.map((k) => `${k}${k === 'enabled' ? `=${v.config.enabled}` : ''}`), ...(v.secrets.password ? ['password updated'] : []), ...(v.clear.password ? ['password removed'] : [])].join(', ').slice(0, 500) || 'no changes',
    ]);
    return bseView(await loadRow(q), env);
  });
}

function sessionFor(cfg, fetchImpl) {
  return bseSession({ baseUrl: cfg.baseUrl, apiVersion: cfg.apiVersion, member: cfg.member, loginId: cfg.loginId, password: cfg.password, ibbsId: cfg.ibbsId }, { fetchImpl });
}

async function readyConfig(env) {
  const cfg = await loadBseConfig(env);
  if (!cfg || !cfg.baseUrl || !cfg.member || !cfg.loginId || !cfg.password) throw new HttpError(400, 'Save the base URL, member code, login id and password first.');
  return cfg;
}

/** POST <crm>/api/integrations/bse/test { symbol? } — login, then (if a symbol is known) one allotment read. */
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
  const s = sessionFor(cfg, fetchImpl);
  if (await step('Login', async () => { const r = await s.login(); return r.message || 'Logged in, token received'; })) {
    if (symbol && /^[A-Z0-9&_-]{1,12}$/.test(symbol)) {
      await step(`Allotment for ${symbol}`, async () => {
        const rows = await s.allotment(symbol);
        const ok = rows.filter((r) => r.ok);
        return `${ok.length} application${ok.length === 1 ? '' : 's'}${rows.length !== ok.length ? `, ${rows.length - ok.length} with errors (${rows.find((r) => !r.ok)?.message || 'no message'})` : ''}`;
      });
    } else steps.push({ label: 'Allotment', ok: null, detail: 'Skipped: enter a test symbol to also try the allotment call', ms: 0 });
  }
  const ok = steps.every((x) => x.ok !== false);
  const lastTest = { at: new Date().toISOString(), ok, steps };
  await setStatus({ lastTest });
  await auditRow(actor, 'integration_test', steps.map((x) => `${x.label}: ${x.ok === false ? 'failed' : x.ok ? 'ok' : 'skipped'}`).join(' · '));
  return lastTest;
}

const symbolOf = (ipo) => str(ipo.details?.bseSymbol || ipo.details?.nseSymbol).toUpperCase();

/** Updates partners' applications for one IPO from BSE's allotment rows. → { ipo, symbol, rows, updated } */
async function applyAllotmentFor(session, ipo, actor) {
  const symbol = symbolOf(ipo);
  if (!symbol) return { ipo: ipo.name, symbol: '', rows: 0, updated: 0, skipped: 'no BSE / NSE symbol on the IPO' };
  const rows = await session.allotment(symbol);
  const bids = (await db.query(
    `SELECT id, app_no, dp_id, dp_client_id, status, allotted_qty FROM broker_bids WHERE ipo_id = $1 AND status NOT IN ('cancelled','rejected','cancel_requested')`,
    [ipo.id],
  )).rows.map((r) => ({ id: r.id, appNo: r.app_no, dpId: r.dp_id, dpClientId: r.dp_client_id, status: r.status, allottedQty: r.allotted_qty }));
  const plan = planAllotment(bids, rows);
  for (const p of plan) {
    const h = { at: new Date().toISOString(), action: p.status, by: actor, allottedQty: p.allottedQty, source: 'BSE', bseAppNo: p.appNo || undefined };
    await db.query(
      `UPDATE broker_bids SET status = $2, allotted_qty = $3, exch_ref = CASE WHEN exch_ref = '' THEN $4 ELSE exch_ref END,
         exch_msg = $5, history = history || $6::jsonb, updated_at = now() WHERE id = $1`,
      [p.id, p.status, p.allottedQty, p.orderNo || p.appNo || '', p.status === 'allotted' ? `Allotted ${p.allottedQty} (BSE)` : 'Not allotted (BSE)', JSON.stringify([h])],
    );
  }
  return { ipo: ipo.name, symbol, rows: rows.length, updated: plan.length };
}

async function ipoRows(where, params) {
  return (await db.query(`SELECT id, name, details, allot_date::text AS allot FROM ipos WHERE ${where}`, params)).rows;
}

/** POST <crm>/api/integrations/bse/allotment { ipoId } — fetch now for one IPO. */
export async function fetchAllotmentNow(body, actor, env = process.env, { fetchImpl = fetch } = {}) {
  const cfg = await readyConfig(env);
  const ipoId = str(body?.ipoId);
  const ipos = ipoId ? await ipoRows('id = $1', [ipoId]) : await recentAllotmentIpos(env);
  if (!ipos.length) throw new HttpError(404, ipoId ? 'IPO not found.' : 'No IPO with allotment in the last 7 days has applications.');
  const s = sessionFor(cfg, fetchImpl);
  try { await s.login(); } catch (err) { throw new HttpError(502, err.message); }
  const results = [];
  for (const i of ipos) {
    try { results.push(await applyAllotmentFor(s, i, `admin:${actor}`)); } catch (err) { results.push({ ipo: i.name, symbol: symbolOf(i), error: String(err.message).slice(0, 200) }); }
  }
  const lastAllotment = { at: new Date().toISOString(), trigger: 'manual', results };
  await setStatus({ lastAllotment });
  await auditRow(actor, 'integration_allotment', results.map((r) => `${r.ipo}: ${r.error ? 'failed' : `${r.updated} updated`}`).join(' · '));
  return lastAllotment;
}

async function recentAllotmentIpos(env) {
  const t = todayIST(env);
  return ipoRows(
    `allot_date BETWEEN $1 AND $2 AND EXISTS (SELECT 1 FROM broker_bids b WHERE b.ipo_id = ipos.id AND b.status NOT IN ('cancelled','rejected','cancel_requested','allotted','not_allotted'))`,
    [addDays(t, -7), t],
  );
}

/** Scheduler: hourly on the hour, 10:00–21:00 IST, while BSE is on and allotment fetch is enabled. */
export function isAllotmentSlot(at = new Date()) {
  const ist = new Date(at.getTime() + 330 * 60000);
  return ist.getUTCMinutes() === 5 && ist.getUTCHours() >= 10 && ist.getUTCHours() <= 21;
}

export async function scheduledBseAllotment(env = process.env, { fetchImpl = fetch, at = new Date() } = {}) {
  if (!isAllotmentSlot(at)) return null;
  const cfg = await loadBseConfig(env);
  if (!cfg || !cfg.enabled || cfg.fetchAllotment === false || !cfg.baseUrl || !cfg.member || !cfg.loginId || !cfg.password) return null;
  const ipos = await recentAllotmentIpos(env);
  if (!ipos.length) return null;
  const s = sessionFor(cfg, fetchImpl);
  const results = [];
  try {
    await s.login();
    for (const i of ipos) {
      try { results.push(await applyAllotmentFor(s, i, 'system:bse')); } catch (err) { results.push({ ipo: i.name, symbol: symbolOf(i), error: String(err.message).slice(0, 200) }); }
    }
  } catch (err) {
    results.push({ ipo: '-', error: String(err.message).slice(0, 200) });
  }
  const lastAllotment = { at: new Date().toISOString(), trigger: 'scheduled', results };
  await setStatus({ lastAllotment });
  log.info('BSE allotment fetch', { results: results.map((r) => ({ ipo: r.ipo, updated: r.updated, error: r.error })) });
  return lastAllotment;
}

/** GET <crm>/api/integrations/bse/allotment-file?symbol=&issueType= → { name, buffer } */
export async function allotmentFile(symbol, issueType, actor, env = process.env, { fetchImpl = fetch } = {}) {
  const sym = str(symbol).toUpperCase();
  const it = str(issueType);
  const f = {};
  if (!/^[A-Z0-9&_-]{1,12}$/.test(sym)) f.symbol = 'Symbol: up to 12 letters or digits.';
  if (!/^[A-Za-z0-9 _-]{1,15}$/.test(it)) f.issueType = 'Issue type: up to 15 characters (BSE Annexure-I).';
  if (Object.keys(f).length) throw new HttpError(400, 'Please fix the highlighted fields.', f);
  const cfg = await readyConfig(env);
  const s = sessionFor(cfg, fetchImpl);
  try {
    await s.login();
    const buffer = await s.allotmentFile(sym, it);
    await auditRow(actor, 'integration_allotment', `allotment file ${sym} (${buffer.length} bytes)`);
    return { name: `bse-allotment-${sym.replace(/[^A-Z0-9_-]/g, '')}.zip`, buffer };
  } catch (err) {
    throw new HttpError(502, err.message);
  }
}
