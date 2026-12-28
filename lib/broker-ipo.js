// Partner portal — IPO section. A broker's own clients (add one, CSV bulk upload) and the IPO
// applications the broker places for them: bulk apply, single apply, modify / cancel, bid and
// allotment status, and printable application forms.
//
// Sending bids to the exchange is NOT done here. Every new application is saved as 'queued' with
// an IPO Saathi application number; the exchange connector (BSE iBBS, lib/bse-ibbs.js once its
// API is documented) picks queued rows up and moves them to submitted / accepted / rejected.
//
// Pure rules (validateClient, checkBid, mapSheetRows, bidSummary …) are exported for unit tests.
import crypto from 'node:crypto';
import * as db from './db.js';
import * as panCrypto from './crypto-pan.js';
import { HttpError } from './http.js';
import { todayIST } from './dates.js';
import { isUuid, PAN_RE, normalizePhone } from './validate.js';
import { audit, maskPan, rowToIpo, statusOf, applyLimits, RateLimiter } from './core.js';
import { getPartnerSettings } from './partners.js';
import { readSheet, writeXlsx, SheetError } from './sheet.js';
import { log } from './log.js';
import { exchangeForNewBid } from './bid-routing.js';

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------
export const BID_CATEGORIES = ['retail', 'hni', 'employee'];
export const CATEGORY_LABEL = { retail: 'Individual', hni: 'HNI', employee: 'Employee' };
/** Categories that may bid at cut-off (SEBI: individual investors only, never HNI / NII). */
export const CUTOFF_OK = new Set(['retail', 'employee']);
/** NPCI / SEBI: UPI can block at most ₹5 lakh for an IPO application. Above that, bank ASBA. */
export const UPI_MAX = 500000;
/** Employee quota: up to ₹5 lakh (₹2 lakh first, then the unsubscribed part). */
export const EMPLOYEE_MAX = 500000;
export const RETAIL_MAX = 200000;
/** Applications that still hold a slot (one application per PAN per IPO). */
export const LIVE_STATUSES = ['queued', 'submitted', 'accepted', 'cancel_requested', 'allotted', 'not_allotted'];
const EDITABLE = new Set(['queued', 'submitted', 'accepted']);
const SENDING_MSG = 'This application is being sent to the exchange. Try again in a minute.';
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
export const TAX_STATUSES = { IND: 'Individual', HUF: 'HUF', NRI: 'NRI', CORP: 'Body corporate', TRUST: 'Trust', OTH: 'Others' };
/** 4th character of a PAN tells the holder type: P person, H HUF, C company, T trust. */
const PAN_TYPE_FOR = { IND: 'P', NRI: 'P', HUF: 'H', CORP: 'C', TRUST: 'T' };
export const MAX_ACCOUNTS = 5;
const PIN_RE = /^[1-9][0-9]{5}$/;
const shortId = () => crypto.randomBytes(5).toString('hex');

/** Normalizes a demat account. NSDL: DP ID IN301234 (or 301234) + 8-digit client ID. CDSL: 16-digit BO ID. */
export function normalizeDemat(dpType, dpId, clientId) {
  const t = String(dpType || '').trim().toUpperCase();
  let d = String(dpId ?? '').replace(/\s+/g, '').toUpperCase(), c = String(clientId ?? '').replace(/\s+/g, '');
  if (t === 'NSDL') {
    if (/^IN[0-9]{14}$/.test(d) && !c) { c = d.slice(8); d = d.slice(0, 8); }
    if (/^[0-9]{6}$/.test(d)) d = 'IN' + d;
    return NSDL_DP_RE.test(d) && CLIENT8_RE.test(c) ? { dpType: 'NSDL', dpId: d, clientId: c } : null;
  }
  if (t === 'CDSL') {
    const bo = CDSL_BO_RE.test(d) && (!c || d.endsWith(c)) ? d : `${d}${c}`;
    return CDSL_BO_RE.test(bo) ? { dpType: 'CDSL', dpId: bo.slice(0, 8), clientId: bo.slice(8) } : null;
  }
  return null;
}
const dematKey = (x) => `${x.dpType}:${x.dpId}${x.clientId}`;
function oneDefault(list) {
  if (!list.length) return list;
  let i = list.findIndex((x) => x.isDefault);
  if (i < 0) i = 0;
  return list.map((x, k) => ({ ...x, isDefault: k === i }));
}
const asList = (v) => (Array.isArray(v) ? v.slice(0, 20) : []);

/**
 * b: { name, pan, taxStatus, mobile, email, pincode, address, city, familyGroup, subBroker, category, active, remarks,
 *      demats: [{ id, dpType, dpId, clientId, isDefault }], banks: [{ id, bankName, branch, ifsc, account, isDefault }],
 *      upis: [{ id, upi, isDefault }] }
 * existingBanks: the saved banks (with accEnc), so a bank row with its id and a blank account keeps its number.
 * → { ok, value, fields }. Field keys for list rows look like "demats.0.dpId".
 */
