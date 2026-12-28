// Integrations: connection settings that the admin enters in the back office (Integrations screen),
// stored in the integration_settings table. Passwords are encrypted (AES-256-GCM, key derived from
// PAN_ENC_KEY) and never leave the server: the back office only sees "set / not set".
//
// Today: NSE eIPO (lib/nse.js). The table is keyed by name so other exchanges / brokers can be added.
import * as db from './db.js';
import * as panCrypto from './crypto-pan.js';
import { HttpError } from './http.js';
import { log } from './log.js';
import { NSE_BASE_URLS, DEFAULT_USER_AGENT, baseUrlFor, nseSession, nseQuery, mapMasterRow, isTestIssue } from './nse.js';
import { todayIST } from './dates.js';

const NAME = 'nse';
const PURPOSE = 'integration:nse';
const PASSWORD_MAX_DAYS = 365;

/** Defaults for every NSE setting (also documents them). */
export const NSE_DEFAULTS = Object.freeze({
  enabled: false,           // master switch: sync uses NSE only when on
  environment: 'production', // production | uat | custom
  baseUrl: '',              // custom Web API base, e.g. https://eipo.nseindia.com/eipo
  queryBaseUrl: '',         // custom Query Server base (default: same as the Web API base)
  member: '',               // member / bank code from NSE
  loginId: '',              // API login id from NSE
  querySameLogin: true,     // the Query Server uses the same member / login / password
  queryMember: '',
  queryLoginId: '',
  importIpos: true,         // add / update IPOs from the NSE IPO master
  updateSubs: true,         // live subscription from the Query Server
  includeSme: true,
  excludeAnchor: true,      // mainboard: QIB book = 40% of the QIB reservation (60% goes to anchors)
  issueSizeUnit: 'shares',  // how NSE's issueSize is expressed: shares | rupees
  sendBids: false,          // send partner applications routed to NSE (lib/nse-bids.js); separate from the data sync
  uatMember: '',            // NSE's UAT (test) login, used only by "Run a test bid"
  uatLoginId: '',
  userAgent: '',            // sent as User-Agent (NSE asks for the client application's name)
});
const SECRET_KEYS = ['password', 'queryPassword', 'uatPassword'];

const str = (v) => String(v ?? '').trim();
const bool = (v, d) => (v === undefined || v === null || v === '' ? d : v === true || v === 'true' || v === '1' || v === 1 || v === 'on');

// ---------------------------------------------------------------------------------------------
// Pure: validation and the safe view
// ---------------------------------------------------------------------------------------------
/**
 * body → { ok, config, secrets, fields }. secrets only holds passwords the admin typed (empty =
 * keep the saved one; clear: true in body.clearPassword / clearQueryPassword removes it). Pure.
 */
