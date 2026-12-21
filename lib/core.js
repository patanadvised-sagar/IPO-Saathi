// Business logic (docs/plans/12.md §4), ported from backend/server.py + backend/ingestion.py.
// Pure functions first (unit-tested without a database), then the DB-backed operations that
// server.js calls. Every SQL statement binds its parameters; nothing is concatenated.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as db from './db.js';
import * as auth from './auth.js';
import * as panCrypto from './crypto-pan.js';
import * as registrar from './registrar.js';
import * as sms from './sms.js';
import * as webpush from './webpush.js';
import { getProvider, slugify, makeIni, makeTint, NOT_CONFIGURED, SCHEDULE_TEXT } from './provider.js';
import { nameKey, subsFromCatwise } from './nse.js';
import * as integrations from './integrations.js';
import { todayIST, addDays, addBusinessDays, fmt, monthRange, istParts } from './dates.js';
import { buildDemoIpos, buildDemoActivity, seedAllowed, DEMO_ACTOR } from './demo-data.js';
import { HttpError } from './http.js';
import { log, redact } from './log.js';
import {
  normalizePhone, PHONE_ERROR, OTP_ERRORS, validatePanInput, PAN_ERRORS, validateSettingsInput,
  validateIpoInput, validateGmpInput, validatePushInput, validateSubscriptionInput, checkLogoUpload, isUuid,
} from './validate.js';

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------
/** Plan B1: one constant. 4 matches the copied UI and the dev code 3333; the owner may pick 6. */
export const OTP_LENGTH = 4;
export const OTP_TTL_MINUTES = 10;
export const OTP_MAX_ATTEMPTS = 5;
export const GMP_HISTORY_MAX = 7;
export const SYNC_LOCK_ID = 1201;
export const STATUS_RANK = { open: 0, upcoming: 1, closed: 2, listed: 3 };
export const ALERT_ORDER = { close: 0, open: 1, allotment: 2, listing: 3 };
export const CAL_KINDS = [['open', 'Opens'], ['close', 'Closes'], ['allot', 'Allotment'], ['list', 'Listing']];
export const CAL_ORDER = { Opens: 0, Closes: 1, Allotment: 2, Listing: 3 };
export const GENERIC_LOGIN_ERROR = 'Email, password or code is incorrect';
export const SIGN_IN_REQUIRED = 'Please sign in to use this feature.';
export const FIX_FIELDS = 'Please fix the highlighted fields.';
const PROVIDER_LABEL = { apify: 'Apify', stub: 'Stub provider (test fixture)', nse: 'NSE eIPO' };
const providerLabel = (name) => String(name || '').split('+').map((n) => PROVIDER_LABEL[n] || n).join(' + ');

export const today = (env = process.env) => todayIST(env);

// ---------------------------------------------------------------------------------------------
// Settings checks (fail closed)
// ---------------------------------------------------------------------------------------------
/** → list of problems that must stop the server from starting. Pure. */
export function startupProblems(env = process.env) {
  const out = [];
  const prod = env.NODE_ENV === 'production';
  const key = panCrypto.keyStatus(env);
  if (key === 'invalid') out.push('PAN_ENC_KEY must be 32 bytes, base64-encoded');
  if (prod && key === 'missing') out.push('PAN_ENC_KEY is not set');
  if (prod && (!env.SESSION_SECRET || String(env.SESSION_SECRET).length < 32)) out.push('SESSION_SECRET is not set (or shorter than 32 characters)');
  if (env.CRM_PATH && !crmPathFrom(env)) out.push('CRM_PATH must be 8–64 letters, digits, - or _ (and not a reserved word)');
  return out;
}

const RESERVED_PATHS = new Set(['api', 'admin', 'logo', 'js', 'icons', 'fonts', 'ipo', 'ipos', 'search', 'calendar', 'alerts', 'watchlist', 'allotment', 'profile', 'login', 'privacy', 'terms']);
/** The secret back-office path segment, or null when unset/invalid (back office disabled). */
export function crmPathFrom(env = process.env) {
  const p = String(env.CRM_PATH || '').trim().replace(/^\/+|\/+$/g, '');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(p) || RESERVED_PATHS.has(p.toLowerCase()) || /^admin/i.test(p)) return null;
  return p;
}

let devSessionSecret = null;
/** SESSION_SECRET; outside production a random per-process value is used if it is unset. */
export function sessionSecret(env = process.env) {
  if (env.SESSION_SECRET) return String(env.SESSION_SECRET);
  if (env.NODE_ENV === 'production') throw new Error('SESSION_SECRET is not set');
  if (!devSessionSecret) {
    devSessionSecret = crypto.randomBytes(32).toString('base64url');
    log.warn('SESSION_SECRET is not set; using a random per-process value (development only)');
  }
  return devSessionSecret;
}

// ---------------------------------------------------------------------------------------------
// Pure: IPO status, note, numbers, timeline
// ---------------------------------------------------------------------------------------------
/** AC 5: t < open → upcoming; open ≤ t ≤ close → open; close < t < list → closed; else listed. */
export function statusOf(i, t) {
  if (t < i.open) return 'upcoming';
  if (t <= i.close) return 'open';
  if (t < i.list) return 'closed';
  return 'listed';
}

export function noteOf(i, status, t) {
  if (status === 'open') return i.close === t ? 'Closes today, 5 PM' : `Closes ${fmt(i.close)}`;
  if (status === 'upcoming') return `Opens ${fmt(i.open)}`;
  if (status === 'closed') {
    if (i.allot > t) return `Allotment ${fmt(i.allot)}`;
    if (i.allot === t) return 'Allotment today';
    if (i.list === addDays(t, 1)) return 'Lists tomorrow';
    return `Lists ${fmt(i.list)}`;
  }
  return `Listed ${fmt(i.list)}`;
}

/** round(x / base × 100, 1); 0 when base is 0. */
export function pct(x, base) {
  if (!base) return 0;
  const v = Math.round((x / base) * 1000) / 10;
  return v === 0 ? 0 : v; // no -0
}

/**
 * Refund and demat-credit dates: the stored value when the admin or provider set one, otherwise one
 * working day after allotment (SEBI T+3 calendar), never after listing.
 */
export function afterAllotDates(i) {
  const d = i.details || {};
  const guess = addBusinessDays(i.allot, 1);
  const fallback = guess > i.list ? i.list : guess;
  return { refund: d.refundDate || fallback, demat: d.dematDate || fallback };
}

export function timelineOf(i, t) {
  const { refund, demat } = afterAllotDates(i);
  const steps = [['Bidding opens', i.open], ['Bidding closes', i.close], ['Allotment', i.allot],
    ['Refunds initiated', refund], ['Shares credited to demat', demat], ['Listing', i.list]];
  let current = false;
  return steps.map(([label, date]) => {
    let state;
    if (date < t) state = 'done';
    else if (!current) { state = 'current'; current = true; } else state = 'future';
    return { label, date, dateLabel: fmt(date), isToday: date === t, state };
  });
}

export const pushGmpHistory = (history, gmp, max = GMP_HISTORY_MAX) => [...(Array.isArray(history) ? history : []), gmp].slice(-max);

/** DB row → internal IPO object (camelCase). */
export function rowToIpo(r) {
  if (!r) return null;
  return {
    id: r.id, slug: r.slug, name: r.name, ini: r.ini || '', tint: r.tint == null ? null : Number(r.tint), type: r.type, exch: r.exch || '',
    priceLow: Number(r.price_low), priceHigh: Number(r.price_high), lot: Number(r.lot), sizeCr: r.size_cr == null ? null : Number(r.size_cr),
    gmp: Number(r.gmp) || 0, gmpHistory: Array.isArray(r.gmp_history) ? r.gmp_history.map(Number) : [], subs: r.subs || null,
    open: r.open_date, close: r.close_date, allot: r.allot_date, list: r.list_date,
    listingPrice: r.listing_price == null ? null : Number(r.listing_price),
    leadManagers: r.lead_managers || '', registrar: r.registrar || '', about: r.about || '', logo: r.logo || null,
    details: r.details && typeof r.details === 'object' && !Array.isArray(r.details) ? r.details : {},
    locks: { gmp: Boolean(r.lock_gmp), subs: Boolean(r.lock_subs), dates: Boolean(r.lock_dates) },
    createdAt: r.created_at || null, updatedAt: r.updated_at || null, lastSyncedAt: r.last_synced_at || null, deletedAt: r.deleted_at || null,
  };
}

/** IpoSummary (plan §3). */
export function summary(i, t) {
  const status = statusOf(i, t);
  return {
    id: i.id, slug: i.slug, name: i.name, ini: i.ini || makeIni(i.name), tint: i.tint || makeTint(i.slug), type: i.type, exch: i.exch,
    priceLow: i.priceLow, priceHigh: i.priceHigh, lot: i.lot, sizeCr: i.sizeCr, gmp: i.gmp, gmpPct: pct(i.gmp, i.priceHigh),
    open: i.open, close: i.close, allot: i.allot, list: i.list,
    openLabel: fmt(i.open), closeLabel: fmt(i.close), allotLabel: fmt(i.allot), listLabel: fmt(i.list),
    listingPrice: i.listingPrice, listingGainPct: i.listingPrice == null ? null : pct(i.listingPrice - i.priceHigh, i.priceHigh),
    status, note: noteOf(i, status, t),
    subsTotal: i.subs && typeof i.subs.total === 'number' ? i.subs.total : null,
    logoUrl: i.logo ? `/logo/${i.logo}` : null,
  };
}

