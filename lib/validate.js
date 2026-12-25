// Field validators. Each returns { ok, value, fields } where fields is a { name: message } map.
// Pure functions only (no DB), so they are unit-tested without a server.
import { isIsoDate, parseInstant } from './dates.js';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isUuid = (s) => typeof s === 'string' && UUID_RE.test(s);

// ---------------------------------------------------------------------------------------------
// Phone (AC 9)
// ---------------------------------------------------------------------------------------------
export const PHONE_RE = /^[6-9]\d{9}$/;
export const PHONE_ERROR = 'Enter a valid 10-digit mobile number';

/** Strips spaces/dashes/brackets and a leading +91 / 91 / 0. Returns 10 digits or null. */
export function normalizePhone(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  let s = String(raw).trim().replace(/[\s\-().]/g, '');
  if (s.startsWith('+91')) s = s.slice(3);
  else if (s.startsWith('+')) return null;
  else if (s.length === 12 && s.startsWith('91')) s = s.slice(2);
  else if (s.length === 11 && s.startsWith('0')) s = s.slice(1);
  return PHONE_RE.test(s) ? s : null;
}

export const OTP_ERRORS = {
  incorrect: 'Incorrect code',
  expired: 'This code has expired',
};

// ---------------------------------------------------------------------------------------------
// PAN (AC 11) — copy from backend/server.py
// ---------------------------------------------------------------------------------------------
export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
export const PAN_ERRORS = {
  nickname: 'Nickname is required.',
  nicknameLong: 'Nickname can be at most 40 characters.',
  pan: 'PAN should be 5 letters, 4 digits, 1 letter (e.g. ABCDE1234F).',
  duplicate: 'This PAN is already saved.',
};

export function validatePanInput(body) {
  const fields = {};
  const nickname = typeof body?.nickname === 'string' ? body.nickname.trim() : '';
  const pan = typeof body?.pan === 'string' ? body.pan.replace(/\s+/g, '').toUpperCase() : '';
  if (!nickname) fields.nickname = PAN_ERRORS.nickname;
  else if (nickname.length > 40) fields.nickname = PAN_ERRORS.nicknameLong;
  if (!PAN_RE.test(pan)) fields.pan = PAN_ERRORS.pan;
  const ok = Object.keys(fields).length === 0;
  return { ok, value: ok ? { nickname, pan } : null, fields };
}

// ---------------------------------------------------------------------------------------------
// Settings (AC 13)
// ---------------------------------------------------------------------------------------------
export const THEMES = ['system', 'light', 'dark'];
export const BROKER_RE = /^[a-z0-9_-]{1,32}$/;

export function validateSettingsInput(body) {
  const fields = {};
  const value = {};
  const b = body || {};
  if ('theme' in b) {
    if (THEMES.includes(b.theme)) value.theme = b.theme;
    else fields.theme = 'Theme must be system, light or dark.';
  }
  for (const k of ['alertOpen', 'alertAllot', 'alertListing']) {
    if (k in b) {
      if (typeof b[k] === 'boolean') value[k] = b[k];
      else fields[k] = 'Must be true or false.';
    }
  }
  if ('broker' in b) {
    if (b.broker === null || b.broker === '') value.broker = null;
    else if (typeof b.broker === 'string' && BROKER_RE.test(b.broker)) value.broker = b.broker;
    else fields.broker = 'Unknown broker.';
  }
  const ok = Object.keys(fields).length === 0;
  return { ok, value: ok ? value : null, fields };
}

// ---------------------------------------------------------------------------------------------
// IPO form (AC 18) — input uses the same camelCase names as IpoSummary / IpoDetail
// ---------------------------------------------------------------------------------------------
const isInt = (v) => typeof v === 'number' && Number.isInteger(v);
const toNumber = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) return Number(v);
  return NaN;
};
const str = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());

export const LOGO_FILE_RE = /^[a-f0-9]{32}\.(png|jpg|webp)$/;

