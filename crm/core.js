/* Back office core: API transport for /<CRM_PATH>/api (plan §3), admin UI state, adapters, the
   shell and small shared bits. Copied from the prototype's BACK OFFICE section; the localStorage
   store `S` is replaced by the API. Light palette only (frontend/src/admin/theme.ts). */
import { esc, ic, logoLockup, spinner, request, createCache, fmt } from "/js/kit.js";

/* /<CRM_PATH>/ is the first path segment of this page; the API lives under it. */
export const CRM = location.pathname.split("/").filter(Boolean)[0] || "";
export const API = `/${CRM}/api`;

/* ---------------- render plumbing (set by crm.js) ---------------- */
let renderFn = () => {};
export const onRender = f => { renderFn = f; };
let queued = false;
export function scheduleRender(){ if (queued) return; queued = true; setTimeout(() => { queued = false; renderFn(true); }, 0); }
export const rerender = soft => renderFn(soft);
export const cache = createCache(() => scheduleRender());

/* ---------------- UI state (same keys as the prototype's UI object) ---------------- */
export const UI = {
  me:null, known:false, csrf:null,
  alog:{ step:"cred", err:"", email:"", busy:false }, lockedUntil:0,
  aipoQ:"", aipoStatus:"all", aipoType:"all", aipoPage:0,
  gmpErr:{}, gmpBusy:{}, editErr:{}, editDraft:null, saving:false, uploading:false,
  pushErr:{}, pushTarget:"all", pushIpo:null, pushDraft:null, pushBusy:false,
  syncing:false, auditAct:"", auditSeen:new Set(), lastRoute:"", focus:false,
};

/* ---------------- transport ---------------- */
export async function loadMe(){
  try {
    const { data } = await request(`${API}/me`);
    UI.me = data ? { email: data.email || "" } : null; UI.csrf = (data && data.csrf) || null;
  } catch (e){
    if (e.status === 401 || e.status === 403 || e.status === 404){ UI.me = null; UI.csrf = null; }
    else { UI.known = true; throw e; }
  }
  UI.known = true;
  return UI.me;
}
/* aapi("/ipos", {method, body, raw, headers}). 401 → back to sign in. 403 on a write → refresh the
   CSRF token once and retry. Errors are kit ApiError {message, status, fields, offline, data}. */
export async function aapi(path, opts = {}){
  const method = opts.method || "GET", headers = { ...(opts.headers || {}) };
  if (method !== "GET" && UI.csrf) headers["X-CSRF-Token"] = UI.csrf;
  try {
    const { data } = await request(API + path, { method, body: opts.body, headers, raw: opts.raw });
    return data;
  } catch (e){
    if (e.status === 401 && !opts.auth){ UI.me = null; UI.csrf = null; cache.clear(); if (!location.hash.startsWith("#/login")) location.hash = "#/login"; }
    if (e.status === 403 && method !== "GET" && !opts._retried && !opts.auth){ await loadMe().catch(() => {}); return aapi(path, { ...opts, _retried:true }); }
    throw e;
  }
}