/**
 * "How much can I apply?" limits per investor category, from the upper price and lot size.
 * Mainboard: retail up to ₹2 lakh, S-HNI up to ₹10 lakh, B-HNI above. SME (SEBI 2025 rules):
 * individual investors bid exactly 2 lots; S-HNI from 3 lots up to ₹10 lakh; B-HNI above.
 * Each category: { minLots, maxLots (null = no cap), ... }. Returns null when price/lot are unusable.
 */
export const RETAIL_LIMIT = 200000;
export const SHNI_LIMIT = 1000000;
export function applyLimits(i) {
  const lotAmt = i.priceHigh * i.lot;
  if (!(lotAmt > 0)) return null;
  const sme = i.type === 'SME';
  const rMin = sme ? 2 : 1;
  const rMax = sme ? 2 : Math.max(1, Math.floor(RETAIL_LIMIT / lotAmt));
  const sMin = rMax + 1;
  const sMax = Math.max(sMin, Math.floor(SHNI_LIMIT / lotAmt));
  const cat = (min, max) => ({ minLots: min, maxLots: max, minShares: min * i.lot, maxShares: max == null ? null : max * i.lot, minAmount: min * lotAmt, maxAmount: max == null ? null : max * lotAmt });
  return { lotAmount: lotAmt, sme, retail: cat(rMin, rMax), shni: cat(sMin, sMax), bhni: cat(sMax + 1, null) };
}

/**
 * Track record per lead manager, from IPOs in our own database that have listed with a listing price
 * (excluding the IPO itself). → [{ name, listed, avgGainPct (null when none), inProfitPct }]
 */
export function leadManagerStats(i, all, t) {
  const names = String(i.leadManagers || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 6);
  return names.map((name) => {
    const key = name.toLowerCase();
    const gains = all
      .filter((o) => o.id !== i.id && o.listingPrice != null && statusOf(o, t) === 'listed'
        && String(o.leadManagers || '').split(',').some((n) => n.trim().toLowerCase() === key))
      .map((o) => pct(o.listingPrice - o.priceHigh, o.priceHigh));
    if (!gains.length) return { name, listed: 0, avgGainPct: null, inProfitPct: null };
    const avg = Math.round((gains.reduce((a, b) => a + b, 0) / gains.length) * 10) / 10;
    return { name, listed: gains.length, avgGainPct: avg === 0 ? 0 : avg, inProfitPct: Math.round((gains.filter((g) => g > 0).length / gains.length) * 100) };
  });
}

/** Public copy of the detail fields (only known keys; see validateIpoDetails). */
export function publicDetails(d) {
  const x = d && typeof d === 'object' ? d : {};
  const out = {};
  for (const k of ['faceValue', 'freshCr', 'ofsCr', 'marketCapCr', 'promoterPre', 'promoterPost', 'issueType', 'employeeDiscount', 'drhpUrl', 'rhpUrl', 'refundDate', 'dematDate']) {
    if (x[k] !== undefined && x[k] !== null && x[k] !== '') out[k] = x[k];
  }
  if (x.reservation && typeof x.reservation === 'object') out.reservation = { ...x.reservation };
  if (Array.isArray(x.objects) && x.objects.length) out.objects = x.objects.slice(0, 8);
  return out;
}

/** IpoDetail = summary + history, subs, people, timeline, minInvestment, allotPassed, details, limits, LM stats. */
export function detail(i, t, all = []) {
  const limits = applyLimits(i);
  return {
    ...summary(i, t),
    gmpHistory: i.gmpHistory.slice(-GMP_HISTORY_MAX), subs: i.subs, leadManagers: i.leadManagers, registrar: i.registrar, about: i.about,
    timeline: timelineOf(i, t), minInvestment: limits ? limits.retail.minAmount : i.priceHigh * i.lot, allotPassed: i.allot <= t,
    details: publicDetails(i.details), limits, leadManagerStats: leadManagerStats(i, all, t),
  };
}

/** Back-office view: detail + locks, logo file, timestamps. */
export function adminView(i, t) {
  return { ...detail(i, t), logo: i.logo, locks: { ...i.locks }, updatedAt: i.updatedAt, lastSyncedAt: i.lastSyncedAt };
}

// ---------------------------------------------------------------------------------------------
// Pure: list, sort, search, alerts, calendar
// ---------------------------------------------------------------------------------------------
export function sortIpos(items, sort) {
  const out = [...items];
  if (sort === 'gmp') return out.sort((a, b) => b.gmpPct - a.gmpPct);
  return out.sort((a, b) => {
    const r = STATUS_RANK[a.status] - STATUS_RANK[b.status];
    if (r) return r;
    if (a.status === 'open' || a.status === 'upcoming') return a.open < b.open ? -1 : a.open > b.open ? 1 : 0;
    return a.list > b.list ? -1 : a.list < b.list ? 1 : 0;
  });
}

/** Case-insensitive "contains" on the name. Plain string match, so % and _ are literal. */
export function matchesQuery(name, q) {
  const s = typeof q === 'string' ? q.trim().toLowerCase() : '';
  return !s || String(name).toLowerCase().includes(s);
}

/** AC 1–3: counts are always over every live IPO; filters and sort apply to the list only. */
export function listIpos(all, { status, type, sort, q } = {}, t) {
  const items = all.map((i) => summary(i, t));
  const counts = { all: items.length, open: 0, upcoming: 0, closed: 0, listed: 0 };
  for (const x of items) counts[x.status]++;
  let out = items;
  if (status && status !== 'all') out = out.filter((x) => x.status === status);
  if (type && type !== 'all' && type !== 'All types') out = out.filter((x) => x.type.toLowerCase() === String(type).toLowerCase());
  if (typeof q === 'string' && q.trim()) out = out.filter((x) => matchesQuery(x.name, q));
  out = sortIpos(out, sort);
  return { today: t, counts, total: out.length, ipos: out };
}

