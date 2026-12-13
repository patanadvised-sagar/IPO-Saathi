// IPO data provider connector: Apify actor via fetch (ported from backend/ingestion.py).
// A provider only FETCHES and MAPS rows into our IPO shape; merging, locks, logging and the
// scheduler live in lib/core.js / server.js.
//
// Mapped IPO shape (camelCase, full ISO dates):
//   { name, slug, ini, tint, type, exch, priceLow, priceHigh, lot, sizeCr,
//     open, close, allot, list, gmp, subs? }
//
// PROVIDER_STUB=1 (tests / tools/simulate.js only, ignored in production) reads
// test/fixtures/provider.json instead of calling Apify.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isIsoDate } from './dates.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const STUB_FILE = path.join(ROOT, 'test', 'fixtures', 'provider.json');
export const NOT_CONFIGURED = 'APIFY_TOKEN / APIFY_ACTOR_ID not configured';
export const SCHEDULE_TEXT = 'Full list 09:00 & 16:00 IST · GMP/subscription every 30 min 09:00–17:30 IST (Mon–Fri)';

export function slugify(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export function makeIni(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  const ini = words.slice(0, 2).map((w) => w[0]).join('').toUpperCase().slice(0, 2);
  return ini || String(name || '').slice(0, 2).toUpperCase();
}

/** Stable avatar tint 1..5 from a slug (DB allows 1–5). */
export function makeTint(slug) {
  let s = 0;
  for (const ch of String(slug)) s += ch.charCodeAt(0);
  return (s % 5) + 1;
}

function isoDate(val) {
  if (typeof val !== 'string' || val.length < 10) return null;
  const d = val.slice(0, 10);
  return isIsoDate(d) ? d : null;
}

function priceBand(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? [Math.round(v), Math.round(v)] : null;
  if (typeof v !== 'string') return null;
  const nums = (v.replace(/,/g, '').match(/\d+(\.\d+)?/g) || []).map(Number).filter((n) => n > 0);
  if (!nums.length) return null;
  const lo = Math.round(Math.min(...nums.slice(0, 2)));
  const hi = Math.round(Math.max(...nums.slice(0, 2)));
  return [lo, hi];
}

function subsFrom(r) {
  const vals = { qib: r.qibX, nii: r.niiX, retail: r.retailX, total: r.totalX };
  if (Object.values(vals).some((v) => v === null || v === undefined || Number.isNaN(Number(v)))) return null;
  const out = {};
  for (const [k, v] of Object.entries(vals)) out[k] = Math.round(Number(v) * 100) / 100;
  return out;
}

/** Map one `currentIpos` row (+ joined gmp/subs keyed by the provider's slug). Returns null if unusable. */
export function mapItem(row, gmpBySlug = {}, subsBySlug = {}) {
  const name = String(row?.ipoName || '').trim();
  const band = priceBand(row?.issuePrice);
  if (!name || !band) return null;
  const key = row.slug || slugify(name);
  const open = isoDate(row.openDate); const close = isoDate(row.closeDate);
  const allot = isoDate(row.allotmentDate); const list = isoDate(row.listingDate);
  if (!(open && close && allot && list)) return null;
  if (!(open <= close && close <= allot && allot <= list)) return null;
  const lot = parseInt(row.lotSize, 10);
  if (!(lot > 0)) return null;
  const slug = slugify(name);
  const mapped = {
    name,
    slug,
    ini: makeIni(name),
    tint: makeTint(key),
    type: String(row.category || '').toLowerCase().includes('sme') ? 'SME' : 'Mainboard',
    exch: row.exchange || 'NSE · BSE',
    priceLow: band[0],
    priceHigh: band[1],
    lot,
    sizeCr: Number(row.issueSizeCr) || 0,
    open, close, allot, list,
    gmp: parseInt(gmpBySlug[key] ?? 0, 10) || 0,
  };
  const subs = subsBySlug[key];
  if (subs) mapped.subs = subs;
  return mapped;
}

/** Split raw actor rows by report type (pure). */
export function splitRows(items) {
  const current = []; const gmpBySlug = {}; const subsBySlug = {};
  for (const r of items) {
    if (!r || typeof r !== 'object') continue;
    if (r.reportType === 'currentIpos') current.push(r);
    else if (r.reportType === 'gmp' && r.slug && r.gmp !== null && r.gmp !== undefined) gmpBySlug[r.slug] = parseInt(r.gmp, 10) || 0;
    else if (r.reportType === 'subscription' && r.slug) { const s = subsFrom(r); if (s) subsBySlug[r.slug] = s; }
  }
  return { current, gmpBySlug, subsBySlug };
}

/** Light sync rows → { gmp: {ourSlug: n}, subs: {ourSlug: {...}} } keyed by slugify(ipoName) (pure). */
export function liveUpdatesFrom(items) {
  const gmp = {}; const subs = {};
  for (const r of items) {
    if (!r || typeof r !== 'object' || !r.ipoName) continue;
    const our = slugify(r.ipoName);
    if (r.reportType === 'gmp' && r.gmp !== null && r.gmp !== undefined) gmp[our] = parseInt(r.gmp, 10) || 0;
    else if (r.reportType === 'subscription') { const s = subsFrom(r); if (s) subs[our] = s; }
  }
  return { gmp, subs };
}

// ---------------------------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------------------------
function apify(env) {
  const token = String(env.APIFY_TOKEN || '').trim();
  const actor = String(env.APIFY_ACTOR_ID || '').trim();
  const category = String(env.APIFY_CATEGORY || '').trim() || 'all';
  const isConfigured = () => Boolean(token && actor);

  async function runActor(reports) {
    if (!isConfigured()) throw new Error(NOT_CONFIGURED);
    const url = new URL(`https://api.apify.com/v2/actors/${encodeURIComponent(actor)}/run-sync-get-dataset-items`);
    url.searchParams.set('format', 'json');
    url.searchParams.set('clean', '1');
    url.searchParams.set('timeout', '240');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 255000);
    try {
      // Token goes in the Authorization header, never the URL.
      const res = await fetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ reports, category }),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`Apify request failed with HTTP ${res.status}`);
      const data = await res.json();
      if (!Array.isArray(data)) throw new Error('Apify dataset response was not a JSON array');
      return data.filter((x) => x && typeof x === 'object');
    } catch (err) {
      if (err.name === 'AbortError') throw new Error('Apify request timed out');
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    name: 'apify',
    isConfigured,
    async fetchCurrentIpos() {
      const { current, gmpBySlug, subsBySlug } = splitRows(await runActor(['currentIpos', 'gmp', 'subscription']));
      return current.map((r) => mapItem(r, gmpBySlug, subsBySlug)).filter(Boolean);
    },
    async fetchLiveUpdates() {
      return liveUpdatesFrom(await runActor(['gmp', 'subscription']));
    },
  };
}

function stub(file = STUB_FILE) {
  const load = () => {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(data.items)) throw new Error('provider fixture must have an "items" array');
    return data.items;
  };
  return {
    name: 'stub',
    isConfigured: () => true,
    async fetchCurrentIpos() {
      const { current, gmpBySlug, subsBySlug } = splitRows(load());
      return current.map((r) => mapItem(r, gmpBySlug, subsBySlug)).filter(Boolean);
    },
    async fetchLiveUpdates() {
      return liveUpdatesFrom(load());
    },
  };
}

export function getProvider(env = process.env) {
  if (env.PROVIDER_STUB === '1' && env.NODE_ENV !== 'production') return stub(env.PROVIDER_STUB_FILE || STUB_FILE);
  return apify(env);
}
