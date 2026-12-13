/* IPO Saathi PWA entry: History router, rendering, focus management and every user action.
   Ported from the prototype's router + ACT/FORMS tables (design/prototypes/12/index.html), with the
   localStorage store replaced by the API in docs/plans/12.md §3. */
import { toast, confirmDlg, setHTML, OFFLINE_MSG } from "./js/kit.js";
import { api, A as AD, setCsrf } from "./js/api.js";
import { UI, R, cache, onRender, settings, setSettingsLocal, member, watchSet, isWatched, reminderSet,
  reloadOwnerData, LS, isIOS, isStandalone, allIpos, brokers, config } from "./js/store.js";
import { starSvg, darkOn, bp, ipoCols } from "./js/ui.js";
import { home, ipos, detail, search, searchResults, calendar, alerts, watchlist, allotment, profile, login, legal, notFound, resetMeta, crashScreen } from "./js/screens.js";
import { openSheet, closeSheet, ensureNotif, bidSheet, installSheet, offlineGuard } from "./js/sheets.js";
import { requestPermission, notifPermission, pushAvailable, unsubscribe, syncSubscription } from "./js/push.js";
import { rewardsScreen, payoutScreen, brokerScreen, makeActions, clearPartnerData, linkRefAfterSignIn, captureRef, refCode } from "./js/partners-ui.js";   /* work item 15 */

const TITLE = "IPO Saathi — Indian IPO tracker: GMP, allotment & calendar";
const freshAllot = () => ({ sel:null, res:null, summary:null, form:false, err:"", errField:null, checking:false, saving:false });
UI.allot = freshAllot();

/* =====================================================================
   Router (History API). The server returns index.html for every app path.
   ===================================================================== */
function parse(){
  const path = location.pathname.replace(/\/+$/, "") || "/";
  return { path, q: Object.fromEntries(new URLSearchParams(location.search)) };
}
let depth = (history.state && history.state.i) || 0;
if (!history.state) history.replaceState({ i: 0 }, "");
export function go(href, replace = false){
  const u = new URL(href, location.origin);
  if (u.origin !== location.origin){ location.href = href; return; }
  if (replace) history.replaceState({ i: depth }, "", u.pathname + u.search + u.hash);
  else history.pushState({ i: ++depth }, "", u.pathname + u.search + u.hash);
  render();
}
/* Only same-origin, non-file paths are app routes (keeps /logo/*, /api/* and downloads native). */
const isAppHref = u => u.origin === location.origin && !/^\/(api|logo|fonts|icons|js)\//.test(u.pathname) && !/\.[a-z0-9]+$/i.test(u.pathname);
const safeNext = n => (typeof n === "string" && /^\/(?!\/)/.test(n) && !n.startsWith("/\\")) ? n : null;

function screenFor(path, q){
  const seg = path.split("/").filter(Boolean);
  if (path === "/") return home();
  if (path === "/ipos") return ipos(q);
  if (seg[0] === "ipo" && seg[1] && seg.length === 2) return detail(decodeURIComponent(seg[1]), q);
  if (path === "/search") return search(q);
  if (path === "/calendar") return calendar(q);
  if (path === "/alerts") return alerts();
  if (path === "/watchlist") return watchlist();
  if (path === "/allotment") return allotment(q);
  if (path === "/profile") return profile();
  if (path === "/login") return login(q);
  if (path === "/privacy" || path === "/terms") return legal(path.slice(1));
  if (path === "/rewards") return rewardsScreen();
  if (path === "/payout-details") return payoutScreen();
  if (path === "/broker") return brokerScreen();
  return notFound();
}

/* =====================================================================
   Render. Async data arrivals re-render "soft": focus, caret and typed values are kept.
   ===================================================================== */