const signed = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`;

/** AC 7: close = t, open = t, allot = t, list = t + 1; ordered close → open → allotment → listing. */
export function alertsFor(all, t) {
  const tomorrow = addDays(t, 1);
  const out = [];
  for (const i of all) {
    const base = { ipoId: i.id, slug: i.slug };
    if (i.close === t) out.push({ id: `${i.id}-close`, kind: 'close', ...base, title: `${i.name} closes today`, body: 'Approve your UPI mandate before 5 PM to confirm your bid.', time: 'Today' });
    if (i.open === t) out.push({ id: `${i.id}-open`, kind: 'open', ...base, title: `${i.name} is now open`, body: `Bidding is live until ${fmt(i.close)}. Place your bid.`, time: 'Today' });
    if (i.allot === t) out.push({ id: `${i.id}-allot`, kind: 'allotment', ...base, title: `${i.name} allotment is out`, body: 'Check every saved PAN to see if you got an allotment.', time: 'Today' });
    if (i.list === tomorrow) out.push({ id: `${i.id}-list`, kind: 'listing', ...base, title: `${i.name} lists tomorrow`, body: `Shares list on ${fmt(i.list)}. GMP suggests a ${signed(pct(i.gmp, i.priceHigh))}% move.`, time: 'Tomorrow' });
  }
  return out.sort((a, b) => ALERT_ORDER[a.kind] - ALERT_ORDER[b.kind]); // Array#sort is stable
}

/** AC 6: events for 'YYYY-MM' or null when the month is malformed. */
export function calendarFor(all, month) {
  const r = monthRange(month);
  if (!r) return null;
  const events = [];
  for (const i of all) {
    for (const [field, kind] of CAL_KINDS) {
      const d = i[field];
      if (d >= r.start && d <= r.end) {
        events.push({ date: d, day: Number(d.slice(8, 10)), kind, ipoId: i.id, slug: i.slug, name: i.name, ini: i.ini || makeIni(i.name), tint: i.tint || makeTint(i.slug), type: i.type, priceLow: i.priceLow, priceHigh: i.priceHigh });
      }
    }
  }
  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : CAL_ORDER[a.kind] - CAL_ORDER[b.kind] || a.name.localeCompare(b.name)));
  return events;
}

// ---------------------------------------------------------------------------------------------
// Pure: masking, OTP, rate limits, schedule, sync merge
// ---------------------------------------------------------------------------------------------
/** ABCDE1234F → ABC••••34F (mask_pan in server.py). */
export const maskPan = (pan) => (typeof pan === 'string' && pan.length === 10 ? pan.slice(0, 3) + '••••' + pan.slice(-3) : '••••');

/** 9876543210 → "+91 98••• ••210" (5 + 5 grouping, never the full number). */
export function maskPhone(phone) {
  const p = String(phone || '');
  if (p.length !== 10) return '+91 •••••';
  return `+91 ${p.slice(0, 2)}••• ••${p.slice(-3)}`;
}

/** The code to send. Outside production DEV_OTP (if it has OTP_LENGTH digits) is used. */
export function generateOtp(env = process.env, len = OTP_LENGTH) {
  if (env.NODE_ENV !== 'production') {
    const d = String(env.DEV_OTP || '').trim();
    if (new RegExp(`^\\d{${len}}$`).test(d)) return d;
  }
  return String(crypto.randomInt(0, 10 ** len)).padStart(len, '0');
}

export const otpHash = (code, phone, secret) => crypto.createHash('sha256').update(`${code}:${phone}:${secret}`).digest('hex');

/** row: { code_hash, attempts, expired } | null → 'ok' | 'incorrect' | 'expired'. Pure. */
export function otpCheck(row, code, phone, secret, len = OTP_LENGTH) {
  if (!row) return 'incorrect';
  if (row.expired) return 'expired';
  if (Number(row.attempts) >= OTP_MAX_ATTEMPTS) return 'expired';
  const c = String(code ?? '').trim();
  if (!new RegExp(`^\\d{${len}}$`).test(c)) return 'incorrect';
  const a = Buffer.from(otpHash(c, phone, secret));
  const b = Buffer.from(String(row.code_hash));
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? 'ok' : 'incorrect';
}

/** Sliding-window in-memory limiter (a backstop only; plan §3). */
export class RateLimiter {
  constructor(limit, windowMs) { this.limit = limit; this.windowMs = windowMs; this.hits = new Map(); }
  hit(key, now = Date.now()) {
    const arr = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    if (arr.length >= this.limit) { this.hits.set(key, arr); return false; }
    arr.push(now);
    this.hits.set(key, arr);
    if (this.hits.size > 20000) this.prune(now);
    return true;
  }
  prune(now = Date.now()) {
    for (const [k, arr] of this.hits) if (!arr.some((t) => now - t < this.windowMs)) this.hits.delete(k);
  }
}

/** AC 20 schedule (IST): 09:00 + 16:00 full; every 30 min 09:00–17:30 light; Mon–Fri only. */
export function scheduledSyncMode(at = new Date()) {
  const p = istParts(at);
  if (p.dow === 0 || p.dow === 6) return null;
  const mins = p.hh * 60 + p.mm;
  if (mins === 9 * 60 || mins === 16 * 60) return 'full';
  if (p.mm % 30 === 0 && mins >= 9 * 60 && mins <= 17 * 60 + 30) return 'light';
  return null;
}

/**
 * Sync merge for one existing IPO (pure). General fields are refreshed on a full sync; dates,
 * GMP and subscription are each skipped while their lock is on (skipped += 1 per locked group).
 * A light sync only touches GMP and subscription. → { next, skipped }
 */
export function mergeProviderIpo(cur, inc, mode = 'full') {
  const next = { ...cur, locks: { ...cur.locks }, gmpHistory: [...(cur.gmpHistory || [])] };
  let skipped = 0;
  if (mode === 'full') {
    next.name = inc.name || cur.name;
    if (inc.type === 'Mainboard' || inc.type === 'SME') next.type = inc.type;
    next.exch = inc.exch || cur.exch;
    if (inc.priceLow > 0 && inc.priceHigh >= inc.priceLow) { next.priceLow = inc.priceLow; next.priceHigh = inc.priceHigh; }
    if (inc.lot > 0) next.lot = inc.lot;
    if (inc.sizeCr) next.sizeCr = inc.sizeCr;
    if (cur.locks.dates) skipped++;
    else if (inc.open && inc.close && inc.allot && inc.list) Object.assign(next, { open: inc.open, close: inc.close, allot: inc.allot, list: inc.list });
  }
  if (inc.gmp !== undefined && inc.gmp !== null) {
    if (cur.locks.gmp) skipped++;
    else {
      if (inc.gmp !== cur.gmp || !next.gmpHistory.length) next.gmpHistory = pushGmpHistory(cur.gmpHistory, inc.gmp);
      next.gmp = inc.gmp;
    }
  }
  if (inc.subs) {
    if (cur.locks.subs) skipped++;
    else next.subs = inc.subs;
  }
  return { next, skipped };
}

// ---------------------------------------------------------------------------------------------
// DB: audit, meta
// ---------------------------------------------------------------------------------------------
export async function audit(actor, action, target = '', detailText = '', q = db) {
  await q.query('INSERT INTO audit_log (actor, action, target, detail) VALUES ($1, $2, $3, $4)', [
    String(actor || 'system').slice(0, 120), action, String(target ?? '').slice(0, 200), redact(String(detailText ?? '')).slice(0, 500),
  ]);
}

export async function listAudit(action) {
  const a = typeof action === 'string' && /^[a-z_]{1,40}$/.test(action) ? action : null;
  const rows = a
    ? await db.many('SELECT id, ts, actor, action, target, detail FROM audit_log WHERE action = $1 ORDER BY ts DESC, id DESC LIMIT 200', [a])
    : await db.many('SELECT id, ts, actor, action, target, detail FROM audit_log ORDER BY ts DESC, id DESC LIMIT 200');
  return { entries: rows.map((r) => ({ id: Number(r.id), ts: r.ts, actor: r.actor, action: r.action, target: r.target, detail: r.detail })) };
}

async function getMeta(key) {
  const r = await db.one('SELECT value FROM meta WHERE key = $1', [key]);
  return r ? r.value : null;
}
async function setMeta(key, value) {
  await db.query('INSERT INTO meta (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()', [key, value]);
}

// ---------------------------------------------------------------------------------------------
// DB: IPOs
// ---------------------------------------------------------------------------------------------
export async function loadLiveIpos() {
  return (await db.many('SELECT * FROM ipos WHERE deleted_at IS NULL ORDER BY open_date, name')).map(rowToIpo);
}
export async function getLiveIpo(idOrSlug) {
  if (typeof idOrSlug !== 'string' || !idOrSlug || idOrSlug.length > 200) return null;
  return rowToIpo(await db.one('SELECT * FROM ipos WHERE (id = $1 OR slug = $1) AND deleted_at IS NULL LIMIT 1', [idOrSlug]));
}

const IPO_COLS = 'id, slug, name, ini, tint, type, exch, price_low, price_high, lot, size_cr, gmp, gmp_history, subs, open_date, close_date, allot_date, list_date, listing_price, lead_managers, registrar, about, logo, lock_gmp, lock_subs, lock_dates, details';
function ipoParams(i) {
  return [
    i.id, i.slug, i.name, i.ini || makeIni(i.name), i.tint || makeTint(i.slug), i.type, i.exch || '', i.priceLow, i.priceHigh, i.lot,
    i.sizeCr ?? null, i.gmp || 0, i.gmpHistory || [], i.subs || null, i.open, i.close, i.allot, i.list, i.listingPrice ?? null,
    i.leadManagers || '', i.registrar || '', i.about || '', i.logo || null, Boolean(i.locks?.gmp), Boolean(i.locks?.subs), Boolean(i.locks?.dates),
    i.details && typeof i.details === 'object' ? i.details : {},
  ];
}
async function insertIpo(i, { synced = false } = {}, q = db) {
  const ph = Array.from({ length: 27 }, (_, k) => `$${k + 1}`).join(', ');
  const r = await q.query(`INSERT INTO ipos (${IPO_COLS}, last_synced_at) VALUES (${ph}, CASE WHEN $28::boolean THEN now() ELSE NULL END) RETURNING *`, [...ipoParams(i), synced]);
  return rowToIpo(r.rows[0]);
}
async function saveIpo(i, { synced = false } = {}, q = db) {
  const r = await q.query(
    `UPDATE ipos SET slug = $2, name = $3, ini = $4, tint = $5, type = $6, exch = $7, price_low = $8, price_high = $9, lot = $10,
       size_cr = $11, gmp = $12, gmp_history = $13, subs = $14, open_date = $15, close_date = $16, allot_date = $17, list_date = $18,
       listing_price = $19, lead_managers = $20, registrar = $21, about = $22, logo = $23, lock_gmp = $24, lock_subs = $25, lock_dates = $26,
       details = $27, updated_at = now(), last_synced_at = CASE WHEN $28::boolean THEN now() ELSE last_synced_at END
     WHERE id = $1 AND deleted_at IS NULL RETURNING *`,
    [...ipoParams(i), synced],
  );
  return rowToIpo(r.rows[0]);
}

const newIpoId = () => crypto.randomBytes(6).toString('hex');

/** validated form value → IPO object (keeps id/slug/history from `base`). */
function fromInput(v, base) {
  return {
    ...base, name: v.name, ini: v.ini || makeIni(v.name), tint: v.tint ?? makeTint(base.slug), type: v.type, exch: v.exch,
    priceLow: v.priceLow, priceHigh: v.priceHigh, lot: v.lot, sizeCr: v.sizeCr, gmp: v.gmp, subs: v.subs,
    open: v.open, close: v.close, allot: v.allot, list: v.list, listingPrice: v.listingPrice,
    leadManagers: v.leadManagers, registrar: v.registrar, about: v.about, logo: v.logo,
    details: v.details ?? base.details ?? {},
    locks: { gmp: v.lockGmp, subs: v.lockSubs, dates: v.lockDates },
  };
}

export async function publicIpoList(query) {
  return listIpos(await loadLiveIpos(), query, today());
}
export async function publicIpoDetail(idOrSlug) {
  const i = await getLiveIpo(idOrSlug);
  if (!i) throw new HttpError(404, 'IPO not found');
  const all = i.leadManagers ? await loadLiveIpos() : [];
  return detail(i, today(), all);
}
export async function publicCalendar(month) {
  const events = calendarFor(await loadLiveIpos(), month);
  if (!events) throw new HttpError(400, 'Month must look like 2026-10', { month: 'Month must look like 2026-10' });
  return { today: today(), month, events };
}
export async function publicAlerts() {
  const t = today();
  return { today: t, alerts: alertsFor(await loadLiveIpos(), t) };
}
export function publicConfig(env = process.env) {
  const on = webpush.isEnabled(env);
  return { today: today(env), otpLength: OTP_LENGTH, crmEnabled: false, features: { webpush: on }, vapidPublicKey: on ? env.VAPID_PUBLIC_KEY : null };
}

// ---------------------------------------------------------------------------------------------
// Sitemap (GET /sitemap.xml): public pages + one /ipo/<slug> per live IPO. Never the CRM_PATH.
// ---------------------------------------------------------------------------------------------
export const SITEMAP_PAGES = ['/', '/ipos', '/calendar'];
const HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*|\[[0-9A-Fa-f:.]{2,45}\])(?::\d{1,5})?$/;

/** Escapes the five XML special characters. Pure. */
export function xmlEscape(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
}

/**
 * Absolute site origin (+ optional path prefix, no trailing slash) for sitemap URLs. Pure.
 * PUBLIC_SITE_URL wins when it is a valid http(s) URL; otherwise the request Host header is used
 * when it is a plain host[:port] (anything else → null, so a forged Host can't inject markup).
 */
export function siteBaseUrl(env = process.env, { host, forwardedProto } = {}) {
  const raw = String(env.PUBLIC_SITE_URL || '').trim();
  if (raw) {
    try {
      const u = new URL(raw);
      if ((u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password) {
        return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
      }
    } catch { /* invalid → fall back to the Host header */ }
  }
  const h = typeof host === 'string' ? host.trim() : '';
  if (!h || h.length > 260 || !HOST_RE.test(h)) return null;
  const fp = env.TRUST_PROXY === '1' && typeof forwardedProto === 'string' ? forwardedProto.split(',')[0].trim().toLowerCase() : '';
  const proto = fp === 'https' || fp === 'http' ? fp : (env.NODE_ENV === 'production' ? 'https' : 'http');
  return `${proto}://${h.toLowerCase()}`;
}