export function validateIpoInput(input) {
  const f = {};
  const v = {};
  const b = input || {};

  v.name = str(b.name);
  if (!v.name) f.name = 'Name is required.';
  else if (v.name.length > 120) f.name = 'Name can be at most 120 characters.';

  v.type = b.type;
  if (v.type !== 'Mainboard' && v.type !== 'SME') f.type = 'Choose Mainboard or SME.';

  v.exch = str(b.exch);
  if (v.exch.length > 60) f.exch = 'Exchange can be at most 60 characters.';

  const lo = toNumber(b.priceLow);
  const hi = toNumber(b.priceHigh);
  if (!isInt(lo) || lo <= 0) f.priceLow = 'Enter a whole price above 0.';
  if (!isInt(hi) || hi <= 0) f.priceHigh = 'Enter a whole price above 0.';
  if (!f.priceLow && !f.priceHigh && lo > hi) f.priceHigh = 'Upper price must be at least the lower price.';
  v.priceLow = lo; v.priceHigh = hi;

  const lot = toNumber(b.lot);
  if (!isInt(lot) || lot <= 0) f.lot = 'Lot size must be a whole number above 0.';
  v.lot = lot;

  if (b.sizeCr === null || b.sizeCr === undefined || b.sizeCr === '') v.sizeCr = null;
  else {
    const s = toNumber(b.sizeCr);
    if (!Number.isFinite(s) || s < 0 || s > 1e10) f.sizeCr = 'Enter the issue size in crore.';
    v.sizeCr = s;
  }

  if (b.gmp === null || b.gmp === undefined || b.gmp === '') v.gmp = 0;
  else {
    const g = toNumber(b.gmp);
    if (!isInt(g) || Math.abs(g) > 1e7) f.gmp = 'Enter a whole number.';
    v.gmp = g;
  }

  // Optional (back-office form "GMP history"): whole numbers; core keeps only the last 7.
  if (b.gmpHistory === null || b.gmpHistory === undefined) v.gmpHistory = null;
  else if (Array.isArray(b.gmpHistory) && b.gmpHistory.length <= 100 && b.gmpHistory.every((x) => isInt(toNumber(x)) && Math.abs(toNumber(x)) <= 1e7)) {
    v.gmpHistory = b.gmpHistory.map(toNumber);
  } else f.gmpHistory = 'Enter whole numbers separated by commas.';

  const labels = { open: 'open', close: 'close', allot: 'allotment', list: 'listing' };
  for (const k of ['open', 'close', 'allot', 'list']) {
    v[k] = b[k];
    if (!isIsoDate(b[k])) f[k] = `Enter the ${labels[k]} date.`;
  }
  if (!f.open && !f.close && v.close < v.open) f.close = "Close date can't be before the open date.";
  if (!f.close && !f.allot && v.allot < v.close) f.allot = "Allotment date can't be before the close date.";
  if (!f.allot && !f.list && v.list < v.allot) f.list = "Listing date can't be before the allotment date.";

  if (b.listingPrice === null || b.listingPrice === undefined || b.listingPrice === '') v.listingPrice = null;
  else {
    const lp = toNumber(b.listingPrice);
    if (!Number.isFinite(lp) || lp <= 0 || lp > 1e9) f.listingPrice = 'Enter a listing price above 0.';
    v.listingPrice = Number.isFinite(lp) ? Math.round(lp * 100) / 100 : lp;
  }

  for (const [k, max] of [['leadManagers', 400], ['registrar', 120], ['about', 2000]]) {
    v[k] = str(b[k]);
    if (v[k].length > max) f[k] = `Can be at most ${max} characters.`;
  }

  v.ini = str(b.ini).toUpperCase();
  if (v.ini.length > 3) f.ini = 'Initials can be at most 3 letters.';

  if (b.tint === null || b.tint === undefined || b.tint === '') v.tint = null;
  else {
    const t = toNumber(b.tint);
    if (!isInt(t) || t < 1 || t > 5) f.tint = 'Tint must be 1 to 5.';
    v.tint = t;
  }

  if (b.logo === null || b.logo === undefined || b.logo === '') v.logo = null;
  else if (typeof b.logo === 'string' && LOGO_FILE_RE.test(b.logo)) v.logo = b.logo;
  else f.logo = 'Upload the logo again.';

  if (b.subs === null || b.subs === undefined || b.subs === '') v.subs = null;
  else if (typeof b.subs === 'object' && !Array.isArray(b.subs)) {
    const s = {};
    for (const k of ['qib', 'nii', 'retail', 'total']) {
      const n = toNumber(b.subs[k]);
      if (!Number.isFinite(n) || n < 0 || n > 1e6) { f.subs = 'Enter QIB, NII, retail and total as numbers (×).'; break; }
      s[k] = Math.round(n * 100) / 100;
    }
    v.subs = f.subs ? null : s;
  } else f.subs = 'Enter QIB, NII, retail and total as numbers (×).';

  // Optional detail fields (work item 13). Absent → null, so an update keeps what is stored.
  if (b.details === null || b.details === undefined) v.details = null;
  else {
    const d = validateIpoDetails(b.details);
    if (d.ok) v.details = d.value;
    else Object.assign(f, d.fields);
  }

  const locks = b.locks && typeof b.locks === 'object' ? b.locks : {};
  v.lockGmp = Boolean(locks.gmp ?? b.lockGmp ?? false);
  v.lockSubs = Boolean(locks.subs ?? b.lockSubs ?? false);
  v.lockDates = Boolean(locks.dates ?? b.lockDates ?? false);

  const ok = Object.keys(f).length === 0;
  return { ok, value: ok ? v : null, fields: f };
}