function applyTheme(){
  const t = settings().theme;
  const sys = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  document.documentElement.dataset.theme = t === "light" || t === "dark" ? t : sys;
}
function focusSelector(el){
  if (!el || el === document.body) return null;
  if (el.id) return "#" + CSS.escape(el.id);
  const d = el.dataset || {};
  if (d.act){ let s = `[data-act="${CSS.escape(d.act)}"]`; for (const k of ["id","k","v","d","m"]) if (d[k] !== undefined) s += `[data-${k}="${CSS.escape(d[k])}"]`; return s; }
  if (el.matches && el.matches("a[href]")) return `a[href="${CSS.escape(el.getAttribute("href"))}"]`;
  if (el.matches && el.matches("h1[tabindex]")) return "h1[tabindex]";   /* page heading: skeleton → data keeps focus */
  return null;
}
function snapshot(root, withInputs){
  const a = document.activeElement, inside = a && root.contains(a);
  const snap = { sel: inside ? focusSelector(a) : null, caret: null, values: {} };
  if (inside && typeof a.selectionStart === "number") { try { snap.caret = [a.selectionStart, a.selectionEnd]; } catch {} }
  if (withInputs) root.querySelectorAll("input[id], textarea[id]").forEach(el => { if (!["file","checkbox","radio","hidden"].includes(el.type)) snap.values[el.id] = el.value; });
  return snap;
}
function restore(snap){
  for (const [id, v] of Object.entries(snap.values)){ const el = document.getElementById(id); if (el && el.value !== v) el.value = v; }
  if (!snap.sel) return;
  const el = document.querySelector(snap.sel);
  if (el){ el.focus({ preventScroll:true }); if (snap.caret && typeof el.setSelectionRange === "function") { try { el.setSelectionRange(snap.caret[0], snap.caret[1]); } catch {} } }
}
let firstRender = true, pendingFocus = false;
function render(soft = false){
  applyTheme();
  const { path, q } = parse();
  const key = path + location.search;
  let navigated = false;
  if (key !== UI.lastPath){
    const samePage = UI.lastPath.split("?")[0] === path;
    if (!samePage){
      navigated = true;
      if (!firstRender) scrollTo(0, 0);
      document.title = TITLE; resetMeta();
      pendingFocus = !firstRender;
      if (path !== "/search") UI.searchQ = "";
      if (path !== "/login" && UI.login.loading) UI.login.loading = false;
      if (sheetOpen()) closeSheet();
    }
    UI.lastPath = key;
  }
  const app = document.getElementById("app");
  const snap = navigated ? null : snapshot(app, soft);
  /* error-boundary.tsx: a screen that throws shows a reload screen instead of a blank app */
  let html, crashed = false;
  try { html = screenFor(path, q); } catch (err){ console.error("[render] crash:", err); html = crashScreen(); crashed = true; }
  setHTML(app, html);
  if (crashed){ const h = app.querySelector("h1"); if (h) h.focus({ preventScroll:true }); firstRender = false; return; }
  if (snap) restore(snap);
  if (pendingFocus){
    const h1 = app.querySelector("h1[tabindex]");
    const a = document.activeElement;
    if (h1){ pendingFocus = false; if (!a || a === document.body || a.id === "main" || !document.contains(a)) h1.focus({ preventScroll:true }); }
  }
  if (path === "/search" && !UI.searchFocused){ UI.searchFocused = true; const s = document.getElementById("sq"); if (s){ s.focus(); s.setSelectionRange(s.value.length, s.value.length); } }
  if (path !== "/search") UI.searchFocused = false;
  if (!UI.pushSynced && pushAvailable() && notifPermission() === "granted"){ UI.pushSynced = true; syncSubscription().catch(() => {}); }
  firstRender = false;
}
const sheetOpen = () => document.getElementById("sheet").open;
onRender(() => render(true));

/* =====================================================================
   Data writes (optimistic, reverted with a toast on failure)
   ===================================================================== */