const isoDay = (v) => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
};

/**
 * sitemap.xml text. Pure. `ipos` = [{slug, updatedAt?}] (live IPOs only); a slug that is empty or
 * equals the secret CRM path segment is skipped so the back office can never be listed.
 */
export function buildSitemapXml(baseUrl, ipos = [], { crmPath = null } = {}) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const crm = crmPath ? String(crmPath).toLowerCase() : null;
  const entries = SITEMAP_PAGES.map((p) => ({ loc: base + p }));
  const seen = new Set();
  for (const i of Array.isArray(ipos) ? ipos : []) {
    const slug = i && typeof i.slug === 'string' ? i.slug : '';
    if (!slug || seen.has(slug) || (crm && slug.toLowerCase().includes(crm))) continue;
    seen.add(slug);
    entries.push({ loc: `${base}/ipo/${encodeURIComponent(slug)}`, lastmod: isoDay(i.updatedAt) });
  }
  const body = entries.map((e) => `  <url><loc>${xmlEscape(e.loc)}</loc>${e.lastmod ? `<lastmod>${xmlEscape(e.lastmod)}</lastmod>` : ''}</url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

/** GET /sitemap.xml → XML text, or null when no absolute base URL can be built. */
export async function publicSitemap(env = process.env, req = {}) {
  const base = siteBaseUrl(env, req);
  if (!base) return null;
  // Sitemap protocol cap: 50,000 URLs per file (3 are the fixed public pages).
  const rows = await db.many(`SELECT slug, updated_at FROM ipos WHERE deleted_at IS NULL ORDER BY open_date, name LIMIT ${50000 - SITEMAP_PAGES.length}`);
  return buildSitemapXml(base, rows.map((r) => ({ slug: r.slug, updatedAt: r.updated_at })), { crmPath: crmPathFrom(env) });
}

// ---------------------------------------------------------------------------------------------
// DB: devices, watchlist, settings, reminders, push subscriptions
// ---------------------------------------------------------------------------------------------
/** Upserts the device row; last_seen_at is written at most once per minute. */
export async function touchDevice(deviceId, userId = null, q = db) {
  if (!isUuid(deviceId)) return;
  await q.query(
    `INSERT INTO devices (id, user_id) VALUES ($1, $2)
     ON CONFLICT (id) DO UPDATE SET last_seen_at = now(), user_id = COALESCE(EXCLUDED.user_id, devices.user_id)
     WHERE devices.last_seen_at < now() - interval '1 minute' OR (EXCLUDED.user_id IS NOT NULL AND devices.user_id IS DISTINCT FROM EXCLUDED.user_id)`,
    [deviceId, userId],
  );
}

export async function getWatchlist(owner) {
  const t = today();
  const rows = await db.many('SELECT i.* FROM watchlist w JOIN ipos i ON i.id = w.ipo_id WHERE w.owner = $1 AND i.deleted_at IS NULL ORDER BY w.created_at', [owner]);
  const ipos = rows.map((r) => summary(rowToIpo(r), t));
  return { ipoIds: ipos.map((x) => x.id), ipos };
}
async function resolveIpoId(idOrSlug) {
  const i = await getLiveIpo(idOrSlug);
  if (!i) throw new HttpError(404, 'IPO not found');
  return i.id;
}
export async function addToWatchlist(owner, idOrSlug) {
  const id = await resolveIpoId(idOrSlug);
  await db.query('INSERT INTO watchlist (owner, ipo_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [owner, id]);
  return { ok: true, ipoId: id };
}
export async function removeFromWatchlist(owner, idOrSlug) {
  await db.query('DELETE FROM watchlist WHERE owner = $1 AND (ipo_id = $2 OR ipo_id IN (SELECT id FROM ipos WHERE slug = $2))', [owner, String(idOrSlug)]);
  return { ok: true };
}

export async function getReminders(owner) {
  const rows = await db.many('SELECT r.ipo_id FROM reminders r JOIN ipos i ON i.id = r.ipo_id WHERE r.owner = $1 AND i.deleted_at IS NULL ORDER BY r.created_at', [owner]);
  return { ipoIds: rows.map((r) => r.ipo_id) };
}
export async function addReminder(owner, idOrSlug) {
  const id = await resolveIpoId(idOrSlug);
  await db.query('INSERT INTO reminders (owner, ipo_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [owner, id]);
  return { ok: true, ipoId: id };
}
export async function removeReminder(owner, idOrSlug) {
  await db.query('DELETE FROM reminders WHERE owner = $1 AND (ipo_id = $2 OR ipo_id IN (SELECT id FROM ipos WHERE slug = $2))', [owner, String(idOrSlug)]);
  return { ok: true };
}

export const DEFAULT_SETTINGS = Object.freeze({ theme: 'system', alertOpen: true, alertAllot: true, alertListing: true, broker: null });
const settingsView = (r) => (r ? { theme: r.theme, alertOpen: r.alert_open, alertAllot: r.alert_allot, alertListing: r.alert_listing, broker: r.broker ?? null } : { ...DEFAULT_SETTINGS });

export async function getSettings(owner) {
  return settingsView(await db.one('SELECT * FROM settings WHERE owner = $1', [owner]));
}
export async function putSettings(owner, body) {
  const v = validateSettingsInput(body);
  if (!v.ok) throw new HttpError(400, FIX_FIELDS, v.fields);
  const next = { ...(await getSettings(owner)), ...v.value };
  const r = await db.query(
    `INSERT INTO settings (owner, theme, alert_open, alert_allot, alert_listing, broker, updated_at) VALUES ($1, $2, $3, $4, $5, $6, now())
     ON CONFLICT (owner) DO UPDATE SET theme = EXCLUDED.theme, alert_open = EXCLUDED.alert_open, alert_allot = EXCLUDED.alert_allot,
       alert_listing = EXCLUDED.alert_listing, broker = EXCLUDED.broker, updated_at = now()
     RETURNING *`,
    [owner, next.theme, next.alertOpen, next.alertAllot, next.alertListing, next.broker],
  );
  return settingsView(r.rows[0]);
}

export async function savePushSubscription(owner, body) {
  const v = validateSubscriptionInput(body);
  if (!v.ok) throw new HttpError(400, 'Invalid push subscription.', v.fields);
  await db.query(
    `INSERT INTO push_subscriptions (id, owner, endpoint, p256dh, auth) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (endpoint) DO UPDATE SET owner = EXCLUDED.owner, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, failed_at = NULL`,
    [crypto.randomUUID(), owner, v.value.endpoint, v.value.p256dh, v.value.auth],
  );
  return { ok: true };
}
export async function deletePushSubscription(owner, body) {
  const endpoint = typeof body?.endpoint === 'string' ? body.endpoint : '';
  if (endpoint) await db.query('DELETE FROM push_subscriptions WHERE owner = $1 AND endpoint = $2', [owner, endpoint]);
  else await db.query('DELETE FROM push_subscriptions WHERE owner = $1', [owner]);
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// DB: members — OTP, sign-in merge, me, delete my data
// ---------------------------------------------------------------------------------------------
const otpPhoneLimiter = new RateLimiter(3, 10 * 60 * 1000);
const otpIpLimiter = new RateLimiter(10, 10 * 60 * 1000);
const verifyIpLimiter = new RateLimiter(10, 10 * 60 * 1000);
export function pruneLimiters() { for (const l of [otpPhoneLimiter, otpIpLimiter, verifyIpLimiter]) l.prune(); }

function phoneOr400(raw) {
  const phone = normalizePhone(raw);
  if (!phone) throw new HttpError(400, PHONE_ERROR, { phone: PHONE_ERROR });
  return phone;
}

/** AC 9 step 1. → { ok, otpLength, devCode? } */
export async function requestOtp(body, ip, env = process.env) {
  const phone = phoneOr400(body?.phone);
  if (!otpIpLimiter.hit(ip) || !otpPhoneLimiter.hit(phone)) throw new HttpError(429, 'Too many codes requested. Try again in a few minutes.');
  const code = generateOtp(env);
  await db.query(
    `INSERT INTO otp_codes (id, phone, code_hash, expires_at) VALUES ($1, $2, $3, now() + make_interval(mins => $4::int))`,
    [crypto.randomUUID(), phone, otpHash(code, phone, sessionSecret(env)), OTP_TTL_MINUTES],
  );
  await sms.sendOtp(phone, code, env);
  const out = { ok: true, otpLength: OTP_LENGTH };
  if (sms.showOtpOnScreen(env)) out.devCode = code;
  return out;
}

/** AC 9 step 2 + AC 10 merge, in one transaction. → { user, merged, session } */
export async function verifyOtp(body, { ip, deviceId }, env = process.env) {
  const phone = phoneOr400(body?.phone);
  if (!verifyIpLimiter.hit(ip)) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
  const secret = sessionSecret(env);
  const row = await db.one(
    'SELECT id, code_hash, attempts, (expires_at <= now()) AS expired FROM otp_codes WHERE phone = $1 AND used_at IS NULL ORDER BY created_at DESC LIMIT 1',
    [phone],
  );
  const res = otpCheck(row, body?.code, phone, secret);
  if (res === 'expired') throw new HttpError(400, OTP_ERRORS.expired, { code: OTP_ERRORS.expired });
  if (res !== 'ok') {
    if (row) await db.query('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = $1', [row.id]);
    throw new HttpError(400, OTP_ERRORS.incorrect, { code: OTP_ERRORS.incorrect });
  }
  const device = isUuid(deviceId) ? deviceId : null;
  return db.tx(async (q) => {
    const used = await q.query('UPDATE otp_codes SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING id', [row.id]);
    if (!used.rows.length) throw new HttpError(400, OTP_ERRORS.incorrect, { code: OTP_ERRORS.incorrect });
    const u = await q.query(
      'INSERT INTO users (id, phone, last_seen_at) VALUES ($1, $2, now()) ON CONFLICT (phone) DO UPDATE SET last_seen_at = now() RETURNING id, phone',
      [crypto.randomUUID(), phone],
    );
    const user = u.rows[0];
    const uo = `u:${user.id}`;
    let mergedWatch = 0; let settingsCopied = false;
    if (device) {
      const dOwner = `d:${device}`;
      const w = await q.query('INSERT INTO watchlist (owner, ipo_id) SELECT $1, ipo_id FROM watchlist WHERE owner = $2 ON CONFLICT DO NOTHING', [uo, dOwner]);
      mergedWatch = w.rowCount;
      const s = await q.query(
        `INSERT INTO settings (owner, theme, alert_open, alert_allot, alert_listing, broker, updated_at)
         SELECT $1, theme, alert_open, alert_allot, alert_listing, broker, now() FROM settings WHERE owner = $2
         ON CONFLICT (owner) DO NOTHING`,
        [uo, dOwner],
      );
      settingsCopied = s.rowCount > 0;
      await q.query('INSERT INTO reminders (owner, ipo_id) SELECT $1, ipo_id FROM reminders WHERE owner = $2 ON CONFLICT DO NOTHING', [uo, dOwner]);
      await q.query('UPDATE push_subscriptions SET owner = $1 WHERE owner = $2', [uo, dOwner]);
      await q.query(
        `INSERT INTO devices (id, user_id) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET user_id = EXCLUDED.user_id, last_seen_at = now()`,
        [device, user.id],
      );
    }
    const session = await auth.createSession('member', user.id, q);
    return { user: { id: user.id, phoneMasked: maskPhone(user.phone) }, merged: { watchlist: mergedWatch, settingsCopied }, session };
  });
}

export async function memberView(userId) {
  const u = await db.one('SELECT id, phone FROM users WHERE id = $1', [userId]);
  return u ? { id: u.id, phoneMasked: maskPhone(u.phone) } : null;
}

/** AC 14: every statement has a WHERE on this user's id / owner keys; one transaction. */
export async function deleteMyData(userId) {
  return db.tx(async (q) => {
    const u = await q.query('SELECT id, phone FROM users WHERE id = $1', [userId]);
    if (!u.rows.length) throw new HttpError(401, SIGN_IN_REQUIRED);
    const devs = await q.query('SELECT id FROM devices WHERE user_id = $1', [userId]);
    const owners = [`u:${userId}`, ...devs.rows.map((d) => `d:${d.id}`)];
    await q.query('DELETE FROM watchlist WHERE owner = ANY($1::text[])', [owners]);
    await q.query('DELETE FROM settings WHERE owner = ANY($1::text[])', [owners]);
    await q.query('DELETE FROM reminders WHERE owner = ANY($1::text[])', [owners]);
    await q.query('DELETE FROM push_subscriptions WHERE owner = ANY($1::text[])', [owners]);
    await q.query('DELETE FROM pans WHERE user_id = $1', [userId]);
    await q.query("DELETE FROM sessions WHERE subject = $1 AND kind = 'member'", [String(userId)]);
    await q.query('DELETE FROM otp_codes WHERE phone = $1', [u.rows[0].phone]);
    await q.query('UPDATE devices SET user_id = NULL WHERE user_id = $1', [userId]);
    await q.query('DELETE FROM users WHERE id = $1', [userId]);
    return { ok: true };
  });
}

// ---------------------------------------------------------------------------------------------
// DB: PANs + allotment (AC 11, 12) — the full PAN never leaves this module
// ---------------------------------------------------------------------------------------------
function panKeyOr503() {
  if (panCrypto.keyStatus() === 'missing' || panCrypto.keyStatus() === 'invalid') {
    throw new HttpError(503, 'Saving PANs is not available right now.');
  }
}

export async function listPans(userId) {
  const rows = await db.many('SELECT id, nickname, pan_masked FROM pans WHERE user_id = $1 ORDER BY created_at, id', [userId]);
  return rows.map((r) => ({ id: r.id, nickname: r.nickname, masked: r.pan_masked }));
}
export async function addPan(userId, body) {
  const v = validatePanInput(body);
  if (!v.ok) throw new HttpError(400, v.fields.pan || v.fields.nickname, v.fields);
  panKeyOr503();
  const { nickname, pan } = v.value;
  const r = await db.query(
    `INSERT INTO pans (id, user_id, nickname, pan_enc, pan_hash, pan_masked) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (user_id, pan_hash) DO NOTHING RETURNING id, nickname, pan_masked`,
    [crypto.randomUUID(), userId, nickname, panCrypto.encryptPan(pan), panCrypto.panHash(pan), maskPan(pan)],
  );
  if (!r.rows.length) throw new HttpError(409, PAN_ERRORS.duplicate, { pan: PAN_ERRORS.duplicate });
  const p = r.rows[0];
  return { id: p.id, nickname: p.nickname, masked: p.pan_masked };
}
export async function removePan(userId, panId) {
  if (!isUuid(panId)) throw new HttpError(404, 'PAN not found');
  const r = await db.query('DELETE FROM pans WHERE id = $1 AND user_id = $2', [panId, userId]);
  if (!r.rowCount) throw new HttpError(404, 'PAN not found');
  return { ok: true };
}
export async function checkAllotment(userId, body) {
  const i = await getLiveIpo(typeof body?.ipoId === 'string' ? body.ipoId : '');
  if (!i) throw new HttpError(404, 'IPO not found');
  const t = today();
  if (!(i.allot <= t)) throw new HttpError(400, `Allotment for ${i.name} is expected on ${fmt(i.allot)}.`);
  panKeyOr503();
  const rows = await db.many('SELECT id, nickname, pan_masked, pan_enc FROM pans WHERE user_id = $1 ORDER BY created_at, id', [userId]);
  const results = [];
  for (const r of rows) {
    const res = await registrar.checkAllotment(panCrypto.decryptPan(r.pan_enc), i.id);
    results.push({ panId: r.id, nickname: r.nickname, masked: r.pan_masked, allotted: Boolean(res.allotted), lots: res.allotted ? Number(res.lots) : 0 });
  }
  return { ipo: summary(i, t), results, summary: { allotted: results.filter((x) => x.allotted).length, total: results.length } };
}

// ---------------------------------------------------------------------------------------------
// DB: admin sign-in (AC 16) — one admin from ADMIN_EMAIL / ADMIN_PASSWORD_HASH / ADMIN_TOTP_SECRET
// ---------------------------------------------------------------------------------------------
const LOCK_SCOPE = 'admin';
const sameText = (a, b) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

async function lockedError() {
  const st = await auth.getLockState(LOCK_SCOPE);
  if (!st.locked) return null;
  const mins = Math.max(1, Math.ceil((st.until.getTime() - Date.now()) / 60000));
  return new HttpError(423, `Too many attempts. Try again in ${mins} min`, null, { lockedUntil: st.until.toISOString() });
}

/** Step 1: email + password. → { email } (caller creates the admin_pending session). */
export async function adminPassword(body, env = process.env) {
  const locked = await lockedError();
  if (locked) throw locked;
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase().slice(0, 200) : '';
  const password = typeof body?.password === 'string' ? body.password.slice(0, 1000) : '';
  const adminEmail = String(env.ADMIN_EMAIL || '').trim().toLowerCase();
  let ok = false;
  if (adminEmail && env.ADMIN_PASSWORD_HASH && email && sameText(email, adminEmail)) ok = await auth.verifyPassword(password, env.ADMIN_PASSWORD_HASH);
  else await auth.dummyVerify(password);
  if (!ok) {
    await auth.recordAttempt(LOCK_SCOPE, false);
    await audit(email || 'unknown', 'login_failed', 'password', 'Wrong email or password');
    throw new HttpError(401, GENERIC_LOGIN_ERROR);
  }
  return { email: adminEmail };
}

/**
 * UAT only: a fixed 6-digit code the owner can use instead of the authenticator while testing
 * (ADMIN_TOTP_TEST_CODE). Ignored on production — i.e. NODE_ENV=production with a RELEASE that
 * does not mention "uat". Pure. → the code, or null when unset/invalid/not allowed.
 */
export function uatTestCode(env = process.env) {
  const c = String(env.ADMIN_TOTP_TEST_CODE || '').trim();
  if (!/^\d{6}$/.test(c)) return null;
  if (env.NODE_ENV === 'production' && !/uat/i.test(String(env.RELEASE || ''))) return null;
  return c;
}

/** Step 2: TOTP for the pending session's admin, with replay protection. */
export async function adminTotp(email, body, env = process.env) {
  const locked = await lockedError();
  if (locked) throw locked;
  const testCode = uatTestCode(env);
  if (testCode && typeof body?.code === 'string' && sameText(body.code.trim(), testCode)) {
    await auth.recordAttempt(LOCK_SCOPE, true);
    await audit(email, 'login', 'back office', 'Signed in with password + UAT test code');
    return { email };
  }
  const secret = env.ADMIN_TOTP_SECRET;
  const stepNo = secret ? auth.totpStep(secret, body?.code) : -1;
  const fresh = stepNo >= 0 && (await auth.consumeTotpStep(email, stepNo));
  if (!fresh) {
    await auth.recordAttempt(LOCK_SCOPE, false);
    await audit(email, 'login_failed', 'totp', stepNo >= 0 ? 'Code already used' : 'Wrong code');
    throw new HttpError(401, GENERIC_LOGIN_ERROR);
  }
  await auth.recordAttempt(LOCK_SCOPE, true);
  await audit(email, 'login', 'back office', 'Signed in with password + TOTP');
  return { email };
}

// ---------------------------------------------------------------------------------------------
// DB: back office (AC 17–23)
// ---------------------------------------------------------------------------------------------
export async function dashboard() {
  const all = await loadLiveIpos();
  const t = today();
  const { counts } = listIpos(all, {}, t);
  const c = await db.one('SELECT (SELECT count(*) FROM devices)::int AS devices, (SELECT count(*) FROM users)::int AS members');
  const last = await getMeta('last_sync');
  return {
    counts: { open: counts.open, upcoming: counts.upcoming, closed: counts.closed, listed: counts.listed }, total: counts.all,
    todaysAlerts: alertsFor(all, t).length, devices: c.devices, members: c.members, lastSync: last?.at || null,
  };
}

export async function adminIpos() {
  const t = today();
  return { today: t, ipos: (await loadLiveIpos()).map((i) => adminView(i, t)) };
}
export async function adminIpo(id) {
  const i = await getLiveIpo(id);
  if (!i) throw new HttpError(404, 'IPO not found');
  return adminView(i, today());
}

/** Form-supplied history (may be empty) → last 7, always ending with the current GMP. */
function historyFor(hist, gmp) {
  const h = Array.isArray(hist) ? hist : [];
  return h.length && h[h.length - 1] === gmp ? h.slice(-GMP_HISTORY_MAX) : pushGmpHistory(h, gmp);
}

export async function adminCreateIpo(body, actor) {
  const v = validateIpoInput(body);
  if (!v.ok) throw new HttpError(400, FIX_FIELDS, v.fields);
  const slug = slugify(v.value.name);
  if (!slug) throw new HttpError(400, FIX_FIELDS, { name: 'Use letters or digits in the name.' });
  const clash = await db.one('SELECT id, deleted_at FROM ipos WHERE slug = $1', [slug]);
  if (clash && !clash.deleted_at) throw new HttpError(409, 'An IPO with this name already exists.', { name: 'An IPO with this name already exists.' });
  const finalSlug = clash ? `${slug}-${crypto.randomBytes(2).toString('hex')}` : slug;
  const i = await insertIpo(fromInput(v.value, { id: newIpoId(), slug: finalSlug, gmpHistory: historyFor(v.value.gmpHistory || [], v.value.gmp) }));
  await audit(actor, 'ipo_create', i.name, `id ${i.id} · ${i.type} · ₹${i.priceLow}–${i.priceHigh}`);
  return { ipo: adminView(i, today()) };
}

export async function adminUpdateIpo(id, body, actor) {
  const cur = await getLiveIpo(id);
  if (!cur) throw new HttpError(404, 'IPO not found');
  const v = validateIpoInput(body);
  if (!v.ok) throw new HttpError(400, FIX_FIELDS, v.fields);
  const history = v.value.gmpHistory
    ? historyFor(v.value.gmpHistory, v.value.gmp)
    : v.value.gmp !== cur.gmp ? pushGmpHistory(cur.gmpHistory, v.value.gmp) : cur.gmpHistory;
  // details: kept as they are when the request leaves them out (older back-office clients).
  const next = fromInput(v.value, { id: cur.id, slug: cur.slug, gmpHistory: history, details: cur.details });
  const changed = ['name', 'type', 'exch', 'priceLow', 'priceHigh', 'lot', 'sizeCr', 'gmp', 'open', 'close', 'allot', 'list', 'listingPrice', 'leadManagers', 'registrar', 'about', 'logo', 'details']
    .filter((k) => JSON.stringify(cur[k] ?? null) !== JSON.stringify(next[k] ?? null));
  if (JSON.stringify(cur.subs) !== JSON.stringify(next.subs)) changed.push('subs');
  if (JSON.stringify(cur.locks) !== JSON.stringify(next.locks)) changed.push('locks');
  const i = await saveIpo(next);
  if (!i) throw new HttpError(404, 'IPO not found');
  await audit(actor, 'ipo_update', i.name, changed.length ? `Changed ${changed.join(', ')}` : 'No changes');
  return { ipo: adminView(i, today()) };
}

export async function adminDeleteIpo(id, actor) {
  const r = await db.query('UPDATE ipos SET deleted_at = now(), updated_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING id, name', [String(id)]);
  if (!r.rows.length) throw new HttpError(404, 'IPO not found');
  await audit(actor, 'ipo_delete', r.rows[0].name, `id ${r.rows[0].id} (soft delete)`);
  return { ok: true };
}

export async function adminSetGmp(id, body, actor) {
  const v = validateGmpInput(body);
  if (!v.ok) throw new HttpError(400, FIX_FIELDS, v.fields);
  const cur = await getLiveIpo(id);
  if (!cur) throw new HttpError(404, 'IPO not found');
  const history = pushGmpHistory(cur.gmpHistory, v.value.gmp);
  const r = await db.query('UPDATE ipos SET gmp = $2, gmp_history = $3, updated_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING *', [cur.id, v.value.gmp, history]);
  if (!r.rows.length) throw new HttpError(404, 'IPO not found');
  await audit(actor, 'gmp_update', cur.name, `${cur.gmp} → ${v.value.gmp}`);
  return { ipo: adminView(rowToIpo(r.rows[0]), today()) };
}

export function uploadDir(env = process.env) {
  return path.resolve(env.UPLOAD_DIR || path.join(process.cwd(), 'uploads'));
}
export async function adminUploadLogo(contentType, buf, actor, env = process.env) {
  const chk = checkLogoUpload(contentType, buf);
  if (!chk.ok) throw new HttpError(chk.status, chk.error);
  const file = `${crypto.randomBytes(16).toString('hex')}.${chk.ext}`;
  const dir = uploadDir(env);
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(path.join(dir, file), buf, { flag: 'wx', mode: 0o644 });
  await audit(actor, 'logo_upload', file, `${chk.ext.toUpperCase()} · ${buf.length} bytes`);
  return { file, url: `/logo/${file}` };
}

// Push messages (AC 21). Delivery only when FEATURE_WEBPUSH=1 and VAPID keys are set (phase 2).
const pushView = (r) => ({
  id: r.id, title: r.title, body: r.body, target: r.target, ipoId: r.target.startsWith('ipo:') ? r.target.slice(4) : null,
  scheduledAt: r.scheduled_at, status: r.status, delivered: r.delivered == null ? null : Number(r.delivered), failed: r.failed == null ? null : Number(r.failed), createdAt: r.created_at,
});

export async function listPush(env = process.env) {
  const rows = await db.many('SELECT * FROM push_messages ORDER BY created_at DESC, id LIMIT 200');
  const sub = await db.one('SELECT count(*)::int AS n FROM push_subscriptions WHERE failed_at IS NULL');
  return { messages: rows.map(pushView), delivery: { enabled: webpush.isEnabled(env), subscribed: sub ? sub.n : 0, missing: webpush.missingSettings(env) } };
}

async function deliverPush(msg, env = process.env) {
  if (!webpush.isEnabled(env)) return null;
  const subs = msg.target === 'all'
    ? await db.many('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE failed_at IS NULL')
    : await db.many('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE failed_at IS NULL AND owner IN (SELECT owner FROM watchlist WHERE ipo_id = $1)', [msg.target.slice(4)]);
  let delivered = 0; let failed = 0;
  for (const s of subs) {
    const r = await webpush.sendNotification(s, { title: msg.title, body: msg.body, url: '/alerts' }, env);
    if (r.ok) delivered++;
    else {
      failed++;
      if (r.gone) await db.query('UPDATE push_subscriptions SET failed_at = now() WHERE id = $1', [s.id]);
    }
  }
  await db.query('UPDATE push_messages SET delivered = $2, failed = $3 WHERE id = $1', [msg.id, delivered, failed]);
  return { delivered, failed };
}

export async function adminCreatePush(body, actor, env = process.env) {
  const ids = new Set((await db.many('SELECT id FROM ipos WHERE deleted_at IS NULL')).map((r) => r.id));
  const v = validatePushInput(body, { ipoIds: ids, now: new Date() });
  if (!v.ok) throw new HttpError(400, FIX_FIELDS, v.fields);
  const status = v.value.scheduledAt ? 'scheduled' : 'sent';
  const r = await db.query(
    'INSERT INTO push_messages (id, title, body, target, scheduled_at, status) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
    [crypto.randomUUID(), v.value.title, v.value.body, v.value.target, v.value.scheduledAt, status],
  );
  let row = r.rows[0];
  if (status === 'sent') {
    const d = await deliverPush(row, env);
    if (d) row = { ...row, delivered: d.delivered, failed: d.failed };
  }
  await audit(actor, 'push', v.value.target, `${status}${v.value.scheduledAt ? ` for ${v.value.scheduledAt.toISOString()}` : ''}: ${v.value.title}`);
  return pushView(row);
}

/** Scheduler: marks due scheduled messages as sent (atomic across workers) and delivers them. */
export async function sendDuePush(env = process.env) {
  const due = await db.many("UPDATE push_messages SET status = 'sent' WHERE status = 'scheduled' AND scheduled_at <= now() RETURNING *");
  for (const m of due) await deliverPush(m, env);
  return due.length;
}

export async function adminUsers() {
  const rows = await db.many(
    `SELECT d.id AS device_id, d.last_seen_at, u.id AS user_id, u.phone,
       (SELECT count(*) FROM watchlist w WHERE w.owner = CASE WHEN u.id IS NULL THEN 'd:' || d.id::text ELSE 'u:' || u.id::text END)::int AS watch,
       (SELECT count(*) FROM pans p WHERE p.user_id = u.id)::int AS pans
     FROM devices d LEFT JOIN users u ON u.id = d.user_id
     ORDER BY d.last_seen_at DESC LIMIT 500`,
  );
  return {
    users: rows.map((r) => ({ deviceId: r.device_id, userId: r.user_id || null, phoneMasked: r.phone ? maskPhone(r.phone) : null, watchlist: r.watch, pans: r.pans, lastSeen: r.last_seen_at })),
  };
}

// ---------------------------------------------------------------------------------------------
// DB: sync (AC 20)
// ---------------------------------------------------------------------------------------------
const syncView = (r) => ({
  id: r.id, ts: r.ts, source: r.source, trigger: r.trigger, mode: r.mode, status: r.status, fetched: r.fetched, added: r.added,
  updated: r.updated, skippedLocked: r.skipped_locked, durationMs: r.duration_ms, message: r.message,
});

async function writeSyncLog(x) {
  const r = await db.query(
    `INSERT INTO sync_logs (id, source, trigger, mode, status, fetched, added, updated, skipped_locked, duration_ms, message)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
    [crypto.randomUUID(), x.source, x.trigger, x.mode, x.status, x.fetched || 0, x.added || 0, x.updated || 0, x.skippedLocked || 0, x.durationMs || 0, String(x.message || '').slice(0, 300)],
  );
  return syncView(r.rows[0]);
}