export function validateNseInput(body, current = NSE_DEFAULTS) {
  const b = body && typeof body === 'object' ? body : {};
  const f = {};
  const c = { ...NSE_DEFAULTS, ...current };
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k);

  for (const k of ['enabled', 'querySameLogin', 'importIpos', 'updateSubs', 'includeSme', 'excludeAnchor', 'sendBids']) if (has(k)) c[k] = bool(b[k], NSE_DEFAULTS[k]);
  if (has('environment')) {
    const e = str(b.environment);
    if (!['production', 'uat', 'custom'].includes(e)) f.environment = 'Pick Production, UAT or Custom.';
    else c.environment = e;
  }
  for (const k of ['baseUrl', 'queryBaseUrl']) {
    if (!has(k)) continue;
    const u = str(b[k]).replace(/\/+$/, '');
    if (u && !/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~\/-]*)?$/.test(u)) f[k] = 'Enter a URL like https://eipo.nseindia.com/eipo';
    else if (u.startsWith('http://') && c.environment !== 'uat' && c.environment !== 'custom') f[k] = 'Use https:// for production.';
    else c[k] = u;
  }
  if (c.environment === 'custom' && !c.baseUrl && !f.baseUrl) f.baseUrl = 'Enter the base URL NSE gave you.';
  const id = (k, label, max, re) => {
    if (!has(k)) return;
    const v = str(b[k]);
    if (v && (v.length > max || !re.test(v))) f[k] = `${label}: up to ${max} letters or digits.`;
    else c[k] = v;
  };
  id('member', 'Member code', 10, /^[A-Za-z0-9_-]+$/);
  id('loginId', 'Login id', 30, /^[A-Za-z0-9._@-]+$/);
  id('queryMember', 'Query member code', 10, /^[A-Za-z0-9_-]+$/);
  id('queryLoginId', 'Query login id', 30, /^[A-Za-z0-9._@-]+$/);
  id('uatMember', 'UAT member code', 10, /^[A-Za-z0-9_-]+$/);
  id('uatLoginId', 'UAT login id', 30, /^[A-Za-z0-9._@-]+$/);
  if (has('issueSizeUnit')) {
    const u = str(b.issueSizeUnit);
    if (!['shares', 'rupees'].includes(u)) f.issueSizeUnit = 'Pick shares or rupees.';
    else c.issueSizeUnit = u;
  }
  if (has('userAgent')) {
    const u = str(b.userAgent);
    if (u.length > 80 || /[^\x20-\x7e]/.test(u)) f.userAgent = 'Up to 80 plain characters.';
    else c.userAgent = u;
  }

  const secrets = {};
  for (const k of SECRET_KEYS) {
    if (!has(k)) continue;
    const v = String(b[k] ?? '').trim(); // NSE passwords never contain spaces; drop pasted whitespace
    if (!v) continue;
    if (v.length > 64 || /[\r\n]/.test(v)) f[k] = 'Password is too long.';
    else secrets[k] = v;
  }
  const clear = { password: bool(b.clearPassword, false), queryPassword: bool(b.clearQueryPassword, false), uatPassword: bool(b.clearUatPassword, false) };

  if (c.enabled && !Object.keys(f).length) {
    if (!c.member) f.member = 'Enter the member code to switch NSE on.';
    if (!c.loginId) f.loginId = 'Enter the login id to switch NSE on.';
    if (c.querySameLogin === false && c.updateSubs) {
      if (!c.queryMember) f.queryMember = 'Enter the Query Server member code.';
      if (!c.queryLoginId) f.queryLoginId = 'Enter the Query Server login id.';
    }
  }
  if (c.sendBids && !Object.keys(f).length) {
    if (!c.enabled) f.sendBids = 'Bidding needs “Use NSE for IPO data” switched on as well.';
    if (c.environment === 'uat') f.sendBids = "Real applications can't go to NSE's test system. Pick Production, and use the test bid below for UAT.";
  }
  return { ok: Object.keys(f).length === 0, config: c, secrets, clear, fields: f };
}

/** Masks an id for display: first 2 and last 2 characters. Pure. */
export function maskId(v) {
  const s = str(v);
  if (!s) return '';
  if (s.length <= 4) return s[0] + '•'.repeat(s.length - 1);
  return s.slice(0, 2) + '•'.repeat(s.length - 4) + s.slice(-2);
}

/** Days until the NSE password must be changed (365-day policy), or null. Pure. */
export function passwordDaysLeft(changedAt, now = new Date()) {
  if (!changedAt) return null;
  const t = new Date(changedAt).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.floor((t + PASSWORD_MAX_DAYS * 86400000 - now.getTime()) / 86400000);
}