async function setWatched(id, on){
  const s = new Set(watchSet()); on ? s.add(id) : s.delete(id); cache.set("watch", s);
  try { await api(`/api/me/watchlist/${encodeURIComponent(id)}`, { method: on ? "PUT" : "DELETE" }); }
  catch (e){ const r = new Set(watchSet()); on ? r.delete(id) : r.add(id); cache.set("watch", r); render(); toast(e.message, 96); throw e; }
}
/* Reminders are phase 2 (P3). If the server has no reminder routes yet (404), the reminder is kept
   for this session only and still shows as an in-app alert via the watchlist. */
async function setReminder(id, on){
  const s = new Set(reminderSet()); on ? s.add(id) : s.delete(id); cache.set("reminders", s);
  try { await api(`/api/me/reminders/${encodeURIComponent(id)}`, { method: on ? "PUT" : "DELETE" }); }
  catch (e){ if (e.status === 404 || e.status === 405) return; const r = new Set(reminderSet()); on ? r.delete(id) : r.add(id); cache.set("reminders", r); render(); toast(e.message, 96); throw e; }
}
/* Settings (AC 13): applied at once, saved to the server. A theme change stays on this device even
   if the save fails (it is cached locally); alert switches are reverted. */
async function saveSettings(patch){
  const prev = settings(), next = { ...prev, ...patch };
  setSettingsLocal(next); render();
  try {
    const s = AD.settings(await api("/api/me/settings", { method:"PUT", body: patch }));
    setSettingsLocal({ ...s, broker: s.broker ?? next.broker });
    applyTheme();
  } catch (e){
    if (!("theme" in patch)) setSettingsLocal(prev);
    render(); toast(e.message, 120);
  }
}
/* P1: remember the broker. Phase 1 servers may not accept the key yet — that is not an error for the user. */
function saveBroker(key){
  setSettingsLocal({ ...settings(), broker: key });
  api("/api/me/settings", { method:"PUT", body:{ broker: key } }).catch(() => {});
}
function ipoById(id){
  for (const k of cache.keys()) if (k.startsWith("ipo:")){ const e = cache.peek(k); if (e && e.d && e.d.id === id) return e.d; }
  return allIpos().find(x => x.id === id) || null;
}
function afterAuthChange(){
  setCsrf(null);
  cache.clear("me"); cache.clear("pans");
  clearPartnerData();   /* work item 15: offers depend on the customer's broker */
  R.me(); reloadOwnerData();
  UI.pushSynced = false;
  render();
}
const focusSoon = sel => { const el = document.querySelector(sel); if (el) el.focus(); };
const normPhone = raw => raw.replace(/[\s-]/g, "").replace(/^\+?91(?=\d{10}$)/, "").replace(/^0(?=\d{10}$)/, "");

/* =====================================================================
   Actions (data-act)
   ===================================================================== */