/** The provider for a sync: Apify, plus NSE eIPO when it is switched on in Integrations. */
export async function currentProvider(env = process.env, opts = {}) {
  let nseCfg = null;
  try { nseCfg = await integrations.loadNseConfig(env); } catch (err) { log.warn('could not read NSE settings', { err }); }
  return getProvider(env, nseCfg, opts);
}

export async function syncInfo(env = process.env) {
  const p = await currentProvider(env);
  const logs = await db.many('SELECT * FROM sync_logs ORDER BY ts DESC, id LIMIT 50');
  const last = await getMeta('last_sync');
  const sources = (p.sources || [p]).map((x) => ({ key: x.name, name: providerLabel(x.name), configured: x.isConfigured() }));
  return { provider: { name: providerLabel(p.name), configured: p.isConfigured(), schedule: SCHEDULE_TEXT, sources }, lastSync: last?.at || null, logs: logs.map(syncView) };
}

/** Finds the stored IPO for an incoming row: NSE symbol, then slug, then company name. Pure. */
export function makeMatcher(existing) {
  const bySym = new Map(); const bySlug = new Map(); const byKey = new Map();
  const add = (i) => {
    const sym = i.details?.nseSymbol;
    if (sym) bySym.set(String(sym).toUpperCase(), i);
    bySlug.set(i.slug, i);
    const k = nameKey(i.name);
    if (k && !byKey.has(k)) byKey.set(k, i);
  };
  existing.forEach(add);
  return {
    add,
    find(inc) {
      if (inc.nseSymbol && bySym.has(inc.nseSymbol)) return bySym.get(inc.nseSymbol);
      if (inc.slug && bySlug.has(inc.slug)) return bySlug.get(inc.slug);
      const k = nameKey(inc.name);
      const hit = k ? byKey.get(k) : null;
      // never pair two different NSE symbols just because their names look alike
      if (hit && inc.nseSymbol && hit.details?.nseSymbol && hit.details.nseSymbol !== inc.nseSymbol) return null;
      return hit || null;
    },
  };
}