export function validateClient(b = {}, { existingBanks = [] } = {}) {
  const f = {};
  const name = str(b.name, 120).replace(/\s+/g, ' ').toUpperCase();
  const pan = str(b.pan, 20).replace(/\s+/g, '').toUpperCase();
  const taxStatus = str(b.taxStatus, 10).toUpperCase() || 'IND';
  const mobileRaw = str(b.mobile, 20);
  const mobile = mobileRaw ? normalizePhone(mobileRaw) : '';
  const email = str(b.email, 200).toLowerCase();
  const pincode = str(b.pincode, 10).replace(/\s+/g, '');
  const address = str(b.address, 400).replace(/\s+/g, ' ');
  const city = str(b.city, 80).replace(/\s+/g, ' ').toUpperCase();
  const familyGroup = str(b.familyGroup, 80).replace(/\s+/g, ' ').toUpperCase();
  const subBroker = str(b.subBroker, 40).toUpperCase();
  const category = str(b.category, 20).toLowerCase() || 'retail';
  const remarks = str(b.remarks, 300);
  const active = b.active === undefined ? true : !(b.active === false || /^(false|0|no|inactive|in-active|n)$/i.test(String(b.active).trim()));
  if (!name) f.name = 'Enter the first applicant name as on PAN.';
  else if (name.length > 100) f.name = 'Name can be at most 100 characters.';
  if (!PAN_RE.test(pan)) f.pan = 'PAN should be 5 letters, 4 digits, 1 letter (e.g. ABCDE1234F).';
  if (!TAX_STATUSES[taxStatus]) f.taxStatus = 'Choose a status (IND, HUF, NRI, CORP, TRUST or OTH).';
  else if (!f.pan && PAN_TYPE_FOR[taxStatus] && pan[3] !== PAN_TYPE_FOR[taxStatus]) f.taxStatus = `This PAN doesn't belong to a${taxStatus === 'IND' ? 'n individual' : taxStatus === 'HUF' ? ' HUF' : taxStatus === 'NRI' ? 'n individual (NRI)' : taxStatus === 'CORP' ? ' company' : ' trust'} (4th letter is ${pan[3]}).`;
  if (mobileRaw && !mobile) f.mobile = 'Enter a valid 10-digit mobile number.';
  if (email && !EMAIL_RE.test(email)) f.email = 'Enter a valid email address.';
  if (pincode && !PIN_RE.test(pincode)) f.pincode = 'PIN code is 6 digits.';
  if (address.length > 300) f.address = 'Address can be at most 300 characters.';
  if (familyGroup.length > 60) f.familyGroup = 'Group name can be at most 60 characters.';
  if (subBroker.length > 30) f.subBroker = 'Sub-broker code can be at most 30 characters.';
  if (!BID_CATEGORIES.includes(category)) f.category = 'Choose a valid category.';

  const demats = []; const seenD = new Set();
  asList(b.demats).forEach((d, i) => {
    if (!d || (!str(d.dpId) && !str(d.clientId))) return;
    const t = String(d.dpType || '').trim().toUpperCase();
    const n = normalizeDemat(t, d.dpId, d.clientId);
    if (!['NSDL', 'CDSL'].includes(t)) { f[`demats.${i}.dpType`] = 'Choose NSDL or CDSL.'; return; }
    if (!n) {
      if (t === 'NSDL') {
        const dd = String(d.dpId ?? '').replace(/\s+/g, '').toUpperCase();
        const dOk = NSDL_DP_RE.test(dd) || /^[0-9]{6}$/.test(dd) || /^IN[0-9]{14}$/.test(dd);
        f[`demats.${i}.${dOk ? 'clientId' : 'dpId'}`] = dOk ? 'NSDL client ID is 8 digits.' : 'NSDL DP ID is IN + 6 digits, like IN301234.';
      } else f[`demats.${i}.dpId`] = 'CDSL BO ID is 16 digits.';
      return;
    }
    if (seenD.has(dematKey(n))) { f[`demats.${i}.dpId`] = 'This demat account is listed twice.'; return; }
    seenD.add(dematKey(n));
    demats.push({ id: /^[a-f0-9]{10}$/.test(String(d.id || '')) ? d.id : shortId(), ...n, isDefault: Boolean(d.isDefault) });
  });
  if (!demats.length && !Object.keys(f).some((k) => k.startsWith('demats.'))) f['demats.0.dpId'] = 'Add at least one demat account.';
  if (demats.length > MAX_ACCOUNTS) f.demats = `At most ${MAX_ACCOUNTS} demat accounts.`;

  const banks = []; const seenB = new Set();
  asList(b.banks).forEach((x, i) => {
    if (!x) return;
    const bankName = str(x.bankName, 100), branch = str(x.branch, 80).toUpperCase(), ifsc = str(x.ifsc, 20).toUpperCase();
    const account = str(x.account, 30).replace(/\s+/g, '');
    const kept = !account && x.id ? existingBanks.find((e) => e.id === x.id) : null;
    if (!bankName && !account && !kept) return;
    if (!bankName) f[`banks.${i}.bankName`] = 'Choose the bank.';
    if (!kept && !ACC_RE.test(account)) f[`banks.${i}.account`] = 'Account number is 6 to 18 digits.';
    if (ifsc && !IFSC_RE.test(ifsc)) f[`banks.${i}.ifsc`] = 'IFSC looks like HDFC0001234.';
    const key = kept ? `k:${kept.id}` : `${bankName}:${account}`;
    if (seenB.has(key)) f[`banks.${i}.account`] = 'This bank account is listed twice.';
    seenB.add(key);
    banks.push({ id: kept ? kept.id : (/^[a-f0-9]{10}$/.test(String(x.id || '')) ? x.id : shortId()), bankName, branch, ifsc, account: kept ? null : account, kept: kept || null, isDefault: Boolean(x.isDefault) });
  });
  if (banks.length > MAX_ACCOUNTS) f.banks = `At most ${MAX_ACCOUNTS} bank accounts.`;

  const upis = []; const seenU = new Set();
  asList(b.upis).forEach((x, i) => {
    const upi = str(x && x.upi, 140).toLowerCase();
    if (!upi) return;
    if (!UPI_RE.test(upi)) { f[`upis.${i}.upi`] = 'UPI ID looks like 9876543210@ybl.'; return; }
    if (seenU.has(upi)) { f[`upis.${i}.upi`] = 'This UPI ID is listed twice.'; return; }
    seenU.add(upi);
    upis.push({ id: /^[a-f0-9]{10}$/.test(String(x.id || '')) ? x.id : shortId(), upi, isDefault: Boolean(x.isDefault) });
  });
  if (upis.length > MAX_ACCOUNTS) f.upis = `At most ${MAX_ACCOUNTS} UPI IDs.`;
  if (!upis.length && !banks.length && !Object.keys(f).some((k) => k.startsWith('upis.') || k.startsWith('banks.'))) f['upis.0.upi'] = 'Add a UPI ID or a bank account, so applications can be paid.';

  const ok = Object.keys(f).length === 0;
  return {
    ok, fields: f,
    value: ok ? { name, pan, taxStatus, mobile: mobile || '', email, pincode, address, city, familyGroup, subBroker, category, active, remarks, demats: oneDefault(demats), banks: oneDefault(banks), upis: oneDefault(upis) } : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Bulk upload sheet (pure). Columns follow the broker's template (BulkUploadTemplate.xls).
// ---------------------------------------------------------------------------------------------
export const SHEET_COLUMNS = ['Group', 'First Applicant', 'First Applicant PAN', 'Address', 'City', 'Pincode', 'Tel/Mobile', 'Email', 'NSDL/CDSL', 'DP ID', 'Client ID', 'ASBA Bank Name', 'ASBA Bank Branch', 'ASBA BANK Account No', 'UPI', 'Status', 'Active/InActive', 'Action'];
const COL_KEYS = ['familyGroup', 'name', 'pan', 'address', 'city', 'pincode', 'mobile', 'email', 'dpType', 'dpId', 'clientId', 'bankName', 'branch', 'account', 'upi', 'taxStatus', 'active', 'action'];
const HEADER_ALIASES = {
  familyGroup: ['group', 'group_name', 'family_group', 'family', 'family_name'], name: ['first_applicant', 'first_applicant_name', 'name', 'investor_name', 'client_name'],
  pan: ['first_applicant_pan', 'pan', 'pan_no', 'pan_number'], address: ['address'], city: ['city'], pincode: ['pincode', 'pin_code', 'pin'],
  mobile: ['tel_mobile', 'mobile', 'mobile_no', 'mobile_number', 'phone', 'tel'], email: ['email', 'email_id', 'email_address'],
  dpType: ['nsdl_cdsl', 'dp_type', 'depository'], dpId: ['dp_id', 'bo_id', 'dpid'], clientId: ['client_id', 'dp_client_id'],
  bankName: ['asba_bank_name', 'bank_name', 'bank'], branch: ['asba_bank_branch', 'bank_branch', 'branch', 'location'],
  account: ['asba_bank_account_no', 'bank_account', 'account_no', 'account_number', 'bank_account_no', 'bank_ac_no'], ifsc: ['ifsc', 'ifsc_code'],
  upi: ['upi', 'upi_id', 'bank_upi_id'], taxStatus: ['status', 'tax_status'], active: ['active_inactive', 'active'], action: ['action'],
  subBroker: ['sub_broker', 'subbroker_code', 'sub_broker_code'], category: ['category'], remarks: ['remarks', 'remark'],
};
const headerKey = (h) => { const k = String(h || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''); return Object.keys(HEADER_ALIASES).find((c) => HEADER_ALIASES[c].includes(k)) || null; };
const CAT_MAP = { retail: 'retail', rii: 'retail', ind: 'retail', individual: 'retail', individuals: 'retail', hni: 'hni', nii: 'hni', shni: 'hni', bhni: 'hni', highnetworthindividual: 'hni', highnetworthindividuals: 'hni', employee: 'employee', employees: 'employee', emp: 'employee' };

/** rows (array of arrays, first = header) → { rows: [{ line, raw, action, input }], error } */
export function mapSheetRows(all) {
  if (!all.length) return { rows: [], error: 'The file is empty.' };
  const keys = all[0].map(headerKey);
  if (!keys.includes('name') || !keys.includes('pan')) return { rows: [], error: 'The first row must be the template header (Group, First Applicant, First Applicant PAN, …). Download the template and try again.' };
  if (all.length - 1 > MAX_IMPORT_ROWS) return { rows: [], error: `At most ${MAX_IMPORT_ROWS} rows per file.` };
  const rows = all.slice(1).map((r, n) => [r, n]).filter(([r]) => r.some((x) => String(x ?? '').trim())).map(([r, n]) => {
    const o = {}; keys.forEach((k, i) => { if (k && o[k] === undefined) o[k] = String(r[i] ?? '').trim(); });
    let dpType = (o.dpType || '').toUpperCase();
    if (!dpType) dpType = /^IN/i.test(o.dpId || '') ? 'NSDL' : /^\d{16}$/.test((o.dpId || '').replace(/\s/g, '')) ? 'CDSL' : '';
    const cat = (o.category || '').toLowerCase().replace(/[^a-z]/g, '');
    const actRaw = (o.action || '').trim().toUpperCase();
    const action = ['D', 'DEL', 'DELETE', 'DEACTIVATE', 'REMOVE'].includes(actRaw) ? 'delete' : ['M', 'MOD', 'MODIFY', 'U', 'UPDATE', 'EDIT'].includes(actRaw) ? 'modify' : ['', 'A', 'ADD', 'NEW', 'N', 'I', 'INSERT'].includes(actRaw) ? 'add' : 'bad';
    const raw = {}; COL_KEYS.forEach((k, i) => { raw[SHEET_COLUMNS[i]] = o[k] || ''; });
    return {
      line: n + 2, raw, action,
      input: {
        name: o.name, pan: o.pan, taxStatus: o.taxStatus || 'IND', mobile: o.mobile, email: o.email, pincode: o.pincode, address: o.address, city: o.city,
        familyGroup: o.familyGroup, subBroker: o.subBroker, category: CAT_MAP[cat] || cat || 'retail', active: o.active === '' || o.active === undefined ? true : o.active, remarks: o.remarks,
        demats: o.dpId ? [{ dpType, dpId: o.dpId, clientId: o.clientId, isDefault: true }] : [],
        banks: o.bankName || o.account ? [{ bankName: o.bankName, branch: o.branch, ifsc: o.ifsc, account: o.account, isDefault: true }] : [],
        upis: o.upi ? [{ upi: o.upi, isDefault: true }] : [],
      },
    };
  });
  return { rows, error: null };
}

/** Merges new accounts into a saved list (no duplicates); the saved default stays default. */
export function mergeAccounts(saved = [], incoming = [], keyOf) {
  const out = saved.map((x) => ({ ...x }));
  const keys = new Set(out.map(keyOf));
  for (const x of incoming) { const k = keyOf(x); if (!keys.has(k)) { keys.add(k); out.push({ ...x, isDefault: out.length === 0 }); } }
  return out.slice(0, MAX_ACCOUNTS);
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
  if (cutoff && !CUTOFF_OK.has(category)) f.cutoff = 'Only Individual and Employee bids can use cut-off price. HNI must bid at a price.';
  if (!(Number.isInteger(price) && price > 0)) f.price = 'Enter a whole-rupee price.';
  else if (price < ipo.priceLow || price > ipo.priceHigh) f.price = `Price must be within the band ₹${ipo.priceLow} to ₹${ipo.priceHigh}.`;
  if (Object.keys(f).length) return { ok: false, fields: f, value: null };
  // Limits are checked at the price the money is blocked at: the cap price for cut-off, else the bid price.
  const amount = qty * price;
  const blockAmt = qty * (cutoff ? ipo.priceHigh : price);
  const lots = qty / ipo.lot;
  const L = applyLimits(ipo);
  if (L) {
    if (category === 'retail') {
      if (L.sme && lots !== L.retail.minLots) f.qty = `SME individual investors apply for exactly ${L.retail.minLots} lots (${L.retail.minShares} shares).`;
      else if (!L.sme && blockAmt > RETAIL_MAX) f.qty = `Individual applications can be at most ₹2,00,000 (up to ${L.retail.maxLots} lots, ${L.retail.maxShares} shares). Use HNI above that.`;
    }
    if (category === 'employee' && blockAmt > EMPLOYEE_MAX) f.qty = 'Employee applications can be at most ₹5,00,000.';
    if (category === 'hni' && lots < L.shni.minLots) f.qty = `HNI applications start at ${L.shni.minLots} lots (${L.shni.minShares} shares, above ₹2 lakh).`;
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
const dec = (blob, purpose) => { if (!blob) return ''; try { return panCrypto.decrypt(blob, purpose); } catch { return ''; } };
const defOf = (list) => (Array.isArray(list) && (list.find((x) => x.isDefault) || list[0])) || null;
const dematText = (d) => (d ? (d.dpType === 'CDSL' ? `${d.dpId}${d.clientId}` : `${d.dpId} ${d.clientId}`) : '');

function clientOut(r) {
  const pan = dec(r.pan_enc, 'pan') || r.pan_masked;
  const demats = (r.demats || []).map((d) => ({ id: d.id, dpType: d.dpType, dpId: d.dpId, clientId: d.clientId, isDefault: Boolean(d.isDefault), text: dematText(d) }));
  const banks = (r.banks || []).map((b) => ({ id: b.id, bankName: b.bankName, branch: b.branch || '', ifsc: b.ifsc || '', accMasked: b.accMasked, isDefault: Boolean(b.isDefault) }));
  const upis = (r.upis || []).map((u) => ({ id: u.id, upi: u.upi, isDefault: Boolean(u.isDefault) }));
  const d = defOf(demats), b = defOf(banks), u = defOf(upis);
  return {
    id: r.id, name: r.name, pan, panMasked: r.pan_masked, taxStatus: r.tax_status, mobile: r.mobile, email: r.email, address: r.address, city: r.city, pincode: r.pincode,
    familyGroup: r.family_group, subBroker: r.sub_broker, category: r.category, active: r.active, remarks: r.remarks, source: r.source,
    demats, banks, upis,
    // linked IPO Saathi app account (only while that person is still this broker's customer)
    appUser: r.app_user === undefined ? Boolean(r.user_id) : Boolean(r.app_user), customerId: r.app_user ? r.user_id : null,
    // defaults, for tables and bidding
    dpType: d ? d.dpType : '', demat: d ? d.text : '', upi: u ? u.upi : '', hasBank: Boolean(b), bankName: b ? b.bankName : '', bankMasked: b ? b.accMasked : '',
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

/** Validated banks → stored form (account encrypted, kept ones copied as they were). */
function storeBanks(banks) {
  return banks.map((b) => (b.kept
    ? { ...b.kept, bankName: b.bankName, branch: b.branch, ifsc: b.ifsc, isDefault: b.isDefault }
    : { id: b.id, bankName: b.bankName, branch: b.branch, ifsc: b.ifsc, accEnc: keyGuard(() => panCrypto.encrypt(b.account, 'bank')), accMasked: maskAcc(b.account), isDefault: b.isDefault }));
}
const storeList = (list) => list.map(({ kept, account, ...x }) => x);

async function insertClient(q, brokerId, v, source = 'manual') {
  const pan = keyGuard(() => ({ enc: panCrypto.encryptPan(v.pan), hash: panCrypto.panHash(v.pan) }));
  return rowOne(q,
    `INSERT INTO broker_clients (id, broker_id, family_group, sub_broker, name, pan_enc, pan_hash, pan_masked, tax_status, mobile, email, address, city, pincode, category, demats, banks, upis, active, remarks, source)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17::jsonb,$18::jsonb,$19,$20,$21)
     ON CONFLICT (broker_id, pan_hash) DO NOTHING RETURNING *`,
    [crypto.randomUUID(), brokerId, v.familyGroup, v.subBroker, v.name, pan.enc, pan.hash, maskPan(v.pan), v.taxStatus, v.mobile, v.email, v.address, v.city, v.pincode, v.category,
      JSON.stringify(storeList(v.demats)), JSON.stringify(storeBanks(v.banks)), JSON.stringify(storeList(v.upis)), v.active, v.remarks, source]);
}
async function updateClientRow(q, id, brokerId, v, banksStored) {
  return rowOne(q,
    `UPDATE broker_clients SET family_group=$3, sub_broker=$4, name=$5, tax_status=$6, mobile=$7, email=$8, address=$9, city=$10, pincode=$11, category=$12,
       demats=$13::jsonb, banks=$14::jsonb, upis=$15::jsonb, active=$16, remarks=$17, updated_at=now() WHERE id=$1 AND broker_id=$2 RETURNING *`,
    [id, brokerId, v.familyGroup, v.subBroker, v.name, v.taxStatus, v.mobile, v.email, v.address, v.city, v.pincode, v.category,
      JSON.stringify(storeList(v.demats)), JSON.stringify(banksStored), JSON.stringify(storeList(v.upis)), v.active, v.remarks]);
}

// ---------------------------------------------------------------------------------------------
// Clients API
// ---------------------------------------------------------------------------------------------
export async function listClients(brokerId) {
  await activeBroker(brokerId);
  await syncClientCustomers(db, brokerId);
  const rows = await db.many(
    `SELECT c.*, (SELECT count(*) FROM broker_bids b WHERE b.client_id = c.id AND b.status <> 'cancelled')::int AS bids,
       (cb.user_id IS NOT NULL) AS app_user
     FROM broker_clients c LEFT JOIN customer_brokers cb ON cb.user_id = c.user_id AND cb.broker_id = c.broker_id
     WHERE c.broker_id = $1 AND c.status = 'active' ORDER BY c.family_group, c.name`, [brokerId]);
  const clients = rows.map((r) => ({ ...clientOut(r), bids: r.bids }));
  const groups = [...new Set(clients.map((c) => c.familyGroup).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return { clients, groups };
}

/** One client with its app-customer link, as listClients shows it. */
async function clientRow(brokerId, id) {
  return db.one(
    `SELECT c.*, (cb.user_id IS NOT NULL) AS app_user FROM broker_clients c LEFT JOIN customer_brokers cb ON cb.user_id = c.user_id AND cb.broker_id = c.broker_id
     WHERE c.id = $1 AND c.broker_id = $2`, [id, brokerId]);
}

// ---------------------------------------------------------------------------------------------
// Clients ↔ app customers. One person, two roles: a broker's IPO client (PAN, demat, bank) and an
// IPO Saathi app customer (signed in with a mobile number). They are the same person when the
// client's mobile is the app account's phone, or when the broker used "Add as IPO client".
// ---------------------------------------------------------------------------------------------
/** Marks the broker's clients whose mobile is the phone of one of the broker's own app customers. */
async function syncClientCustomers(q, brokerId) {
  await q.query(
    `UPDATE broker_clients c SET user_id = u.id FROM users u JOIN customer_brokers cb ON cb.user_id = u.id
     WHERE c.broker_id = $1 AND cb.broker_id = $1 AND c.user_id IS NULL AND c.status = 'active' AND c.mobile <> '' AND u.phone = c.mobile`, [brokerId]);
}
/** App users with this mobile but no broker yet (inside the link window, before any app bid) become the broker's customers. */
async function linkClientUsers(q, brokerId, actor) {
  try {
    const s = await getPartnerSettings();
    const rows = (await q.query(
      `SELECT DISTINCT u.id FROM broker_clients c JOIN users u ON u.phone = c.mobile
       WHERE c.broker_id = $1 AND c.status = 'active' AND c.active AND c.mobile <> ''
         AND NOT EXISTS (SELECT 1 FROM customer_brokers cb WHERE cb.user_id = u.id)
         AND (now() - u.created_at) < make_interval(days => $2::int)
         AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.user_id = u.id)`, [brokerId, s.linkWindowDays])).rows;
    let n = 0;
    for (const r of rows) {
      const ins = await q.query("INSERT INTO customer_brokers (user_id, broker_id, source) VALUES ($1, $2, 'client') ON CONFLICT (user_id) DO NOTHING", [r.id, brokerId]);
      if (ins.rowCount) { n++; await q.query("INSERT INTO customer_broker_history (user_id, broker_id, source, reason, actor) VALUES ($1, $2, 'client', 'Mobile matches an IPO client', $3)", [r.id, brokerId, actor]); }
    }
    await syncClientCustomers(q, brokerId);
    return n;
  } catch (err) { log.warn('client link failed', { err: String(err && err.message) }); return 0; }
}
/**
 * After a customer signs in to the app: if they have no broker yet (inside the link window and
 * before any app bid) and a broker has them as an active IPO client with this mobile, link them
 * to that broker (the first broker who added them). Never moves an existing customer.
 */
export async function linkUserFromClients(userId) {
  if (!isUuid(userId)) return null;
  try {
    const s = await getPartnerSettings();
    return await db.tx(async (q) => {
      const u = (await q.query(
        `SELECT u.phone, (now() - u.created_at) < make_interval(days => $2::int) AS in_window,
           EXISTS (SELECT 1 FROM applications a WHERE a.user_id = u.id) AS has_bid,
           EXISTS (SELECT 1 FROM customer_brokers cb WHERE cb.user_id = u.id) AS has_broker
         FROM users u WHERE u.id = $1`, [userId, s.linkWindowDays])).rows[0];
      if (!u || u.has_broker || !u.in_window || u.has_bid) return null;
      const c = (await q.query(
        `SELECT c.broker_id, b.code FROM broker_clients c JOIN brokers b ON b.id = c.broker_id AND b.status = 'active'
         WHERE c.mobile = $1 AND c.status = 'active' AND c.active ORDER BY c.created_at LIMIT 1`, [u.phone])).rows[0];
      if (!c) return null;
      const ins = await q.query("INSERT INTO customer_brokers (user_id, broker_id, source) VALUES ($1, $2, 'client') ON CONFLICT (user_id) DO NOTHING", [userId, c.broker_id]);
      if (!ins.rowCount) return null;
      await q.query("INSERT INTO customer_broker_history (user_id, broker_id, source, reason, actor) VALUES ($1, $2, 'client', 'Signed in with an IPO client''s mobile', 'system')", [userId, c.broker_id]);
      await q.query("UPDATE broker_clients SET user_id = $1 WHERE broker_id = $2 AND mobile = $3 AND status = 'active' AND user_id IS NULL", [userId, c.broker_id, u.phone]);
      return c.code;
    });
  } catch (err) { log.warn('client link at sign-in failed', { err: String(err && err.message) }); return null; }
}

async function ownClient(q, brokerId, id) {
  if (!isUuid(id)) throw new HttpError(404, NOT_FOUND);
  const r = await rowOne(q, "SELECT * FROM broker_clients WHERE id = $1 AND broker_id = $2 AND status = 'active'", [id, brokerId]);
  if (!r) throw new HttpError(404, NOT_FOUND);
  return r;
}
export async function getClient(brokerId, id) { return { client: clientOut(await ownClient(db, brokerId, id)) }; }

export async function createClient(brokerId, body) {
  const b = await activeBroker(brokerId);
  const v = validateClient(body);
  if (!v.ok) throw new HttpError(400, 'Please fix the highlighted fields.', v.fields);
  // "Add as IPO client" from a customer: only one of this broker's own app customers can be linked.
  let customerId = null;
  if (body.customerId) {
    if (!isUuid(body.customerId) || !(await db.one('SELECT 1 FROM customer_brokers WHERE user_id = $1 AND broker_id = $2', [body.customerId, brokerId]))) throw new HttpError(404, 'That app customer is not linked to you.');
    customerId = body.customerId;
  }
  let r = await insertClient(db, brokerId, v.value);
  if (!r) throw new HttpError(409, 'A client with this PAN is already in your list. Use “Search by investor” to edit them.', { pan: 'A client with this PAN is already in your list.' });
  if (customerId) r = await db.one('UPDATE broker_clients SET user_id = $2 WHERE id = $1 RETURNING *', [r.id, customerId]);
  await audit(`broker:${b.code}`, 'broker.client.create', r.id, `${v.value.name} ${maskPan(v.value.pan)}${customerId ? ' (app customer)' : ''}`);
  const linked = await linkClientUsers(db, brokerId, `broker:${b.code}`);
  return { client: clientOut((await clientRow(brokerId, r.id)) || r), linkedCustomers: linked };
}

export async function updateClient(brokerId, id, body) {
  const b = await activeBroker(brokerId);
  const cur = await ownClient(db, brokerId, id);
  const pan = dec(cur.pan_enc, 'pan');
  if (!pan) throw new HttpError(503, 'Client details cannot be changed right now (PAN_ENC_KEY is not set).');
  // PAN never changes: applications are tied to it.
  const v = validateClient({ ...body, pan }, { existingBanks: cur.banks || [] });
  if (!v.ok) throw new HttpError(400, 'Please fix the highlighted fields.', v.fields);
  const r = await updateClientRow(db, id, brokerId, v.value, storeBanks(v.value.banks));
  if (cur.mobile !== v.value.mobile) await db.query('UPDATE broker_clients SET user_id = NULL WHERE id = $1 AND user_id IS NOT NULL AND user_id NOT IN (SELECT id FROM users WHERE phone = $2)', [id, v.value.mobile]);
  await audit(`broker:${b.code}`, 'broker.client.update', id, v.value.name);
  const linked = await linkClientUsers(db, brokerId, `broker:${b.code}`);
  return { client: clientOut((await clientRow(brokerId, id)) || r), linkedCustomers: linked };
}

export async function setClientActive(brokerId, id, body = {}) {
  const b = await activeBroker(brokerId);
  await ownClient(db, brokerId, id);
  const active = body.active !== false;
  const r = await db.one('UPDATE broker_clients SET active = $3, updated_at = now() WHERE id = $1 AND broker_id = $2 RETURNING *', [id, brokerId, active]);
  await audit(`broker:${b.code}`, active ? 'broker.client.activate' : 'broker.client.deactivate', id, r.name);
  return { client: clientOut(r) };
}

export async function archiveClient(brokerId, id) {
  const b = await activeBroker(brokerId);
  const cur = await ownClient(db, brokerId, id);
  const live = await db.one(`SELECT count(*)::int AS n FROM broker_bids b JOIN ipos i ON i.id = b.ipo_id WHERE b.client_id = $1 AND b.broker_id = $2 AND b.status IN ('queued','submitted','accepted','cancel_requested') AND i.list_date >= $3`, [id, brokerId, todayIST()]);
  if (live && live.n) throw new HttpError(409, 'This client has an active IPO application. Cancel it first.');
  // Free the PAN so the same client can be added again later.
  await db.query("UPDATE broker_clients SET status = 'archived', pan_hash = pan_hash || ':archived:' || id::text, updated_at = now() WHERE id = $1 AND broker_id = $2", [id, brokerId]);
  await audit(`broker:${b.code}`, 'broker.client.archive', id, cur.name);
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Client bulk upload + history + Excel downloads
// ---------------------------------------------------------------------------------------------
const xlsxOut = (fileName, rows, sheet) => ({ fileName, data: writeXlsx(rows, sheet).toString('base64') });
export const templateXlsx = () => xlsxOut('BulkUploadTemplate.xlsx', [SHEET_COLUMNS], 'Upload_Template');

/** Client → template rows: one row per demat account (bank / UPI spread over the same rows). */
function clientSheetRows(r) {
  const c = clientOut(r);
  const banks = (r.banks || []);
  const n = Math.max(1, c.demats.length, banks.length, c.upis.length);
  const out = [];
  for (let i = 0; i < n; i++) {
    const d = c.demats[i], bk = banks[i], u = c.upis[i];
    out.push([c.familyGroup, c.name, c.pan, c.address, c.city, c.pincode, c.mobile, c.email, d ? d.dpType : '', d ? d.dpId : '', d ? (d.dpType === 'CDSL' ? '' : d.clientId) : '',
      bk ? bk.bankName : '', bk ? bk.branch : '', bk ? dec(bk.accEnc, 'bank') : '', u ? u.upi : '', c.taxStatus, c.active ? 'Active' : 'InActive', '']);
    if (d && d.dpType === 'CDSL') out[out.length - 1][9] = `${d.dpId}${d.clientId}`;
  }
  return out;
}
export async function exportClients(brokerId) {
  const b = await activeBroker(brokerId);
  const rows = await db.many("SELECT * FROM broker_clients WHERE broker_id = $1 AND status = 'active' ORDER BY family_group, name", [brokerId]);
  await audit(`broker:${b.code}`, 'broker.client.export', '', `${rows.length} clients`);
  return xlsxOut(`Clients-${b.code}-${todayIST()}.xlsx`, [SHEET_COLUMNS, ...rows.flatMap(clientSheetRows)], 'Clients');
}

/**
 * body: { fileName, data (base64) }. Reads .xls / .xlsx / .csv. Valid rows are saved at once:
 * a new PAN adds a client, a known PAN updates it (new demat / bank / UPI are added to it),
 * Action D deactivates. Every row lands in the upload history as valid or invalid with remarks.
 */
export async function uploadClients(brokerId, body = {}) {
  const b = await activeBroker(brokerId);
  const fileName = str(body.fileName, 200) || 'upload';
  let buf;
  try { buf = Buffer.from(String(body.data || ''), 'base64'); } catch { buf = null; }
  if (!buf || !buf.length) throw new HttpError(400, 'Choose a file first.', { file: 'Choose a file first.' });
  let sheetRows;
  try { sheetRows = readSheet(buf, fileName); } catch (err) {
    const msg = err instanceof SheetError ? err.message : 'This file could not be read. Save it as .xlsx, .xls or .csv and try again.';
    throw new HttpError(400, msg, { file: msg });
  }
  const { rows, error } = mapSheetRows(sheetRows);
  if (error) throw new HttpError(400, error, { file: error });
  if (!rows.length) throw new HttpError(400, 'No clients found in the file.', { file: 'No clients found in the file.' });

  // 1. check each row on its own
  const checked = rows.map((r) => {
    if (r.action === 'bad') return { ...r, ok: false, remarks: 'Action must be blank, A (add), M (modify) or D (deactivate).' };
    if (r.action === 'delete') {
      const pan = str(r.input.pan, 20).replace(/\s+/g, '').toUpperCase();
      return PAN_RE.test(pan) ? { ...r, ok: true, pan } : { ...r, ok: false, remarks: 'PAN should be 5 letters, 4 digits, 1 letter.' };
    }
    const v = validateClient(r.input);
    return v.ok ? { ...r, ok: true, pan: v.value.pan, value: v.value } : { ...r, ok: false, remarks: [...new Set(Object.values(v.fields))].join(' ') };
  });

  const results = [];
  await db.tx(async (q) => {
    const existing = new Map((await q.query("SELECT * FROM broker_clients WHERE broker_id = $1 AND status = 'active'", [brokerId])).rows.map((c) => [c.pan_hash, c]));
    const touched = new Map();
    for (const r of checked) {
      if (!r.ok) { results.push({ ...r, result: 'invalid' }); continue; }
      const h = keyGuard(() => panCrypto.panHash(r.pan));
      const cur = touched.get(h) || existing.get(h) || null;
      if (r.action === 'delete') {
        if (!cur) { results.push({ ...r, ok: false, result: 'invalid', remarks: 'No client with this PAN to deactivate.' }); continue; }
        const row = await rowOne(q, 'UPDATE broker_clients SET active = false, updated_at = now() WHERE id = $1 RETURNING *', [cur.id]);
        touched.set(h, row); results.push({ ...r, result: 'deactivated', remarks: 'Deactivated' }); continue;
      }
      const v = r.value;
      if (!cur) {
        if (r.action === 'modify') { results.push({ ...r, ok: false, result: 'invalid', remarks: 'Action M: no client with this PAN yet. Leave Action blank to add.' }); continue; }
        const row = await insertClient(q, brokerId, v, 'upload');
        touched.set(h, row); results.push({ ...r, result: 'added', remarks: 'Client added' }); continue;
      }
      // Known PAN: update personal details with what the row has, add any new accounts.
      const merged = {
        name: v.name || cur.name, taxStatus: v.taxStatus || cur.tax_status, mobile: v.mobile || cur.mobile, email: v.email || cur.email, address: v.address || cur.address,
        city: v.city || cur.city, pincode: v.pincode || cur.pincode, familyGroup: v.familyGroup || cur.family_group, subBroker: v.subBroker || cur.sub_broker,
        category: cur.category, active: v.active, remarks: v.remarks || cur.remarks,
        demats: mergeAccounts(cur.demats || [], v.demats, dematKey),
        upis: mergeAccounts(cur.upis || [], v.upis, (x) => x.upi),
      };
      const curBanks = cur.banks || [];
      const newBanks = v.banks.filter((nb) => !curBanks.some((cb) => cb.bankName === nb.bankName && dec(cb.accEnc, 'bank') === nb.account));
      const banksStored = [...curBanks, ...storeBanks(newBanks).map((x) => ({ ...x, isDefault: false }))].slice(0, MAX_ACCOUNTS);
      if (banksStored.length && !banksStored.some((x) => x.isDefault)) banksStored[0].isDefault = true;
      const row = await updateClientRow(q, cur.id, brokerId, merged, banksStored);
      touched.set(h, row); results.push({ ...r, result: 'updated', remarks: 'Client updated' });
    }
    const valid = results.filter((r) => r.result !== 'invalid').length;
    const up = await rowOne(q, 'INSERT INTO broker_client_uploads (id, broker_id, file_name, total, valid, invalid) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [crypto.randomUUID(), brokerId, fileName, results.length, valid, results.length - valid]);
    for (const r of results) {
      await q.query('INSERT INTO broker_client_upload_rows (upload_id, broker_id, line, valid, result, data_enc, remarks) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [up.id, brokerId, r.line, r.result !== 'invalid', r.result, keyGuard(() => panCrypto.encrypt(JSON.stringify(r.raw), 'upload')), String(r.remarks || '').slice(0, 500)]);
    }
  });
  const n = (k) => results.filter((r) => r.result === k).length;
  await audit(`broker:${b.code}`, 'broker.client.upload', '', `${fileName}: ${n('added')} added, ${n('updated')} updated, ${n('deactivated')} deactivated, ${n('invalid')} invalid`);
  const linkedCustomers = await linkClientUsers(db, brokerId, `broker:${b.code}`);
  return { fileName, linkedCustomers, total: results.length, added: n('added'), updated: n('updated'), deactivated: n('deactivated'), invalid: n('invalid'),
    invalidRows: results.filter((r) => r.result === 'invalid').slice(0, 50).map((r) => ({ line: r.line, name: r.raw['First Applicant'], remarks: r.remarks })) };
}

/** Upload history rows. valid: true | false. → newest first, up to 5000. */
export async function uploadHistory(brokerId, query = {}) {
  await activeBroker(brokerId);
  const valid = !(query.valid === 'false' || query.valid === '0' || query.valid === false);
  const rows = await db.many(
    `SELECT r.id, r.line, r.result, r.data_enc, r.remarks, u.file_name, u.created_at FROM broker_client_upload_rows r JOIN broker_client_uploads u ON u.id = r.upload_id
     WHERE r.broker_id = $1 AND r.valid = $2 ORDER BY r.id DESC LIMIT 5000`, [brokerId, valid]);
  const uploads = await db.many('SELECT id, file_name, total, valid, invalid, created_at FROM broker_client_uploads WHERE broker_id = $1 ORDER BY created_at DESC LIMIT 20', [brokerId]);
  return {
    valid, columns: SHEET_COLUMNS.slice(0, 17),
    rows: rows.map((r) => { let d = {}; try { d = JSON.parse(dec(r.data_enc, 'upload') || '{}'); } catch { d = {}; } return { id: r.id, line: r.line, result: r.result, remarks: r.remarks, fileName: r.file_name, at: r.created_at, data: d }; }),
    uploads: uploads.map((u) => ({ id: u.id, fileName: u.file_name, total: u.total, valid: u.valid, invalid: u.invalid, at: u.created_at })),
  };
}
export async function uploadHistoryXlsx(brokerId, query = {}) {
  const h = await uploadHistory(brokerId, query);
  const cols = h.columns;
  return xlsxOut(`Upload-${h.valid ? 'Valid' : 'Invalid'}-Data-${todayIST()}.xlsx`, [[...cols, 'Remarks', 'File', 'Row'], ...h.rows.map((r) => [...cols.map((c) => r.data[c] || ''), r.remarks, r.fileName, String(r.line)])], h.valid ? 'Valid Data' : 'Invalid Data');
}

// ---------------------------------------------------------------------------------------------
// IPO dashboard + one IPO
// ---------------------------------------------------------------------------------------------
const ipoCard = (i, t) => {
  const L = applyLimits(i);
  return {
    id: i.id, slug: i.slug, name: i.name, type: i.type, exch: i.exch, priceLow: i.priceLow, priceHigh: i.priceHigh, lot: i.lot, sizeCr: i.sizeCr,
    open: i.open, close: i.close, allot: i.allot, list: i.list, listingPrice: i.listingPrice, logoUrl: i.logo ? `/logo/${i.logo}` : null,
    status: statusOf(i, t), canBid: biddingOpen(i, t),
    limits: L ? { lotAmount: L.lotAmount, sme: L.sme, retail: L.retail, hni: { ...L.shni, maxLots: null, maxShares: null, maxAmount: null } } : null,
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
    status: r.status, subStatus: r.sub_status || '', allottedQty: r.allotted_qty, exchange: r.exchange || '', exchState: r.exch_state || '', exchRef: r.exch_ref, exchMsg: r.exch_msg, batchId: r.batch_id, source: r.source || 'broker',
    dpType: r.dp_type || '', demat: r.dp_type === 'CDSL' ? `${r.dp_id}${r.dp_client_id}` : r.dp_id ? `${r.dp_id} ${r.dp_client_id}` : '', bankName: r.bank_name || '', bankBranch: r.bank_branch || '',
    history: r.history || [], createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
const BID_SELECT = `SELECT b.*, i.name AS ipo_name, c.name AS client_name, c.pan_masked, c.family_group FROM broker_bids b JOIN ipos i ON i.id = b.ipo_id JOIN broker_clients c ON c.id = b.client_id`;

export async function ipoForBroker(brokerId, ipoId) {
  await activeBroker(brokerId);
  const ipo = await loadIpo(ipoId);
  const t = todayIST();
  const raw = await db.many(`${BID_SELECT} WHERE b.broker_id = $1 AND b.ipo_id = $2 ORDER BY b.created_at DESC`, [brokerId, ipo.id]);
  return { today: t, ipo: ipoCard(ipo, t), bids: raw.map((r) => ({ ...bidOut(r), statusKeys: bidStatusKeys(r) })), summary: bidSummary(raw) };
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
 * The accounts an application uses: the chosen demat / UPI / bank (by id), else the client's defaults.
 * payMode 'asba' asks for the bank even when a UPI ID is there.
 */
export function pickAccounts(c, r = {}) {
  const pick = (list, id) => (id && (list || []).find((x) => x.id === id)) || defOf(list);
  const demat = pick(c.demats, r.dematId), upi = r.payMode === 'asba' ? null : pick(c.upis, r.upiId), bank = pick(c.banks, r.bankId);
  return { demat, upi, bank };
}
const bidAccountParams = (v, acc) => [acc.demat ? acc.demat.dpType : '', acc.demat ? acc.demat.dpId : '', acc.demat ? acc.demat.clientId : '',
  v.payMode === 'asba' && acc.bank ? acc.bank.bankName : '', v.payMode === 'asba' && acc.bank ? acc.bank.branch || '' : '', v.payMode === 'asba' && acc.bank ? acc.bank.accEnc : null,
  v.payMode === 'asba' && acc.bank ? acc.bank.ifsc || '' : '', v.payMode === 'upi' && acc.upi ? acc.upi.upi : ''];

async function insertBid(q, { brokerId, ipo, c, r, by, batchId = null, source = 'broker' }) {
  const acc = pickAccounts(c, r);
  if (!acc.demat) return { ok: false, error: 'This client has no demat account.' };
  const chk = checkBid(ipo, r, { upi: acc.upi ? acc.upi.upi : '', hasBank: Boolean(acc.bank) });
  if (!chk.ok) return { ok: false, error: Object.values(chk.fields)[0], fields: chk.fields };
  const v = chk.value;
  try {
    const row = await db.tx(async (tq) => {
      const appNo = await nextAppNo(tq);
      // Which exchange this application goes to is decided once, here (lib/bid-routing.js).
      const exchange = await exchangeForNewBid(tq, ipo.exch);
      return rowOne(tq,
        `INSERT INTO broker_bids (id, app_no, broker_id, client_id, ipo_id, batch_id, category, qty, price, cutoff, amount, pay_mode,
           dp_type, dp_id, dp_client_id, bank_name, bank_branch, bank_acc_enc, bank_ifsc, upi, source, status, history, exchange)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,'queued',$22::jsonb,$23) RETURNING *`,
        [crypto.randomUUID(), appNo, brokerId, c.id, ipo.id, batchId, v.category, v.qty, v.price, v.cutoff, v.amount, v.payMode, ...bidAccountParams(v, acc), source,
          JSON.stringify([hist('placed', by, { qty: v.qty, price: v.price, cutoff: v.cutoff, category: v.category, exchange: exchange || undefined })]), exchange]);
    });
    return { ok: true, bid: bidOut({ ...row, ipo_name: ipo.name, client_name: c.name, pan_masked: c.pan_masked, family_group: c.family_group }) };
  } catch (err) {
    if (err && err.code === '23505') return { ok: false, error: 'This client already has an application in this IPO. Modify it instead.' };
    throw err;
  }
}

/**
 * body: { ipoId, bids: [{ clientId, category, qty, price, cutoff, dematId?, upiId?, bankId?, payMode? }] }  (bulk, or single)
 *    or { ipoId, client: { …new investor… }, bid: { category, qty, price, cutoff } }                          (single, new investor)
 * Each row is placed on its own; one bad row doesn't stop the others. → { placed, failed, results }
 */
export async function placeBids(brokerId, body = {}) {
  const b = await activeBroker(brokerId);
  const ipo = await loadIpo(body.ipoId);
  if (!biddingOpen(ipo, todayIST())) throw new HttpError(409, 'Bidding for this IPO has closed.');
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
    if (!c.active) { results.push({ clientId: c.id, clientName: c.name, ok: false, error: 'This client is inactive. Activate them first.' }); continue; }
    const out = await insertBid(db, { brokerId, ipo, c, r, by: `broker:${b.code}`, batchId });
    results.push({ clientId: c.id, clientName: c.name, ...out });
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
    if (cur.exch_state) throw new HttpError(409, SENDING_MSG);
    const ipo = await loadIpo(cur.ipo_id, q);
    if (!biddingOpen(ipo, todayIST())) throw new HttpError(409, 'Bidding for this IPO has closed.');
    const c = await rowOne(q, 'SELECT * FROM broker_clients WHERE id = $1', [cur.client_id]);
    // Keep the accounts the application already uses unless new ones are chosen.
    const keepUpi = (c.upis || []).find((u) => u.upi === cur.upi);
    const keepDemat = (c.demats || []).find((d) => d.dpId === cur.dp_id && d.clientId === cur.dp_client_id);
    const r = { category: body.category || cur.category, qty: body.qty, price: body.price, cutoff: body.cutoff, dematId: body.dematId || (keepDemat && keepDemat.id), upiId: body.upiId || (keepUpi && keepUpi.id), bankId: body.bankId, payMode: body.payMode };
    const acc = pickAccounts(c, r);
    const chk = checkBid(ipo, r, { upi: acc.upi ? acc.upi.upi : '', hasBank: Boolean(acc.bank) });
    if (!chk.ok) throw new HttpError(400, Object.values(chk.fields)[0], chk.fields);
    const v = chk.value;
    const p = bidAccountParams(v, acc);
    if (v.qty === cur.qty && v.price === cur.price && v.cutoff === cur.cutoff && v.category === cur.category && p[0] === cur.dp_type && p[2] === cur.dp_client_id && p[7] === cur.upi && v.payMode === cur.pay_mode) throw new HttpError(400, 'Nothing changed.');
    const h = [...(cur.history || []), hist('modified', `broker:${b.code}`, { from: { qty: cur.qty, price: cur.price, cutoff: cur.cutoff, category: cur.category }, to: { qty: v.qty, price: v.price, cutoff: v.cutoff, category: v.category } })];
    // A bid already at the exchange goes back to "Bid initiated" so the connector sends the modification.
    return rowOne(q,
      `UPDATE broker_bids SET category=$3, qty=$4, price=$5, cutoff=$6, amount=$7, pay_mode=$8, dp_type=$9, dp_id=$10, dp_client_id=$11, bank_name=$12, bank_branch=$13,
         bank_acc_enc=$14, bank_ifsc=$15, upi=$16, sub_status='', status = CASE WHEN exch_ref = '' THEN 'queued' ELSE 'submitted' END, history=$17::jsonb, updated_at=now()
       WHERE id=$1 AND broker_id=$2 RETURNING *`,
      [id, brokerId, v.category, v.qty, v.price, v.cutoff, v.amount, v.payMode, ...p, JSON.stringify(h)]);
  });
  await audit(`broker:${b.code}`, 'broker.bid.modify', out.app_no, `${out.qty} @ ${out.cutoff ? 'cut-off' : out.price}`);
  return { bid: bidOut(await db.one(`${BID_SELECT} WHERE b.id = $1`, [id])) };
}

export async function cancelBid(brokerId, id) {
  const b = await activeBroker(brokerId);
  const out = await db.tx(async (q) => {
    const cur = await ownBid(q, brokerId, id);
    if (!EDITABLE.has(cur.status)) throw new HttpError(409, 'This application can no longer be cancelled.');
    if (cur.exch_state) throw new HttpError(409, SENDING_MSG);
    const ipo = await loadIpo(cur.ipo_id, q);
    if (!biddingOpen(ipo, todayIST())) throw new HttpError(409, 'Bidding for this IPO has closed.');
    // Not yet at the exchange → cancelled right away. At the exchange → the connector sends the cancel.
    const next = cur.exch_ref ? 'cancel_requested' : 'cancelled';
    const h = [...(cur.history || []), hist(next, `broker:${b.code}`)];
    return rowOne(q, 'UPDATE broker_bids SET status=$3, history=$4::jsonb, updated_at=now() WHERE id=$1 AND broker_id=$2 RETURNING *', [id, brokerId, next, JSON.stringify(h)]);
  });
  await audit(`broker:${b.code}`, 'broker.bid.cancel', out.app_no, out.status);
  return { bid: bidOut(await db.one(`${BID_SELECT} WHERE b.id = $1`, [id])) };
}

// ---------------------------------------------------------------------------------------------
// Bid status summary (pure): the rows of the Bid status screen, split by ASBA / UPI.
// ---------------------------------------------------------------------------------------------
export const BID_STATUS_ROWS = [
  ['initiated', 'Bid initiated', 0], ['success', 'Success bid', 0],
  ['pan_dp_mismatch', 'PAN / DP mismatch', 1], ['mandate_accepted', 'UPI mandate accepted', 1], ['mandate_pending', 'UPI mandate pending', 1],
  ['mandate_declined', 'UPI mandate declined by client', 1], ['mandate_rejected', 'UPI mandate rejected due to other reason', 1], ['not_received', 'Status not received from exchange', 1],
  ['pending', 'Pending for bid', 0], ['rejected', 'Bid rejected', 0], ['cancelled', 'Bid cancelled by client', 0],
];
/** Which Bid status rows one application counts in. */
export function bidStatusKeys(b) {
  if (b.status === 'queued') return ['pending'];
  if (b.status === 'submitted') return ['initiated'];
  if (b.status === 'rejected') return ['rejected'];
  if (b.status === 'cancelled' || b.status === 'cancel_requested') return ['cancelled'];
  // accepted / allotted / not_allotted: a successful bid, with the exchange's detail when known
  const sub = b.sub_status || b.subStatus || '';
  return ['success', BID_STATUS_ROWS.some(([k, , lvl]) => lvl === 1 && k === sub) ? sub : (b.pay_mode || b.payMode) === 'upi' ? 'not_received' : null].filter(Boolean);
}
export function bidSummary(bids) {
  const out = Object.fromEntries(BID_STATUS_ROWS.map(([k]) => [k, { asba: 0, upi: 0, total: 0 }]));
  for (const b of bids) for (const k of bidStatusKeys(b)) { const m = (b.pay_mode || b.payMode) === 'upi' ? 'upi' : 'asba'; out[k][m]++; out[k].total++; }
  return BID_STATUS_ROWS.map(([key, label, level]) => ({ key, label, level, ...out[key] }));
}

// ---------------------------------------------------------------------------------------------
// Allotment report (all IPOs, filters, Excel)
// ---------------------------------------------------------------------------------------------
/** Indian financial year of a date: 2026-12-21 → "2026-27". */
export const finYear = (d) => { const y = Number(String(d).slice(0, 4)), m = Number(String(d).slice(5, 7)); const s = m >= 4 ? y : y - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; };

export async function allotmentReport(brokerId, query = {}) {
  await activeBroker(brokerId);
  const t = todayIST();
  const rows = await db.many(
    `${BID_SELECT.replace('SELECT b.*, i.name AS ipo_name', 'SELECT b.*, i.name AS ipo_name, i.allot_date, i.close_date, i.list_date')} WHERE b.broker_id = $1 AND b.status NOT IN ('cancelled','rejected','cancel_requested','queued')
     ORDER BY i.close_date DESC, c.name LIMIT 5000`, [brokerId]);
  const fy = String(query.fy || 'all'), ipoId = String(query.ipoId || ''), status = String(query.status || '');
  const years = [...new Set(rows.map((r) => finYear(r.close_date)))].sort().reverse();
  const ipos = []; const seen = new Set(); for (const r of rows) if (!seen.has(r.ipo_id)) { seen.add(r.ipo_id); ipos.push({ id: r.ipo_id, name: r.ipo_name, fy: finYear(r.close_date) }); }
  const statusOfRow = (r) => (r.status === 'allotted' ? 'allotted' : r.status === 'not_allotted' ? 'not_allotted' : 'awaiting');
  const list = rows.filter((r) => (fy === 'all' || finYear(r.close_date) === fy) && (!ipoId || r.ipo_id === ipoId) && (!status || statusOfRow(r) === status)).map((r) => ({
    ipoId: r.ipo_id, ipoName: r.ipo_name, appNo: r.app_no, clientName: r.client_name, panMasked: r.pan_masked, demat: r.dp_type === 'CDSL' ? `${r.dp_id}${r.dp_client_id}` : `${r.dp_id} ${r.dp_client_id}`,
    category: r.category, qty: r.qty, amount: Number(r.amount), allottedQty: r.allotted_qty, allottedAmount: r.allotted_qty * r.price, status: statusOfRow(r),
    remark: r.status === 'allotted' ? 'Allotted' : r.status === 'not_allotted' ? 'Not allotted' : r.allot_date <= t ? 'Awaiting registrar data' : `Allotment on ${r.allot_date}`,
  }));
  return { today: t, years, ipos, rows: list };
}
export async function allotmentReportXlsx(brokerId, query = {}) {
  const r = await allotmentReport(brokerId, query);
  const CAT = CATEGORY_LABEL;
  return xlsxOut(`Allotment-Report-${todayIST()}.xlsx`, [['Issue Name', 'Appl No', 'Investor Name', 'PAN', 'DP & Benf ID', 'Category', 'Share Applied', 'Applied Amount', 'Alloted Share', 'Alloted Amount', 'Remark'],
    ...r.rows.map((x) => [x.ipoName, x.appNo, x.clientName, x.panMasked, x.demat, CAT[x.category] || x.category, String(x.qty), String(x.amount), String(x.allottedQty), String(x.allottedAmount), x.remark])], 'Allotment Report');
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
    `SELECT b.*, c.name AS client_name, c.pan_enc, c.pan_masked, c.mobile, c.email, c.address, c.city, c.pincode, c.tax_status, c.family_group, c.sub_broker
     FROM broker_bids b JOIN broker_clients c ON c.id = b.client_id WHERE b.broker_id = $1 AND b.ipo_id = $2 AND b.status NOT IN ('cancelled','rejected')${extra}
     ORDER BY c.family_group, c.name`, p);
  return {
    broker: { code: b.code, firm: b.firm, name: b.name },
    ipo: ipoCard(ipo, todayIST()),
    forms: rows.map((r) => ({
      id: r.id, appNo: r.app_no, name: r.client_name, pan: dec(r.pan_enc, 'pan') || r.pan_masked, mobile: r.mobile, email: r.email, address: [r.address, r.city, r.pincode].filter(Boolean).join(', '), taxStatus: r.tax_status,
      dpType: r.dp_type, dpId: r.dp_id, dpClientId: r.dp_client_id, familyGroup: r.family_group, subBroker: r.sub_broker,
      category: r.category, qty: r.qty, price: r.price, cutoff: r.cutoff, amount: Number(r.amount), payMode: r.pay_mode, upi: r.upi,
      bankName: r.bank_name, bankBranch: r.bank_branch, bankAccount: r.pay_mode === 'asba' ? dec(r.bank_acc_enc, 'bank') : '', ifsc: r.bank_ifsc,
      status: r.status, createdAt: r.created_at,
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// Share IPO bidding link: /bid/<CODE>. A client of the broker applies by giving their PAN and
// the mobile number the broker saved for them. The application lands in the broker's list.
// ---------------------------------------------------------------------------------------------
const linkIp = new RateLimiter(30, 10 * 60 * 1000);
const linkPan = new RateLimiter(8, 10 * 60 * 1000);
async function brokerByCode(codeRaw) {
  const code = String(codeRaw || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{4,10}$/.test(code)) throw new HttpError(404, 'This link is not valid.');
  const b = await db.one("SELECT id, code, firm, name FROM brokers WHERE code = $1 AND status = 'active'", [code]);
  if (!b) throw new HttpError(404, 'This link is not valid.');
  return b;
}
export async function biddingLink(brokerId, origin = '') {
  const b = await activeBroker(brokerId);
  return { url: `${origin}/bid/${b.code}`, code: b.code, firm: b.firm };
}
export async function publicLinkInfo(code) {
  const b = await brokerByCode(code);
  const t = todayIST();
  const ipos = (await db.many('SELECT * FROM ipos WHERE deleted_at IS NULL AND close_date >= $1 ORDER BY open_date, name', [t])).map(rowToIpo).filter((i) => biddingOpen(i, t)).map((i) => ipoCard(i, t));
  return { broker: { code: b.code, firm: b.firm }, today: t, ipos };
}
/** body: { pan, mobile, ipoId, category, qty, price, cutoff, upi? } */
export async function publicLinkApply(code, body = {}, ip = '') {
  const b = await brokerByCode(code);
  if (!linkIp.hit(`${ip}`)) throw new HttpError(429, 'Too many tries. Please wait a few minutes.');
  const pan = str(body.pan, 20).replace(/\s+/g, '').toUpperCase();
  const mobile = normalizePhone(str(body.mobile, 20));
  const f = {};
  if (!PAN_RE.test(pan)) f.pan = 'PAN should be 5 letters, 4 digits, 1 letter.';
  if (!mobile) f.mobile = 'Enter your 10-digit mobile number.';
  if (Object.keys(f).length) throw new HttpError(400, 'Please fix the highlighted fields.', f);
  if (!linkPan.hit(`${b.id}:${pan}`)) throw new HttpError(429, 'Too many tries. Please wait a few minutes.');
  const h = keyGuard(() => panCrypto.panHash(pan));
  const c = await db.one("SELECT * FROM broker_clients WHERE broker_id = $1 AND pan_hash = $2 AND status = 'active'", [b.id, h]);
  if (!c || !c.mobile || c.mobile !== mobile) throw new HttpError(404, `We couldn't find this PAN and mobile number with ${b.firm}. Please ask them to add you as a client first.`);
  if (!c.active) throw new HttpError(409, `Your account with ${b.firm} is inactive. Please contact them.`);
  const ipo = await loadIpo(body.ipoId);
  if (!biddingOpen(ipo, todayIST())) throw new HttpError(409, 'Bidding for this IPO has closed.');
  let r = { category: body.category, qty: body.qty, price: body.price, cutoff: body.cutoff };
  const upiIn = str(body.upi, 140).toLowerCase();
  if (upiIn) {
    if (!UPI_RE.test(upiIn)) throw new HttpError(400, 'UPI ID looks like 9876543210@ybl.', { upi: 'UPI ID looks like 9876543210@ybl.' });
    let u = (c.upis || []).find((x) => x.upi === upiIn);
    if (!u && (c.upis || []).length < MAX_ACCOUNTS) {
      u = { id: shortId(), upi: upiIn, isDefault: !(c.upis || []).length };
      await db.query('UPDATE broker_clients SET upis = $2::jsonb, updated_at = now() WHERE id = $1', [c.id, JSON.stringify([...(c.upis || []), u])]);
      c.upis = [...(c.upis || []), u];
    }
    if (u) r = { ...r, upiId: u.id };
  }
  const out = await insertBid(db, { brokerId: b.id, ipo, c, r, by: `link:${b.code}`, source: 'link' });
  if (!out.ok) throw new HttpError(400, out.error, out.fields);
  await audit(`link:${b.code}`, 'broker.bid.place_link', ipo.id, out.bid.appNo);
  return { appNo: out.bid.appNo, ipoName: ipo.name, qty: out.bid.qty, amount: out.bid.amount, payMode: out.bid.payMode, upi: out.bid.upi, firm: b.firm, name: c.name };
}