/* ---------------- adapters (server JSON → the prototype's field names) ---------------- */
const num = (v, d = 0) => v === null || v === undefined || v === "" || isNaN(Number(v)) ? d : Number(v);
const numOrNull = v => v === null || v === undefined || v === "" || isNaN(Number(v)) ? null : Number(v);
const list = (d, ...keys) => Array.isArray(d) ? d : (d && keys.map(k => d[k]).find(Array.isArray)) || [];
export const AD = {
  ipo(r){
    const L = r.locks || {};
    const subs = r.subs || null;
    return { ...r, id: r.id, slug: r.slug || r.id, name: r.name || "", ini: r.ini || "", tint: num(r.tint, 1) || 1, type: r.type || "", exch: r.exch || "",
      priceLow: num(r.priceLow), priceHigh: num(r.priceHigh), lot: num(r.lot), sizeCr: numOrNull(r.sizeCr), gmp: num(r.gmp), gmpPct: num(r.gmpPct),
      open: r.open, close: r.close, allot: r.allot, list: r.list,
      openLabel: r.openLabel || (r.open ? fmt(r.open) : ""), closeLabel: r.closeLabel || (r.close ? fmt(r.close) : ""),
      status: r.status || "upcoming", subs, subsTotal: numOrNull(r.subsTotal ?? (subs ? subs.total : null)),
      gmpHistory: (r.gmpHistory || []).map(Number), listingPrice: numOrNull(r.listingPrice),
      leadManagers: r.leadManagers || "", registrar: r.registrar || "", about: r.about || "",
      logo: r.logo || null, logoUrl: r.logoUrl || (r.logo ? `/logo/${r.logo}` : null),
      locks: { gmp: !!(L.gmp ?? r.lockGmp), subs: !!(L.subs ?? r.lockSubs), dates: !!(L.dates ?? r.lockDates) },
      updatedAt: r.updatedAt || r.lastSyncedAt || null };
  },
  ipos: d => list(d, "ipos", "items").map(AD.ipo),
  log: l => ({ ts: l.ts || l.at, source: l.source || "", trigger: l.trigger || "", mode: l.mode || "", status: l.status || "error",
    fetched: num(l.fetched), added: num(l.added), updated: num(l.updated), skippedLocked: num(l.skippedLocked), ms: num(l.durationMs ?? l.ms), message: l.message || "" }),
  sync(d){ d = d || {}; const p = d.provider || {};
    return { provider: { name: p.name || "Apify", configured: !!p.configured, schedule: typeof p.schedule === "string" ? p.schedule : null, sources: Array.isArray(p.sources) ? p.sources : [] },
      lastSync: d.lastSync && typeof d.lastSync === "object" ? d.lastSync.at : d.lastSync || null, logs: list(d.logs).map(AD.log) }; },
  /* GET /push: an array of messages, or {messages, delivery:{enabled, subscribed, watchers?:{ipoId:n}}} (P6) */
  push(d){
    const dl = (d && !Array.isArray(d) && (d.delivery || d.webpush)) || null;
    return { delivery: dl ? { on: !!(dl.enabled ?? dl.on), subscribed: num(dl.subscribed), watchers: dl.watchers || null } : { on:false, subscribed:0, watchers:null },
      messages: list(d, "messages", "items").map(m => ({ ...m, target: m.target || "all",
        ipoId: m.ipoId || (String(m.target || "").startsWith("ipo:") ? String(m.target).slice(4) : null),
        at: m.createdAt || m.sentAt || m.at, scheduledAt: m.scheduledAt || null, delivered: numOrNull(m.delivered), failed: numOrNull(m.failed) })) };
  },
  users: d => list(d, "users", "items").map(u => ({ id: u.deviceId || u.id || "", member: u.phoneMasked ? String(u.phoneMasked).replace(/^\+91\s*/, "") : null,
    watch: num(u.watchlist ?? u.watch), pans: num(u.pans), last: u.lastSeen || u.lastSeenAt || null })),
  audit: d => list(d, "entries", "items", "audit").map(e => ({ ts: e.ts, actor: e.actor || "", action: e.action || "", target: e.target || "", detail: e.detail || "" })),
  dash(d){ d = d || {}; const c = d.counts || {};
    return { open: num(c.open), upcoming: num(c.upcoming), closed: num(c.closed), listed: num(c.listed), total: num(d.total, num(c.open)+num(c.upcoming)+num(c.closed)+num(c.listed)),
      devices: num(d.devices), members: num(d.members), todaysAlerts: num(d.todaysAlerts), lastSync: d.lastSync && typeof d.lastSync === "object" ? d.lastSync.at : d.lastSync || null }; },
};

/* ---------------- resources ---------------- */
export const R = {
  dash: () => cache.need("dash", async () => AD.dash(await aapi("/dashboard"))),
  ipos: () => cache.need("ipos", async () => AD.ipos(await aapi("/ipos"))),
  ipo: id => cache.need("ipo:" + id, async () => AD.ipo(await aapi(`/ipos/${encodeURIComponent(id)}`))),
  sync: () => cache.need("sync", async () => AD.sync(await aapi("/sync"))),
  push: () => cache.need("push", async () => AD.push(await aapi("/push"))),
  users: () => cache.need("users", async () => AD.users(await aapi("/users"))),
  audit: act => cache.need("audit:" + act, async () => { const rows = AD.audit(await aapi(`/audit${act ? `?action=${encodeURIComponent(act)}` : ""}`)); rows.forEach(e => UI.auditSeen.add(e.action)); return rows; }),
};
/* after a write, the affected lists reload the next time they are shown */
export function invalidate(...keys){ for (const k of keys) cache.clear(k); }