/** Subscription from NSE category-wise demand, using the IPO's own reservation split when entered. */
function nseSubs(src, cur) {
  if (!src || !Array.isArray(src.catwise)) return undefined;
  return subsFromCatwise(src.catwise, { offeredShares: src.offeredShares, reservation: cur?.details?.reservation, excludeAnchor: src.excludeAnchor }) || undefined;
}

/** Fills details the admin left empty (NSE symbol always kept). Pure. */
function withNseDetails(cur, inc) {
  return { ...(inc.details || {}), ...(cur.details || {}), nseSymbol: inc.nseSymbol };
}

async function syncBody(provider, mode, counts) {
  const existing = await loadLiveIpos();
  const match = makeMatcher(existing);
  const bySlug = new Map(existing.map((i) => [i.slug, i]));
  const save = async (cur, inc, m) => {
    const { next, skipped } = mergeProviderIpo(cur, inc, m);
    counts.skippedLocked += skipped;
    if (inc.nseSymbol) {
      next.details = withNseDetails(cur, inc);
      if (!next.registrar && inc.registrar) next.registrar = inc.registrar;
    }
    const saved = await saveIpo(next, { synced: true });
    if (saved) { counts.updated++; match.add(saved); }
  };
  if (mode === 'light') {
    const upd = await provider.fetchLiveUpdates(existing);
    const keys = new Set([...Object.keys(upd.gmp || {}), ...Object.keys(upd.subs || {})]);
    const nse = upd.nse || {};
    counts.fetched = keys.size + Object.keys(nse).length;
    const pending = new Map(); // id → { cur, inc }
    for (const slug of keys) {
      const cur = bySlug.get(slug) || match.find({ slug, name: slug.replace(/-/g, ' ') });
      if (!cur) continue;
      pending.set(cur.id, { cur, inc: { gmp: upd.gmp?.[slug], subs: upd.subs?.[slug] } });
    }
    for (const [sym, src] of Object.entries(nse)) {
      const cur = match.find({ nseSymbol: sym, name: src.name });
      if (!cur) continue;
      const p = pending.get(cur.id) || { cur, inc: {} };
      const subs = nseSubs(src, cur);
      if (subs) p.inc.subs = subs; // NSE's own book wins over a third-party figure
      pending.set(cur.id, p);
    }
    for (const { cur, inc } of pending.values()) {
      const { next, skipped } = mergeProviderIpo(cur, inc, 'light');
      counts.skippedLocked += skipped;
      if (await saveIpo(next, { synced: true })) counts.updated++;
    }
    return;
  }
  const items = await provider.fetchCurrentIpos(existing);
  counts.fetched = items.length;
  for (const raw of items) {
    const inc = raw.source === 'nse' ? { ...raw, slug: slugify(raw.name) } : raw;
    let cur = match.find(inc);
    if (inc.source === 'nse') {
      const subs = nseSubs(inc, cur);
      if (subs) inc.subs = subs; else delete inc.subs;
      if (cur) {
        // keep the name and exchange label the admin sees; refresh the official fields
        const official = inc.subsOnly ? { subs: inc.subs } : { ...inc, name: cur.name, exch: cur.exch || inc.exch, gmp: undefined };
        await save(cur, { ...official, nseSymbol: inc.nseSymbol, details: inc.details, registrar: inc.registrar }, inc.subsOnly ? 'light' : 'full');
        continue;
      }
      if (inc.subsOnly) continue;
    } else if (cur) {
      await save(cur, inc, 'full');
      continue;
    }
    const fresh = {
      id: newIpoId(), slug: inc.slug, name: inc.name, ini: inc.ini || makeIni(inc.name), tint: inc.tint || makeTint(inc.slug), type: inc.type, exch: inc.exch,
      priceLow: inc.priceLow, priceHigh: inc.priceHigh, lot: inc.lot, sizeCr: inc.sizeCr || null, gmp: inc.gmp || 0,
      gmpHistory: [inc.gmp || 0], subs: inc.subs || null, open: inc.open, close: inc.close, allot: inc.allot, list: inc.list,
      listingPrice: null, leadManagers: '', registrar: inc.registrar || '', about: '', logo: null,
      details: inc.source === 'nse' ? { ...(inc.details || {}) } : {}, locks: { gmp: false, subs: false, dates: false },
    };
    try {
      await insertIpo(fresh, { synced: true });
      counts.added++;
      bySlug.set(fresh.slug, fresh);
      match.add(fresh);
    } catch (err) {
      if (err.code === '23505') continue; // slug held by a soft-deleted IPO: an admin removed it, don't bring it back
      throw err;
    }
  }
}

