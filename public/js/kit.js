/* Shared kit for the PWA and the back office: format helpers, icons, logo, spinner, toast, confirm
   dialog, a small fetch wrapper and an async resource cache. Copied from the prototype
   (design/prototypes/12/index.html) — only the data plumbing is new. No app state lives here. */

/* =====================================================================
   Helpers: format.ts (copied verbatim)
   ===================================================================== */
export const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
export function groupIndian(num){const n=Math.round(num),neg=n<0,d=String(Math.abs(n));if(d.length<=3)return(neg?"-":"")+d;const l3=d.slice(-3);let r=d.slice(0,-3).replace(/\B(?=(\d{2})+(?!\d))/g,",");return(neg?"-":"")+r+","+l3}
export const money = n => "₹" + groupIndian(n);
export const priceBand = (lo,hi) => `₹${groupIndian(lo)}–${groupIndian(hi)}`;
export const gainStr = p => p>0 ? `+${p.toFixed(1)}%` : p<0 ? `−${Math.abs(p).toFixed(1)}%` : "0.0%";
export const subsStr = x => `${Number(x).toFixed(1)}x`;
export const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
export const MONL = ["January","February","March","April","May","June","July","August","September","October","November","December"];
export const WD = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
export const D = s => new Date(s + "T00:00:00Z");
export const fmt = s => { const d = D(s); return `${MON[d.getUTCMonth()]} ${d.getUTCDate()}`; };
export const addDays = (s,n) => { const d = D(s); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); };
export const daysFrom = (a,b) => Math.round((D(b)-D(a))/86400000);
export const fmtTs = ts => { try { return new Date(ts).toLocaleString("en-IN",{timeZone:"Asia/Kolkata",day:"numeric",month:"short",year:"numeric",hour:"numeric",minute:"2-digit"}); } catch { return ts; } };
export const fmtDate = ts => { try { return new Date(ts).toLocaleDateString("en-IN",{timeZone:"Asia/Kolkata",day:"numeric",month:"short",year:"numeric"}); } catch { return ts; } };
/* "10:42 AM" (offline bar, admin lock banner) */
export const fmtTime = ts => { try { return new Date(ts).toLocaleTimeString("en-US",{timeZone:"Asia/Kolkata",hour:"numeric",minute:"2-digit"}); } catch { return ""; } };
/* Today's date in IST, used only until the server's `today` arrives. */
export const istToday = () => new Date(Date.now() + 5.5*3600*1000).toISOString().slice(0,10);

/* =====================================================================
   Icons (lucide, 24×24, stroke 2) — copied verbatim
   ===================================================================== */