function alertSwitch(key, act){
  const on = !settings()[key];
  saveSettings({ [key]: on });
  const refocus = () => focusSoon(`[data-act=${act}]`);
  if (on && pushAvailable() && notifPermission() === "default") ensureNotif("Alerts reach you even when IPO Saathi is closed.", () => { render(); refocus(); });
  else refocus();
}
const ACT = {
  go(el){ go(el.dataset.href); },
  back(){ if (history.state && history.state.i > 0) history.back(); else go("/"); },
  retry(){ if (offlineGuard()) return; cache.retryFailed(); render(); },
  reload(){ location.reload(); },
  async star(el){
    const id = el.dataset.id, on = !isWatched(id);
    const p = parse().path;
    toast(on ? "Added to watchlist. We'll alert you on key dates." : "Removed from watchlist");   /* src/components/star.ts */
    const run = setWatched(id, on).catch(() => {});
    if (p === "/watchlist" || p.startsWith("/ipo/") || p === "/profile"){ render(); return run; }
    document.querySelectorAll(`[data-star="${CSS.escape(id)}"]`).forEach(b => { b.setAttribute("aria-pressed", on); b.setAttribute("aria-label", `${on ? "Remove from" : "Add to"} watchlist`); setHTML(b, starSvg(on, Number(b.dataset.size) || 22)); });
    return run;
  },
  ipof(el){
    const { path, q } = parse(); q[el.dataset.k] = el.dataset.v;
    if (q[el.dataset.k] === "all" || q[el.dataset.k] === "date") delete q[el.dataset.k];
    const qs = new URLSearchParams(q).toString();
    history.replaceState({ i: depth }, "", `${path}${qs ? "?" + qs : ""}`); render();
  },
  clearf(){ history.replaceState({ i: depth }, "", "/ipos"); render(); focusSoon("[data-act=ipof]"); },
  view(el){ UI.view = el.dataset.v; render(); },
  calcCat(el){ UI.calc = { id: el.dataset.id, cat: el.dataset.v, lots: null }; render(); focusSoon(`[data-act=calcCat][data-v="${el.dataset.v}"]`); },
  calcLots(el){
    const step = Number(el.dataset.v), cur = Number(el.dataset.cur) || 0;
    UI.calc = { id: el.dataset.id, cat: el.dataset.cat || "retail", lots: Math.max(1, cur + step) }; render();
    const same = document.querySelector(`[data-act=calcLots][data-v="${el.dataset.v}"]:not([disabled])`);
    focusSoon(same ? `[data-act=calcLots][data-v="${el.dataset.v}"]` : `[data-act=calcLots]:not([disabled])`);
  },
  dtab(el){ const { path } = parse(); history.replaceState({ i: depth }, "", `${path}?tab=${encodeURIComponent(el.dataset.v)}`); render(); focusSoon("#tab-" + el.dataset.v); },
  cta(el){
    const i = ipoById(el.dataset.id), k = el.dataset.k; if (!i) return;
    if (k === "apply"){ UI.bid = { ipo:i, lots:1, broker: settings().broker || null, step:1, err:"" }; bidSheet(); }
    if (k === "remind") ensureNotif(`Get an alert when ${i.name} opens on ${i.openLabel}.`, async ok => {
      try {
        if (!isWatched(i.id)) await setWatched(i.id, true);
        await setReminder(i.id, true);
      } catch { return; }
      render(); focusSoon(`[data-act=cta][data-id="${CSS.escape(i.id)}"]`);
      toast(ok ? `Done. We'll alert you when bidding opens on ${i.openLabel}.` : `Saved. You'll see it in Alerts on ${i.openLabel}.`, 96);
    });
    if (k === "unremind"){ setReminder(i.id, false).then(() => toast("Reminder removed.", 96), () => {}); render(); focusSoon(`[data-act=cta][data-id="${CSS.escape(i.id)}"]`); }
    if (k === "allot") toast(`Allotment is expected on ${i.allotLabel}.`, 96);
  },
  /* rev 2 sheets */
  sheetClose(){ closeSheet(); },
  askNotif(){ ensureNotif("Get IPO alerts on this device.", ok => { render(); if (ok) toast("Notifications are on.", 120); }); },
  async notifYes(){
    const f = UI.afterNotif; UI.afterNotif = null;   /* taken before close, so the close event doesn't answer "no" */
    const p = requestPermission();                  /* must start inside the click (user gesture) */
    closeSheet();
    const r = await p;
    if (f) f(r === "granted");
    if (r === "denied") toast("Notifications were blocked by the browser.", 120);
    render();
  },
  notifNo(){ const f = UI.afterNotif; UI.afterNotif = null; closeSheet(); if (f) f(false); },
  bidLots(el){ UI.bid.lots += Number(el.dataset.v); bidSheet(); focusSoon(`#sheet [data-act=bidLots][data-v="${el.dataset.v}"]:not([disabled])`); },
  bidBroker(el){ UI.bid.broker = el.dataset.v; UI.bid.err = ""; bidSheet(); focusSoon(`#sheet [data-act=bidBroker][data-v="${CSS.escape(el.dataset.v)}"]`); },
  bidNext(){
    if (!UI.bid.broker){ UI.bid.err = "Choose a broker to continue."; bidSheet(); focusSoon("#sheet [data-act=bidBroker]"); return; }
    UI.bid.step = 2; bidSheet();
  },
  bidBack(){ UI.bid.step = 1; bidSheet(); },
  bidGo(){
    if (offlineGuard()) return;
    const B = UI.bid, i = B.ipo, br = brokers().find(b => b[0] === B.broker) || [B.broker, B.broker];
    if (!isWatched(i.id)) setWatched(i.id, true).catch(() => {});
    saveBroker(B.broker);
    closeSheet(); render();
    toast(`Opening ${br[1]}… Approve the UPI mandate by 5 PM on ${i.closeLabel}.`, 96);
    if (br[4] && /^https:\/\//.test(br[4])) window.open(br[4], "_blank", "noopener");
  },
  async installYes(){
    const p = UI.installPrompt; closeSheet();
    if (!p) return;
    UI.installPrompt = null;
    try {
      p.prompt();
      const c = await p.userChoice;
      if (c && c.outcome === "accepted"){ LS.set("ipo.installed", "1"); toast("IPO Saathi installed. Open it from your home screen.", 96); }
    } catch {}
    render();
  },
  install(){ installSheet(); },
  dismissApp(){ LS.set("ipo.getappDismissed", "1"); render(); focusSoon("#main"); },
  calday(el){ UI.calSel[el.dataset.m] = Number(el.dataset.d); render(); focusSoon(`[data-act=calday][data-d="${el.dataset.d}"]`); },
  toggleDark(){ saveSettings({ theme: darkOn() ? "light" : "dark" }); focusSoon("[data-act=toggleDark]"); },
  setOpen(){ alertSwitch("alertOpen", "setOpen"); },
  setAllot(){ alertSwitch("alertAllot", "setAllot"); },
  setList(){ alertSwitch("alertListing", "setList"); },
  signOut(){
    confirmDlg("Sign out?", "You can sign back in anytime with your number.", "Sign out", async () => {
      try { await api("/api/auth/logout", { method:"POST" }); }
      catch (e){ if (e.status !== 401){ toast(e.message, 120); return; } }
      UI.allot = freshAllot(); afterAuthChange(); toast("Signed out", 120);
    });
  },
  deleteData(){
    const m = member();
    const who = m ? `+91 ${String(m.phoneMasked || "").replace(/^\+91\s*/, "")}` : "this device";
    confirmDlg("Delete my data?", `This permanently removes ${m ? `the account ${who}, its` : "this device's"} saved PANs, watchlist and settings. This cannot be undone.`, "Delete", async () => {
      if (offlineGuard()) return;
      try {
        await unsubscribe();
        if (m) await api("/api/auth/me", { method:"DELETE" });            /* AC 14: account + this user's device rows */
        else {
          await Promise.all([...watchSet()].map(id => api(`/api/me/watchlist/${encodeURIComponent(id)}`, { method:"DELETE" })));
          await Promise.all([...reminderSet()].map(id => api(`/api/me/reminders/${encodeURIComponent(id)}`, { method:"DELETE" }).catch(() => {})));
          await api("/api/me/settings", { method:"PUT", body:{ theme:"system", alertOpen:true, alertAllot:true, alertListing:true } });
          api("/api/me/settings", { method:"PUT", body:{ broker:null } }).catch(() => {});
        }
      } catch (e){ toast(e.message, 140); return; }
      LS.set("ipo.settings", null); LS.set("ipo.theme", null);
      cache.set("watch", new Set()); cache.set("reminders", new Set());
      UI.allot = freshAllot(); afterAuthChange(); toast("Your data has been deleted", 140);
    });
  },
  changeNum(){ UI.login = { step:"phone", phone: UI.login.phone }; render(); focusSoon("#lp"); },
  allotSel(el){ UI.allot.sel = el.dataset.id; UI.allot.res = null; UI.allot.summary = null; render(); },
  panForm(){ const A = UI.allot; A.form = !A.form; A.err = ""; A.errField = null; render(); if (A.form) focusSoon("#pn"); },
  rmPan(el){
    const id = el.dataset.id, list = (cache.peek("pans") && cache.peek("pans").d) || [], p = list.find(x => x.id === id); if (!p) return;
    confirmDlg("Remove this PAN?", `${p.nickname}'s PAN (${p.masked}) will be removed from your account. You can add it again later.`, "Remove", async () => {
      if (offlineGuard()) return;
      try { await api(`/api/me/pans/${encodeURIComponent(id)}`, { method:"DELETE" }); }
      catch (e){ if (e.status !== 404){ toast(e.message); return; } }
      cache.set("pans", ((cache.peek("pans") || {}).d || []).filter(x => x.id !== id));
      if (UI.allot.res) delete UI.allot.res[id];
      render(); toast("PAN removed.");
    });
  },
  async checkAllot(){
    if (offlineGuard()) return;
    const A = UI.allot; A.checking = true; render();
    try {
      const d = await api("/api/allotment/check", { method:"POST", body:{ ipoId: A.sel } });
      const res = {}; (d.results || []).forEach(r => { res[r.panId] = { allotted: !!r.allotted, lots: Number(r.lots) || 0 }; });
      A.res = res;
      A.summary = { count: d.summary && d.summary.allotted !== undefined ? d.summary.allotted : Object.values(res).filter(r => r.allotted).length,
        total: d.summary && d.summary.total !== undefined ? d.summary.total : (d.results || []).length };
    } catch (e){ toast(e.message); }
    A.checking = false; render();
  },
};

/* =====================================================================
   Forms (data-form)
   ===================================================================== */
const FORMS = {
  topsearch(f){ const v = f.q.value.trim(); if (v){ UI.searchQ = v; go(`/search?q=${encodeURIComponent(v)}`); } },
  async phone(f){
    const raw = f.phone.value, d = normPhone(raw);
    UI.login.phone = raw;
    if (!/^[6-9]\d{9}$/.test(d)){ UI.login.phoneErr = "Enter a valid 10-digit mobile number"; render(); focusSoon("#lp"); toast("Enter a valid 10-digit number", 120); return; }
    if (offlineGuard()) return;
    UI.login = { step:"phone", phone:d, loading:true }; render();
    try {
      const r = await api("/api/auth/request-otp", { method:"POST", body:{ phone:d } });
      UI.login = { step:"otp", phone:d, devCode: (r && r.devCode) ? String(r.devCode) : null }; render(); focusSoon("#lc");
      toast(r && r.devCode ? `Test mode: use code ${r.devCode} to continue` : "OTP sent to your phone", 120);   /* login.tsx */
    } catch (e){
      UI.login = { step:"phone", phone:raw, loading:false, phoneErr: (e.fields && e.fields.phone) || e.message }; render(); focusSoon("#lp");
      toast(UI.login.phoneErr, 120);
    }
  },
  async otp(f){
    const c = f.code.value.trim(), L = UI.login, n = config().otpLength;
    if (c.length < n){ L.codeErr = "Enter the code"; render(); focusSoon("#lc"); toast("Enter the code", 120); return; }
    if (offlineGuard()) return;
    L.loading = true; L.codeErr = null; render();
    try {
      const r = await api("/api/auth/verify-otp", { method:"POST", body:{ phone:L.phone, code:c } });
      UI.login = { step:"phone", phone:"" };
      afterAuthChange();
      if (refCode()) waitMe().then(linkRefAfterSignIn).then(() => render(true));   /* work item 15: invite link */
      const merged = (r && r.merged && Number(r.merged.watchlist)) || 0;
      go(safeNext(parse().q.next) || "/profile", true);
      toast(merged ? `Signed in · ${merged} watchlist item${merged > 1 ? "s" : ""} merged` : "Signed in", 120);
    } catch (e){
      L.loading = false; L.codeErr = (e.fields && e.fields.code) || e.message; render(); focusSoon("#lc"); toast(L.codeErr, 120);
    }
  },
  async pan(f){
    const A = UI.allot, nn = f.nickname.value.trim(), p = f.pan.value.trim().toUpperCase();
    const keep = () => { const a = document.getElementById("pn"), b = document.getElementById("pp"); if (a) a.value = nn; if (b) b.value = p; };
    const fail = (msg, field) => { A.err = msg; A.errField = field; A.saving = false; render(); keep(); focusSoon(field === "pan" ? "#pp" : "#pn"); };
    if (!nn) return fail("Nickname is required.", "nickname");
    if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(p)) return fail("PAN should be 5 letters, 4 digits, 1 letter (e.g. ABCDE1234F).", "pan");
    if (offlineGuard()) return;
    A.saving = true; A.err = ""; A.errField = null; render(); keep();
    let r;
    try { r = await api("/api/me/pans", { method:"POST", body:{ nickname:nn, pan:p } }); }
    catch (e){
      if (e.fields && e.fields.nickname) return fail(e.fields.nickname, "nickname");
      if (e.fields && e.fields.pan) return fail(e.fields.pan, "pan");
      if (e.status === 409) return fail(e.message || "This PAN is already saved.", "pan");
      A.saving = false; render(); keep(); toast(e.message); return;
    }
    const added = r && r.id ? AD.pans([r]) : null;
    if (added) cache.set("pans", [...(((cache.peek("pans") || {}).d) || []), ...added]);
    else { cache.clear("pans"); R.pans(); }
    A.saving = false; A.form = false; A.err = ""; A.errField = null; render(); toast("PAN saved.");
  },
};