/**
 * Runs one sync. Disabled (logged) when the provider is not configured. Otherwise takes
 * pg_try_advisory_lock(1201) on its own connection: 409 if another run holds it.
 * → the sync log row.
 */
export async function runSync({ trigger = 'manual', mode = 'full', actor = 'system' } = {}, env = process.env, opts = {}) {
  const provider = opts.provider || await currentProvider(env);
  const t0 = Date.now();
  const base = { source: provider.name, trigger, mode };
  if (!provider.isConfigured()) {
    const why = `${NOT_CONFIGURED}, and NSE is off, incomplete or paused after a rejected login (Integrations)`;
    const row = await writeSyncLog({ ...base, status: 'disabled', message: why, durationMs: Date.now() - t0 });
    await audit(actor, 'sync', `${mode} · ${trigger}`, `disabled: ${why}`);
    return row;
  }
  const pool = db.getPool();
  const c = await pool.connect();
  let locked = false;
  try {
    locked = (await c.query('SELECT pg_try_advisory_lock($1) AS ok', [SYNC_LOCK_ID])).rows[0]?.ok === true;
    if (!locked) throw new HttpError(409, 'A sync is already running. Try again in a minute.');
    const counts = { fetched: 0, added: 0, updated: 0, skippedLocked: 0 };
    let status = 'ok'; let message = '';
    try {
      await syncBody(provider, mode, counts);
      if (provider.warnings?.length) message = `Partly done. ${provider.warnings.join(' · ')}`.slice(0, 300);
    } catch (err) {
      status = 'error';
      message = String(err && err.message ? err.message : err).slice(0, 300);
      log.warn('sync failed', { mode, trigger, err: message });
    }
    const row = await writeSyncLog({ ...base, ...counts, status, message, durationMs: Date.now() - t0 });
    if (status === 'ok') await setMeta('last_sync', { at: new Date().toISOString(), mode, source: provider.name });
    await audit(actor, 'sync', `${mode} · ${trigger}`, `${status}: fetched ${counts.fetched}, added ${counts.added}, updated ${counts.updated}, locked skips ${counts.skippedLocked}${message ? ` · ${message}` : ''}`);
    return row;
  } finally {
    if (locked) { try { await c.query('SELECT pg_advisory_unlock($1)', [SYNC_LOCK_ID]); } catch { /* connection drop releases it */ } }
    pool.release(c);
  }
}