export const RESERVATION_KEYS = ['qib', 'nii', 'retail', 'employee', 'shareholder', 'marketMaker'];
const HTTPS_URL_RE = /^https:\/\/[^\s<>"']{3,490}$/i;

/**
 * IPO detail fields (work item 13). Every key is optional; empty values are dropped and unknown keys
 * are ignored. Errors use "details.<key>" field names. → { ok, value, fields }
 */
export function validateIpoDetails(input) {
  const f = {};
  const v = {};
  if (typeof input !== 'object' || Array.isArray(input)) return { ok: false, value: null, fields: { details: 'Invalid issue details.' } };
  const empty = (x) => x === null || x === undefined || x === '';
  const num = (key, label, min, max, dp = 2) => {
    if (empty(input[key])) return;
    const n = toNumber(input[key]);
    if (!Number.isFinite(n) || n < min || n > max) { f[`details.${key}`] = `${label}: enter a number from ${min} to ${max.toLocaleString('en-IN')}.`; return; }
    v[key] = Math.round(n * 10 ** dp) / 10 ** dp;
  };
  num('faceValue', 'Face value', 0, 100000);
  num('freshCr', 'Fresh issue', 0, 1e7);
  num('ofsCr', 'Offer for sale', 0, 1e7);
  num('marketCapCr', 'Market cap', 0, 1e8);
  num('promoterPre', 'Promoter holding before', 0, 100, 2);
  num('promoterPost', 'Promoter holding after', 0, 100, 2);
  num('employeeDiscount', 'Employee discount', 0, 100000);

  if (!empty(input.nseSymbol)) {
    const sym = str(input.nseSymbol).toUpperCase();
    if (!/^[A-Z0-9&_-]{1,12}$/.test(sym)) f['details.nseSymbol'] = 'NSE symbol: up to 12 letters or digits.';
    else v.nseSymbol = sym;
  }

  if (!empty(input.bseSymbol)) {
    const sym = str(input.bseSymbol).toUpperCase();
    if (!/^[A-Z0-9&_-]{1,12}$/.test(sym)) f['details.bseSymbol'] = 'BSE symbol: up to 12 letters or digits.';
    else v.bseSymbol = sym;
  }

  if (!empty(input.issueType)) {
    const t = str(input.issueType);
    if (t.length > 40) f['details.issueType'] = 'Issue type can be at most 40 characters.';
    else v.issueType = t;
  }

  if (!empty(input.reservation)) {
    const r = input.reservation;
    if (typeof r !== 'object' || Array.isArray(r)) f['details.reservation'] = 'Enter reservation percentages.';
    else {
      const out = {};
      for (const k of RESERVATION_KEYS) {
        if (empty(r[k])) continue;
        const n = toNumber(r[k]);
        if (!Number.isFinite(n) || n < 0 || n > 100) { f[`details.reservation.${k}`] = 'Enter a percentage from 0 to 100.'; continue; }
        out[k] = Math.round(n * 100) / 100;
      }
      const sum = Object.values(out).reduce((a, b) => a + b, 0);
      if (!Object.keys(f).some((k) => k.startsWith('details.reservation')) && sum > 100.5) f['details.reservation'] = 'Reservation percentages add up to more than 100%.';
      if (Object.keys(out).length) v.reservation = out;
    }
  }

  if (!empty(input.objects)) {
    const list = Array.isArray(input.objects) ? input.objects : String(input.objects).split(/\r?\n/);
    const items = list.map(str).filter(Boolean);
    if (items.length > 8) f['details.objects'] = 'Enter at most 8 objects of the issue.';
    else if (items.some((x) => x.length > 200)) f['details.objects'] = 'Each object can be at most 200 characters.';
    else if (items.length) v.objects = items;
  }

  for (const [key, label] of [['drhpUrl', 'DRHP link'], ['rhpUrl', 'RHP link']]) {
    if (empty(input[key])) continue;
    const u = str(input[key]);
    if (!HTTPS_URL_RE.test(u)) f[`details.${key}`] = `${label} must start with https://`;
    else v[key] = u;
  }

  for (const [key, label] of [['refundDate', 'Refund date'], ['dematDate', 'Demat credit date']]) {
    if (empty(input[key])) continue;
    if (!isIsoDate(input[key])) f[`details.${key}`] = `Enter the ${label.toLowerCase()}.`;
    else v[key] = input[key];
  }

  const ok = Object.keys(f).length === 0;
  return { ok, value: ok ? v : null, fields: f };
}

export function validateGmpInput(body) {
  const g = toNumber(body?.gmp);
  if (!isInt(g) || Math.abs(g) > 1e7) return { ok: false, value: null, fields: { gmp: 'Enter a whole number.' } };
  return { ok: true, value: { gmp: g }, fields: {} };
}

// ---------------------------------------------------------------------------------------------
// Push form (AC 21)
// ---------------------------------------------------------------------------------------------
/**
 * body: { title, body, target: 'all' | 'ipo:<id>', scheduledAt? }. Also accepts
 * { target: 'watchers', ipoId } (the prototype's shape).
 * ipoIds: Set of live IPO ids. now: Date.
 */
export function validatePushInput(b, { ipoIds = new Set(), now = new Date() } = {}) {
  const f = {};
  const title = str(b?.title);
  const text = str(b?.body);
  if (!title) f.title = 'Title is required.';
  else if (title.length > 80) f.title = 'Title can be at most 80 characters.';
  if (!text) f.body = 'Message is required.';
  else if (text.length > 240) f.body = 'Message can be at most 240 characters.';

  let target = typeof b?.target === 'string' ? b.target.trim() : 'all';
  if (target === 'watchers' && b?.ipoId) target = `ipo:${b.ipoId}`;
  if (!target) target = 'all';
  if (target !== 'all') {
    const m = /^ipo:(.+)$/.exec(target);
    if (!m || !ipoIds.has(m[1])) f.target = 'Choose an IPO.';
  }

  let scheduledAt = null;
  const raw = b?.scheduledAt ?? b?.scheduleAt;
  if (raw !== undefined && raw !== null && raw !== '') {
    scheduledAt = parseInstant(String(raw));
    if (!scheduledAt) f.scheduledAt = 'Enter a valid date and time.';
    else if (scheduledAt.getTime() <= now.getTime()) f.scheduledAt = 'Pick a time in the future.';
  }
  const ok = Object.keys(f).length === 0;
  return { ok, value: ok ? { title, body: text, target, scheduledAt } : null, fields: f };
}

// ---------------------------------------------------------------------------------------------
// Web Push subscription (phase 2)
// ---------------------------------------------------------------------------------------------
const B64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;
export function validateSubscriptionInput(b) {
  const f = {};
  const endpoint = typeof b?.endpoint === 'string' ? b.endpoint.trim() : '';
  let u = null;
  try { u = new URL(endpoint); } catch { /* invalid */ }
  if (!u || u.protocol !== 'https:' || endpoint.length > 1000) f.endpoint = 'Invalid push endpoint.';
  const p256dh = b?.keys?.p256dh;
  const auth = b?.keys?.auth;
  if (typeof p256dh !== 'string' || !B64URL_RE.test(p256dh) || p256dh.length < 80 || p256dh.length > 100) f.p256dh = 'Invalid key.';
  if (typeof auth !== 'string' || !B64URL_RE.test(auth) || auth.length < 16 || auth.length > 32) f.auth = 'Invalid key.';
  const ok = Object.keys(f).length === 0;
  return { ok, value: ok ? { endpoint, p256dh, auth } : null, fields: f };
}

// ---------------------------------------------------------------------------------------------
// Logo upload (AC 18): magic bytes decide, never the file name. SVG is rejected.
// ---------------------------------------------------------------------------------------------
export const LOGO_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
export const LOGO_MAX_BYTES = 1024 * 1024;

export function detectImageType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  const head = buf.toString('utf8', 0, Math.min(buf.length, 256)).trimStart().toLowerCase();
  if (head.startsWith('<svg') || head.startsWith('<?xml')) return 'svg';
  return null;
}

/** → { ok, ext, error, status } */
export function checkLogoUpload(contentType, buf) {
  const ct = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (buf.length > LOGO_MAX_BYTES) return { ok: false, status: 413, error: 'Logo must be 1 MB or smaller.' };
  if (!buf.length) return { ok: false, status: 400, error: 'Choose an image to upload.' };
  const detected = detectImageType(buf);
  if (ct === 'image/svg+xml' || detected === 'svg') return { ok: false, status: 415, error: 'SVG logos are not allowed. Upload a PNG, JPG or WebP image.' };
  const expected = LOGO_TYPES[ct];
  if (!expected) return { ok: false, status: 415, error: 'Upload a PNG, JPG or WebP image.' };
  if (detected !== expected) return { ok: false, status: 400, error: "The file doesn't match its image type." };
  return { ok: true, ext: expected };
}