{ const P = makeActions(() => render(true), go); Object.assign(ACT, P.ACT); Object.assign(FORMS, P.FORMS); }   /* work item 15 */
/* resolves once /api/auth/me has answered (used after sign-in to link an invite) */
function waitMe(){ return new Promise(res => { const t0 = Date.now(); (function poll(){ const e = cache.peek("me"); if ((e && e.s !== "loading" && !e.busy) || Date.now() - t0 > 8000) return res(); setTimeout(poll, 100); })(); }); }

/* =====================================================================
   Event wiring (no inline handlers — CSP)
   ===================================================================== */
document.addEventListener("click", e => {
  if (e.target.closest("#skip")){ e.preventDefault(); const m = document.getElementById("main"); if (m) m.focus(); return; }
  const el = e.target.closest("[data-act]");
  if (el && ACT[el.dataset.act]){ e.preventDefault(); ACT[el.dataset.act](el); return; }
  const row = e.target.closest(".trow[data-href]");
  if (row && !e.target.closest("a,button")){ go(row.dataset.href); return; }
  const a = e.target.closest("a[href]");
  if (a && !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && !a.target && !a.hasAttribute("download")){
    const u = new URL(a.href, location.href);
    if (isAppHref(u)){
      if (u.hash && u.pathname === location.pathname && u.search === location.search) return;
      e.preventDefault(); go(u.pathname + u.search + u.hash);
    }
  }
});
document.addEventListener("submit", e => { const f = e.target.closest("[data-form]"); if (f && FORMS[f.dataset.form]){ e.preventDefault(); FORMS[f.dataset.form](f); } });
document.addEventListener("input", e => {
  const k = e.target.dataset.input; if (!k) return;
  if (k === "search"){
    UI.searchQ = e.target.value;
    history.replaceState({ i: depth }, "", `/search${UI.searchQ ? `?q=${encodeURIComponent(UI.searchQ)}` : ""}`);
    UI.lastPath = parse().path + location.search;
    setHTML(document.getElementById("sres"), searchResults());
  }
  if (k === "otp"){ const v = e.target.value.replace(/\D/g, "").slice(0, 6); if (v !== e.target.value) e.target.value = v; }   /* login.tsx: digits only */
  if (k === "pan"){ const p = e.target.selectionStart; e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10); e.target.setSelectionRange(p, p); }
});
document.addEventListener("focusout", e => { /* validate the phone on blur, as the prototype does */
  if (e.target.id !== "lp") return;
  const v = e.target.value, d = normPhone(v); UI.login.phone = v;
  const err = v && !/^[6-9]\d{9}$/.test(d) ? "Enter a valid 10-digit mobile number" : null;
  if (err !== (UI.login.phoneErr || null)){
    UI.login.phoneErr = err; const next = e.relatedTarget && e.relatedTarget.id;
    render(); if (next) focusSoon("#" + CSS.escape(next));
  }
});
document.getElementById("sheet").addEventListener("click", e => { if (e.target.id === "sheet") closeSheet(); }); /* tap backdrop */
document.getElementById("sheet").addEventListener("close", () => { if (UI.afterNotif){ const f = UI.afterNotif; UI.afterNotif = null; f(false); } });
addEventListener("popstate", e => { depth = (e.state && e.state.i) || 0; render(); });
addEventListener("resize", () => { const old = [bp(), ipoCols()]; UI.w = innerWidth; if (old[0] !== bp() || old[1] !== ipoCols()) render(); });
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => render());
function netChange(){
  const was = UI.offline; UI.offline = !navigator.onLine;
  if (was && !UI.offline){ cache.retryFailed(); ["ipos","alerts","config"].forEach(k => cache.refresh(k)); }
  if (was !== UI.offline) render(true);
}
addEventListener("online", netChange); addEventListener("offline", netChange);
addEventListener("visibilitychange", () => { if (document.visibilityState === "visible"){ cache.refreshIfOlder("ipos", 60000); cache.refreshIfOlder("alerts", 60000); } });
/* P4: the browser's own install prompt (Android / desktop Chrome, Edge) */
addEventListener("beforeinstallprompt", e => { e.preventDefault(); UI.installPrompt = e; render(true); });
addEventListener("appinstalled", () => { LS.set("ipo.installed", "1"); UI.installPrompt = null; render(true); });

