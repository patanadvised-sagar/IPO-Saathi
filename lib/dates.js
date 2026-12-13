// Date helpers. All business dates are plain 'YYYY-MM-DD' strings in IST.
// TODAY_OVERRIDE pins "today" for tests/UAT and is ignored when NODE_ENV=production.

export const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const IST_OFFSET_MS = 330 * 60 * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Wall-clock parts in IST for a given instant (default now). dow: 0 = Sunday. */
export function istParts(at = new Date()) {
  const d = new Date(at.getTime() + IST_OFFSET_MS);
  return {
    date: d.toISOString().slice(0, 10),
    y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(),
    hh: d.getUTCHours(), mm: d.getUTCMinutes(), dow: d.getUTCDay(),
  };
}

export function todayIST(env = process.env, at = new Date()) {
  if (env.NODE_ENV !== 'production' && isIsoDate(env.TODAY_OVERRIDE)) return env.TODAY_OVERRIDE;
  return istParts(at).date;
}

export function addDays(s, n) {
  const d = new Date(s + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** n working days after s (skips Saturday and Sunday; exchange holidays are not known here). */
export function addBusinessDays(s, n) {
  let d = s;
  let left = n;
  while (left > 0) {
    d = addDays(d, 1);
    const dow = new Date(d + 'T00:00:00Z').getUTCDay();
    if (dow !== 0 && dow !== 6) left--;
  }
  return d;
}

/** 'Oct 8' */
export function fmt(s) {
  const d = new Date(s + 'T00:00:00Z');
  return `${MON[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** 'YYYY-MM' → { start, end } (inclusive) or null if malformed. */
export function monthRange(month) {
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const [y, m] = month.split('-').map(Number);
  const start = `${month}-01`;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { start, end: `${month}-${String(last).padStart(2, '0')}` };
}

/** Accepts an ISO instant with offset, or 'YYYY-MM-DDTHH:mm' (read as IST). Returns Date or null. */
export function parseInstant(s) {
  if (typeof s !== 'string' || !s.trim()) return null;
  const v = s.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(v)) {
    const d = new Date(v + (v.length === 16 ? ':00' : '') + '+05:30');
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(v)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}