/** What the back office sees. Ids in full (the admin typed them), passwords only as set / not set. Pure. */
export function nseView(row, env = process.env) {
  const c = { ...NSE_DEFAULTS, ...(row?.config || {}) };
  const s = row?.secrets || {};
  const st = row?.status || {};
  const missing = [];
  if (!c.member) missing.push('Member code');
  if (!c.loginId) missing.push('Login id');
  if (!s.password) missing.push('Password');
  if (c.querySameLogin === false && c.updateSubs) {
    if (!c.queryMember) missing.push('Query member code');
    if (!c.queryLoginId) missing.push('Query login id');
    if (!s.queryPassword) missing.push('Query password');
  }
  return {
    name: NAME,
    config: c,
    passwordSet: Boolean(s.password),
    queryPasswordSet: Boolean(s.queryPassword),
    uatPasswordSet: Boolean(s.uatPassword),
    biddingActive: Boolean(c.enabled && c.sendBids && c.member && c.loginId && s.password && !st.loginBlocked && c.environment !== 'uat'),
    uatReady: Boolean(c.uatMember && c.uatLoginId && s.uatPassword),
    lastBidTest: st.lastBidTest || null,
    ready: missing.length === 0,
    missing,
    active: c.enabled && missing.length === 0,
    webBaseUrl: baseUrlFor(c.environment, c.baseUrl),
    queryBaseUrl: baseUrlFor(c.environment, c.queryBaseUrl || c.baseUrl),
    defaults: { urls: NSE_BASE_URLS, userAgent: DEFAULT_USER_AGENT },
    encryption: panCrypto.keyStatus(env),
    lastTest: st.lastTest || null,
    loginBlocked: st.loginBlocked || null,
    passwordChangedAt: st.passwordChangedAt || null,
    passwordDaysLeft: passwordDaysLeft(st.passwordChangedAt),
    updatedAt: row?.updated_at || null,
    updatedBy: row?.updated_by || '',
  };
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

async function setStatus(patch) {
  await db.query(
    `UPDATE integration_settings SET status = status || $2::jsonb WHERE name = $1`,
    [NAME, patch],
  );
}

function decryptAll(secrets, env) {
  const out = {};
  for (const k of SECRET_KEYS) {
    if (!secrets?.[k]) continue;
    try { out[k] = panCrypto.decrypt(secrets[k], PURPOSE, env); } catch (err) {
      log.warn('NSE secret could not be decrypted (PAN_ENC_KEY changed?)', { key: k, err: err.code || 'decrypt failed' });
    }
  }
  return out;
}

/** Decrypted settings for lib/provider.js, or null (not set up / table missing / DB down). */
export async function loadNseConfig(env = process.env) {
  let row;
  try { row = await loadRow(); } catch (err) {
    if (err && err.code === '42P01') return null; // migration 0005 not applied yet
    throw err;
  }
  if (!row) return null;
  const st = row.status || {};
  return {
    ...NSE_DEFAULTS, ...(row.config || {}), ...decryptAll(row.secrets, env),
    loginBlocked: st.loginBlocked || null,
    onLoginRejected: (err) => setStatus({ loginBlocked: { at: new Date().toISOString(), reason: String(err.message).slice(0, 200) } }),
  };
}

export async function getNse(env = process.env) {
  return nseView(await loadRow(), env);
}

/** PUT <crm>/api/integrations/nse */
export async function saveNse(body, actor, env = process.env) {
  return db.tx(async (q) => {
    const row = (await loadRow(q)) || { config: {}, secrets: {}, status: {} };
    const v = validateNseInput(body, row.config);
    if (!v.ok) throw new HttpError(400, 'Please fix the highlighted fields.', v.fields);
    const secrets = { ...(row.secrets || {}) };
    if (Object.keys(v.secrets).length && !panCrypto.isKeyConfigured(env) && env.NODE_ENV !== 'test') {
      throw new HttpError(503, 'PAN_ENC_KEY is not set on the server, so passwords cannot be stored safely.');
    }
    for (const [k, val] of Object.entries(v.secrets)) secrets[k] = panCrypto.encrypt(val, PURPOSE, env);
    for (const [k, on] of Object.entries(v.clear)) if (on) delete secrets[k];
    const status = { ...(row.status || {}) };
    if (v.secrets.password) delete status.lastTest;
    // new login details: let the sync try NSE again
    if (Object.keys(v.secrets).length || ['member', 'loginId', 'environment', 'baseUrl', 'enabled'].some((k) => JSON.stringify(v.config[k]) !== JSON.stringify((row.config || {})[k]))) delete status.loginBlocked;
    const changed = Object.keys(v.config).filter((k) => JSON.stringify(v.config[k]) !== JSON.stringify((row.config || {})[k] ?? NSE_DEFAULTS[k]));
    const secretNote = [...Object.keys(v.secrets).map((k) => `${k} updated`), ...Object.entries(v.clear).filter(([, on]) => on).map(([k]) => `${k} removed`)];
    await writeRow({ config: v.config, secrets, status }, actor, q);
    await q.query('INSERT INTO audit_log (actor, action, target, detail) VALUES ($1, $2, $3, $4)', [
      String(actor || 'admin').slice(0, 120), 'integration_update', 'nse',
      [...changed.map((k) => `${k}${k === 'enabled' || k === 'sendBids' ? `=${v.config[k]}` : ''}`), ...secretNote].join(', ').slice(0, 500) || 'no changes',
    ]);
    return nseView(await loadRow(q), env);
  });
}

/**
 * POST <crm>/api/integrations/nse/test — logs in, reads the IPO master and (when one is open) the
 * category-wise demand of one issue, then logs out. Saves and returns each step's result.
 */
export async function testNse(actor, env = process.env, { fetchImpl = fetch } = {}) {
  const cfg = await loadNseConfig(env);
  if (!cfg || !cfg.member || !cfg.loginId || !cfg.password) throw new HttpError(400, 'Save the member code, login id and password first.');
  const steps = [];
  const step = async (label, fn) => {
    const t0 = Date.now();
    try { const detail = await fn(); steps.push({ label, ok: true, detail: detail || '', ms: Date.now() - t0 }); return true; } catch (err) {
      steps.push({ label, ok: false, detail: String(err.message || err).slice(0, 300), ms: Date.now() - t0 });
      return false;
    }
  };
  const web = nseSession({ baseUrl: baseUrlFor(cfg.environment, cfg.baseUrl), member: cfg.member, loginId: cfg.loginId, password: cfg.password, userAgent: cfg.userAgent }, { fetchImpl });
  let symbol = null; let symbolOpen = false;
  if (await step('Web API login', async () => { const r = await web.login(); return r.currentTime ? `NSE time ${r.currentTime}` : 'Logged in'; })) {
    await step('IPO master', async () => {
      const rows = await web.ipoMaster();
      const usable = rows.map((r) => mapMasterRow(r)).filter(Boolean);
      const tests = rows.filter((r) => isTestIssue(r)).map((r) => String(r.symbol));
      const t = todayIST(env);
      const open = usable.find((u) => u.open <= t && t <= u.close);
      symbol = (open || usable[0])?.nseSymbol || null;
      symbolOpen = Boolean(open);
      return `${rows.length} issue${rows.length === 1 ? '' : 's'} listed, ${usable.length} equity IPO${usable.length === 1 ? '' : 's'} to import${usable.length ? `: ${usable.slice(0, 6).map((u) => u.nseSymbol).join(', ')}` : ''}${tests.length ? ` · NSE test issues left out: ${tests.slice(0, 4).join(', ')}` : ''}`;
    });
    await step('Logout', async () => { await web.logout(); return 'Session closed'; });
  }
  if (cfg.updateSubs !== false) {
    const qc = {
      baseUrl: baseUrlFor(cfg.environment, cfg.queryBaseUrl || cfg.baseUrl),
      member: cfg.querySameLogin === false ? cfg.queryMember : cfg.member,
      loginId: cfg.querySameLogin === false ? cfg.queryLoginId : cfg.loginId,
      password: cfg.querySameLogin === false ? cfg.queryPassword : cfg.password,
      userAgent: cfg.userAgent,
    };
    if (!symbol) steps.push({ label: 'Query Server (subscription)', ok: null, detail: 'Skipped: no IPO in the master to ask about', ms: 0 });
    else await step(`Query Server (subscription for ${symbol}${symbolOpen ? ', open now' : ', not open today'})`, async () => {
      const d = await nseQuery(qc, { fetchImpl }).catwise(symbol);
      return `${d.length} category rows · ${qc.baseUrl}/mktdata/v1/catwise/${symbol}`;
    });
  }
  const ok = steps.every((s) => s.ok !== false);
  const lastTest = { at: new Date().toISOString(), ok, steps };
  const loginOk = steps[0] && steps[0].ok === true;
  await setStatus(loginOk ? { lastTest, loginBlocked: null } : { lastTest, loginBlocked: { at: lastTest.at, reason: steps[0]?.detail || 'login failed' } });
  await db.query('INSERT INTO audit_log (actor, action, target, detail) VALUES ($1, $2, $3, $4)', [
    String(actor || 'admin').slice(0, 120), 'integration_test', 'nse', steps.map((s) => `${s.label}: ${s.ok === false ? 'failed' : s.ok ? 'ok' : 'skipped'}`).join(' · ').slice(0, 500),
  ]);
  return lastTest;
}

/** NSE password policy (changePassword): 12–15 characters, a letter, a digit and a special character, no spaces. Pure. */
export function nsePasswordProblem(pw) {
  const p = String(pw ?? '');
  if (p.length < 12 || p.length > 15) return 'Use 12 to 15 characters.';
  if (/\s/.test(p)) return 'No spaces.';
  if (!/[A-Za-z]/.test(p)) return 'Add a letter.';
  if (!/[0-9]/.test(p)) return 'Add a number.';
  if (!/[`!@#$%^&*()\-_=+{}\\;:'",./<>?]/.test(p)) return 'Add a special character such as @ # $ %.';
  return null;
}

/**
 * POST <crm>/api/integrations/nse/password { newPassword } — changes the password at NSE (needed on
 * first login and every 365 days) and, only when NSE accepts it, saves the new one.
 */
export async function changeNsePassword(body, actor, env = process.env, { fetchImpl = fetch } = {}) {
  const np = String(body?.newPassword ?? '');
  const problem = nsePasswordProblem(np);
  if (problem) throw new HttpError(400, problem, { newPassword: problem });
  const cfg = await loadNseConfig(env);
  if (!cfg || !cfg.member || !cfg.loginId || !cfg.password) throw new HttpError(400, 'Save the member code, login id and current password first.');
  if (np === cfg.password) throw new HttpError(400, 'The new password must be different.', { newPassword: 'The new password must be different.' });
  const web = nseSession({ baseUrl: baseUrlFor(cfg.environment, cfg.baseUrl), member: cfg.member, loginId: cfg.loginId, password: cfg.password, userAgent: cfg.userAgent }, { fetchImpl });
  try {
    try { await web.login(); } catch (err) { if (err.code !== 'passwordExpired') throw err; }
    await web.changePassword(np);
  } catch (err) {
    await db.query('INSERT INTO audit_log (actor, action, target, detail) VALUES ($1, $2, $3, $4)', [String(actor || 'admin').slice(0, 120), 'integration_password', 'nse', `failed: ${String(err.message).slice(0, 300)}`]);
    throw new HttpError(502, `NSE did not accept the change: ${err.message}`);
  } finally {
    await web.logout();
  }
  await db.tx(async (q) => {
    const row = await loadRow(q);
    const secrets = { ...(row?.secrets || {}), password: panCrypto.encrypt(np, PURPOSE, env) };
    if (row?.config?.querySameLogin === false) { /* Query Server password is separate and unchanged */ }
    await writeRow({ config: row?.config || {}, secrets, status: { ...(row?.status || {}), loginBlocked: null, passwordChangedAt: new Date().toISOString() } }, actor, q);
    await q.query('INSERT INTO audit_log (actor, action, target, detail) VALUES ($1, $2, $3, $4)', [String(actor || 'admin').slice(0, 120), 'integration_password', 'nse', 'changed at NSE and saved']);
  });
  return getNse(env);
}

/** POST <crm>/api/integrations/nse/test-bid — one made-up application on NSE's UAT system: place, change, read, cancel. */
export async function testNseBid(actor, env = process.env, { fetchImpl = fetch } = {}) {
  const cfg = await loadNseConfig(env);
  if (!cfg || !cfg.uatMember || !cfg.uatLoginId || !cfg.uatPassword) throw new HttpError(400, 'Save the UAT member code, login id and password first.');
  const { runUatBidTest } = await import('./nse-bids.js'); // imported here: nse-bids.js reads its settings from this file
  const lastBidTest = await runUatBidTest(cfg, { fetchImpl });
  await setStatus({ lastBidTest });
  await db.query('INSERT INTO audit_log (actor, action, target, detail) VALUES ($1, $2, $3, $4)', [
    String(actor || 'admin').slice(0, 120), 'integration_test', 'nse', `UAT bid · ${lastBidTest.steps.map((s) => `${s.label}: ${s.ok ? 'ok' : 'failed'}`).join(' · ')}`.slice(0, 500),
  ]);
  return lastBidTest;
}