/* =====================================================================
   Boot
   ===================================================================== */
UI.standalone = isStandalone();
UI.ios = isIOS() && !UI.standalone;
UI.w = innerWidth;
UI.offline = !navigator.onLine;
R.config(); R.me(); R.watch(); R.settings(); R.reminders(); R.alerts();
/* work item 15: a broker invite (/b/CODE → /?ref=CODE) is remembered, then shown on sign-in */
{ const u = new URL(location.href); if (captureRef(u.searchParams)){ u.searchParams.delete("ref"); history.replaceState(history.state, "", u.pathname + u.search + u.hash);
    waitMe().then(() => { const m = cache.peek("me"); if (m && m.d && m.d.user) linkRefAfterSignIn().then(() => render(true)); else if (location.pathname === "/") go("/login?next=%2F", true); }); } }
render();

/* Service worker, versioned by RELEASE. If /api/health can't be reached (offline), keep the
   current worker: registering a new version offline would drop the cached shell. */
async function registerSW(){
  if (!("serviceWorker" in navigator)) return;
  let release = null;
  try { const r = await fetch("/api/health", { cache:"no-store" }); const j = await r.json(); if (j && j.release) release = String(j.release); } catch {}
  if (!release){ if (navigator.serviceWorker.controller) return; release = "dev"; }
  try { await navigator.serviceWorker.register(`/sw.js?r=${encodeURIComponent(release)}`, { scope:"/" }); } catch {}
}
addEventListener("load", registerSW);
export { render, openSheet, OFFLINE_MSG };
