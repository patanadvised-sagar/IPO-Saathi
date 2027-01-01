// Work item 15 — brokers (partners), customer links, applications, offers, the reward ledger,
// payouts and reports. Additive: nothing in lib/core.js changes behaviour because of this file.
// Pure rules are exported for unit tests; DB functions use lib/db.js like lib/core.js does.
import crypto from 'node:crypto';
import * as db from './db.js';
import * as auth from './auth.js';
import * as panCrypto from './crypto-pan.js';
import * as sms from './sms.js';
import { HttpError } from './http.js';
import { todayIST, addDays } from './dates.js';
import { normalizePhone, PHONE_ERROR, OTP_ERRORS, isUuid, PAN_RE } from './validate.js';
import { completeness } from './partner-profile.js';
import { audit, maskPhone, maskPan, generateOtp, otpHash, otpCheck, sessionSecret, RateLimiter, OTP_LENGTH, OTP_TTL_MINUTES, FIX_FIELDS } from './core.js';

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------
export const CATEGORIES = ['retail', 'shni', 'bhni', 'employee', 'shareholder'];
export const CATEGORY_LABEL = { retail: 'Retail', shni: 'S-HNI', bhni: 'B-HNI', employee: 'Employee', shareholder: 'Shareholder' };
export const APP_STATUSES = ['placed', 'applied', 'withdrawn', 'failed', 'allotted', 'not_allotted'];
export const OFFER_KINDS = ['customer', 'commission', 'broker_customer'];
export const TRIGGERS = ['applied', 'allotted'];
export const REWARD_STATUSES = ['pending', 'confirmed', 'not_eligible', 'on_hold', 'in_payout', 'paid', 'cancelled'];
/** Rows in these statuses belong to admin / payouts; the engine never changes them. */
const LOCKED_STATUSES = new Set(['on_hold', 'in_payout', 'paid', 'cancelled']);
/** not_eligible reasons decided at placement (limits, duplicates): status changes never undo them. */
export const BLOCK_REASONS = { budget: 'Offer budget reached', max: 'Offer reward limit reached', dup: 'Already rewarded for this PAN in this IPO' };
const BLOCKED = new Set(Object.values(BLOCK_REASONS));
export const DEFAULT_PARTNER_SETTINGS = Object.freeze({ minPayout: 100, tdsBrokerPct: 0, tdsCustomerPct: 0, customerOffersOn: true, linkWindowDays: 7 });
const SETTINGS_KEY = 'partners.settings';
const CODE_RE = /^[A-Z0-9]{4,10}$/;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const UPI_RE = /^[a-zA-Z0-9.\-_]{2,64}@[a-zA-Z][a-zA-Z0-9]{1,64}$/;
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const ACC_RE = /^[0-9]{6,18}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const BROKER_NOT_FOUND = 'Broker not found';

const today = () => todayIST();
const int = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isWhole = (n, min = 0, max = 1e9) => Number.isInteger(n) && n >= min && n <= max;

/** Testing tools (record applications by hand) only off production — same rule as the UAT code. */
export function testToolsAllowed(env = process.env) {
  return !(env.NODE_ENV === 'production' && !/uat/i.test(String(env.RELEASE || '')));
}

// ---------------------------------------------------------------------------------------------
// Pure rules
// ---------------------------------------------------------------------------------------------
/** "Sharma Investments" → "SHARMA" + 2 digits, e.g. SHRM24 style codes (letters of the firm). */
export function codeFromFirm(firm, rnd = () => crypto.randomInt(10, 100)) {
  const letters = String(firm || '').toUpperCase().replace(/[^A-Z]/g, '');
  const consonants = letters.replace(/[AEIOU]/g, '');
  const base = ((consonants.length >= 4 ? consonants : letters) + 'XXXX').slice(0, 4);
  return `${base}${rnd()}`;
}
export const normalizeCode = (c) => String(c ?? '').trim().toUpperCase().replace(/\s+/g, '');
export const maskAccount = (a) => { const s = String(a || ''); return s.length >= 4 ? `••••${s.slice(-4)}` : ''; };
export const maskUpi = (u) => { const [n, h] = String(u || '').split('@'); return h ? `${n.slice(0, 2)}•••@${h}` : ''; };

/**
 * Reward status for an application status. → { status, reason }.
 * trigger 'applied': valid once the UPI mandate is approved; confirmed after bidding closes.
 * trigger 'allotted': confirmed on allotment, not eligible when not allotted.
 */
export function rewardStatusFor(trigger, appStatus, biddingClosed) {
  if (appStatus === 'withdrawn') return { status: 'not_eligible', reason: 'Bid withdrawn' };
  if (appStatus === 'failed') return { status: 'not_eligible', reason: 'UPI mandate not approved' };
  if (trigger === 'applied') {
    if (appStatus === 'placed') return { status: 'pending', reason: 'Waiting for UPI mandate approval' };
    return biddingClosed ? { status: 'confirmed', reason: '' } : { status: 'pending', reason: 'Confirms when bidding closes' };
  }
  if (appStatus === 'allotted') return { status: 'confirmed', reason: '' };
  if (appStatus === 'not_allotted') return { status: 'not_eligible', reason: 'Not allotted' };
  return { status: 'pending', reason: 'Confirms on allotment' };
}

/**
 * Which offers an application earns. Pure.
 * app: { ipoId, category, lots, placedOn, userId, brokerId, userCreatedOn }
 * offers: [{ id, kind, brokerId, ipoId, trigger, amount, audience, categories, minLots, newDays,
 *            startsOn, endsOn, status, brokers:Set, createdAt }]
 * → [{ offer, beneficiary:'customer'|'broker', userId, brokerId, fundedBy }]
 * Stacking: per trigger, one admin customer offer + one broker customer offer (highest amount wins)
 * and one commission for the broker.
 */
export function matchOffers(app, offers, { customerOffersOn = true } = {}) {
  const fits = (o) => o.status === 'live' && o.startsOn <= app.placedOn && app.placedOn <= o.endsOn
    && (!o.ipoId || o.ipoId === app.ipoId)
    && (!o.categories || !o.categories.length || o.categories.includes(app.category))
    && app.lots >= (o.minLots || 1)
    && (!o.newDays || (app.userCreatedOn && addDays(app.userCreatedOn, o.newDays) >= app.placedOn));
  const best = new Map();
  const consider = (bucket, o, m) => {
    const k = `${bucket}:${o.trigger}`;
    const cur = best.get(k);
    if (!cur || o.amount > cur.offer.amount || (o.amount === cur.offer.amount && String(o.createdAt) < String(cur.offer.createdAt))) best.set(k, { offer: o, ...m });
  };
  for (const o of offers) {
    if (!fits(o)) continue;
    if (o.kind === 'customer') {
      if (!customerOffersOn || !app.userId) continue;
      const ok = o.audience === 'all' || (o.audience === 'direct' && !app.brokerId) || (o.audience === 'brokers' && app.brokerId && o.brokers && o.brokers.has(app.brokerId));
      if (ok) consider('customer', o, { beneficiary: 'customer', userId: app.userId, brokerId: null, fundedBy: null });
    } else if (o.kind === 'broker_customer') {
      if (!customerOffersOn || !app.userId || !app.brokerId || o.brokerId !== app.brokerId) continue;
      consider('broker_customer', o, { beneficiary: 'customer', userId: app.userId, brokerId: null, fundedBy: o.brokerId });
    } else if (o.kind === 'commission') {
      if (!app.brokerId) continue;
      const ok = o.audience === 'all' || (o.audience === 'brokers' && o.brokers && o.brokers.has(app.brokerId));
      if (ok) consider('commission', o, { beneficiary: 'broker', userId: null, brokerId: app.brokerId, fundedBy: null });
    }
  }
  return [...best.values()];
}

/** Broker payout line: commission − own-offer costs − TDS on the commission. Pure. */
export function brokerNet(gross, deduction, tdsPct) {
  const tds = Math.round((gross * (Number(tdsPct) || 0)) / 100);
  return { gross, deduction, tds, net: gross - deduction - tds };
}

/** "item_id,utr" lines (header optional) → [{ itemId, utr }]. Pure. */
export function parseUtrCsv(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const cells = raw.split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
    if (cells.length < 2) continue;
    const ref = cells.find((c) => isUuid(c));
    const utr = cells.filter((c) => c !== ref).map((c) => c.toUpperCase()).find((c) => /^[A-Z0-9]{6,30}$/.test(c));
    if (ref && utr) out.push({ itemId: ref.toLowerCase(), utr });
  }
  return out;
}

export function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; // no formula injection when opened in Excel
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
export const toCsv = (rows) => rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

// ---------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------
/** Admin broker form. → { ok, value, fields } */
export function validateBrokerInput(b = {}, { isNew = true } = {}) {
  const f = {}; const v = {};
  v.name = str(b.name, 80); if (!v.name) f.name = 'Enter the contact name.';
  v.firm = str(b.firm, 120); if (!v.firm) f.firm = 'Enter the firm name.';
  const phone = normalizePhone(b.phone); if (!phone) f.phone = PHONE_ERROR; else v.phone = phone;
  v.email = str(b.email, 120); if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) f.email = 'Enter a valid email.';
  v.regNo = str(b.regNo, 40); if (!v.regNo) f.regNo = 'Enter the SEBI / AP registration number.';
  v.city = str(b.city, 60);
  const pan = str(b.pan, 10).toUpperCase(); if (pan && !PAN_RE.test(pan)) f.pan = 'PAN should look like ABCDE1234F.'; v.pan = pan || null;
  v.gstin = str(b.gstin, 15).toUpperCase(); if (v.gstin && !GSTIN_RE.test(v.gstin)) f.gstin = 'Enter a valid 15-character GSTIN.';
  v.bankName = str(b.bankName, 80);
  const acc = str(b.bankAcc, 18).replace(/\s/g, ''); if (acc && !ACC_RE.test(acc)) f.bankAcc = 'Account number: 6–18 digits.'; v.bankAcc = acc || null;
  v.ifsc = str(b.ifsc, 11).toUpperCase(); if (v.ifsc && !IFSC_RE.test(v.ifsc)) f.ifsc = 'IFSC looks like HDFC0001234.';
  if (v.bankAcc && !v.ifsc) f.ifsc = 'Enter the IFSC for this account.';
  v.upi = str(b.upi, 120); if (v.upi && !UPI_RE.test(v.upi)) f.upi = 'UPI ID looks like name@bank.';
  const code = normalizeCode(b.code); if (code && !CODE_RE.test(code)) f.code = 'Code: 4–10 letters or digits.'; v.code = code || null;
  v.status = b.status === undefined && isNew ? 'active' : b.status;
  if (!['active', 'suspended'].includes(v.status)) f.status = 'Choose Active or Suspended.';
  return { ok: !Object.keys(f).length, value: v, fields: f };
}

/** Offer form (admin or broker). → { ok, value, fields } */
export function validateOfferInput(b = {}, { forBroker = false, t = today() } = {}) {
  const f = {}; const v = {};
  v.kind = forBroker ? 'broker_customer' : b.kind;
  if (!OFFER_KINDS.includes(v.kind) || (!forBroker && v.kind === 'broker_customer')) f.kind = 'Choose who earns.';
  v.name = str(b.name, 80); v.title = str(b.title, 80);
  if (!v.title) f.title = 'Enter the title customers see.';
  if (!v.name) v.name = v.title;
  v.ipoId = b.ipoId ? str(b.ipoId, 200) : null;
  v.trigger = b.trigger; if (!TRIGGERS.includes(v.trigger)) f.trigger = 'Choose Applied or Allotted.';
  v.amount = int(b.amount); if (!isWhole(v.amount, 1, 100000)) f.amount = 'Enter whole rupees, 1 to 1,00,000.';
  v.audience = forBroker ? 'all' : (v.kind === 'commission' ? (b.audience === 'brokers' ? 'brokers' : 'all') : (b.audience || 'direct'));
  if (!['direct', 'all', 'brokers'].includes(v.audience)) f.audience = 'Choose the audience.';
  v.brokerIds = Array.isArray(b.brokerIds) ? [...new Set(b.brokerIds.filter(isUuid))] : [];
  if (!forBroker && v.audience === 'brokers' && !v.brokerIds.length) f.brokerIds = 'Pick at least one broker.';
  v.categories = Array.isArray(b.categories) ? [...new Set(b.categories.filter((c) => CATEGORIES.includes(c)))] : [];
  v.minLots = b.minLots === undefined || b.minLots === '' || b.minLots === null ? 1 : int(b.minLots);
  if (!isWhole(v.minLots, 1, 1000)) f.minLots = 'Minimum lots: 1 or more.';
  v.newDays = b.newDays === undefined || b.newDays === '' || b.newDays === null ? null : int(b.newDays);
  if (v.newDays !== null && !isWhole(v.newDays, 1, 3650)) f.newDays = 'Days: 1 or more.';
  v.budget = b.budget === undefined || b.budget === '' || b.budget === null ? null : int(b.budget);
  if (v.budget !== null && !isWhole(v.budget, 1, 1e8)) f.budget = 'Budget: whole rupees.';
  v.maxRewards = b.maxRewards === undefined || b.maxRewards === '' || b.maxRewards === null ? null : int(b.maxRewards);
  if (v.maxRewards !== null && !isWhole(v.maxRewards, 1, 1e7)) f.maxRewards = 'Max rewards: 1 or more.';
  v.startsOn = str(b.startsOn, 10) || t; v.endsOn = str(b.endsOn, 10);
  if (!DATE_RE.test(v.startsOn)) f.startsOn = 'Pick a start date.';
  if (!DATE_RE.test(v.endsOn)) f.endsOn = 'Pick an end date.';
  else if (DATE_RE.test(v.startsOn) && v.endsOn < v.startsOn) f.endsOn = 'Must be on or after the start date.';
  else if (v.endsOn < t) f.endsOn = 'End date is in the past.';
  v.terms = str(b.terms, 600);
  v.goLive = b.goLive !== false;
  return { ok: !Object.keys(f).length, value: v, fields: f };
}

