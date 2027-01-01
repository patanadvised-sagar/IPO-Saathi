/* App state. Replaces the prototype's synchronous localStorage store `S` with an async cache over
   the real API. Only deviceId, the last theme/settings (no theme flash), the offline "saved at"
   time, the dismissed "Get the app" bar and the installed flag stay in localStorage (plan §5). */
import { createCache, istToday } from "./kit.js";
import { api, A, setCsrf, SAVED_AT_KEY } from "./api.js";

let renderFn = () => {};
export const onRender = f => { renderFn = f; };
let queued = false;
export function scheduleRender(){ if (queued) return; queued = true; setTimeout(() => { queued = false; renderFn(); }, 0); }

export const cache = createCache(() => scheduleRender());

/* Prototype brokers (placeholder list) — used only if /api/config sends none. */
export const FALLBACK_BROKERS = [["sahyog","Sahyog Securities","SS",1],["mitra","TradeMitra","TM",2],["paisa","Paisa Direct","PD",3],["nivesh","Nivesh One","NO",4]];
export const RETAIL_CAP = 200000;

/* UI-only state (not persisted) — same keys as the prototype's UI object */
export const UI = { view:"cards", searchQ:"", login:{step:"phone",phone:"",code:"",loading:false},
  calSel:{}, allot:{sel:null,res:null,summary:null,form:false,err:"",checking:false},
  w: innerWidth, offline: !navigator.onLine, bid:null, focus:false, lastPath:"", installPrompt:null };

const LS = {
  get(k){ try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v){ try { if (v === null || v === undefined) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch {} },
};
export { LS };
const SETTINGS_KEY = "ipo.settings", THEME_KEY = "ipo.theme";

let today = null;
export const TODAY = () => today || istToday();
const noteToday = d => { if (d && /^\d{4}-\d{2}-\d{2}$/.test(d.today || "")) today = d.today; return d; };

/* ---------------- resources ---------------- */
export const R = {
  config: () => cache.need("config", async () => A.config(noteToday(await api("/api/config")))),
  me: () => cache.need("me", async () => { const d = await api("/api/auth/me"); setCsrf(d && d.csrf); return { user: (d && d.user) || null }; }),
  ipos: () => cache.need("ipos", async () => { const d = noteToday(await api("/api/ipos")); return { counts: d.counts || null, total: d.total, list: (d.ipos || []).map(A.ipo) }; }),
  detail: slug => cache.need("ipo:" + slug, async () => { const d = await api(`/api/ipos/${encodeURIComponent(slug)}`); return A.detail(d, TODAY()); }),
  calendar: m => cache.need("cal:" + m, async () => { const d = noteToday(await api(`/api/calendar?month=${encodeURIComponent(m)}`)); return (d.events || []).map(A.event); }),
  alerts: () => cache.need("alerts", async () => { const d = noteToday(await api("/api/alerts")); return (d.alerts || []).map(A.alert); }),
  watch: () => cache.need("watch", async () => { const d = await api("/api/me/watchlist"); return new Set((d && d.ipoIds) || []); }),
  settings: () => cache.need("settings", async () => { const s = A.settings(await api("/api/me/settings")); rememberSettings(s); return s; }),
  reminders: () => cache.need("reminders", async () => {
    try { const d = await api("/api/me/reminders"); return new Set((d && d.ipoIds) || []); }
    catch (e){ if (e.status === 404) return new Set(); throw e; } }),
  pans: () => cache.need("pans", async () => A.pans(await api("/api/me/pans"))),
};

/* ---------------- getters used by the copied screens ---------------- */
export const config = () => (cache.peek("config") && cache.peek("config").d) || A.config({});
export const brokers = () => config().brokers || FALLBACK_BROKERS;
export const member = () => { const e = cache.peek("me"); return e && e.d ? e.d.user : null; };
export const meKnown = () => { const e = cache.peek("me"); return !!(e && e.d); };
export const watchSet = () => { const e = cache.peek("watch"); return (e && e.d) || new Set(); };
export const watchIds = () => [...watchSet()];
export const isWatched = id => watchSet().has(id);
export const reminderSet = () => { const e = cache.peek("reminders"); return (e && e.d) || new Set(); };
export const alertsLoaded = () => { const e = cache.peek("alerts"); return (e && e.d) || []; };
export function settings(){
  const e = cache.peek("settings"); if (e && e.d) return e.d;
  try { return A.settings(JSON.parse(LS.get(SETTINGS_KEY) || "null")); } catch { return A.settings(null); }
}
export function rememberSettings(s){ LS.set(SETTINGS_KEY, JSON.stringify(s)); LS.set(THEME_KEY, s.theme); }
export function setSettingsLocal(s){ cache.set("settings", s); rememberSettings(s); }
export const allIpos = () => { const e = cache.peek("ipos"); return (e && e.d && e.d.list) || []; };
export const savedAt = () => Number(LS.get(SAVED_AT_KEY)) || null;

/* "Get the app" (P4) */
export const isStandalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
export const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
/* Android phone in a browser: offered the app file directly until the app is on Google Play.
   The app itself marks its user agent with IPOSaathiApp, so it never offers the download. */
export const APK_URL = "/download/ipo-saathi.apk";
export const isAndroidPhone = () => { const ua = navigator.userAgent; return /android/i.test(ua) && /mobile/i.test(ua) && !/IPOSaathiApp/.test(ua); };
export const installed = () => isStandalone() || LS.get("ipo.installed") === "1";
export const getappDismissed = () => LS.get("ipo.getappDismissed") === "1";

/* Device/member data reload, e.g. after sign-in, sign-out or delete-my-data */
export function reloadOwnerData(){
  ["watch","settings","reminders","pans"].forEach(k => cache.clear(k));
  R.watch(); R.settings(); R.reminders();
}
