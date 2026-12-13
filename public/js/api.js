/* Transport + adapters for the public API (docs/plans/12.md §3).
   - X-Device-Id (uuid v4, kept in localStorage) on every /api/me/*, /api/auth/* and /api/allotment/* call
   - X-CSRF-Token on every non-GET (value from GET /api/auth/me; refreshed once on a 403)
   - errors arrive as ApiError {message, status, fields, offline}
   The adapters below are the one place to fix a field-name mismatch with the backend. */
import { request, fmt } from "./kit.js";

const DEVICE_KEY = "ipo.deviceId";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function uuid4(){
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  const h = [...b].map(x => x.toString(16).padStart(2,"0")).join("");
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}
export function deviceId(){
  let id = null; try { id = localStorage.getItem(DEVICE_KEY); } catch {}
  if (!id || !UUID.test(id)){ id = uuid4(); try { localStorage.setItem(DEVICE_KEY, id); } catch {} }
  return id;
}

let csrf = null;
export const setCsrf = v => { csrf = v || null; };
const withDevice = p => /^\/api\/(me|auth|allotment)(\/|$|\?)/.test(p);

export async function refreshCsrf(){
  try { const { data } = await request("/api/auth/me", { headers:{ "X-Device-Id": deviceId() } }); csrf = (data && data.csrf) || null; return data; }
  catch { return null; }
}

/* P5: remember when IPO data was last fetched. The service worker adds X-SW-Cached-At (ms) when it
   answers from its cache, so an offline answer keeps the original time. */
export const SAVED_AT_KEY = "ipo.savedAt";
function noteSaved(path, res){
  if (!/^\/api\/(ipos|calendar|alerts)/.test(path)) return;
  const c = Number(res.headers.get("X-SW-Cached-At")) || Date.now();
  try { localStorage.setItem(SAVED_AT_KEY, String(c)); } catch {}
}

export async function api(path, opts = {}){
  const method = opts.method || "GET", headers = { ...(opts.headers || {}) };
  if (withDevice(path)) headers["X-Device-Id"] = deviceId();
  if (method !== "GET"){ if (!csrf) await refreshCsrf(); if (csrf) headers["X-CSRF-Token"] = csrf; }
  try {
    const { data, res } = await request(path, { method, body: opts.body, headers });
    if (method === "GET") noteSaved(path, res);
    return data;
  } catch (e){
    if (e.status === 403 && method !== "GET" && !opts._retried){ await refreshCsrf(); return api(path, { ...opts, _retried:true }); }
    throw e;
  }
}

/* ---------------- adapters (server JSON → the field names the copied screens use) ---------------- */
const num = (v, d = 0) => v === null || v === undefined || v === "" || isNaN(Number(v)) ? d : Number(v);
const numOrNull = v => v === null || v === undefined || v === "" || isNaN(Number(v)) ? null : Number(v);
export const A = {
  /* IpoSummary */
  ipo(r){
    return { ...r,
      id: r.id, slug: r.slug || r.id, name: r.name || "", ini: r.ini || "", tint: num(r.tint, 1) || 1, type: r.type, exch: r.exch || "",
      priceLow: num(r.priceLow), priceHigh: num(r.priceHigh), lot: num(r.lot), sizeCr: num(r.sizeCr), gmp: num(r.gmp), gmpPct: num(r.gmpPct),
      open: r.open, close: r.close, allot: r.allot, list: r.list,
      openLabel: r.openLabel || (r.open ? fmt(r.open) : ""), closeLabel: r.closeLabel || (r.close ? fmt(r.close) : ""),
      allotLabel: r.allotLabel || (r.allot ? fmt(r.allot) : ""), listLabel: r.listLabel || (r.list ? fmt(r.list) : ""),
      listingPrice: numOrNull(r.listingPrice), listingGainPct: numOrNull(r.listingGainPct),
      status: r.status, note: r.note || "", subsTotal: numOrNull(r.subsTotal ?? (r.subs ? r.subs.total : null)), logoUrl: r.logoUrl || null };
  },
  /* IpoDetail = summary + gmpHistory, subs, leadManagers, registrar, about, timeline[4], minInvestment, allotPassed */
  detail(r, today){
    const i = A.ipo(r);
    return { ...i, gmpHistory: (r.gmpHistory || []).map(Number), subs: r.subs || null,
      leadManagers: r.leadManagers || "", registrar: r.registrar || "", about: r.about || "",
      minInvestment: num(r.minInvestment, i.priceHigh * i.lot),
      allotPassed: r.allotPassed ?? (i.allot ? i.allot <= today : false),
      timeline: (r.timeline || []).map(s => ({ label: s.label, date: s.date, state: s.state, dateLabel: s.dateLabel || fmt(s.date), isToday: s.date === today })) };
  },
  /* {theme, alertOpen, alertAllot, alertListing, broker} */
  settings(r){
    r = r || {};
    return { theme: ["light","dark","system"].includes(r.theme) ? r.theme : "system",
      alertOpen: r.alertOpen !== false, alertAllot: r.alertAllot !== false, alertListing: r.alertListing !== false, broker: r.broker ?? null };
  },
  /* {today, alerts:[{id, kind, slug, title, body, time}]} — ipoId is optional (allotment links accept a slug too) */
  alert: a => ({ ...a, ipoId: a.ipoId || a.slug }),
  /* calendar event {date, day, kind: Opens|Closes|Allotment|Listing, slug, name, ini, tint, type, priceLow, priceHigh} */
  event: e => ({ ...e, day: num(e.day, Number(String(e.date).slice(8))), tint: num(e.tint, 1) || 1, priceLow: num(e.priceLow), priceHigh: num(e.priceHigh) }),
  /* PAN [{id, nickname, masked}] */
  pans: d => (Array.isArray(d) ? d : (d && (d.pans || d.items)) || []).map(p => ({ id: p.id, nickname: p.nickname || "", masked: p.masked || p.panMasked || "" })),
  /* /api/config: brokers as [key, name, ini, tint] (an optional 5th item is a hand-off URL) */
  config(d){
    d = d || {};
    return { ...d, otpLength: num(d.otpLength, 4) || 4, features: d.features || {}, vapidPublicKey: d.vapidPublicKey || null,
      brokers: Array.isArray(d.brokers) && d.brokers.length ? d.brokers.map(b => Array.isArray(b) ? b : [b.key, b.name, b.ini, b.tint, b.url]) : null };
  },
};