export function validatePayoutAccount(b = {}) {
  const f = {}; const v = {};
  v.method = b.method === 'bank' ? 'bank' : b.method === 'upi' ? 'upi' : null;
  if (!v.method) f.method = 'Choose UPI or bank account.';
  v.name = str(b.name, 80); if (!v.name) f.name = 'Enter the name as per your bank.';
  if (v.method === 'upi') { v.upi = str(b.upi, 120); if (!UPI_RE.test(v.upi)) f.upi = 'UPI ID looks like name@bank.'; }
  if (v.method === 'bank') {
    v.acc = str(b.acc, 18).replace(/\s/g, ''); if (!ACC_RE.test(v.acc)) f.acc = 'Account number: 6–18 digits.';
    v.ifsc = str(b.ifsc, 11).toUpperCase(); if (!IFSC_RE.test(v.ifsc)) f.ifsc = 'IFSC looks like HDFC0001234.';
  }
  return { ok: !Object.keys(f).length, value: v, fields: f };
}

const bad = (fields) => new HttpError(400, Object.values(fields)[0] || FIX_FIELDS, fields);

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------
export async function getPartnerSettings() {
  const r = await db.one('SELECT value FROM meta WHERE key = $1', [SETTINGS_KEY]);
  return { ...DEFAULT_PARTNER_SETTINGS, ...(r && r.value && typeof r.value === 'object' ? r.value : {}) };
}
export async function putPartnerSettings(b = {}, actor) {
  const cur = await getPartnerSettings(); const f = {}; const next = { ...cur };
  const numIn = (k, min, max, msg) => { if (b[k] === undefined) return; const n = Number(b[k]); if (!(Number.isFinite(n) && n >= min && n <= max)) f[k] = msg; else next[k] = n; };
  numIn('minPayout', 1, 100000, 'Minimum payout: ₹1 to ₹1,00,000.');
  numIn('tdsBrokerPct', 0, 30, 'TDS %: 0 to 30.');
  numIn('tdsCustomerPct', 0, 30, 'TDS %: 0 to 30.');
  numIn('linkWindowDays', 0, 90, 'Days: 0 to 90.');
  if (b.customerOffersOn !== undefined) next.customerOffersOn = Boolean(b.customerOffersOn);
  if (Object.keys(f).length) throw bad(f);
  await db.query('INSERT INTO meta (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()', [SETTINGS_KEY, next]);
  await audit(actor, 'partner_settings', 'settings', JSON.stringify(next));
  return next;
}

// ---------------------------------------------------------------------------------------------
// Brokers (admin)
// ---------------------------------------------------------------------------------------------
const brokerView = (r, stats = {}) => ({
  id: r.id, code: r.code, name: r.name, firm: r.firm, phoneMasked: maskPhone(r.phone), email: r.email, regNo: r.reg_no, city: r.city,
  panMasked: r.pan_masked || '', gstin: r.gstin, bankName: r.bank_name, bankAccMasked: r.bank_acc_masked || '', ifsc: r.ifsc, upi: r.upi,
  status: r.status, createdAt: r.created_at, lastLoginAt: r.last_login_at, profilePct: completeness(r), logoUrl: r.profile?.logo ? `/logo/${r.profile.logo}` : null, ...stats,
});

export function encOrNull(value, purpose) {
  if (!value) return { enc: null, masked: '' };
  try { return { enc: panCrypto.encrypt(value, purpose), masked: purpose === 'pan' ? maskPan(value) : maskAccount(value) }; } catch (err) {
    if (err && (err.code === 'PAN_KEY_MISSING' || err.code === 'PAN_KEY_INVALID')) throw new HttpError(503, 'Saving PAN or bank details is not available right now (PAN_ENC_KEY is not set).');
    throw err;
  }
}

async function brokerStats(where = '', params = []) {
  return db.many(
    `SELECT b.*,
       (SELECT count(*) FROM customer_brokers cb WHERE cb.broker_id = b.id)::int AS customers,
       (SELECT count(*) FROM customer_brokers cb JOIN users u ON u.id = cb.user_id WHERE cb.broker_id = b.id AND u.last_seen_at > now() - interval '30 days')::int AS active,
       (SELECT count(*) FROM applications a WHERE a.broker_id = b.id AND a.status IN ('applied','allotted','not_allotted'))::int AS applications,
       (SELECT count(*) FROM applications a WHERE a.broker_id = b.id AND a.status = 'allotted')::int AS allotments,
       (SELECT coalesce(sum(amount),0) FROM rewards r WHERE r.broker_id = b.id AND r.status = 'confirmed')::int AS due,
       (SELECT coalesce(sum(amount),0) FROM rewards r WHERE r.broker_id = b.id AND r.status = 'paid')::int AS paid
     FROM brokers b ${where} ORDER BY b.created_at DESC`, params);
}
const statsOf = (r) => ({ customers: r.customers, active: r.active, applications: r.applications, allotments: r.allotments, due: r.due, paid: r.paid });

export async function adminListBrokers() {
  const rows = await brokerStats();
  return { brokers: rows.map((r) => brokerView(r, statsOf(r))) };
}

export async function adminGetBroker(id) {
  if (!isUuid(id)) throw new HttpError(404, BROKER_NOT_FOUND);
  const r = (await brokerStats('WHERE b.id = $1', [id]))[0];
  if (!r) throw new HttpError(404, BROKER_NOT_FOUND);
  const customers = await db.many(
    `SELECT u.id, u.phone, u.created_at, u.last_seen_at, cb.source, cb.linked_at,
       (SELECT count(*) FROM applications a WHERE a.user_id = u.id AND a.status IN ('applied','allotted','not_allotted'))::int AS applications,
       (SELECT count(*) FROM applications a WHERE a.user_id = u.id AND a.status = 'allotted')::int AS allotments
     FROM customer_brokers cb JOIN users u ON u.id = cb.user_id WHERE cb.broker_id = $1 ORDER BY cb.linked_at DESC LIMIT 500`, [id]);
  return {
    broker: brokerView(r, statsOf(r)),
    customers: customers.map((c) => ({ id: c.id, phoneMasked: maskPhone(c.phone), joinedAt: c.created_at, lastSeen: c.last_seen_at, source: c.source, linkedAt: c.linked_at, applications: c.applications, allotments: c.allotments })),
  };
}

export async function uniqueCode(q, wanted, firm) {
  if (wanted) {
    const hit = await q.query('SELECT 1 FROM brokers WHERE code = $1', [wanted]);
    if (hit.rows.length) throw new HttpError(409, 'This broker code is already used.', { code: 'This broker code is already used.' });
    return wanted;
  }
  for (let n = 0; n < 30; n++) {
    const c = codeFromFirm(firm);
    if (!(await q.query('SELECT 1 FROM brokers WHERE code = $1', [c])).rows.length) return c;
  }
  return `B${crypto.randomInt(100000, 999999)}`;
}