/* ---------------- shell (copied) ---------------- */
const AN = [["","Dashboard","dash"],["/ipos","IPOs","layers"],["/gmp","GMP update","trend"],["/sync","Data sync","refresh"],["/integrations","Integrations","link"],["/push","Push","bell"],["/users","Users","users"],["/audit","Audit log","fileClock"]];
/* Extra nav groups registered by add-on modules (work item 15: partners & offers). */
let extraNav = () => "";
export const setExtraNav = fn => { extraNav = fn; };
export function ashell(sub, title, body){
  const on = r => r === "" ? sub === "/" : sub.startsWith(r);
  return `<div class="adm ashell"><nav class="aside" aria-label="Back office"><div class="row" style="gap:10px;padding:0 6px">${logoLockup("sm")}<span class="atag">Admin</span></div>
    <div class="anavs" style="display:flex;flex-direction:column;gap:4px;margin-top:10px">${AN.map(([r,l,icn])=>`<a class="anav" href="#${r||"/"}" data-testid="admin-nav-${l}" ${on(r)?'aria-current="page"':""}>${ic(icn,20)}<span>${l}</span></a>`).join("")}${extraNav(sub)}</div>
    <div class="aspacer" style="flex:1"></div>${UI.me&&UI.me.email?`<span class="w6 muted ell aspacer" style="font-size:12px;padding:0 14px 8px;display:block">${esc(UI.me.email)}</span>`:""}<button class="anav" style="color:var(--down)" data-act="aLogout" data-testid="admin-logout">${ic("logout",18,"var(--down)")}<span>Sign out</span></button></nav>
    <div class="f1" style="min-width:0"><header class="atop"><h1 tabindex="-1" style="font-size:22px;font-weight:800">${esc(title)}</h1></header><main id="main" tabindex="-1" class="abody">${body}</main></div></div>`;
}
export const STT = {open:["upSoft","up"],upcoming:["blueSoft","blue"],closed:["warnSoft","warn"],listed:["brandSoft","brandInk"]};
/* Loading: skeletons in the shape of the screen ("table" rows, dashboard "stats", edit "form"). */
const sk = (w, h, r=6) => `<span class="skel" aria-hidden="true" style="width:${typeof w==="number"?w+"px":w};height:${h}px;border-radius:${r}px"></span>`;
export function aLoading(kind = "table"){
  let inner;
  if (kind === "stats") inner = [0,1].map(() => `<div style="display:flex;gap:16px;margin:8px 0 20px;flex-wrap:wrap">${[0,1,2,3].map(() => `<div class="acard" style="flex:1;min-width:180px;padding:20px;display:flex;flex-direction:column;gap:10px">${sk(56,28)}${sk("60%",12)}</div>`).join("")}</div>`).join("");
  else if (kind === "form") inner = [0,1,2].map(() => `<div class="acard" style="padding:20px;margin-bottom:16px">${sk(120,16)}<div class="arow" style="margin-top:16px">${[0,1,2].map(() => `<div style="display:flex;flex-direction:column;gap:8px">${sk("40%",10)}${sk("100%",44,10)}</div>`).join("")}</div></div>`).join("");
  else inner = `<div class="acard" style="overflow:hidden"><div class="athead">${sk("30%",10)}</div>${Array.from({length:6}, () => `<div class="atr">${sk("28%",13)}<span style="flex:1"></span>${sk("14%",13)}${sk("12%",22,999)}${sk("16%",13)}</div>`).join("")}</div>`;
  return `<div role="status" aria-busy="true"><span class="sr">Loading…</span>${inner}</div>`;
}
export const aError = what => `<div class="acard" role="alert" data-testid="error-card" style="padding:24px;text-align:center"><p class="atd" style="color:var(--down)">Couldn't load ${what}.</p><button class="abtn" style="height:40px;margin-top:12px;font-size:13px" data-act="retry" data-testid="retry-btn">Retry</button></div>`;
/* "loading" | "error" | "ok" | "notfound" for one cache entry */
export const st = e => !e ? "loading" : e.s === "notfound" ? "notfound" : e.s === "error" ? "error" : e.s === "ok" ? "ok" : "loading";