const SH = '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>';
export const ICONS = {
 house:'<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
 layers:'<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
 cal:'<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="M8 14h.01"/><path d="M12 14h.01"/><path d="M16 14h.01"/><path d="M8 18h.01"/><path d="M12 18h.01"/><path d="M16 18h.01"/>',
 check:'<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
 user:'<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
 bell:'<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
 bookmark:'<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>',
 search:'<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
 x:'<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
 back:'<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
 star:'<path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/>',
 inbox:'<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
 activity:'<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>',
 clock:'<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
 trend:'<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
 landmark:'<line x1="3" x2="21" y1="22" y2="22"/><line x1="6" x2="6" y1="18" y2="11"/><line x1="10" x2="10" y1="18" y2="11"/><line x1="14" x2="14" y1="18" y2="11"/><line x1="18" x2="18" y1="18" y2="11"/><polygon points="12 2 20 7 4 7"/>',
 store:'<path d="m2 7 4.41-4.41A2 2 0 0 1 7.83 2h8.34a2 2 0 0 1 1.42.59L22 7"/><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><path d="M15 22v-4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4"/><path d="M2 7h20"/><path d="M22 7v3a2 2 0 0 1-2 2a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 16 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 12 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 8 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 4 12a2 2 0 0 1-2-2V7"/>',
 flag:'<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/>',
 grid:'<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
 rows:'<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M21 9H3"/><path d="M21 15H3"/>',
 shieldAlert:SH+'<path d="M12 8v4"/><path d="M12 16h.01"/>',
 shield:SH, shieldCheck:SH+'<path d="m9 12 2 2 4-4"/>',
 chev:'<path d="m9 18 6-6-6-6"/>', chevL:'<path d="m15 18-6-6 6-6"/>',
 chevDown:'<path d="m6 9 6 6 6-6"/>',
 external:'<path d="M7 17 17 7"/><path d="M8 7h9v9"/>',
 file:'<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
 login:'<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" x2="3" y1="12" y2="12"/>',
 logout:'<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>',
 trash:'<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/>',
 phone:'<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>',
 dash:'<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>',
 refresh:'<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
 users:'<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
 fileClock:'<path d="M16 22h2a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v3"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><circle cx="8" cy="16" r="6"/><path d="M9.5 17.5 8 16.25V14"/>',
 plus:'<path d="M5 12h14"/><path d="M12 5v14"/>',
 lock:'<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
 unlock:'<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>',
 alert:'<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
 checkS:'<path d="M20 6 9 17l-5-5"/>',
 /* work item 15 (additive) */
 gift:'<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13"/><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5"/>',
 wallet:'<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
 chart:'<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
 briefcase:'<path d="M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/><rect width="20" height="14" x="2" y="6" rx="2"/>',
 link:'<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
 copy:'<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
 share:'<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" x2="15.42" y1="13.51" y2="17.49"/><line x1="15.41" x2="8.59" y1="6.51" y2="10.49"/>',
 banknote:'<rect width="20" height="12" x="2" y="6" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M6 12h.01M18 12h.01"/>',
 megaphone:'<path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>',
 download:'<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
 upload:'<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>',
 receipt:'<path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8"/><path d="M12 17.5v-11"/>',
};
export const ic = (n, size=22, color="currentColor", sw=2, fill="none") => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${fill==="on"?"currentColor":"none"}" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:${color};flex:none">${ICONS[n]}</svg>`;

/* =====================================================================
   Logo.tsx (copied verbatim)
   ===================================================================== */
export const logoMark = (size=44) => `<svg width="${size}" height="${size}" viewBox="0 0 100 100" role="img" aria-label="IPO Saathi" style="flex:none"><rect width="100" height="100" rx="24" style="fill:var(--logo)"/><rect x="22" y="58" width="14" height="22" rx="3" fill="#C9A8F2"/><rect x="43" y="46" width="14" height="34" rx="3" fill="#EFE7F8"/><rect x="64" y="42" width="14" height="38" rx="3" fill="#FFFFFF"/><path d="M58 44 L71 24 L84 44 Z" fill="#5BD48A"/></svg>`;
const LOCK = { sm:[32,9,4,18,-.5,12], md:[44,10,4,24,-.5,13], lg:[92,15,6,58,-2,15] };
export function logoLockup(size="md", tagline=false){
  const [m,ipo,ils,sa,sls,tg] = LOCK[size];
  return `<div class="row">${logoMark(m)}<div style="margin-left:12px"><div style="font-weight:700;font-size:${ipo}px;letter-spacing:${ils}px;color:var(--logoIpo)">IPO</div><div style="font-weight:800;font-size:${sa}px;line-height:${sa}px;letter-spacing:${sls}px;color:var(--ink)">Saathi</div>${tagline?`<div style="font-weight:500;font-size:${tg}px;color:var(--muted);margin-top:3px">Har IPO mein aapka saathi</div>`:""}</div></div>`;
}
export const spinner = (white) => `<span class="spin${white?" white":""}" role="progressbar" aria-label="Loading"></span>`;

/* =====================================================================
   Toast + confirm dialog (copied; handlers wired with addEventListener instead of inline)
   ===================================================================== */
let toastTimer;
export function toast(msg, bottom=88){
  const box = document.getElementById("toasts"); box.style.bottom = bottom + "px";
  box.innerHTML = ""; const t = document.createElement("div"); t.className = "toast"; t.dataset.testid = "toast-message"; t.textContent = msg; box.appendChild(t);
  clearTimeout(toastTimer); toastTimer = setTimeout(()=>box.innerHTML="", 2600);
}
export function confirmDlg(title, text, okLabel, onOk){
  const d = document.getElementById("dlg"); d.querySelector("#dlg-t").textContent = title; d.querySelector("#dlg-b").textContent = text;
  const ok = d.querySelector("#dlg-ok"); ok.textContent = okLabel;
  ok.onclick = () => { d.close(); onOk(); }; d.querySelector("#dlg-no").onclick = () => d.close();
  d.showModal(); d.querySelector("#dlg-no").focus();
}

/* =====================================================================
   Mobile number fields: <input data-mobile> takes digits only, ten at most. A pasted or autofilled
   +91 / 91 / 0 in front is dropped. Runs in the capture phase, so every screen reads the clean value.
   ===================================================================== */
export function tenDigits(raw){
  let d = String(raw ?? "").replace(/\D/g, "");
  if (d.length >= 12 && d.startsWith("91")) d = d.slice(2); else if (d.length >= 11 && d.startsWith("0")) d = d.slice(1);
  return d.slice(0, 10);
}
if (typeof document !== "undefined") document.addEventListener("input", e => {
  const el = e.target; if (!el.matches || !el.matches("input[data-mobile]")) return;
  let v = tenDigits(el.value);
  /* "+91" typed key by key: the + is remembered, and the 91 after it is dropped */
  if (/^\s*\+/.test(el.value)) el.dataset.plus = "1";
  if (el.dataset.plus && v.length > 1){ delete el.dataset.plus; if (v === "91") v = ""; }
  if (v === el.value) return;
  const left = String(el.value).slice(0, el.selectionStart ?? el.value.length).replace(/\D/g, "").length;
  el.value = v; if (document.activeElement === el) el.setSelectionRange(Math.min(left, v.length), Math.min(left, v.length));
}, true);

/* =====================================================================
   Fetch wrapper. Errors carry {status, fields, offline} so screens can map them to the
   prototype's field errors and toasts. `{error, fields}` is the server's error shape (plan §3).
   ===================================================================== */
export const OFFLINE_MSG = "You're offline. Try again when you're connected.";
export class ApiError extends Error {
  constructor(message, status, fields, offline, data){ super(message); this.status = status; this.fields = fields || null; this.offline = !!offline; this.data = data || null; }
}
export async function request(url, { method="GET", body, headers={}, raw=false } = {}){
  const h = { Accept:"application/json", ...headers };
  let payload;
  if (body !== undefined){
    if (raw) payload = body; else { h["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  }
  let res;
  try { res = await fetch(url, { method, headers:h, body:payload, credentials:"same-origin", cache:"no-store" }); }
  catch { throw new ApiError(OFFLINE_MSG, 0, null, true); }
  let data = null;
  if (res.status !== 204){ const t = await res.text(); if (t){ try { data = JSON.parse(t); } catch { data = null; } } }
  if (!res.ok) throw new ApiError((data && data.error) || `Something went wrong (${res.status}). Try again.`, res.status, data && data.fields, false, data);
  return { data, res };
}

/* =====================================================================
   Async resource cache: need(key, loader) → {s:"loading"|"ok"|"error"|"notfound", d, err}.
   The first call starts the load; completion calls onChange() so the screen re-renders.
   Stale data stays visible while a reload is in flight.
   ===================================================================== */
export function createCache(onChange){
  const M = new Map();
  const start = (key, loader) => {
    const prev = M.get(key);
    const e = { s: prev && prev.d !== undefined ? "ok" : "loading", d: prev ? prev.d : undefined, err: null, busy: true, loader };
    M.set(key, e);
    Promise.resolve().then(loader).then(d => { e.s = "ok"; e.d = d; e.busy = false; e.at = Date.now(); onChange(key); },
      err => { e.busy = false; e.err = err; e.s = err && err.status === 404 ? "notfound" : (e.d !== undefined && err && err.offline ? "ok" : "error"); onChange(key); });
    return e;
  };
  return {
    need(key, loader){ const e = M.get(key); if (e && (e.busy || e.s !== "idle")) return e; return start(key, loader); },
    peek(key){ return M.get(key); },
    set(key, d){ const e = M.get(key) || {}; M.set(key, { ...e, s:"ok", d, err:null, busy:false }); },
    /* drop data (next need() reloads) */
    invalidate(key){ const e = M.get(key); if (e && !e.busy) M.set(key, { ...e, s:"idle" }); },
    /* reload now, keeping data visible */
    refresh(key){ const e = M.get(key); if (e && !e.busy && e.loader) start(key, e.loader); },
    refreshIfOlder(key, ms){ const e = M.get(key); if (e && !e.busy && e.loader && e.s === "ok" && Date.now() - (e.at || 0) > ms) start(key, e.loader); },
    /* Retry: reload every entry that failed */
    retryFailed(){ for (const [k,e] of M) if (!e.busy && e.s === "error" && e.loader) start(k, e.loader); },
    keys(){ return [...M.keys()]; },
    clear(prefix){ for (const k of [...M.keys()]) if (!prefix || k.startsWith(prefix)) M.delete(k); },
  };
}
/* =====================================================================
   CSP helper. The copied prototype markup uses style="" attributes. With a CSP of
   default-src 'self' (no 'unsafe-inline' in style-src) the browser keeps those attributes in the
   DOM but does not apply them. Setting the same text through the CSSOM (el.style.cssText) is
   allowed, so after each render we copy them across — only when the probe shows they are blocked.
   ===================================================================== */
let styleBlocked = null;
export function inlineStylesBlocked(){
  if (styleBlocked !== null) return styleBlocked;
  const probe = document.createElement("div");
  probe.innerHTML = '<i style="display:none"></i>';
  document.body.appendChild(probe);
  styleBlocked = getComputedStyle(probe.firstChild).display !== "none";
  probe.remove();
  return styleBlocked;
}
export function applyInlineStyles(root){
  if (!root || !inlineStylesBlocked()) return;
  root.querySelectorAll("[style]").forEach(el => { const s = el.getAttribute("style"); if (s && el.style.cssText !== s) el.style.cssText = s; });
}
/* innerHTML + the CSP helper in one call */
export function setHTML(el, html){ el.innerHTML = html; applyInlineStyles(el); }

/* Data state for a screen from one or more cache entries: "loading" | "error" | "ok" */
export const dstateOf = (...entries) => entries.some(e => !e || e.s === "error") ? (entries.some(e => e && e.s === "error") ? "error" : "loading")
  : entries.every(e => e.s === "ok" || e.s === "notfound") ? "ok" : "loading";
