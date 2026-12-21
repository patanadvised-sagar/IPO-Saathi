// Partner portal — IPO section. A broker's own clients (add one, CSV bulk upload) and the IPO
// applications the broker places for them: bulk apply, single apply, modify / cancel, bid and
// allotment status, and printable application forms.
//
// Sending bids to the exchange is NOT done here. Every new application is saved as 'queued' with
// an IPO Saathi application number; the exchange connector (BSE iBBS, lib/bse-ibbs.js once its
// API is documented) picks queued rows up and moves them to submitted / accepted / rejected.
//
// Pure rules (validateClient, checkBid, parseClientCsv …) are exported for unit tests.
import crypto from 'node:crypto';
import * as db from './db.js';
import * as panCrypto from './crypto-pan.js';
import { HttpError } from './http.js';
import { todayIST } from './dates.js';
import { isUuid, PAN_RE, normalizePhone } from './validate.js';
import { audit, maskPan, rowToIpo, statusOf, applyLimits } from './core.js';

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------
export const BID_CATEGORIES = ['retail', 'shni', 'bhni', 'employee', 'shareholder'];
export const CATEGORY_LABEL = { retail: 'Retail', shni: 'S-HNI', bhni: 'B-HNI', employee: 'Employee', shareholder: 'Shareholder' };
/** Categories that may bid at cut-off (SEBI: individual investors only, never HNI / NII). */
export const CUTOFF_OK = new Set(['retail', 'employee', 'shareholder']);
/** NPCI / SEBI: UPI can block at most ₹5 lakh for an IPO application. Above that, bank ASBA. */
export const UPI_MAX = 500000;
/** Employee quota: up to ₹5 lakh (₹2 lakh first, then the unsubscribed part). */
export const EMPLOYEE_MAX = 500000;
export const RETAIL_MAX = 200000;
/** Applications that still hold a slot (one application per PAN per IPO). */
export const LIVE_STATUSES = ['queued', 'submitted', 'accepted', 'cancel_requested', 'allotted', 'not_allotted'];
const EDITABLE = new Set(['queued', 'submitted', 'accepted']);
export const MAX_IMPORT_ROWS = 2000;
export const MAX_BULK_BIDS = 500;

const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const UPI_RE = /^[a-zA-Z0-9.\-_]{2,64}@[a-zA-Z][a-zA-Z0-9]{1,64}$/;
const ACC_RE = /^[0-9]{6,18}$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const NSDL_DP_RE = /^IN[0-9]{6}$/;
const CLIENT8_RE = /^[0-9]{8}$/;
const CDSL_BO_RE = /^[0-9]{16}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const NOT_FOUND = 'Client not found';

const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' ? String(v) : '');
const int = (v) => (v === null || v === undefined || v === '' ? NaN : Number(String(v).replace(/[,\s]/g, '')));
const maskAcc = (a) => { const s = String(a || ''); return s.length >= 4 ? `••••${s.slice(-4)}` : ''; };