// ---------------------------------------------------------------------------------------------
// DB: demo data (change request 3) — tools/seed.js and the optional SEED_DEMO auto-seed
// ---------------------------------------------------------------------------------------------
export const SEED_LOCK_ID = 1202;

/**
 * Inserts one demo IPO inside transaction q, unless an IPO with the same slug already exists
 * (live or soft-deleted). Insert-only: a re-run never overwrites admin edits or real data.
 * → 'added' | 'kept'
 */
async function insertDemoIpo(d, q) {
  const v = validateIpoInput(d);
  if (!v.ok) throw new Error(`Demo IPO "${d.name}" is invalid: ${JSON.stringify(v.fields)}`);
  const slug = slugify(v.value.name);
  const exists = (await q.query('SELECT 1 FROM ipos WHERE slug = $1', [slug])).rows.length > 0;
  if (exists) return 'kept';
  const gmpHistory = historyFor(v.value.gmpHistory || [], v.value.gmp);
  const idTaken = (await q.query('SELECT 1 FROM ipos WHERE id = $1', [d.key])).rows.length > 0;
  await insertIpo(fromInput(v.value, { id: idTaken ? newIpoId() : d.key, slug, gmpHistory }), {}, q);
  return 'added';
}

/**
 * Writes the demo dataset (lib/demo-data.js) in one transaction: IPOs inserted when their slug
 * is new (existing ones are kept as they are), then push messages / sync logs / devices +
 * watchlists with stable ids (ON CONFLICT DO NOTHING), and the demo audit entries once.
 * Insert-only: never updates or deletes existing rows. Refuses when NODE_ENV=production.
 * opts.onlyIfEmpty: do nothing unless the ipos table has no rows at all (SEED_DEMO auto-seed).
 * → { seeded, today, added, kept, push, sync, devices, audit }
 */
export async function seedDemo({ actor = 'seed', onlyIfEmpty = false } = {}, env = process.env) {
  const allowed = seedAllowed(env);
  if (!allowed.ok) throw new Error(allowed.reason);
  const t = today(env);
  const now = new Date();
  return db.tx(async (q) => {
    await q.query('SELECT pg_advisory_xact_lock($1)', [SEED_LOCK_ID]);
    if (onlyIfEmpty) {
      const n = (await q.query('SELECT count(*)::int AS n FROM ipos')).rows[0].n;
      if (n > 0) return { seeded: false, reason: 'ipos table is not empty' };
    }
    const out = { seeded: true, today: t, added: 0, kept: 0, push: 0, sync: 0, devices: 0, audit: 0 };
    for (const d of buildDemoIpos(t)) out[await insertDemoIpo(d, q)]++;

    const ids = {};
    for (const d of buildDemoIpos(t)) {
      const r = (await q.query('SELECT id FROM ipos WHERE slug = $1 AND deleted_at IS NULL', [slugify(d.name)])).rows[0];
      if (r) ids[d.key] = r.id;
    }
    const act = buildDemoActivity(now, ids);
    const live = new Set(Object.values(ids));

    for (const m of act.push) {
      if (m.target !== 'all' && !live.has(m.target.slice(4))) continue;
      const r = await q.query(
        `INSERT INTO push_messages (id, title, body, target, scheduled_at, status, delivered, failed, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (id) DO NOTHING`,
        [m.id, m.title, m.body, m.target, m.scheduledAt, m.status, m.delivered, m.failed, m.createdAt],
      );
      out.push += r.rowCount;
    }
    for (const s of act.sync) {
      const r = await q.query(
        `INSERT INTO sync_logs (id, ts, source, trigger, mode, status, fetched, added, updated, skipped_locked, duration_ms, message)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT (id) DO NOTHING`,
        [s.id, s.ts, s.source, s.trigger, s.mode, s.status, s.fetched, s.added, s.updated, s.skippedLocked, s.durationMs, s.message],
      );
      out.sync += r.rowCount;
    }
    for (const dv of act.devices) {
      const r = await q.query('INSERT INTO devices (id, last_seen_at) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [dv.id, dv.lastSeen]);
      out.devices += r.rowCount;
      for (const ipoId of dv.watchlist) {
        if (live.has(ipoId)) await q.query('INSERT INTO watchlist (owner, ipo_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [`d:${dv.id}`, ipoId]);
      }
    }
    await q.query("INSERT INTO meta (key, value, updated_at) VALUES ('last_sync', $1, now()) ON CONFLICT (key) DO NOTHING", [act.lastSync]);
    const hasDemoAudit = (await q.query('SELECT 1 FROM audit_log WHERE actor = $1 LIMIT 1', [DEMO_ACTOR])).rows.length > 0;
    if (!hasDemoAudit) {
      for (const a of act.audit) {
        await q.query('INSERT INTO audit_log (ts, actor, action, target, detail) VALUES ($1, $2, $3, $4, $5)', [a.ts, a.actor, a.action, a.target, a.detail]);
        out.audit++;
      }
    }
    await audit(actor, 'demo_seed', `${out.added} IPOs`, `today ${t}: added ${out.added}, kept ${out.kept} existing`, q);
    return out;
  });
}

/** Called by the scheduler tick. Light runs are skipped (not logged) while the provider is unset. */
export async function scheduledSync(mode, env = process.env) {
  if (mode === 'light' && !(await currentProvider(env)).isConfigured()) return null;
  try {
    return await runSync({ trigger: 'schedule', mode, actor: 'scheduler' }, env);
  } catch (err) {
    if (err instanceof HttpError && err.status === 409) return null;
    throw err;
  }
}