export async function adminCreateBroker(body, actor) {
  const v = validateBrokerInput(body, { isNew: true });
  if (!v.ok) throw bad(v.fields);
  const x = v.value; const pan = encOrNull(x.pan, 'pan'); const acc = encOrNull(x.bankAcc, 'bank');
  return db.tx(async (q) => {
    if ((await q.query('SELECT 1 FROM brokers WHERE phone = $1', [x.phone])).rows.length) throw new HttpError(409, 'A broker with this mobile already exists.', { phone: 'A broker with this mobile already exists.' });
    const code = await uniqueCode(q, x.code, x.firm);
    const id = crypto.randomUUID();
    await q.query(
      `INSERT INTO brokers (id, code, name, firm, phone, email, reg_no, city, pan_enc, pan_masked, gstin, bank_name, bank_acc_enc, bank_acc_masked, ifsc, upi, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [id, code, x.name, x.firm, x.phone, x.email, x.regNo, x.city, pan.enc, pan.masked, x.gstin, x.bankName, acc.enc, acc.masked, x.ifsc, x.upi, x.status],
    );
    await audit(actor, 'broker_create', code, `${x.firm} (${x.name})`, q);
    const r = (await q.query('SELECT * FROM brokers WHERE id = $1', [id])).rows[0];
    return { broker: brokerView(r) };
  });
}

export async function adminUpdateBroker(id, body, actor) {
  if (!isUuid(id)) throw new HttpError(404, BROKER_NOT_FOUND);
  const cur = await db.one('SELECT * FROM brokers WHERE id = $1', [id]);
  if (!cur) throw new HttpError(404, BROKER_NOT_FOUND);
  // Blank PAN / account on edit = keep the stored (encrypted) value.
  const v = validateBrokerInput({ ...body, phone: body.phone || cur.phone, code: body.code || cur.code, status: body.status ?? cur.status }, { isNew: false });
  if (!v.ok) throw bad(v.fields);
  const x = v.value;
  const pan = x.pan ? encOrNull(x.pan, 'pan') : { enc: cur.pan_enc, masked: cur.pan_masked };
  const acc = x.bankAcc ? encOrNull(x.bankAcc, 'bank') : { enc: cur.bank_acc_enc, masked: cur.bank_acc_masked };
  return db.tx(async (q) => {
    if ((await q.query('SELECT 1 FROM brokers WHERE phone = $1 AND id <> $2', [x.phone, id])).rows.length) throw new HttpError(409, 'A broker with this mobile already exists.', { phone: 'A broker with this mobile already exists.' });
    if (x.code !== cur.code && (await q.query('SELECT 1 FROM brokers WHERE code = $1', [x.code])).rows.length) throw new HttpError(409, 'This broker code is already used.', { code: 'This broker code is already used.' });
    await q.query(
      `UPDATE brokers SET code=$2, name=$3, firm=$4, phone=$5, email=$6, reg_no=$7, city=$8, pan_enc=$9, pan_masked=$10, gstin=$11, bank_name=$12,
         bank_acc_enc=$13, bank_acc_masked=$14, ifsc=$15, upi=$16, status=$17, updated_at=now() WHERE id=$1`,
      [id, x.code, x.name, x.firm, x.phone, x.email, x.regNo, x.city, pan.enc, pan.masked, x.gstin, x.bankName, acc.enc, acc.masked, x.ifsc, x.upi, x.status],
    );
    if (x.status === 'suspended' && cur.status !== 'suspended') await q.query("DELETE FROM sessions WHERE kind = 'broker' AND subject = $1", [id]);
    await audit(actor, 'broker_update', x.code, cur.status !== x.status ? `Status ${cur.status} → ${x.status}` : 'Details updated', q);
    const r = (await q.query('SELECT * FROM brokers WHERE id = $1', [id])).rows[0];
    return { broker: brokerView(r) };
  });
}

/** Admin moves a customer to a broker (or Direct). Reason required. */
export async function adminMoveCustomer(userId, body, actor) {
  if (!isUuid(userId)) throw new HttpError(404, 'Customer not found');
  const reason = str(body && body.reason, 200);
  if (!reason) throw bad({ reason: 'Enter a reason for the move.' });
  const brokerId = body && body.brokerId ? body.brokerId : null;
  return db.tx(async (q) => {
    if (!(await q.query('SELECT 1 FROM users WHERE id = $1', [userId])).rows.length) throw new HttpError(404, 'Customer not found');
    let code = 'Direct';
    if (brokerId) {
      const b = (await q.query('SELECT id, code FROM brokers WHERE id = $1', [isUuid(brokerId) ? brokerId : null])).rows[0];
      if (!b) throw new HttpError(404, BROKER_NOT_FOUND);
      code = b.code;
      await q.query(`INSERT INTO customer_brokers (user_id, broker_id, source) VALUES ($1, $2, 'admin')
        ON CONFLICT (user_id) DO UPDATE SET broker_id = EXCLUDED.broker_id, source = 'admin', linked_at = now()`, [userId, b.id]);
    } else await q.query('DELETE FROM customer_brokers WHERE user_id = $1', [userId]);
    await q.query('INSERT INTO customer_broker_history (user_id, broker_id, source, reason, actor) VALUES ($1, $2, $3, $4, $5)', [userId, brokerId, 'admin', reason, actor]);
    await audit(actor, 'customer_move', code, reason, q);
    return { ok: true };
  });
}

/** Customers for the admin "move" picker / applications form: find by mobile (exact). */
export async function adminFindCustomer(phoneRaw) {
  const phone = normalizePhone(phoneRaw);
  if (!phone) throw bad({ phone: PHONE_ERROR });
  const u = await db.one(
    `SELECT u.id, u.phone, u.created_at, b.code, b.firm FROM users u LEFT JOIN customer_brokers cb ON cb.user_id = u.id
     LEFT JOIN brokers b ON b.id = cb.broker_id WHERE u.phone = $1`, [phone]);
  if (!u) throw new HttpError(404, 'No customer with this mobile has signed in yet.', { phone: 'No customer with this mobile has signed in yet.' });
  const pans = await db.many('SELECT id, nickname, pan_masked FROM pans WHERE user_id = $1 ORDER BY created_at', [u.id]);
  return { customer: { id: u.id, phoneMasked: maskPhone(u.phone), joinedAt: u.created_at, broker: u.code ? { code: u.code, firm: u.firm } : null, pans: pans.map((p) => ({ id: p.id, nickname: p.nickname, masked: p.pan_masked })) } };
}

// ---------------------------------------------------------------------------------------------
// Customer ↔ broker link (customer app)
// ---------------------------------------------------------------------------------------------
async function linkState(userId, q = db) {
  const s = await getPartnerSettings();
  const r = (await q.query(
    `SELECT u.created_at, (now() - u.created_at) < make_interval(days => $2::int) AS in_window,
       EXISTS (SELECT 1 FROM applications a WHERE a.user_id = u.id) AS has_bid,
       b.code, b.firm, b.name, cb.source
     FROM users u LEFT JOIN customer_brokers cb ON cb.user_id = u.id LEFT JOIN brokers b ON b.id = cb.broker_id WHERE u.id = $1`, [userId, s.linkWindowDays])).rows[0];
  if (!r) throw new HttpError(401, 'Please sign in to use this feature.');
  return { r, canChange: Boolean(r.in_window) && !r.has_bid, windowDays: s.linkWindowDays };
}

export async function myBroker(userId) {
  const { r, canChange, windowDays } = await linkState(userId);
  return { broker: r.code ? { code: r.code, firm: r.firm, name: r.name, source: r.source } : null, canChange, windowDays };
}

/** PUT /api/me/broker { code, source:'link'|'code' } — only inside the window and before any bid. */
export async function setMyBroker(userId, body) {
  const code = normalizeCode(body && body.code);
  const source = body && body.source === 'link' ? 'link' : 'code';
  if (!CODE_RE.test(code)) throw bad({ code: 'Enter a valid broker code.' });
  return db.tx(async (q) => {
    const { r, canChange } = await linkState(userId, q);
    const b = (await q.query("SELECT id, code, firm, name FROM brokers WHERE code = $1 AND status = 'active'", [code])).rows[0];
    if (!b) throw new HttpError(404, 'No active broker has this code.', { code: 'No active broker has this code.' });
    if (r.code === b.code) return { broker: { code: b.code, firm: b.firm, name: b.name, source: r.source }, canChange, changed: false };
    if (!canChange) throw new HttpError(409, 'Your broker can only be added or changed in your first days and before your first bid. Contact support to change it.');
    await q.query(`INSERT INTO customer_brokers (user_id, broker_id, source) VALUES ($1, $2, $3)
      ON CONFLICT (user_id) DO UPDATE SET broker_id = EXCLUDED.broker_id, source = EXCLUDED.source, linked_at = now()`, [userId, b.id, source]);
    await q.query('INSERT INTO customer_broker_history (user_id, broker_id, source, actor) VALUES ($1, $2, $3, $4)', [userId, b.id, source, 'customer']);
    return { broker: { code: b.code, firm: b.firm, name: b.name, source }, canChange, changed: true };
  });
}

/** GET /api/brokers/:code (public): firm name for the "You were invited by …" banner. */
export async function publicBroker(codeRaw) {
  const code = normalizeCode(codeRaw);
  if (!CODE_RE.test(code)) throw new HttpError(404, BROKER_NOT_FOUND);
  const b = await db.one("SELECT code, firm FROM brokers WHERE code = $1 AND status = 'active'", [code]);
  if (!b) throw new HttpError(404, BROKER_NOT_FOUND);
  return { broker: { code: b.code, firm: b.firm } };
}

// ---------------------------------------------------------------------------------------------
// Offers
// ---------------------------------------------------------------------------------------------
const offerRowToObj = (r, brokers = []) => ({
  id: r.id, kind: r.kind, brokerId: r.broker_id, ipoId: r.ipo_id, trigger: r.trigger, amount: r.amount, audience: r.audience,
  categories: r.categories || [], minLots: r.min_lots, newDays: r.new_days, startsOn: r.starts_on, endsOn: r.ends_on,
  status: r.status, brokers: new Set(brokers), createdAt: r.created_at,
});
/** live offers past their end date show as ended (no write needed). */
export const effectiveStatus = (status, endsOn, t = today()) => (status === 'live' && endsOn < t ? 'ended' : status);

async function offersWithStats(where = '', params = []) {
  const rows = await db.many(
    `SELECT o.*, i.name AS ipo_name, b.firm AS broker_firm, b.code AS broker_code,
       (SELECT coalesce(array_agg(ob.broker_id), '{}') FROM offer_brokers ob WHERE ob.offer_id = o.id) AS broker_ids,
       (SELECT count(*) FROM rewards r WHERE r.offer_id = o.id AND r.status NOT IN ('not_eligible','cancelled'))::int AS rewards,
       (SELECT coalesce(sum(r.amount),0) FROM rewards r WHERE r.offer_id = o.id AND r.status NOT IN ('not_eligible','cancelled'))::int AS committed,
       (SELECT coalesce(sum(r.amount),0) FROM rewards r WHERE r.offer_id = o.id AND r.status = 'paid')::int AS paid,
       (SELECT count(*) FROM rewards r WHERE r.offer_id = o.id AND r.status = 'not_eligible')::int AS not_eligible
     FROM offers o LEFT JOIN ipos i ON i.id = o.ipo_id LEFT JOIN brokers b ON b.id = o.broker_id ${where} ORDER BY o.created_at DESC LIMIT 500`, params);
  const t = today();
  return rows.map((r) => ({
    id: r.id, kind: r.kind, name: r.name, title: r.title, ipoId: r.ipo_id, ipoName: r.ipo_name || null, trigger: r.trigger, amount: r.amount,
    audience: r.audience, brokerIds: r.broker_ids || [], categories: r.categories || [], minLots: r.min_lots, newDays: r.new_days,
    budget: r.budget, maxRewards: r.max_rewards, startsOn: r.starts_on, endsOn: r.ends_on, terms: r.terms,
    status: effectiveStatus(r.status, r.ends_on, t), rawStatus: r.status, rejectReason: r.reject_reason,
    broker: r.broker_id ? { id: r.broker_id, firm: r.broker_firm, code: r.broker_code } : null,
    rewards: r.rewards, committed: r.committed, paid: r.paid, notEligible: r.not_eligible, createdAt: r.created_at, createdBy: r.created_by,
  }));
}

export async function adminListOffers() {
  const offers = await offersWithStats();
  return { offers, pending: offers.filter((o) => o.status === 'pending').length };
}

export async function adminGetOffer(id) {
  if (!isUuid(id)) throw new HttpError(404, 'Offer not found');
  const o = (await offersWithStats('WHERE o.id = $1', [id]))[0];
  if (!o) throw new HttpError(404, 'Offer not found');
  return { offer: o };
}

async function insertOffer(q, v, { status, brokerId = null, actor }) {
  if (v.ipoId && !(await q.query('SELECT 1 FROM ipos WHERE id = $1 AND deleted_at IS NULL', [v.ipoId])).rows.length) throw bad({ ipoId: 'Pick an IPO from the list.' });
  if (v.brokerIds.length) {
    const n = (await q.query('SELECT count(*)::int AS n FROM brokers WHERE id = ANY($1::uuid[])', [v.brokerIds])).rows[0].n;
    if (n !== v.brokerIds.length) throw bad({ brokerIds: 'One of the selected brokers no longer exists.' });
  }
  const id = crypto.randomUUID();
  await q.query(
    `INSERT INTO offers (id, kind, broker_id, name, title, ipo_id, trigger, amount, audience, categories, min_lots, new_days, budget, max_rewards, starts_on, ends_on, terms, status, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
    [id, v.kind, brokerId, v.name, v.title, v.ipoId, v.trigger, v.amount, v.audience, v.categories, v.minLots, v.newDays, v.budget, v.maxRewards, v.startsOn, v.endsOn, v.terms, status, actor],
  );
  if (v.audience === 'brokers') for (const b of v.brokerIds) await q.query('INSERT INTO offer_brokers (offer_id, broker_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, b]);
  return id;
}

export async function adminCreateOffer(body, actor) {
  const v = validateOfferInput(body);
  if (!v.ok) throw bad(v.fields);
  const id = await db.tx(async (q) => {
    const oid = await insertOffer(q, v.value, { status: v.value.goLive ? 'live' : 'draft', actor });
    await audit(actor, 'offer_create', v.value.title, `${v.value.kind} · ₹${v.value.amount} on ${v.value.trigger}${v.value.goLive ? ' · live' : ' · draft'}`, q);
    return oid;
  });
  return adminGetOffer(id);
}

/** Edit: before going live everything; once live only title, terms, later end date and higher caps. */
export async function adminUpdateOffer(id, body, actor) {
  const cur = (await adminGetOffer(id)).offer;
  if (['ended', 'rejected'].includes(cur.status)) throw new HttpError(409, 'This offer has ended and can no longer be edited.');
  const locked = !['draft', 'pending'].includes(cur.rawStatus);
  const merged = locked ? {
    ...cur, kind: cur.kind, title: body.title ?? cur.title, name: body.name ?? cur.name, terms: body.terms ?? cur.terms,
    endsOn: body.endsOn ?? cur.endsOn, budget: body.budget ?? cur.budget, maxRewards: body.maxRewards ?? cur.maxRewards, brokerIds: cur.brokerIds,
  } : { ...cur, ...body };
  const v = validateOfferInput(merged, { forBroker: cur.kind === 'broker_customer', t: locked ? cur.startsOn : today() });
  if (!v.ok) throw bad(v.fields);
  const x = v.value;
  if (locked) {
    const f = {};
    if (x.endsOn < cur.endsOn) f.endsOn = 'A live offer can only be extended.';
    if (cur.budget !== null && x.budget !== null && x.budget < cur.budget) f.budget = 'A live offer budget can only be raised.';
    if (cur.budget !== null && x.budget === null) x.budget = null;
    if (cur.maxRewards !== null && x.maxRewards !== null && x.maxRewards < cur.maxRewards) f.maxRewards = 'A live offer limit can only be raised.';
    if (Object.keys(f).length) throw bad(f);
  }
  await db.tx(async (q) => {
    if (locked) {
      await q.query('UPDATE offers SET name=$2, title=$3, terms=$4, ends_on=$5, budget=$6, max_rewards=$7, updated_at=now() WHERE id=$1', [id, x.name, x.title, x.terms, x.endsOn, x.budget, x.maxRewards]);
    } else {
      await q.query(`UPDATE offers SET kind=$2, name=$3, title=$4, ipo_id=$5, trigger=$6, amount=$7, audience=$8, categories=$9, min_lots=$10, new_days=$11,
        budget=$12, max_rewards=$13, starts_on=$14, ends_on=$15, terms=$16, updated_at=now() WHERE id=$1`,
      [id, cur.kind === 'broker_customer' ? 'broker_customer' : x.kind, x.name, x.title, x.ipoId, x.trigger, x.amount, x.audience, x.categories, x.minLots, x.newDays, x.budget, x.maxRewards, x.startsOn, x.endsOn, x.terms]);
      await q.query('DELETE FROM offer_brokers WHERE offer_id = $1', [id]);
      if (x.audience === 'brokers') for (const b of x.brokerIds) await q.query('INSERT INTO offer_brokers (offer_id, broker_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, b]);
    }
    await audit(actor, 'offer_update', x.title, locked ? 'Title / terms / end date / caps' : 'Offer details', q);
  });
  return adminGetOffer(id);
}

const TRANSITIONS = {
  approve: { from: ['pending'], to: 'live' },
  reject: { from: ['pending'], to: 'rejected', reason: true },
  publish: { from: ['draft'], to: 'live' },
  pause: { from: ['live'], to: 'paused' },
  resume: { from: ['paused'], to: 'live' },
  end: { from: ['draft', 'pending', 'live', 'paused'], to: 'ended' },
};
export async function adminOfferStatus(id, body, actor) {
  const cur = (await adminGetOffer(id)).offer;
  const tr = TRANSITIONS[body && body.action];
  if (!tr) throw bad({ action: 'Unknown action.' });
  if (!tr.from.includes(cur.rawStatus) || (cur.status === 'ended' && body.action !== 'end')) throw new HttpError(409, `This offer is ${cur.status}; it can't be changed that way.`);
  const reason = str(body.reason, 200);
  if (tr.reason && !reason) throw bad({ reason: 'Enter a reason the broker will see.' });
  if ((body.action === 'approve' || body.action === 'resume' || body.action === 'publish') && cur.endsOn < today()) throw new HttpError(409, 'The end date has passed. Extend it first.');
  await db.query('UPDATE offers SET status = $2, reject_reason = $3, updated_at = now() WHERE id = $1', [id, tr.to, tr.reason ? reason : cur.rejectReason || '']);
  await audit(actor, `offer_${body.action}`, cur.title, reason || `${cur.status} → ${tr.to}`);
  return adminGetOffer(id);
}

/**
 * GET /api/offers: live offers a customer would earn, for the badge on IPO cards and the banner on
 * the IPO page. Guests see admin offers for Direct / All customers.
 */
export async function publicOffers(userId = null) {
  const s = await getPartnerSettings();
  if (!s.customerOffersOn) return { offers: [] };
  const t = today();
  let brokerId = null;
  if (userId) { const r = await db.one('SELECT broker_id FROM customer_brokers WHERE user_id = $1', [userId]); brokerId = r ? r.broker_id : null; }
  const rows = await db.many(
    `SELECT o.id, o.kind, o.title, o.ipo_id, o.trigger, o.amount, o.audience, o.categories, o.min_lots, o.ends_on, o.terms, o.broker_id, b.firm,
       (SELECT coalesce(array_agg(ob.broker_id), '{}') FROM offer_brokers ob WHERE ob.offer_id = o.id) AS broker_ids,
       o.budget, o.max_rewards,
       (SELECT coalesce(sum(r.amount),0) FROM rewards r WHERE r.offer_id = o.id AND r.status NOT IN ('not_eligible','cancelled'))::int AS committed,
       (SELECT count(*) FROM rewards r WHERE r.offer_id = o.id AND r.status NOT IN ('not_eligible','cancelled'))::int AS used
     FROM offers o LEFT JOIN brokers b ON b.id = o.broker_id
     WHERE o.status = 'live' AND o.kind IN ('customer','broker_customer') AND o.starts_on <= $1 AND o.ends_on >= $1`, [t]);
  const offers = rows.filter((o) => {
    if (o.budget !== null && o.committed + o.amount > o.budget) return false;
    if (o.max_rewards !== null && o.used >= o.max_rewards) return false;
    if (o.kind === 'broker_customer') return brokerId && o.broker_id === brokerId;
    return o.audience === 'all' || (o.audience === 'direct' && !brokerId) || (o.audience === 'brokers' && brokerId && (o.broker_ids || []).includes(brokerId));
  }).map((o) => ({
    id: o.id, title: o.title, ipoId: o.ipo_id, trigger: o.trigger, amount: o.amount, endsOn: o.ends_on, terms: o.terms,
    categories: o.categories || [], minLots: o.min_lots, from: o.kind === 'broker_customer' ? o.firm : null,
  }));
  return { offers };
}

// ---------------------------------------------------------------------------------------------
// Applications + reward engine
// ---------------------------------------------------------------------------------------------
async function loadMatchContext(q, app) {
  const offers = (await q.query(
    `SELECT o.*, (SELECT coalesce(array_agg(ob.broker_id), '{}') FROM offer_brokers ob WHERE ob.offer_id = o.id) AS broker_ids
     FROM offers o WHERE o.status = 'live' AND o.starts_on <= $1 AND o.ends_on >= $1 AND (o.ipo_id IS NULL OR o.ipo_id = $2)`, [app.placed_on, app.ipo_id])).rows;
  return offers.map((r) => offerRowToObj(r, r.broker_ids || []));
}

const ipoClosed = async (q, ipoId, t = today()) => {
  const r = (await q.query('SELECT close_date FROM ipos WHERE id = $1', [ipoId])).rows[0];
  return Boolean(r && r.close_date < t);
};

/** Creates the reward rows for a new application (inside the caller's transaction). */
export async function placeRewards(q, appId) {
  const app = (await q.query(
    `SELECT a.*, u.created_at::date AS user_created FROM applications a LEFT JOIN users u ON u.id = a.user_id WHERE a.id = $1`, [appId])).rows[0];
  if (!app) return [];
  const s = await getPartnerSettings();
  const offers = await loadMatchContext(q, app);
  const matches = matchOffers({
    ipoId: app.ipo_id, category: app.category, lots: app.lots, placedOn: app.placed_on, userId: app.user_id, brokerId: app.broker_id,
    userCreatedOn: app.user_created ? String(app.user_created).slice(0, 10) : null,
  }, offers, s);
  const closed = await ipoClosed(q, app.ipo_id);
  const dupKey = app.pan_hash || `u:${app.user_id}`;
  const made = [];
  for (const m of matches) {
    const o = (await q.query('SELECT id, amount, budget, max_rewards FROM offers WHERE id = $1 FOR UPDATE', [m.offer.id])).rows[0];
    const used = (await q.query(`SELECT count(*)::int AS n, coalesce(sum(amount),0)::int AS amt FROM rewards WHERE offer_id = $1 AND status NOT IN ('not_eligible','cancelled')`, [o.id])).rows[0];
    const dup = (await q.query(
      `SELECT 1 FROM rewards r JOIN applications a ON a.id = r.application_id
       WHERE r.offer_id = $1 AND r.beneficiary = $2 AND r.status NOT IN ('not_eligible','cancelled') AND a.ipo_id = $3
         AND (CASE WHEN a.pan_hash <> '' THEN a.pan_hash ELSE 'u:' || coalesce(a.user_id::text, '') END) = $4 LIMIT 1`,
      [o.id, m.beneficiary, app.ipo_id, dupKey])).rows.length;
    let st = rewardStatusFor(m.offer.trigger, app.status, closed);
    if (dup) st = { status: 'not_eligible', reason: BLOCK_REASONS.dup };
    else if (o.max_rewards !== null && used.n >= o.max_rewards) st = { status: 'not_eligible', reason: BLOCK_REASONS.max };
    else if (o.budget !== null && used.amt + o.amount > o.budget) st = { status: 'not_eligible', reason: BLOCK_REASONS.budget };
    const id = crypto.randomUUID();
    const ins = await q.query(
      `INSERT INTO rewards (id, offer_id, application_id, beneficiary, user_id, broker_id, funded_by, amount, status, reason)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (offer_id, application_id, beneficiary) DO NOTHING RETURNING id`,
      [id, o.id, app.id, m.beneficiary, m.userId, m.brokerId, m.fundedBy, o.amount, st.status, st.reason]);
    if (ins.rows.length) made.push({ id, offerId: o.id, status: st.status });
  }
  return made;
}

/** Re-derives engine-owned reward statuses after an application changes. */
export async function refreshRewards(q, appId) {
  const app = (await q.query('SELECT id, ipo_id, status FROM applications WHERE id = $1', [appId])).rows[0];
  if (!app) return 0;
  const closed = await ipoClosed(q, app.ipo_id);
  const rows = (await q.query('SELECT r.id, r.status, r.reason, o.trigger FROM rewards r JOIN offers o ON o.id = r.offer_id WHERE r.application_id = $1', [appId])).rows;
  let n = 0;
  for (const r of rows) {
    if (LOCKED_STATUSES.has(r.status) || (r.status === 'not_eligible' && BLOCKED.has(r.reason))) continue;
    const st = rewardStatusFor(r.trigger, app.status, closed);
    if (st.status !== r.status || st.reason !== r.reason) {
      await q.query('UPDATE rewards SET status = $2, reason = $3, updated_at = now() WHERE id = $1', [r.id, st.status, st.reason]);
      n++;
    }
  }
  return n;
}

/** Scheduler: "Applied" rewards confirm once their IPO's bidding has closed. */
export async function confirmDueRewards() {
  const r = await db.query(
    `UPDATE rewards r SET status = 'confirmed', reason = '', updated_at = now()
     FROM offers o, applications a, ipos i
     WHERE r.offer_id = o.id AND a.id = r.application_id AND i.id = a.ipo_id
       AND r.status = 'pending' AND o.trigger = 'applied' AND a.status IN ('applied','allotted','not_allotted') AND i.close_date < $1`, [today()]);
  return r.rowCount;
}

const appView = (a) => ({
  id: a.id, ipoId: a.ipo_id, ipoName: a.ipo_name, userId: a.user_id, phoneMasked: a.phone ? maskPhone(a.phone) : null,
  broker: a.broker_code ? { code: a.broker_code, firm: a.broker_firm } : null, panMasked: a.pan_masked, category: a.category,
  lots: a.lots, amount: a.amount, status: a.status, allottedLots: a.allotted_lots, source: a.source, placedOn: a.placed_on, createdAt: a.created_at,
  rewards: a.rewards || 0,
});

export async function adminListApplications() {
  const rows = await db.many(
    `SELECT a.*, i.name AS ipo_name, u.phone, b.code AS broker_code, b.firm AS broker_firm,
       (SELECT count(*) FROM rewards r WHERE r.application_id = a.id AND r.status NOT IN ('not_eligible','cancelled'))::int AS rewards
     FROM applications a JOIN ipos i ON i.id = a.ipo_id LEFT JOIN users u ON u.id = a.user_id LEFT JOIN brokers b ON b.id = a.broker_id
     ORDER BY a.created_at DESC LIMIT 500`);
  return { applications: rows.map(appView), testTools: testToolsAllowed() };
}

/**
 * Records an application (bid API or admin test entry) and creates its rewards.
 * input: { userId | phone, ipoId, category, lots, pan?, panId?, status, bidRef?, source }
 */
export async function recordApplication(input, actor, env = process.env) {
  const f = {};
  if (input.source === 'admin_test' && !testToolsAllowed(env)) throw new HttpError(403, 'Test applications can only be recorded on UAT.');
  const category = CATEGORIES.includes(input.category) ? input.category : null; if (!category) f.category = 'Choose a category.';
  const lots = int(input.lots); if (!isWhole(lots, 1, 10000)) f.lots = 'Lots: 1 or more.';
  const status = APP_STATUSES.includes(input.status) ? input.status : 'placed';
  let userId = isUuid(input.userId) ? input.userId : null;
  if (!userId) {
    const phone = normalizePhone(input.phone);
    if (!phone) f.phone = PHONE_ERROR;
    else { const u = await db.one('SELECT id FROM users WHERE phone = $1', [phone]); if (!u) f.phone = 'No customer with this mobile has signed in yet.'; else userId = u.id; }
  }
  const ipo = input.ipoId ? await db.one('SELECT id, name, lot, price_high, open_date, close_date FROM ipos WHERE id = $1 AND deleted_at IS NULL', [String(input.ipoId)]) : null;
  if (!ipo) f.ipoId = 'Pick an IPO.';
  let panHash = ''; let panMasked = '';
  if (input.panId && isUuid(input.panId) && userId) {
    const p = await db.one('SELECT pan_hash, pan_masked FROM pans WHERE id = $1 AND user_id = $2', [input.panId, userId]);
    if (!p) f.panId = 'PAN not found for this customer.'; else { panHash = p.pan_hash; panMasked = p.pan_masked; }
  } else if (input.pan) {
    const pan = String(input.pan).trim().toUpperCase();
    if (!PAN_RE.test(pan)) f.pan = 'PAN should look like ABCDE1234F.';
    else {
      try { panHash = panCrypto.panHash(pan); } catch { panHash = ''; }
      panMasked = maskPan(pan);
    }
  }
  if (Object.keys(f).length) throw bad(f);
  const placedOn = DATE_RE.test(String(input.placedOn || '')) ? input.placedOn : today();
  const amount = lots * ipo.lot * ipo.price_high;
  return db.tx(async (q) => {
    const cb = (await q.query('SELECT broker_id FROM customer_brokers WHERE user_id = $1', [userId])).rows[0];
    const id = crypto.randomUUID();
    await q.query(
      `INSERT INTO applications (id, user_id, ipo_id, broker_id, pan_hash, pan_masked, category, lots, amount, status, allotted_lots, bid_ref, source, placed_on)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [id, userId, ipo.id, cb ? cb.broker_id : null, panHash, panMasked, category, lots, amount, status, status === 'allotted' ? Math.max(1, int(input.allottedLots) || 1) : 0, str(input.bidRef, 60), input.source === 'admin_test' ? 'admin_test' : 'bid_api', placedOn]);
    const made = await placeRewards(q, id);
    await audit(actor, 'application_record', ipo.name, `${CATEGORY_LABEL[category]} · ${lots} lot(s) · ${status}${input.source === 'admin_test' ? ' · test' : ''} · ${made.length} reward(s)`, q);
    return { id, rewards: made.length };
  });
}

export async function setApplicationStatus(id, body, actor, env = process.env) {
  if (!isUuid(id)) throw new HttpError(404, 'Application not found');
  const status = body && body.status;
  if (!APP_STATUSES.includes(status)) throw bad({ status: 'Choose a status.' });
  return db.tx(async (q) => {
    const a = (await q.query('SELECT a.*, i.name AS ipo_name FROM applications a JOIN ipos i ON i.id = a.ipo_id WHERE a.id = $1 FOR UPDATE', [id])).rows[0];
    if (!a) throw new HttpError(404, 'Application not found');
    if (a.source === 'admin_test' && !testToolsAllowed(env)) throw new HttpError(403, 'Test applications can only be changed on UAT.');
    const allotted = status === 'allotted' ? Math.max(1, Math.min(a.lots, int(body.allottedLots) || 1)) : 0;
    await q.query('UPDATE applications SET status = $2, allotted_lots = $3, updated_at = now() WHERE id = $1', [id, status, allotted]);
    const changed = await refreshRewards(q, id);
    await audit(actor, 'application_status', a.ipo_name, `${a.status} → ${status} · ${changed} reward(s) updated`, q);
    return { ok: true, rewardsUpdated: changed };
  });
}

// ---------------------------------------------------------------------------------------------
// Rewards (admin)
// ---------------------------------------------------------------------------------------------
const rewardView = (r) => ({
  id: r.id, offerId: r.offer_id, offerTitle: r.offer_title, offerKind: r.offer_kind, trigger: r.trigger, beneficiary: r.beneficiary,
  who: r.beneficiary === 'broker' ? `${r.b_firm} (${r.b_code})` : r.phone ? maskPhone(r.phone) : 'Deleted account',
  broker: r.app_broker_code ? { code: r.app_broker_code, firm: r.app_broker_firm } : null,
  fundedBy: r.f_code ? { code: r.f_code, firm: r.f_firm } : null,
  ipoId: r.ipo_id, ipoName: r.ipo_name, amount: r.amount, status: r.status, reason: r.reason, createdAt: r.created_at, updatedAt: r.updated_at,
  payoutId: r.payout_id, utr: r.utr || '',
});
const REWARD_SQL = `SELECT r.*, o.title AS offer_title, o.kind AS offer_kind, o.trigger, u.phone, b.firm AS b_firm, b.code AS b_code,
    f.firm AS f_firm, f.code AS f_code, a.ipo_id, i.name AS ipo_name, ab.code AS app_broker_code, ab.firm AS app_broker_firm, pi.utr
  FROM rewards r JOIN offers o ON o.id = r.offer_id JOIN applications a ON a.id = r.application_id JOIN ipos i ON i.id = a.ipo_id
  LEFT JOIN users u ON u.id = r.user_id LEFT JOIN brokers b ON b.id = r.broker_id LEFT JOIN brokers f ON f.id = r.funded_by
  LEFT JOIN brokers ab ON ab.id = a.broker_id
  LEFT JOIN payout_items pi ON pi.payout_id = r.payout_id AND ((r.beneficiary = 'customer' AND pi.user_id = r.user_id) OR (r.beneficiary = 'broker' AND pi.broker_id = r.broker_id))`;

export async function adminListRewards(query = {}) {
  const where = []; const p = [];
  if (REWARD_STATUSES.includes(query.status)) { p.push(query.status); where.push(`r.status = $${p.length}`); }
  if (isUuid(query.offerId)) { p.push(query.offerId); where.push(`r.offer_id = $${p.length}`); }
  if (isUuid(query.brokerId)) { p.push(query.brokerId); where.push(`(r.broker_id = $${p.length} OR a.broker_id = $${p.length})`); }
  if (query.beneficiary === 'customer' || query.beneficiary === 'broker') { p.push(query.beneficiary); where.push(`r.beneficiary = $${p.length}`); }
  const rows = await db.many(`${REWARD_SQL} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY r.created_at DESC LIMIT 1000`, p);
  const totals = await db.many("SELECT status, count(*)::int AS n, coalesce(sum(amount),0)::int AS amt FROM rewards GROUP BY status");
  return { rewards: rows.map(rewardView), totals: Object.fromEntries(totals.map((t) => [t.status, { count: t.n, amount: t.amt }])) };
}

export async function adminRewardAction(id, body, actor) {
  if (!isUuid(id)) throw new HttpError(404, 'Reward not found');
  const action = body && body.action; const reason = str(body && body.reason, 200);
  if (!['hold', 'release', 'cancel'].includes(action)) throw bad({ action: 'Unknown action.' });
  if (!reason) throw bad({ reason: 'Enter a reason.' });
  return db.tx(async (q) => {
    const r = (await q.query('SELECT r.*, o.title FROM rewards r JOIN offers o ON o.id = r.offer_id WHERE r.id = $1 FOR UPDATE', [id])).rows[0];
    if (!r) throw new HttpError(404, 'Reward not found');
    if (action === 'hold') {
      if (!['pending', 'confirmed'].includes(r.status)) throw new HttpError(409, `A ${r.status.replace('_', ' ')} reward can't be put on hold.`);
      await q.query("UPDATE rewards SET status = 'on_hold', reason = $2, updated_at = now() WHERE id = $1", [id, reason]);
    } else if (action === 'release') {
      if (r.status !== 'on_hold') throw new HttpError(409, 'Only rewards on hold can be released.');
      await q.query("UPDATE rewards SET status = 'pending', reason = '', updated_at = now() WHERE id = $1", [id]);
      await refreshRewards(q, r.application_id);
    } else {
      if (['in_payout', 'paid', 'cancelled'].includes(r.status)) throw new HttpError(409, `A ${r.status.replace('_', ' ')} reward can't be cancelled.`);
      await q.query("UPDATE rewards SET status = 'cancelled', reason = $2, updated_at = now() WHERE id = $1", [id, reason]);
    }
    await audit(actor, `reward_${action}`, r.title, `₹${r.amount} · ${reason}`, q);
    return { ok: true };
  });
}

// ---------------------------------------------------------------------------------------------
// Payouts
// ---------------------------------------------------------------------------------------------
const payoutView = (p) => ({ id: p.id, kind: p.kind, status: p.status, upTo: p.up_to, total: p.total, items: p.items, createdAt: p.created_at, createdBy: p.created_by, paidAt: p.paid_at, paidItems: p.paid_items ?? null });

export async function adminListPayouts() {
  const s = await getPartnerSettings();
  const rows = await db.many(`SELECT p.*, (SELECT count(*) FROM payout_items i WHERE i.payout_id = p.id AND i.status = 'paid')::int AS paid_items FROM payouts p ORDER BY p.created_at DESC LIMIT 200`);
  const ready = await db.many(
    `SELECT beneficiary, count(DISTINCT coalesce(user_id::text, broker_id::text))::int AS people, coalesce(sum(amount),0)::int AS amt
     FROM rewards WHERE status = 'confirmed' GROUP BY beneficiary`);
  const owed = Object.fromEntries(ready.map((r) => [r.beneficiary, { people: r.people, amount: r.amt }]));
  return { payouts: rows.map(payoutView), owed: { customer: owed.customer || { people: 0, amount: 0 }, broker: owed.broker || { people: 0, amount: 0 } }, settings: s };
}

/** POST /payouts { kind, upTo } → draft batch from confirmed rewards. */
export async function adminCreatePayout(body, actor) {
  const kind = body && body.kind === 'broker' ? 'broker' : body && body.kind === 'customer' ? 'customer' : null;
  if (!kind) throw bad({ kind: 'Choose customers or brokers.' });
  const upTo = DATE_RE.test(String(body.upTo || '')) ? body.upTo : today();
  const s = await getPartnerSettings();
  return db.tx(async (q) => {
    await q.query('SELECT pg_advisory_xact_lock(1215)');
    const id = crypto.randomUUID();
    await q.query("INSERT INTO payouts (id, kind, status, up_to, created_by) VALUES ($1, $2, 'draft', $3, $4)", [id, kind, upTo, actor]);
    let total = 0; let count = 0; let skippedMin = 0; let skippedNoAccount = 0; let dueFromBrokers = 0;
    if (kind === 'customer') {
      const groups = (await q.query(
        `SELECT r.user_id, sum(r.amount)::int AS gross, (pa.user_id IS NOT NULL) AS has_account
         FROM rewards r LEFT JOIN payout_accounts pa ON pa.user_id = r.user_id
         WHERE r.status = 'confirmed' AND r.beneficiary = 'customer' AND r.user_id IS NOT NULL AND r.updated_at::date <= $1
         GROUP BY r.user_id, pa.user_id`, [upTo])).rows;
      for (const g of groups) {
        if (!g.has_account) { skippedNoAccount++; continue; }
        if (g.gross < s.minPayout) { skippedMin++; continue; }
        const tds = Math.round((g.gross * s.tdsCustomerPct) / 100);
        const net = g.gross - tds;
        await q.query('INSERT INTO payout_items (id, payout_id, user_id, gross, tds, net) VALUES ($1,$2,$3,$4,$5,$6)', [crypto.randomUUID(), id, g.user_id, g.gross, tds, net]);
        await q.query("UPDATE rewards SET status = 'in_payout', payout_id = $2, updated_at = now() WHERE status = 'confirmed' AND beneficiary = 'customer' AND user_id = $1 AND updated_at::date <= $3", [g.user_id, id, upTo]);
        total += net; count++;
      }
    } else {
      const brokers = (await q.query(
        `SELECT b.id,
           (SELECT coalesce(sum(amount),0) FROM rewards r WHERE r.status = 'confirmed' AND r.beneficiary = 'broker' AND r.broker_id = b.id AND r.updated_at::date <= $1)::int AS gross,
           (SELECT coalesce(sum(amount),0) FROM rewards r WHERE r.funded_by = b.id AND r.deducted_in IS NULL AND r.status IN ('confirmed','in_payout','paid') AND r.updated_at::date <= $1)::int AS deduction
         FROM brokers b`, [upTo])).rows.filter((b) => b.gross > 0 || b.deduction > 0);
      for (const b of brokers) {
        const line = brokerNet(b.gross, b.deduction, s.tdsBrokerPct);
        if (line.net < 0) { dueFromBrokers += -line.net; continue; }
        if (line.net < s.minPayout) { skippedMin++; continue; }
        await q.query('INSERT INTO payout_items (id, payout_id, broker_id, gross, deduction, tds, net) VALUES ($1,$2,$3,$4,$5,$6,$7)', [crypto.randomUUID(), id, b.id, line.gross, line.deduction, line.tds, line.net]);
        await q.query("UPDATE rewards SET status = 'in_payout', payout_id = $2, updated_at = now() WHERE status = 'confirmed' AND beneficiary = 'broker' AND broker_id = $1 AND updated_at::date <= $3", [b.id, id, upTo]);
        await q.query("UPDATE rewards SET deducted_in = $2 WHERE funded_by = $1 AND deducted_in IS NULL AND status IN ('confirmed','in_payout','paid') AND updated_at::date <= $3", [b.id, id, upTo]);
        total += line.net; count++;
      }
    }
    if (!count) {
      await q.query('DELETE FROM payouts WHERE id = $1 AND items = 0', [id]);
      const why = kind === 'customer'
        ? `Nothing to pay yet${skippedMin ? ` · ${skippedMin} below the ₹${s.minPayout} minimum` : ''}${skippedNoAccount ? ` · ${skippedNoAccount} without payout details` : ''}.`
        : `Nothing to pay yet${skippedMin ? ` · ${skippedMin} below the ₹${s.minPayout} minimum` : ''}${dueFromBrokers ? ` · ₹${dueFromBrokers} due from brokers` : ''}.`;
      throw new HttpError(409, why);
    }
    await q.query('UPDATE payouts SET total = $2, items = $3 WHERE id = $1', [id, total, count]);
    await audit(actor, 'payout_create', kind, `${count} beneficiaries · ₹${total}`, q);
    return { id, total, items: count, skipped: { belowMinimum: skippedMin, noPayoutDetails: skippedNoAccount }, dueFromBrokers };
  });
}

async function payoutItems(id) {
  return db.many(
    `SELECT i.*, u.phone, pa.method, pa.name AS acc_name, pa.upi AS acc_upi, pa.acc_masked, pa.acc_enc, pa.ifsc AS acc_ifsc,
       b.code, b.firm, b.name AS b_name, b.bank_name, b.bank_acc_enc, b.bank_acc_masked, b.ifsc AS b_ifsc, b.upi AS b_upi, b.pan_masked
     FROM payout_items i LEFT JOIN users u ON u.id = i.user_id LEFT JOIN payout_accounts pa ON pa.user_id = i.user_id
     LEFT JOIN brokers b ON b.id = i.broker_id WHERE i.payout_id = $1 ORDER BY i.net DESC`, [id]);
}

export async function adminGetPayout(id) {
  if (!isUuid(id)) throw new HttpError(404, 'Payout not found');
  const p = await db.one(`SELECT p.*, (SELECT count(*) FROM payout_items i WHERE i.payout_id = p.id AND i.status = 'paid')::int AS paid_items FROM payouts p WHERE p.id = $1`, [id]);
  if (!p) throw new HttpError(404, 'Payout not found');
  const items = await payoutItems(id);
  return {
    payout: payoutView(p),
    items: items.map((i) => ({
      id: i.id, who: i.broker_id ? `${i.firm} (${i.code})` : i.phone ? maskPhone(i.phone) : 'Deleted account',
      account: i.broker_id ? (i.bank_acc_masked ? `${i.bank_name || 'Bank'} ${i.bank_acc_masked} · ${i.b_ifsc}` : i.b_upi ? maskUpi(i.b_upi) : 'No bank details')
        : i.method === 'upi' ? maskUpi(i.acc_upi) : i.method === 'bank' ? `${i.acc_masked} · ${i.acc_ifsc}` : 'No payout details',
      gross: i.gross, deduction: i.deduction, tds: i.tds, net: i.net, status: i.status, utr: i.utr, paidAt: i.paid_at,
    })),
  };
}

/** Bank sheet. Admin only: the only place full account numbers are decrypted. */
export async function adminPayoutCsv(id, actor) {
  const { payout } = await adminGetPayout(id);
  const items = await payoutItems(id);
  const dec = (blob, purpose) => { if (!blob) return ''; try { return panCrypto.decrypt(blob, purpose); } catch { return ''; } };
  const rows = [['Reference', 'Beneficiary', 'Mobile', 'Name as per bank', 'Method', 'UPI ID', 'Account number', 'IFSC', 'Gross (INR)', 'Deduction (INR)', 'TDS (INR)', 'Net to pay (INR)', 'UTR']];
  for (const i of items) {
    if (i.broker_id) rows.push([i.id, `${i.firm} (${i.code})`, '', i.b_name, i.bank_acc_enc ? 'bank' : 'upi', i.b_upi, dec(i.bank_acc_enc, 'bank'), i.b_ifsc, i.gross, i.deduction, i.tds, i.net, i.utr]);
    else rows.push([i.id, 'Customer', i.phone || '', i.acc_name || '', i.method || '', i.acc_upi || '', dec(i.acc_enc, 'bank'), i.acc_ifsc || '', i.gross, i.deduction, i.tds, i.net, i.utr]);
  }
  await audit(actor, 'payout_sheet', payout.kind, `Bank sheet downloaded · ${items.length} rows`);
  return { filename: `iposaathi-payout-${payout.kind}-${payout.upTo}-${id.slice(0, 8)}.csv`, csv: toCsv(rows) };
}

async function markPaid(q, payoutId, itemId, utr) {
  const it = (await q.query('SELECT * FROM payout_items WHERE id = $1 AND payout_id = $2 FOR UPDATE', [itemId, payoutId])).rows[0];
  if (!it) return false;
  if (it.status === 'paid') return true;
  await q.query("UPDATE payout_items SET status = 'paid', utr = $2, paid_at = now() WHERE id = $1", [itemId, utr]);
  if (it.user_id) await q.query("UPDATE rewards SET status = 'paid', updated_at = now() WHERE payout_id = $1 AND beneficiary = 'customer' AND user_id = $2 AND status = 'in_payout'", [payoutId, it.user_id]);
  if (it.broker_id) await q.query("UPDATE rewards SET status = 'paid', updated_at = now() WHERE payout_id = $1 AND beneficiary = 'broker' AND broker_id = $2 AND status = 'in_payout'", [payoutId, it.broker_id]);
  return true;
}
async function closeIfDone(q, payoutId) {
  const left = (await q.query("SELECT count(*)::int AS n FROM payout_items WHERE payout_id = $1 AND status <> 'paid'", [payoutId])).rows[0].n;
  if (!left) await q.query("UPDATE payouts SET status = 'paid', paid_at = now() WHERE id = $1 AND status = 'draft'", [payoutId]);
  return left;
}

export async function adminMarkItemPaid(payoutId, itemId, body, actor) {
  if (!isUuid(payoutId) || !isUuid(itemId)) throw new HttpError(404, 'Payout line not found');
  const utr = str(body && body.utr, 30).toUpperCase();
  if (!/^[A-Z0-9]{6,30}$/.test(utr)) throw bad({ utr: 'Enter the UTR / reference number (6–30 letters or digits).' });
  return db.tx(async (q) => {
    const p = (await q.query('SELECT status, kind FROM payouts WHERE id = $1 FOR UPDATE', [payoutId])).rows[0];
    if (!p) throw new HttpError(404, 'Payout not found');
    if (p.status === 'cancelled') throw new HttpError(409, 'This payout was cancelled.');
    if (!(await markPaid(q, payoutId, itemId, utr))) throw new HttpError(404, 'Payout line not found');
    const left = await closeIfDone(q, payoutId);
    await audit(actor, 'payout_paid', p.kind, `1 line paid · UTR ${utr}`, q);
    return { ok: true, remaining: left };
  });
}

export async function adminUploadUtrs(payoutId, body, actor) {
  if (!isUuid(payoutId)) throw new HttpError(404, 'Payout not found');
  const lines = parseUtrCsv(body && body.csv);
  if (!lines.length) throw bad({ csv: 'No rows found. Use the downloaded sheet: Reference and UTR columns.' });
  return db.tx(async (q) => {
    const p = (await q.query('SELECT status, kind FROM payouts WHERE id = $1 FOR UPDATE', [payoutId])).rows[0];
    if (!p) throw new HttpError(404, 'Payout not found');
    if (p.status === 'cancelled') throw new HttpError(409, 'This payout was cancelled.');
    let ok = 0; const unknown = [];
    for (const l of lines) { if (await markPaid(q, payoutId, l.itemId, l.utr)) ok++; else unknown.push(l.itemId); }
    const left = await closeIfDone(q, payoutId);
    await audit(actor, 'payout_paid', p.kind, `${ok} line(s) paid from UTR upload`, q);
    return { ok: true, paid: ok, unknown: unknown.length, remaining: left };
  });
}

export async function adminCancelPayout(payoutId, actor) {
  if (!isUuid(payoutId)) throw new HttpError(404, 'Payout not found');
  return db.tx(async (q) => {
    const p = (await q.query('SELECT * FROM payouts WHERE id = $1 FOR UPDATE', [payoutId])).rows[0];
    if (!p) throw new HttpError(404, 'Payout not found');
    if (p.status !== 'draft') throw new HttpError(409, 'Only an unpaid draft can be cancelled.');
    if ((await q.query("SELECT 1 FROM payout_items WHERE payout_id = $1 AND status = 'paid'", [payoutId])).rows.length) throw new HttpError(409, 'Some lines are already paid; mark the rest paid instead.');
    await q.query("UPDATE rewards SET status = 'confirmed', payout_id = NULL, updated_at = now() WHERE payout_id = $1 AND status = 'in_payout'", [payoutId]);
    await q.query('UPDATE rewards SET deducted_in = NULL WHERE deducted_in = $1', [payoutId]);
    await q.query("UPDATE payouts SET status = 'cancelled' WHERE id = $1", [payoutId]);
    await audit(actor, 'payout_cancel', p.kind, `₹${p.total} · ${p.items} line(s) back to confirmed`, q);
    return { ok: true };
  });
}

// ---------------------------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------------------------
export async function adminReports(query = {}) {
  const t = today();
  const from = DATE_RE.test(String(query.from || '')) ? query.from : addDays(t, -30);
  const to = DATE_RE.test(String(query.to || '')) ? query.to : t;
  const p = [from, to];
  const offers = await db.many(
    `SELECT o.id, o.title, o.kind, o.trigger, o.amount, o.budget, o.status, o.ends_on, i.name AS ipo_name, b.firm,
       count(r.id) FILTER (WHERE r.status NOT IN ('not_eligible','cancelled'))::int AS rewards,
       count(DISTINCT r.application_id) FILTER (WHERE r.status NOT IN ('not_eligible','cancelled'))::int AS apps,
       coalesce(sum(r.amount) FILTER (WHERE r.status IN ('confirmed','in_payout','paid')),0)::int AS earned,
       coalesce(sum(r.amount) FILTER (WHERE r.status = 'pending'),0)::int AS pending,
       coalesce(sum(r.amount) FILTER (WHERE r.status = 'paid'),0)::int AS paid,
       count(r.id) FILTER (WHERE r.status = 'not_eligible')::int AS not_eligible
     FROM offers o LEFT JOIN ipos i ON i.id = o.ipo_id LEFT JOIN brokers b ON b.id = o.broker_id
     LEFT JOIN rewards r ON r.offer_id = o.id AND r.created_at::date BETWEEN $1 AND $2
     WHERE o.status <> 'rejected' GROUP BY o.id, i.name, b.firm ORDER BY earned DESC, o.created_at DESC`, p);
  const brokers = await db.many(
    `SELECT b.id, b.code, b.firm, b.status,
       (SELECT count(*) FROM customer_brokers cb WHERE cb.broker_id = b.id)::int AS customers,
       (SELECT count(*) FROM customer_brokers cb WHERE cb.broker_id = b.id AND cb.linked_at::date BETWEEN $1 AND $2)::int AS new_customers,
       (SELECT count(*) FROM applications a WHERE a.broker_id = b.id AND a.placed_on BETWEEN $1 AND $2 AND a.status IN ('applied','allotted','not_allotted'))::int AS applications,
       (SELECT count(*) FROM applications a WHERE a.broker_id = b.id AND a.placed_on BETWEEN $1 AND $2 AND a.status = 'allotted')::int AS allotments,
       (SELECT coalesce(sum(a.amount),0) FROM applications a WHERE a.broker_id = b.id AND a.placed_on BETWEEN $1 AND $2 AND a.status IN ('applied','allotted','not_allotted'))::bigint AS amount_applied,
       (SELECT coalesce(sum(r.amount),0) FROM rewards r WHERE r.broker_id = b.id AND r.status IN ('confirmed','in_payout','paid') AND r.created_at::date BETWEEN $1 AND $2)::int AS commission,
       (SELECT coalesce(sum(r.amount),0) FROM rewards r WHERE r.funded_by = b.id AND r.status IN ('confirmed','in_payout','paid') AND r.created_at::date BETWEEN $1 AND $2)::int AS own_offers
     FROM brokers b ORDER BY applications DESC, customers DESC`, p);
  const acq = await db.one(
    `SELECT count(*)::int AS new_users,
       count(*) FILTER (WHERE cb.user_id IS NULL)::int AS direct,
       count(*) FILTER (WHERE cb.source = 'link')::int AS via_link,
       count(*) FILTER (WHERE cb.source = 'code')::int AS via_code,
       count(*) FILTER (WHERE cb.source = 'admin')::int AS via_admin,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM applications a WHERE a.user_id = u.id AND a.status IN ('applied','allotted','not_allotted')))::int AS applied
     FROM users u LEFT JOIN customer_brokers cb ON cb.user_id = u.id WHERE u.created_at::date BETWEEN $1 AND $2`, p);
  const ipos = await db.many(
    `SELECT i.id, i.name, count(a.id) FILTER (WHERE a.status IN ('applied','allotted','not_allotted'))::int AS applications,
       count(a.id) FILTER (WHERE a.status IN ('applied','allotted','not_allotted') AND a.broker_id IS NULL)::int AS direct,
       count(a.id) FILTER (WHERE a.status IN ('applied','allotted','not_allotted') AND a.broker_id IS NOT NULL)::int AS via_brokers,
       count(a.id) FILTER (WHERE a.status = 'allotted')::int AS allotted,
       coalesce(sum(a.amount) FILTER (WHERE a.status IN ('applied','allotted','not_allotted')),0)::bigint AS amount
     FROM ipos i JOIN applications a ON a.ipo_id = i.id WHERE a.placed_on BETWEEN $1 AND $2 GROUP BY i.id ORDER BY applications DESC`, p);
  const liability = await db.many("SELECT beneficiary, status, coalesce(sum(amount),0)::int AS amt, count(*)::int AS n FROM rewards WHERE status IN ('pending','confirmed','on_hold','in_payout') GROUP BY beneficiary, status");
  const payouts = await db.many(
    `SELECT to_char(p.paid_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') AS month, p.kind, coalesce(sum(i.net),0)::int AS net, coalesce(sum(i.tds),0)::int AS tds, count(i.id)::int AS lines
     FROM payouts p JOIN payout_items i ON i.payout_id = p.id AND i.status = 'paid' WHERE p.paid_at IS NOT NULL GROUP BY 1, 2 ORDER BY 1 DESC LIMIT 24`);
  const tax = await db.many(
    `SELECT b.code, b.firm, b.pan_masked, coalesce(sum(i.gross),0)::int AS gross, coalesce(sum(i.tds),0)::int AS tds, coalesce(sum(i.net),0)::int AS net
     FROM payout_items i JOIN brokers b ON b.id = i.broker_id WHERE i.status = 'paid' AND i.paid_at >= make_date(CASE WHEN extract(month FROM now()) >= 4 THEN extract(year FROM now())::int ELSE extract(year FROM now())::int - 1 END, 4, 1)
     GROUP BY b.id ORDER BY gross DESC`);
  return {
    range: { from, to },
    offers: offers.map((o) => ({ ...o, costPerApp: o.apps ? Math.round((o.earned + o.pending) / o.apps) : null })),
    brokers: brokers.map((b) => ({ ...b, amount_applied: Number(b.amount_applied) })),
    acquisition: acq,
    ipos: ipos.map((i) => ({ ...i, amount: Number(i.amount) })),
    liability, payouts, tax,
  };
}

// ---------------------------------------------------------------------------------------------
// Customer: rewards + payout details
// ---------------------------------------------------------------------------------------------
const CUSTOMER_STATUS = { pending: 'Pending', confirmed: 'Confirmed', not_eligible: 'Not eligible', on_hold: 'On hold', in_payout: 'Being paid', paid: 'Paid', cancelled: 'Cancelled' };
export async function myRewards(userId) {
  const rows = await db.many(
    `${REWARD_SQL} WHERE r.user_id = $1 AND r.beneficiary = 'customer' ORDER BY r.created_at DESC LIMIT 200`, [userId]);
  const sum = (sts) => rows.filter((r) => sts.includes(r.status)).reduce((a, r) => a + r.amount, 0);
  return {
    totals: { pending: sum(['pending', 'on_hold']), confirmed: sum(['confirmed', 'in_payout']), paid: sum(['paid']) },
    rewards: rows.map((r) => ({
      id: r.id, title: r.offer_title, ipoName: r.ipo_name, ipoId: r.ipo_id, amount: r.amount, status: r.status, statusLabel: CUSTOMER_STATUS[r.status],
      reason: r.status === 'on_hold' ? 'Under review' : r.reason, utr: r.status === 'paid' ? r.utr : '', trigger: r.trigger,
      from: r.f_firm || null, createdAt: r.created_at,
    })),
  };
}

export async function getPayoutAccount(userId) {
  const r = await db.one('SELECT method, name, upi, acc_masked, ifsc, updated_at FROM payout_accounts WHERE user_id = $1', [userId]);
  return { account: r ? { method: r.method, name: r.name, upiMasked: r.method === 'upi' ? maskUpi(r.upi) : '', accMasked: r.acc_masked, ifsc: r.ifsc, updatedAt: r.updated_at } : null };
}
export async function putPayoutAccount(userId, body) {
  const v = validatePayoutAccount(body);
  if (!v.ok) throw bad(v.fields);
  const x = v.value;
  const acc = x.method === 'bank' ? encOrNull(x.acc, 'bank') : { enc: null, masked: '' };
  await db.query(
    `INSERT INTO payout_accounts (user_id, method, name, upi, acc_enc, acc_masked, ifsc, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7, now())
     ON CONFLICT (user_id) DO UPDATE SET method = EXCLUDED.method, name = EXCLUDED.name, upi = EXCLUDED.upi, acc_enc = EXCLUDED.acc_enc,
       acc_masked = EXCLUDED.acc_masked, ifsc = EXCLUDED.ifsc, updated_at = now()`,
    [userId, x.method, x.name, x.method === 'upi' ? x.upi : '', acc.enc, acc.masked, x.method === 'bank' ? x.ifsc : '']);
  return getPayoutAccount(userId);
}

// ---------------------------------------------------------------------------------------------
// Broker portal: sign-in (mobile OTP). A mobile without a partner account gets a code only to sign up
// (body.signup) or to see the request it already sent (lib/partner-requests.js).
// ---------------------------------------------------------------------------------------------
const bOtpPhone = new RateLimiter(3, 10 * 60 * 1000);
const bOtpIp = new RateLimiter(10, 10 * 60 * 1000);
const bVerifyIp = new RateLimiter(10, 10 * 60 * 1000);
export function prunePartnerLimiters() { for (const l of [bOtpPhone, bOtpIp, bVerifyIp]) l.prune(); }
const otpKey = (phone) => `b:${phone}`;
const NOT_PARTNER = 'This mobile is not registered as an IPO Saathi partner yet.';

export async function brokerRequestOtp(body, ip, env = process.env) {
  const phone = normalizePhone(body && body.phone);
  if (!phone) throw bad({ phone: PHONE_ERROR });
  if (!bOtpIp.hit(ip) || !bOtpPhone.hit(phone)) throw new HttpError(429, 'Too many codes requested. Try again in a few minutes.');
  const b = await db.one('SELECT id, status FROM brokers WHERE phone = $1', [phone]);
  if (!b && body.signup !== true && !(await db.one('SELECT 1 FROM partner_requests WHERE phone = $1', [phone]))) throw new HttpError(404, NOT_PARTNER, { phone: NOT_PARTNER });
  if (b && b.status !== 'active') throw new HttpError(403, 'This partner account is suspended. Contact the IPO Saathi team.', { phone: 'This partner account is suspended.' });
  const code = generateOtp(env);
  await db.query(`INSERT INTO otp_codes (id, phone, code_hash, expires_at) VALUES ($1, $2, $3, now() + make_interval(mins => $4::int))`,
    [crypto.randomUUID(), otpKey(phone), otpHash(code, otpKey(phone), sessionSecret(env)), OTP_TTL_MINUTES]);
  await sms.sendOtp(phone, code, env);
  const out = { ok: true, otpLength: OTP_LENGTH };
  if (sms.showOtpOnScreen(env)) out.devCode = code;
  return out;
}

export async function brokerVerifyOtp(body, ip, env = process.env) {
  const phone = normalizePhone(body && body.phone);
  if (!phone) throw bad({ phone: PHONE_ERROR });
  if (!bVerifyIp.hit(ip)) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
  const key = otpKey(phone);
  const row = await db.one('SELECT id, code_hash, attempts, (expires_at <= now()) AS expired FROM otp_codes WHERE phone = $1 AND used_at IS NULL ORDER BY created_at DESC LIMIT 1', [key]);
  const res = otpCheck(row, body && body.code, key, sessionSecret(env));
  if (res === 'expired') throw new HttpError(400, OTP_ERRORS.expired, { code: OTP_ERRORS.expired });
  if (res !== 'ok') {
    if (row) await db.query('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = $1', [row.id]);
    throw new HttpError(400, OTP_ERRORS.incorrect, { code: OTP_ERRORS.incorrect });
  }
  return db.tx(async (q) => {
    const used = await q.query('UPDATE otp_codes SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING id', [row.id]);
    if (!used.rows.length) throw new HttpError(400, OTP_ERRORS.incorrect, { code: OTP_ERRORS.incorrect });
    const b = (await q.query('SELECT id, code, firm, name, status FROM brokers WHERE phone = $1', [phone])).rows[0];
    if (!b) return { applicant: true, session: await auth.createSession('broker_applicant', `${sms.showOtpOnScreen(env) ? 't' : 'v'}:${phone}`, q) };
    if (b.status !== 'active') throw new HttpError(403, NOT_PARTNER);
    await q.query('UPDATE brokers SET last_login_at = now() WHERE id = $1', [b.id]);
    const session = await auth.createSession('broker', b.id, q);
    await audit(`partner:${b.code}`, 'partner_login', b.code, b.firm, q);
    return { broker: { code: b.code, firm: b.firm, name: b.name }, session };
  });
}

async function brokerRow(brokerId) {
  const b = await db.one("SELECT * FROM brokers WHERE id = $1 AND status = 'active'", [brokerId]);
  if (!b) throw new HttpError(401, 'Please sign in.');
  return b;
}

export async function brokerMe(brokerId) {
  const b = await brokerRow(brokerId);
  return {
    broker: {
      code: b.code, firm: b.firm, name: b.name, phoneMasked: maskPhone(b.phone), email: b.email, regNo: b.reg_no, city: b.city,
      panMasked: b.pan_masked, gstin: b.gstin, bank: b.bank_acc_masked ? `${b.bank_name || 'Bank'} ${b.bank_acc_masked} · ${b.ifsc}` : b.upi ? maskUpi(b.upi) : '',
    },
  };
}

const monthStart = (t) => `${t.slice(0, 7)}-01`;

export async function brokerDashboard(brokerId) {
  const b = await brokerRow(brokerId);
  const t = today(); const ms = monthStart(t);
  const c = await db.one(
    `SELECT (SELECT count(*) FROM customer_brokers WHERE broker_id = $1)::int AS customers,
       (SELECT count(*) FROM customer_brokers WHERE broker_id = $1 AND linked_at::date >= $2)::int AS new_month,
       (SELECT count(*) FROM customer_brokers cb JOIN users u ON u.id = cb.user_id WHERE cb.broker_id = $1 AND u.last_seen_at > now() - interval '30 days')::int AS active,
       (SELECT count(DISTINCT a.user_id) FROM applications a JOIN customer_brokers cb ON cb.user_id = a.user_id AND cb.broker_id = $1 WHERE a.status IN ('applied','allotted','not_allotted'))::int AS ever_applied,
       (SELECT count(DISTINCT a.user_id) FROM applications a JOIN customer_brokers cb ON cb.user_id = a.user_id AND cb.broker_id = $1 WHERE a.status = 'allotted')::int AS ever_allotted,
       (SELECT count(*) FROM applications WHERE broker_id = $1 AND placed_on >= $2 AND status IN ('applied','allotted','not_allotted'))::int AS apps_month,
       (SELECT count(*) FROM applications WHERE broker_id = $1 AND placed_on >= $2 AND status = 'allotted')::int AS allot_month,
       (SELECT coalesce(sum(amount),0) FROM applications WHERE broker_id = $1 AND placed_on >= $2 AND status IN ('applied','allotted','not_allotted'))::bigint AS amount_month,
       (SELECT coalesce(sum(amount),0) FROM rewards WHERE broker_id = $1 AND status IN ('pending','on_hold'))::int AS e_pending,
       (SELECT coalesce(sum(amount),0) FROM rewards WHERE broker_id = $1 AND status IN ('confirmed','in_payout'))::int AS e_confirmed,
       (SELECT coalesce(sum(amount),0) FROM rewards WHERE broker_id = $1 AND status = 'paid')::int AS e_paid,
       (SELECT coalesce(sum(amount),0) FROM rewards WHERE funded_by = $1 AND deducted_in IS NULL AND status IN ('confirmed','in_payout','paid'))::int AS own_cost`, [brokerId, ms]);
  const live = await db.many(
    `SELECT i.id, i.slug, i.name, i.close_date,
       (SELECT count(*) FROM watchlist w JOIN customer_brokers cb ON w.owner = 'u:' || cb.user_id::text AND cb.broker_id = $1 WHERE w.ipo_id = i.id)::int AS watching,
       (SELECT count(*) FROM applications a WHERE a.ipo_id = i.id AND a.broker_id = $1 AND a.status IN ('placed','applied','allotted','not_allotted'))::int AS applied
     FROM ipos i WHERE i.deleted_at IS NULL AND i.open_date <= $2 AND i.close_date >= $2 ORDER BY i.close_date`, [brokerId, t]);
  return {
    broker: { code: b.code, firm: b.firm, name: b.name },
    counts: { customers: c.customers, newThisMonth: c.new_month, active30: c.active, applicationsThisMonth: c.apps_month, allotmentsThisMonth: c.allot_month, amountThisMonth: Number(c.amount_month) },
    funnel: { joined: c.customers, applied: c.ever_applied, allotted: c.ever_allotted },
    earnings: { pending: c.e_pending, confirmed: c.e_confirmed, paid: c.e_paid, ownOfferCost: c.own_cost },
    liveIpos: live.map((i) => ({ id: i.id, slug: i.slug, name: i.name, closeDate: i.close_date, watching: i.watching, applied: i.applied })),
  };
}

export async function brokerCustomers(brokerId) {
  await brokerRow(brokerId);
  const rows = await db.many(
    `SELECT u.id, u.phone, u.created_at, u.last_seen_at, cb.source, cb.linked_at,
       (SELECT count(*) FROM applications a WHERE a.user_id = u.id AND a.status IN ('applied','allotted','not_allotted'))::int AS applications,
       (SELECT count(*) FROM applications a WHERE a.user_id = u.id AND a.status = 'allotted')::int AS allotments,
       (SELECT count(*) FROM watchlist w WHERE w.owner = 'u:' || u.id::text)::int AS watching,
       (SELECT coalesce(sum(r.amount),0) FROM rewards r WHERE r.user_id = u.id AND r.funded_by = $1 AND r.status IN ('confirmed','in_payout','paid'))::int AS my_rewards,
       ic.id AS client_id, ic.name AS client_name
     FROM customer_brokers cb JOIN users u ON u.id = cb.user_id
     LEFT JOIN LATERAL (SELECT c.id, c.name FROM broker_clients c WHERE c.broker_id = $1 AND c.status = 'active' AND (c.user_id = u.id OR (c.mobile <> '' AND c.mobile = u.phone)) ORDER BY c.created_at LIMIT 1) ic ON true
     WHERE cb.broker_id = $1 ORDER BY cb.linked_at DESC LIMIT 2000`, [brokerId]);
  return {
    customers: rows.map((c) => ({
      id: c.id, phoneMasked: maskPhone(c.phone), joinedAt: c.created_at, linkedAt: c.linked_at, source: c.source, lastSeen: c.last_seen_at,
      applications: c.applications, allotments: c.allotments, watching: c.watching, rewardsFromYou: c.my_rewards,
      ipoClient: c.client_id ? { id: c.client_id, name: c.client_name } : null,
    })),
  };
}

export async function brokerCustomer(brokerId, userId) {
  if (!isUuid(userId)) throw new HttpError(404, 'Customer not found');
  const c = await db.one(
    `SELECT u.id, u.phone, u.created_at, u.last_seen_at, cb.source, cb.linked_at FROM customer_brokers cb JOIN users u ON u.id = cb.user_id
     WHERE cb.broker_id = $1 AND cb.user_id = $2`, [brokerId, userId]);
  if (!c) throw new HttpError(404, 'Customer not found');
  const pans = await db.many('SELECT nickname, pan_masked FROM pans WHERE user_id = $1 ORDER BY created_at', [userId]);
  const ipoClients = await db.many(
    `SELECT c.id, c.name, c.pan_masked, c.active, (SELECT count(*) FROM broker_bids b WHERE b.client_id = c.id AND b.status NOT IN ('cancelled','rejected'))::int AS bids
     FROM broker_clients c WHERE c.broker_id = $1 AND c.status = 'active' AND (c.user_id = $2 OR (c.mobile <> '' AND c.mobile = $3)) ORDER BY c.created_at`, [brokerId, userId, c.phone]);
  const apps = await db.many(
    `SELECT a.*, i.name AS ipo_name FROM applications a JOIN ipos i ON i.id = a.ipo_id WHERE a.user_id = $1 AND a.broker_id = $2 ORDER BY a.created_at DESC LIMIT 200`, [userId, brokerId]);
  const watching = await db.many(`SELECT i.id, i.name, i.open_date, i.close_date FROM watchlist w JOIN ipos i ON i.id = w.ipo_id WHERE w.owner = $1 AND i.deleted_at IS NULL ORDER BY i.open_date DESC LIMIT 50`, [`u:${userId}`]);
  const rewards = await db.many(
    `SELECT r.amount, r.status, o.title, i.name AS ipo_name, r.beneficiary FROM rewards r JOIN offers o ON o.id = r.offer_id JOIN applications a ON a.id = r.application_id
     JOIN ipos i ON i.id = a.ipo_id WHERE a.user_id = $1 AND (r.broker_id = $2 OR r.funded_by = $2) ORDER BY r.created_at DESC LIMIT 100`, [userId, brokerId]);
  return {
    customer: { id: c.id, phoneMasked: maskPhone(c.phone), joinedAt: c.created_at, linkedAt: c.linked_at, source: c.source, lastSeen: c.last_seen_at, pans: pans.map((p) => ({ nickname: p.nickname, masked: p.pan_masked })) },
    ipoClients: ipoClients.map((x) => ({ id: x.id, name: x.name, panMasked: x.pan_masked, active: x.active, bids: x.bids })),
    applications: apps.map((a) => ({ id: a.id, ipoName: a.ipo_name, category: a.category, lots: a.lots, amount: a.amount, status: a.status, allottedLots: a.allotted_lots, placedOn: a.placed_on })),
    watching: watching.map((w) => ({ id: w.id, name: w.name, openDate: w.open_date, closeDate: w.close_date })),
    rewards: rewards.map((r) => ({ title: r.title, ipoName: r.ipo_name, amount: r.amount, status: r.status, to: r.beneficiary === 'broker' ? 'you' : 'customer' })),
  };
}

/** Customers watching an open IPO who have not applied yet. */
export async function brokerLeads(brokerId) {
  await brokerRow(brokerId);
  const t = today();
  const rows = await db.many(
    `SELECT i.id AS ipo_id, i.slug, i.name, i.close_date, u.id AS user_id, u.phone, u.last_seen_at
     FROM ipos i JOIN watchlist w ON w.ipo_id = i.id
     JOIN customer_brokers cb ON w.owner = 'u:' || cb.user_id::text AND cb.broker_id = $1 JOIN users u ON u.id = cb.user_id
     WHERE i.deleted_at IS NULL AND i.open_date <= $2 AND i.close_date >= $2
       AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.user_id = u.id AND a.ipo_id = i.id AND a.status NOT IN ('withdrawn','failed'))
     ORDER BY i.close_date, u.last_seen_at DESC NULLS LAST LIMIT 1000`, [brokerId, t]);
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.ipo_id)) by.set(r.ipo_id, { ipoId: r.ipo_id, slug: r.slug, name: r.name, closeDate: r.close_date, customers: [] });
    by.get(r.ipo_id).customers.push({ id: r.user_id, phoneMasked: maskPhone(r.phone), lastSeen: r.last_seen_at });
  }
  return { leads: [...by.values()] };
}

export async function brokerOffers(brokerId) {
  await brokerRow(brokerId);
  const mine = await offersWithStats('WHERE o.broker_id = $1', [brokerId]);
  const t = today();
  const commission = await db.many(
    `SELECT o.id, o.title, o.trigger, o.amount, o.ends_on, i.name AS ipo_name FROM offers o LEFT JOIN ipos i ON i.id = o.ipo_id
     WHERE o.kind = 'commission' AND o.status = 'live' AND o.starts_on <= $2 AND o.ends_on >= $2
       AND (o.audience = 'all' OR EXISTS (SELECT 1 FROM offer_brokers ob WHERE ob.offer_id = o.id AND ob.broker_id = $1))`, [brokerId, t]);
  return { offers: mine, commission: commission.map((c) => ({ id: c.id, title: c.title, trigger: c.trigger, amount: c.amount, endsOn: c.ends_on, ipoName: c.ipo_name })) };
}

export async function brokerCreateOffer(brokerId, body) {
  const b = await brokerRow(brokerId);
  const v = validateOfferInput(body, { forBroker: true });
  if (!v.ok) throw bad(v.fields);
  const id = await db.tx(async (q) => {
    const oid = await insertOffer(q, v.value, { status: 'pending', brokerId, actor: `partner:${b.code}` });
    await audit(`partner:${b.code}`, 'offer_submit', v.value.title, `₹${v.value.amount} on ${v.value.trigger} · waiting for approval`, q);
    return oid;
  });
  return { offer: (await offersWithStats('WHERE o.id = $1', [id]))[0] };
}

export async function brokerEndOffer(brokerId, offerId) {
  const b = await brokerRow(brokerId);
  if (!isUuid(offerId)) throw new HttpError(404, 'Offer not found');
  const o = await db.one('SELECT id, status, title FROM offers WHERE id = $1 AND broker_id = $2', [offerId, brokerId]);
  if (!o) throw new HttpError(404, 'Offer not found');
  if (!['pending', 'live', 'paused'].includes(o.status)) throw new HttpError(409, 'This offer has already ended.');
  await db.query("UPDATE offers SET status = 'ended', updated_at = now() WHERE id = $1", [offerId]);
  await audit(`partner:${b.code}`, 'offer_end', o.title, 'Ended by the broker');
  return { ok: true };
}

export async function brokerEarnings(brokerId) {
  await brokerRow(brokerId);
  const s = await getPartnerSettings();
  const rows = await db.many(
    `SELECT r.id, r.amount, r.status, r.reason, r.created_at, r.beneficiary, r.broker_id, r.funded_by, o.title, i.name AS ipo_name, u.phone
     FROM rewards r JOIN offers o ON o.id = r.offer_id JOIN applications a ON a.id = r.application_id JOIN ipos i ON i.id = a.ipo_id
     LEFT JOIN users u ON u.id = a.user_id
     WHERE r.broker_id = $1 OR r.funded_by = $1 ORDER BY r.created_at DESC LIMIT 1000`, [brokerId]);
  const payouts = await db.many(
    `SELECT p.id, p.up_to, p.status, i.gross, i.deduction, i.tds, i.net, i.utr, i.paid_at, i.status AS line_status
     FROM payout_items i JOIN payouts p ON p.id = i.payout_id WHERE i.broker_id = $1 AND p.status <> 'cancelled' ORDER BY p.created_at DESC`, [brokerId]);
  const sum = (pred) => rows.filter(pred).reduce((a, r) => a + r.amount, 0);
  const mine = (r) => r.broker_id === brokerId;
  const confirmed = sum((r) => mine(r) && r.status === 'confirmed');
  const owedCost = sum((r) => r.funded_by === brokerId && ['confirmed', 'in_payout', 'paid'].includes(r.status)) - payouts.reduce((a, p) => a + p.deduction, 0);
  const next = brokerNet(confirmed, Math.max(0, owedCost), s.tdsBrokerPct);
  return {
    totals: { pending: sum((r) => mine(r) && ['pending', 'on_hold'].includes(r.status)), confirmed, inPayout: sum((r) => mine(r) && r.status === 'in_payout'), paid: sum((r) => mine(r) && r.status === 'paid') },
    nextPayout: { ...next, minimum: s.minPayout, belowMinimum: next.net < s.minPayout },
    ledger: rows.map((r) => ({
      id: r.id, type: mine(r) ? 'commission' : 'own_offer', title: r.title, ipoName: r.ipo_name, customer: r.phone ? maskPhone(r.phone) : '—',
      amount: mine(r) ? r.amount : -r.amount, status: r.status, reason: r.reason, createdAt: r.created_at,
    })),
    payouts: payouts.map((p) => ({ id: p.id, upTo: p.up_to, gross: p.gross, deduction: p.deduction, tds: p.tds, net: p.net, utr: p.utr, paidAt: p.paid_at, status: p.line_status })),
  };
}