function keyGuard(fn) {
  try { return fn(); } catch (err) {
    if (err && (err.code === 'PAN_KEY_MISSING' || err.code === 'PAN_KEY_INVALID')) throw new HttpError(503, 'Saving PAN or bank details is not available right now (PAN_ENC_KEY is not set).');
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------
// Client validation (pure)
// ---------------------------------------------------------------------------------------------
/** Normalizes a demat account. NSDL: dpId IN123456 + clientId 12345678. CDSL: 16-digit BO ID (in boId or dpId+clientId). */
export function normalizeDemat(dpType, dpId, clientId, boId) {
  const t = String(dpType || '').trim().toUpperCase();
  if (t === 'NSDL') {
    let d = String(dpId || '').replace(/\s+/g, '').toUpperCase(), c = String(clientId || '').replace(/\s+/g, '');
    if (!c && /^IN[0-9]{14}$/.test(d)) { c = d.slice(8); d = d.slice(0, 8); }
    return NSDL_DP_RE.test(d) && CLIENT8_RE.test(c) ? { dpType: 'NSDL', dpId: d, clientId: c } : null;
  }
  if (t === 'CDSL') {
    const bo = String(boId || `${dpId || ''}${clientId || ''}`).replace(/\s+/g, '');
    return CDSL_BO_RE.test(bo) ? { dpType: 'CDSL', dpId: bo.slice(0, 8), clientId: bo.slice(8) } : null;
  }
  return null;
}

/** → { ok, value, fields }. value has the full PAN and account (never stored in clear). */
export function validateClient(b = {}) {
  const f = {};
  const name = str(b.name, 120).replace(/\s+/g, ' ');
  const pan = str(b.pan, 20).replace(/\s+/g, '').toUpperCase();
  const mobileRaw = str(b.mobile, 20);
  const mobile = mobileRaw ? normalizePhone(mobileRaw) : '';
  const email = str(b.email, 200).toLowerCase();
  const dob = str(b.dob, 10);
  const familyGroup = str(b.familyGroup, 80).replace(/\s+/g, ' ');
  const subBroker = str(b.subBroker, 40).toUpperCase();
  const upi = str(b.upi, 140);
  const bankName = str(b.bankName, 80);
  const bankAcc = str(b.bankAccount, 30).replace(/\s+/g, '');
  const ifsc = str(b.ifsc, 20).toUpperCase();
  const category = str(b.category, 20).toLowerCase() || 'retail';
  if (!name) f.name = 'Enter the investor name as on PAN.';
  else if (name.length > 100) f.name = 'Name can be at most 100 characters.';
  if (!PAN_RE.test(pan)) f.pan = 'PAN should be 5 letters, 4 digits, 1 letter (e.g. ABCDE1234F).';
  if (mobileRaw && !mobile) f.mobile = 'Enter a valid 10-digit mobile number.';
  if (email && !EMAIL_RE.test(email)) f.email = 'Enter a valid email address.';
  if (dob && !DATE_RE.test(dob)) f.dob = 'Date of birth should look like 1990-05-31.';
  if (familyGroup.length > 60) f.familyGroup = 'Family group can be at most 60 characters.';
  if (subBroker.length > 30) f.subBroker = 'Sub-broker code can be at most 30 characters.';
  const demat = normalizeDemat(b.dpType, b.dpId, b.dpClientId, b.boId);
  if (!['NSDL', 'CDSL'].includes(String(b.dpType || '').trim().toUpperCase())) f.dpType = 'Choose NSDL or CDSL.';
  else if (!demat) {
    if (String(b.dpType).trim().toUpperCase() === 'NSDL') {
      if (!NSDL_DP_RE.test(String(b.dpId || '').replace(/\s+/g, '').toUpperCase())) f.dpId = 'NSDL DP ID looks like IN301234.';
      else f.dpClientId = 'NSDL client ID is 8 digits.';
    } else f.boId = 'CDSL BO ID is 16 digits.';
  }
  if (upi && !UPI_RE.test(upi)) f.upi = 'UPI ID looks like name@bank.';
  if (bankAcc && !ACC_RE.test(bankAcc)) f.bankAccount = 'Account number is 6 to 18 digits.';
  if (ifsc && !IFSC_RE.test(ifsc)) f.ifsc = 'IFSC looks like HDFC0001234.';
  if (bankAcc && !ifsc) f.ifsc = 'Enter the IFSC for this account.';
  if (!upi && !bankAcc) f.upi = 'Enter a UPI ID or a bank account, so the application can be paid.';
  if (!BID_CATEGORIES.includes(category)) f.category = 'Choose a valid category.';
  const ok = Object.keys(f).length === 0;
  return {
    ok, fields: f,
    value: ok ? { name, pan, mobile: mobile || '', email, dob: dob || null, familyGroup, subBroker, dpType: demat.dpType, dpId: demat.dpId, dpClientId: demat.clientId, upi, bankName, bankAccount: bankAcc, ifsc, category } : null,
  };
}

// ---------------------------------------------------------------------------------------------
// CSV (pure)
// ---------------------------------------------------------------------------------------------
export const CSV_COLUMNS = ['name', 'pan', 'mobile', 'email', 'dob', 'family_group', 'sub_broker', 'dp_type', 'dp_id', 'client_id', 'upi', 'bank_name', 'bank_account', 'ifsc', 'category'];
export const CSV_TEMPLATE = CSV_COLUMNS.join(',') + '\r\n'
  + 'Ravi Kumar Shah,ABCDE1234F,9876543210,ravi@example.com,1985-04-12,Shah Family,SB01,CDSL,1208160012345678,,ravi@okhdfc,,,,retail\r\n'
  + 'Meena Shah,ABCDE5678K,9876500000,,1988-09-30,Shah Family,SB01,NSDL,IN301234,10293847,,HDFC Bank,50100123456789,HDFC0001234,retail\r\n';

/** RFC-4180-ish CSV → array of rows (arrays of strings). Handles quotes, "" escapes and CRLF. */
export function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  const s = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

const HEADER_ALIASES = {
  name: ['name', 'investor_name', 'full_name', 'client_name'], pan: ['pan', 'pan_no', 'pan_number'], mobile: ['mobile', 'mobile_no', 'phone'],
  email: ['email', 'email_id'], dob: ['dob', 'date_of_birth'], family_group: ['family_group', 'group', 'family', 'family_name'],
  sub_broker: ['sub_broker', 'subbroker', 'subbroker_code', 'sub_broker_code'], dp_type: ['dp_type', 'depository'],
  dp_id: ['dp_id', 'bo_id', 'dpid', 'demat'], client_id: ['client_id', 'dp_client_id'], upi: ['upi', 'upi_id'],
  bank_name: ['bank_name', 'bank'], bank_account: ['bank_account', 'account_no', 'account_number', 'bank_account_no'], ifsc: ['ifsc', 'ifsc_code'], category: ['category'],
};
const headerKey = (h) => { const k = String(h || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''); return Object.keys(HEADER_ALIASES).find((c) => HEADER_ALIASES[c].includes(k)) || null; };

/** CSV text → { rows: [{ line, input }], error }. input uses validateClient's field names. */
export function parseClientCsv(text) {
  const all = parseCsv(text);
  if (!all.length) return { rows: [], error: 'The file is empty.' };
  const keys = all[0].map(headerKey);
  if (!keys.includes('name') || !keys.includes('pan')) return { rows: [], error: 'The first row must be the header from the template (name, pan, … ).' };
  if (all.length - 1 > MAX_IMPORT_ROWS) return { rows: [], error: `At most ${MAX_IMPORT_ROWS} clients per file.` };
  const rows = all.slice(1).map((r, n) => {
    const o = {}; keys.forEach((k, i) => { if (k) o[k] = (r[i] || '').trim(); });
    const cat = (o.category || '').toLowerCase().replace(/[^a-z]/g, '');
    const catMap = { retail: 'retail', rii: 'retail', ind: 'retail', individual: 'retail', shni: 'shni', snii: 'shni', bhni: 'bhni', bnii: 'bhni', hni: 'shni', employee: 'employee', emp: 'employee', shareholder: 'shareholder', shr: 'shareholder' };
    const dpType = (o.dp_type || '').toUpperCase() || (/^IN/i.test(o.dp_id || '') ? 'NSDL' : /^\d{16}$/.test((o.dp_id || '').replace(/\s/g, '')) ? 'CDSL' : '');
    return {
      line: n + 2,
      input: { name: o.name, pan: o.pan, mobile: o.mobile, email: o.email, dob: o.dob, familyGroup: o.family_group, subBroker: o.sub_broker, dpType,
        dpId: o.dp_id, dpClientId: o.client_id, boId: dpType === 'CDSL' ? `${o.dp_id || ''}${o.client_id || ''}` : '', upi: o.upi, bankName: o.bank_name,
        bankAccount: o.bank_account, ifsc: o.ifsc, category: catMap[cat] || cat || 'retail' },
    };
  });
  return { rows, error: null };
}

// ---------------------------------------------------------------------------------------------
// Bid rules (pure)
// ---------------------------------------------------------------------------------------------
/** Can new applications / changes be made for this IPO today? Upcoming = pre-apply (queued). */
export const biddingOpen = (ipo, t) => ['upcoming', 'open'].includes(statusOf(ipo, t));

/**
 * Checks one application against the IPO. input: { category, qty, price, cutoff }.
 * client: { upi, hasBank }. → { ok, value: { category, qty, price, cutoff, amount, payMode }, fields }
 */
export function checkBid(ipo, input = {}, client = {}) {
  const f = {};
  const category = String(input.category || '').toLowerCase();
  const qty = int(input.qty);
  const cutoff = input.cutoff === true || input.cutoff === 'true' || input.cutoff === 1;
  let price = cutoff ? ipo.priceHigh : int(input.price);
  if (!BID_CATEGORIES.includes(category)) f.category = 'Choose a category.';
  if (!(Number.isInteger(qty) && qty > 0)) f.qty = 'Enter the number of shares.';
  else if (qty % ipo.lot !== 0) f.qty = `Quantity must be in multiples of the lot size (${ipo.lot} shares).`;
  if (cutoff && !CUTOFF_OK.has(category)) f.cutoff = 'Only retail, employee and shareholder bids can use cut-off price.';
  if (!(Number.isInteger(price) && price > 0)) f.price = 'Enter a whole-rupee price.';
  else if (price < ipo.priceLow || price > ipo.priceHigh) f.price = `Price must be within the band ₹${ipo.priceLow} to ₹${ipo.priceHigh}.`;
  if (Object.keys(f).length) return { ok: false, fields: f, value: null };
  // Limits are checked at the price the money is blocked at: the cap price for cut-off, else the bid price.
  const amount = qty * price;
  const blockAmt = qty * (cutoff ? ipo.priceHigh : price);
  const lots = qty / ipo.lot;
  const L = applyLimits(ipo);
  if (L) {
    if (category === 'retail' || category === 'shareholder') {
      if (L.sme && category === 'retail' && lots !== L.retail.minLots) f.qty = `SME individual investors apply for exactly ${L.retail.minLots} lots (${L.retail.minShares} shares).`;
      else if (!L.sme && blockAmt > RETAIL_MAX) f.qty = `Retail applications can be at most ₹2,00,000 (up to ${L.retail.maxLots} lots, ${L.retail.maxShares} shares).`;
    }
    if (category === 'employee' && blockAmt > EMPLOYEE_MAX) f.qty = 'Employee applications can be at most ₹5,00,000.';
    if (category === 'shni') {
      if (lots < L.shni.minLots) f.qty = `S-HNI starts at ${L.shni.minLots} lots (${L.shni.minShares} shares).`;
      else if (L.shni.maxLots != null && lots > L.shni.maxLots) f.qty = `S-HNI can be at most ${L.shni.maxLots} lots (₹10 lakh). Use B-HNI above that.`;
    }
    if (category === 'bhni' && lots < L.bhni.minLots) f.qty = `B-HNI starts at ${L.bhni.minLots} lots (above ₹10 lakh).`;
  }
  let payMode = 'upi';
  if (blockAmt > UPI_MAX || !client.upi) payMode = 'asba';
  if (payMode === 'asba' && !client.hasBank) {
    f.payment = blockAmt > UPI_MAX ? 'Above ₹5 lakh UPI cannot be used. Add a bank account to this client for ASBA.' : 'This client has no UPI ID or bank account.';
  }
  if (Object.keys(f).length) return { ok: false, fields: f, value: null };
  return { ok: true, fields: {}, value: { category, qty, price, cutoff, amount: blockAmt, payMode, lots, bidAmount: amount } };
}

// ---------------------------------------------------------------------------------------------
// DB helpers
// ---------------------------------------------------------------------------------------------
const rowOne = async (q, sql, p) => (await q.query(sql, p)).rows[0] || null;
async function activeBroker(brokerId, q = db) {
  const b = await rowOne(q, "SELECT id, code, firm, name FROM brokers WHERE id = $1 AND status = 'active'", [brokerId]);
  if (!b) throw new HttpError(401, 'Please sign in.');
  return b;
}

function clientOut(r, { full = true } = {}) {
  let pan = r.pan_masked;
  if (full) { try { pan = panCrypto.decryptPan(r.pan_enc); } catch { /* key missing: masked */ } }
  return {
    id: r.id, name: r.name, pan, panMasked: r.pan_masked, mobile: r.mobile, email: r.email, dob: r.dob || '', familyGroup: r.family_group, subBroker: r.sub_broker,
    dpType: r.dp_type, dpId: r.dp_id, dpClientId: r.dp_client_id, demat: r.dp_type === 'CDSL' ? `${r.dp_id}${r.dp_client_id}` : `${r.dp_id} ${r.dp_client_id}`,
    upi: r.upi, bankName: r.bank_name, bankMasked: r.bank_acc_masked, hasBank: Boolean(r.bank_acc_enc), ifsc: r.ifsc, category: r.category,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

function encPair(value, purpose) {
  if (!value) return { enc: null, masked: '' };
  return keyGuard(() => ({ enc: panCrypto.encrypt(value, purpose), masked: purpose === 'pan' ? maskPan(value) : maskAcc(value) }));
}

async function insertClient(q, brokerId, v) {
  const pan = keyGuard(() => ({ enc: panCrypto.encryptPan(v.pan), hash: panCrypto.panHash(v.pan) }));
  const acc = encPair(v.bankAccount, 'bank');
  const r = await rowOne(q,
    `INSERT INTO broker_clients (id, broker_id, family_group, sub_broker, name, pan_enc, pan_hash, pan_masked, mobile, email, dob, dp_type, dp_id, dp_client_id, upi, bank_name, bank_acc_enc, bank_acc_masked, ifsc, category)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
     ON CONFLICT (broker_id, pan_hash) DO NOTHING RETURNING *`,
    [crypto.randomUUID(), brokerId, v.familyGroup, v.subBroker, v.name, pan.enc, pan.hash, maskPan(v.pan), v.mobile, v.email, v.dob, v.dpType, v.dpId, v.dpClientId, v.upi, v.bankName, acc.enc, acc.masked, v.ifsc, v.category]);
  return r;
}

// ---------------------------------------------------------------------------------------------
// Clients API
// ---------------------------------------------------------------------------------------------
export async function listClients(brokerId) {
  await activeBroker(brokerId);
  const rows = await db.many(
    `SELECT c.*, (SELECT count(*) FROM broker_bids b WHERE b.client_id = c.id AND b.status <> 'cancelled')::int AS bids
     FROM broker_clients c WHERE c.broker_id = $1 AND c.status = 'active' ORDER BY c.family_group, c.name`, [brokerId]);
  const clients = rows.map((r) => ({ ...clientOut(r), bids: r.bids }));
  const groups = [...new Set(clients.map((c) => c.familyGroup).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return { clients, groups };
}

export async function getClient(brokerId, id) {
  if (!isUuid(id)) throw new HttpError(404, NOT_FOUND);
  const r = await db.one("SELECT * FROM broker_clients WHERE id = $1 AND broker_id = $2 AND status = 'active'", [id, brokerId]);
  if (!r) throw new HttpError(404, NOT_FOUND);
  return { client: clientOut(r) };
}

export async function createClient(brokerId, body) {
  const b = await activeBroker(brokerId);
  const v = validateClient(body);
  if (!v.ok) throw new HttpError(400, 'Please fix the highlighted fields.', v.fields);
  const r = await insertClient(db, brokerId, v.value);
  if (!r) throw new HttpError(409, 'A client with this PAN is already in your list.', { pan: 'A client with this PAN is already in your list.' });
  await audit(`broker:${b.code}`, 'broker.client.create', r.id, `${v.value.name} ${maskPan(v.value.pan)}`);
  return { client: clientOut(r) };
}

export async function updateClient(brokerId, id, body) {
  const b = await activeBroker(brokerId);
  if (!isUuid(id)) throw new HttpError(404, NOT_FOUND);
  const cur = await db.one("SELECT * FROM broker_clients WHERE id = $1 AND broker_id = $2 AND status = 'active'", [id, brokerId]);
  if (!cur) throw new HttpError(404, NOT_FOUND);
  // PAN cannot change (applications are tied to it). An empty bank account keeps the saved one.
  let pan = ''; try { pan = panCrypto.decryptPan(cur.pan_enc); } catch { throw new HttpError(503, 'Client details cannot be changed right now (PAN_ENC_KEY is not set).'); }
  const keepBank = !str(body.bankAccount) && cur.bank_acc_enc;
  const v = validateClient({ ...body, pan, bankAccount: keepBank ? '000000' : body.bankAccount, ifsc: body.ifsc ?? cur.ifsc });
  if (!v.ok) throw new HttpError(400, 'Please fix the highlighted fields.', v.fields);
  const x = v.value;
  const acc = keepBank ? { enc: cur.bank_acc_enc, masked: cur.bank_acc_masked } : encPair(x.bankAccount, 'bank');
  const r = await db.one(
    `UPDATE broker_clients SET family_group=$3, sub_broker=$4, name=$5, mobile=$6, email=$7, dob=$8, dp_type=$9, dp_id=$10, dp_client_id=$11, upi=$12,
       bank_name=$13, bank_acc_enc=$14, bank_acc_masked=$15, ifsc=$16, category=$17, updated_at=now() WHERE id=$1 AND broker_id=$2 RETURNING *`,
    [id, brokerId, x.familyGroup, x.subBroker, x.name, x.mobile, x.email, x.dob, x.dpType, x.dpId, x.dpClientId, x.upi, x.bankName, acc.enc, acc.masked, acc.enc ? x.ifsc : '', x.category]);
  await audit(`broker:${b.code}`, 'broker.client.update', id, x.name);
  return { client: clientOut(r) };
}

export async function archiveClient(brokerId, id) {
  const b = await activeBroker(brokerId);
  if (!isUuid(id)) throw new HttpError(404, NOT_FOUND);
  const live = await db.one(`SELECT count(*)::int AS n FROM broker_bids b JOIN ipos i ON i.id = b.ipo_id WHERE b.client_id = $1 AND b.broker_id = $2 AND b.status IN ('queued','submitted','accepted','cancel_requested') AND i.list_date >= $3`, [id, brokerId, todayIST()]);
  if (live && live.n) throw new HttpError(409, 'This client has an active IPO application. Cancel it first.');
  const r = await db.one("UPDATE broker_clients SET status = 'archived', updated_at = now() WHERE id = $1 AND broker_id = $2 AND status = 'active' RETURNING id, name", [id, brokerId]);
  if (!r) throw new HttpError(404, NOT_FOUND);
  // Free the PAN so the same client can be added again later.
  await db.query("UPDATE broker_clients SET pan_hash = pan_hash || ':archived:' || id::text WHERE id = $1", [id]);
  await audit(`broker:${b.code}`, 'broker.client.archive', id, r.name);
  return { ok: true };
}

/** Bulk upload. body: { csv, dryRun }. Each row is checked; with dryRun nothing is saved. */
export async function importClients(brokerId, body = {}) {
  const b = await activeBroker(brokerId);
  const { rows, error } = parseClientCsv(typeof body.csv === 'string' ? body.csv : '');
  if (error) throw new HttpError(400, error, { csv: error });
  if (!rows.length) throw new HttpError(400, 'No clients found in the file.', { csv: 'No clients found in the file.' });
  const dryRun = body.dryRun !== false;
  const existing = new Set((await db.many('SELECT pan_hash FROM broker_clients WHERE broker_id = $1', [brokerId])).map((r) => r.pan_hash));
  const seen = new Set();
  const results = [];
  for (const r of rows) {
    const v = validateClient(r.input);
    const label = { line: r.line, name: str(r.input.name, 100), pan: str(r.input.pan, 12).toUpperCase() };
    if (!v.ok) { results.push({ ...label, status: 'error', errors: Object.values(v.fields) }); continue; }
    const h = keyGuard(() => panCrypto.panHash(v.value.pan));
    if (seen.has(h)) { results.push({ ...label, status: 'error', errors: ['This PAN appears twice in the file.'] }); continue; }
    seen.add(h);
    if (existing.has(h)) { results.push({ ...label, status: 'exists', errors: ['Already in your client list. Skipped.'] }); continue; }
    results.push({ ...label, status: 'ok', errors: [], value: v.value });
  }
  let added = 0;
  if (!dryRun) {
    await db.tx(async (q) => {
      for (const r of results) {
        if (r.status !== 'ok') continue;
        const row = await insertClient(q, brokerId, r.value);
        if (row) { added++; r.status = 'added'; } else { r.status = 'exists'; r.errors = ['Already in your client list. Skipped.']; }
      }
    });
    await audit(`broker:${b.code}`, 'broker.client.import', '', `${added} added of ${rows.length}`);
  }
  const out = results.map(({ value, ...rest }) => rest);
  const n = (s) => out.filter((r) => r.status === s).length;
  return { dryRun, total: out.length, ready: n('ok'), added, existing: n('exists'), errors: n('error'), rows: out };
}

export const csvTemplate = () => CSV_TEMPLATE;

// ---------------------------------------------------------------------------------------------
// IPO dashboard + one IPO
// ---------------------------------------------------------------------------------------------
const ipoCard = (i, t) => {
  const L = applyLimits(i);
  return {
    id: i.id, slug: i.slug, name: i.name, type: i.type, exch: i.exch, priceLow: i.priceLow, priceHigh: i.priceHigh, lot: i.lot, sizeCr: i.sizeCr,
    open: i.open, close: i.close, allot: i.allot, list: i.list, listingPrice: i.listingPrice, logoUrl: i.logo ? `/logo/${i.logo}` : null,
    status: statusOf(i, t), canBid: biddingOpen(i, t),
    limits: L ? { lotAmount: L.lotAmount, sme: L.sme, retail: L.retail, shni: L.shni, bhni: L.bhni } : null,
  };
};

export async function ipoDashboard(brokerId) {
  await activeBroker(brokerId);
  const t = todayIST();
  // Open and upcoming IPOs, plus those that closed in the last 30 days (status / allotment).
  const ipos = (await db.many(
    `SELECT * FROM ipos WHERE deleted_at IS NULL AND (close_date >= $1 OR list_date >= ($1::date - 30)) ORDER BY
       CASE WHEN open_date <= $1 AND close_date >= $1 THEN 0 WHEN open_date > $1 THEN 1 ELSE 2 END, open_date, name`, [t])).map(rowToIpo);
  const stats = await db.many(
    `SELECT ipo_id, count(*) FILTER (WHERE status NOT IN ('cancelled','rejected'))::int AS live,
       count(*) FILTER (WHERE status = 'queued')::int AS queued,
       count(*) FILTER (WHERE status = 'allotted')::int AS allotted,
       coalesce(sum(amount) FILTER (WHERE status NOT IN ('cancelled','rejected')),0)::bigint AS amount
     FROM broker_bids WHERE broker_id = $1 GROUP BY ipo_id`, [brokerId]);
  const by = Object.fromEntries(stats.map((s) => [s.ipo_id, s]));
  const totals = await db.one(
    `SELECT (SELECT count(*) FROM broker_clients WHERE broker_id = $1 AND status = 'active')::int AS clients,
       (SELECT count(*) FROM broker_bids WHERE broker_id = $1 AND status NOT IN ('cancelled','rejected') AND created_at >= date_trunc('month', now()))::int AS bids_month,
       (SELECT coalesce(sum(amount),0) FROM broker_bids WHERE broker_id = $1 AND status NOT IN ('cancelled','rejected') AND created_at >= date_trunc('month', now()))::bigint AS amount_month,
       (SELECT count(*) FROM broker_bids WHERE broker_id = $1 AND status = 'queued')::int AS queued`, [brokerId]);
  return {
    today: t,
    totals: { clients: totals.clients, bidsThisMonth: totals.bids_month, amountThisMonth: Number(totals.amount_month), queued: totals.queued },
    ipos: ipos.map((i) => {
      const s = by[i.id] || {};
      return { ...ipoCard(i, t), bids: s.live || 0, queued: s.queued || 0, allotted: s.allotted || 0, amount: Number(s.amount || 0) };
    }),
  };
}

async function loadIpo(ipoId, q = db) {
  if (typeof ipoId !== 'string' || !ipoId || ipoId.length > 200) throw new HttpError(404, 'IPO not found');
  const r = await rowOne(q, 'SELECT * FROM ipos WHERE (id = $1 OR slug = $1) AND deleted_at IS NULL LIMIT 1', [ipoId]);
  if (!r) throw new HttpError(404, 'IPO not found');
  return rowToIpo(r);
}

function bidOut(r) {
  return {
    id: r.id, appNo: r.app_no, ipoId: r.ipo_id, ipoName: r.ipo_name, clientId: r.client_id, clientName: r.client_name, panMasked: r.pan_masked,
    familyGroup: r.family_group || '', category: r.category, qty: r.qty, price: r.price, cutoff: r.cutoff, amount: Number(r.amount), payMode: r.pay_mode, upi: r.upi,
    status: r.status, allottedQty: r.allotted_qty, exchRef: r.exch_ref, exchMsg: r.exch_msg, batchId: r.batch_id, history: r.history || [], createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
const BID_SELECT = `SELECT b.*, i.name AS ipo_name, c.name AS client_name, c.pan_masked, c.family_group FROM broker_bids b JOIN ipos i ON i.id = b.ipo_id JOIN broker_clients c ON c.id = b.client_id`;

export async function ipoForBroker(brokerId, ipoId) {
  await activeBroker(brokerId);
  const ipo = await loadIpo(ipoId);
  const t = todayIST();
  const bids = (await db.many(`${BID_SELECT} WHERE b.broker_id = $1 AND b.ipo_id = $2 ORDER BY b.created_at DESC`, [brokerId, ipo.id])).map(bidOut);
  return { today: t, ipo: ipoCard(ipo, t), bids };
}

export async function listBids(brokerId, query = {}) {
  await activeBroker(brokerId);
  const p = [brokerId]; let where = 'b.broker_id = $1';
  if (query.ipoId) { p.push(String(query.ipoId)); where += ` AND b.ipo_id = $${p.length}`; }
  if (query.clientId && isUuid(query.clientId)) { p.push(query.clientId); where += ` AND b.client_id = $${p.length}`; }
  const rows = await db.many(`${BID_SELECT} WHERE ${where} ORDER BY b.created_at DESC LIMIT 1000`, p);
  return { bids: rows.map(bidOut) };
}

// ---------------------------------------------------------------------------------------------
// Place / modify / cancel
// ---------------------------------------------------------------------------------------------
async function nextAppNo(q) {
  const r = await rowOne(q, "SELECT nextval('broker_bid_seq') AS n, to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYMMDD') AS d");
  return `IS${r.d}${String(r.n).padStart(6, '0')}`;
}
const hist = (action, by, extra = {}) => ({ at: new Date().toISOString(), action, by, ...extra });

/**
 * body: { ipoId, bids: [{ clientId, category, qty, price, cutoff }] }   (bulk, or single with one row)
 *    or { ipoId, client: { …new investor… }, bid: { category, qty, price, cutoff } }   (single, new investor)
 * Each row is placed on its own; one bad row doesn't stop the others. → { placed, failed, results }
 */
export async function placeBids(brokerId, body = {}) {
  const b = await activeBroker(brokerId);
  const ipo = await loadIpo(body.ipoId);
  const t = todayIST();
  if (!biddingOpen(ipo, t)) throw new HttpError(409, 'Bidding for this IPO has closed.');
  let rows = Array.isArray(body.bids) ? body.bids : [];
  let createdClient = null;
  if (body.client && typeof body.client === 'object') {
    const v = validateClient(body.client);
    if (!v.ok) throw new HttpError(400, 'Please fix the investor details.', v.fields);
    const h = keyGuard(() => panCrypto.panHash(v.value.pan));
    let c = await db.one("SELECT * FROM broker_clients WHERE broker_id = $1 AND pan_hash = $2 AND status = 'active'", [brokerId, h]);
    if (!c) { c = await insertClient(db, brokerId, v.value); createdClient = c && clientOut(c); }
    if (!c) throw new HttpError(409, 'Could not save this investor. Try again.');
    rows = [{ ...(body.bid || {}), clientId: c.id }];
  }
  if (!rows.length) throw new HttpError(400, 'Select at least one client.');
  if (rows.length > MAX_BULK_BIDS) throw new HttpError(400, `At most ${MAX_BULK_BIDS} applications at a time.`);
  const ids = [...new Set(rows.map((r) => r && r.clientId).filter(isUuid))];
  const clients = Object.fromEntries((await db.many("SELECT * FROM broker_clients WHERE broker_id = $1 AND status = 'active' AND id = ANY($2::uuid[])", [brokerId, ids])).map((c) => [c.id, c]));
  const batchId = rows.length > 1 ? crypto.randomUUID() : null;
  const results = [];
  for (const r of rows) {
    const c = r && clients[r.clientId];
    if (!c) { results.push({ clientId: r && r.clientId, ok: false, error: NOT_FOUND }); continue; }
    const chk = checkBid(ipo, r, { upi: c.upi, hasBank: Boolean(c.bank_acc_enc) });
    if (!chk.ok) { results.push({ clientId: c.id, clientName: c.name, ok: false, error: Object.values(chk.fields)[0], fields: chk.fields }); continue; }
    const v = chk.value;
    try {
      const row = await db.tx(async (q) => {
        const appNo = await nextAppNo(q);
        return rowOne(q,
          `INSERT INTO broker_bids (id, app_no, broker_id, client_id, ipo_id, batch_id, category, qty, price, cutoff, amount, pay_mode, upi, status, history)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'queued',$14::jsonb) RETURNING *`,
          [crypto.randomUUID(), appNo, brokerId, c.id, ipo.id, batchId, v.category, v.qty, v.price, v.cutoff, v.amount, v.payMode, v.payMode === 'upi' ? c.upi : '',
            JSON.stringify([hist('placed', `broker:${b.code}`, { qty: v.qty, price: v.price, cutoff: v.cutoff, category: v.category })])]);
      });
      results.push({ clientId: c.id, clientName: c.name, ok: true, bid: bidOut({ ...row, ipo_name: ipo.name, client_name: c.name, pan_masked: c.pan_masked, family_group: c.family_group }) });
    } catch (err) {
      if (err && err.code === '23505') { results.push({ clientId: c.id, clientName: c.name, ok: false, error: 'This client already has an application in this IPO. Modify it instead.' }); continue; }
      throw err;
    }
  }
  const placed = results.filter((r) => r.ok).length;
  if (placed) await audit(`broker:${b.code}`, 'broker.bid.place', ipo.id, `${placed} placed, ${results.length - placed} failed${batchId ? ` batch ${batchId}` : ''}`);
  return { ipoId: ipo.id, batchId, placed, failed: results.length - placed, results, client: createdClient };
}

async function ownBid(q, brokerId, id) {
  if (!isUuid(id)) throw new HttpError(404, 'Application not found');
  const r = await rowOne(q, 'SELECT * FROM broker_bids WHERE id = $1 AND broker_id = $2 FOR UPDATE', [id, brokerId]);
  if (!r) throw new HttpError(404, 'Application not found');
  return r;
}

export async function modifyBid(brokerId, id, body = {}) {
  const b = await activeBroker(brokerId);
  const out = await db.tx(async (q) => {
    const cur = await ownBid(q, brokerId, id);
    if (!EDITABLE.has(cur.status)) throw new HttpError(409, 'This application can no longer be changed.');
    const ipo = await loadIpo(cur.ipo_id, q);
    if (!biddingOpen(ipo, todayIST())) throw new HttpError(409, 'Bidding for this IPO has closed.');
    const c = await rowOne(q, 'SELECT * FROM broker_clients WHERE id = $1', [cur.client_id]);
    const chk = checkBid(ipo, { category: body.category || cur.category, qty: body.qty, price: body.price, cutoff: body.cutoff }, { upi: c.upi, hasBank: Boolean(c.bank_acc_enc) });
    if (!chk.ok) throw new HttpError(400, Object.values(chk.fields)[0], chk.fields);
    const v = chk.value;
    if (v.qty === cur.qty && v.price === cur.price && v.cutoff === cur.cutoff && v.category === cur.category) throw new HttpError(400, 'Nothing changed.');
    const h = [...(cur.history || []), hist('modified', `broker:${b.code}`, { from: { qty: cur.qty, price: cur.price, cutoff: cur.cutoff, category: cur.category }, to: { qty: v.qty, price: v.price, cutoff: v.cutoff, category: v.category } })];
    // A bid already at the exchange goes back to the queue so the connector sends the modification.
    return rowOne(q,
      `UPDATE broker_bids SET category=$3, qty=$4, price=$5, cutoff=$6, amount=$7, pay_mode=$8, upi=$9, status = CASE WHEN exch_ref = '' THEN 'queued' ELSE 'submitted' END,
         history=$10::jsonb, updated_at=now() WHERE id=$1 AND broker_id=$2 RETURNING *`,
      [id, brokerId, v.category, v.qty, v.price, v.cutoff, v.amount, v.payMode, v.payMode === 'upi' ? c.upi : '', JSON.stringify(h)]);
  });
  await audit(`broker:${b.code}`, 'broker.bid.modify', out.app_no, `${out.qty} @ ${out.cutoff ? 'cut-off' : out.price}`);
  const full = await db.one(`${BID_SELECT} WHERE b.id = $1`, [id]);
  return { bid: bidOut(full) };
}

export async function cancelBid(brokerId, id) {
  const b = await activeBroker(brokerId);
  const out = await db.tx(async (q) => {
    const cur = await ownBid(q, brokerId, id);
    if (!EDITABLE.has(cur.status)) throw new HttpError(409, 'This application can no longer be cancelled.');
    const ipo = await loadIpo(cur.ipo_id, q);
    if (!biddingOpen(ipo, todayIST())) throw new HttpError(409, 'Bidding for this IPO has closed.');
    // Not yet at the exchange → cancelled right away. At the exchange → the connector sends the cancel.
    const next = cur.exch_ref ? 'cancel_requested' : 'cancelled';
    const h = [...(cur.history || []), hist(next === 'cancelled' ? 'cancelled' : 'cancel_requested', `broker:${b.code}`)];
    return rowOne(q, 'UPDATE broker_bids SET status=$3, history=$4::jsonb, updated_at=now() WHERE id=$1 AND broker_id=$2 RETURNING *', [id, brokerId, next, JSON.stringify(h)]);
  });
  await audit(`broker:${b.code}`, 'broker.bid.cancel', out.app_no, out.status);
  const full = await db.one(`${BID_SELECT} WHERE b.id = $1`, [id]);
  return { bid: bidOut(full) };
}

// ---------------------------------------------------------------------------------------------
// Form printing: full investor details for the broker's own applications (decrypted in memory).
// ---------------------------------------------------------------------------------------------
export async function formData(brokerId, query = {}) {
  const b = await activeBroker(brokerId);
  const ipo = await loadIpo(query.ipoId);
  const p = [brokerId, ipo.id]; let extra = '';
  const ids = String(query.ids || '').split(',').filter(isUuid).slice(0, 500);
  if (ids.length) { p.push(ids); extra = ` AND b.id = ANY($3::uuid[])`; }
  const rows = await db.many(
    `SELECT b.*, c.name AS client_name, c.pan_enc, c.pan_masked, c.mobile, c.email, c.dp_type, c.dp_id, c.dp_client_id, c.bank_name, c.bank_acc_enc, c.ifsc, c.family_group, c.sub_broker
     FROM broker_bids b JOIN broker_clients c ON c.id = b.client_id WHERE b.broker_id = $1 AND b.ipo_id = $2 AND b.status NOT IN ('cancelled','rejected')${extra}
     ORDER BY c.family_group, c.name`, p);
  const dec = (blob, purpose) => { if (!blob) return ''; try { return panCrypto.decrypt(blob, purpose); } catch { return ''; } };
  const t = todayIST();
  return {
    broker: { code: b.code, firm: b.firm, name: b.name },
    ipo: ipoCard(ipo, t),
    forms: rows.map((r) => ({
      id: r.id, appNo: r.app_no, name: r.client_name, pan: dec(r.pan_enc, 'pan') || r.pan_masked, mobile: r.mobile, email: r.email,
      dpType: r.dp_type, dpId: r.dp_id, dpClientId: r.dp_client_id, familyGroup: r.family_group, subBroker: r.sub_broker,
      category: r.category, qty: r.qty, price: r.price, cutoff: r.cutoff, amount: Number(r.amount), payMode: r.pay_mode, upi: r.upi,
      bankName: r.bank_name, bankAccount: r.pay_mode === 'asba' ? dec(r.bank_acc_enc, 'bank') : '', ifsc: r.pay_mode === 'asba' ? r.ifsc : '',
      status: r.status, createdAt: r.created_at,
    })),
  };
}
