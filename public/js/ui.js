/* Shared components (ui.tsx, cards.tsx, chrome.tsx, responsive.ts) — copied from the prototype.
   Changes: hash hrefs (#/x) → real paths (/x); inline onclick → data-act; offline bar uses real
   network state and the time of the last successful IPO fetch; "Get the app" hides when installed. */
import { esc, ic, groupIndian, money, priceBand, gainStr, subsStr, logoMark, logoLockup, spinner, fmtTime } from "./kit.js";
import { UI, isWatched, alertsLoaded, installed, getappDismissed, savedAt, isAndroidPhone } from "./store.js";
import { offerPill } from "./partners-ui.js";   /* work item 15: "Earn ₹x" pill */

export { spinner };
export const avatar = (ini, tint, size=44) => `<div class="av" aria-hidden="true" style="width:${size}px;height:${size}px;border-radius:${size>=60?20:14}px;background:var(--t${tint}b);color:var(--t${tint}f);font-size:${size>=60?22:16}px">${esc(ini)}</div>`;
export const ST_LABEL = {open:"Open",upcoming:"Upcoming",closed:"Closed",listed:"Listed"};
export const statusPill = s => `<span class="pill st-${s}" data-testid="status-pill-${s}"><i></i>${ST_LABEL[s]}</span>`;
export const gainText = (p, size=12, w=800) => `<span class="tn ${p>0?"up":p<0?"dn":"zero"}" style="font-weight:${w};font-size:${size}px">${gainStr(p)}</span>`;
export const lbl = (t, color) => `<div class="lbl"${color?` style="color:${color}"`:""}>${t}</div>`;
export const chip = (label, sel, act, extra="") => `<button class="chip ps" aria-pressed="${!!sel}" data-act="${act}" ${extra}>${esc(label)}</button>`;
export const iconBtn = (inner, attrs) => `<button class="ib ps" ${attrs}>${inner}</button>`;
/* Skeletons (QA AC 1 / 25): same outer shape as IpoCard / open card / compact row, no data. */
export const skel = (w, h, r=8, extra="") => `<span class="skel${extra?" "+extra:""}" aria-hidden="true" style="width:${typeof w==="number"?w+"px":w};height:${h}px;border-radius:${r}px"></span>`;
export const skelIpoCard = () => `<div class="ipocard sf" aria-hidden="true"><div class="row">${skel(44,44,14)}<div class="f1" style="margin-left:12px;display:flex;flex-direction:column;gap:8px">${skel("62%",14)}${skel("40%",12,999)}</div></div>
  <div class="row" style="margin-top:16px;gap:16px">${[0,1,2].map(()=>`<div class="f1" style="display:flex;flex-direction:column;gap:6px">${skel("50%",10)}${skel("75%",14)}</div>`).join("")}</div>
  <div class="r3">${skel("34%",12)}${skel("28%",12)}</div></div>`;
export const skelOpenCard = (full) => `<div class="opencard sf" aria-hidden="true" style="${full?"width:100%":""}"><div class="row">${skel(44,44,14)}<div class="f1" style="margin-left:12px;display:flex;flex-direction:column;gap:8px">${skel("70%",14)}${skel("45%",12)}</div></div>
  <div class="row" style="justify-content:space-between;margin-top:18px"><div style="display:flex;flex-direction:column;gap:8px">${skel(70,10)}${skel(110,22)}</div><div style="display:flex;flex-direction:column;gap:8px;align-items:flex-end">${skel(70,10)}${skel(44,16)}</div></div>
  <div class="row" style="justify-content:space-between;margin-top:16px;padding-top:12px;border-top:1px solid var(--line)">${skel("45%",12)}${skel(90,22,999)}</div></div>`;
export const skelRow = () => `<div class="compact" aria-hidden="true">${skel(44,44,14)}<div class="f1" style="margin-left:12px;display:flex;flex-direction:column;gap:7px">${skel("55%",13)}${skel("38%",11)}</div>${skel(52,14)}</div>`;
export const skelBusy = (inner, label="Loading") => `<div role="status" aria-busy="true" aria-live="polite"><span class="sr">${label}…</span>${inner}</div>`;
/* List screens: a stack of IpoCard skeletons (cols > 1 → grid). */
export const loadingBlock = (n=3, cols=1) => skelBusy(cols > 1
  ? `<div class="grid">${Array.from({length:n*cols>6?6:n*cols},()=>`<div style="width:calc((100% - ${14*(cols-1)}px) / ${cols})">${skelIpoCard()}</div>`).join("")}</div>`
  : `<div class="stack14">${Array.from({length:n},skelIpoCard).join("")}</div>`, "Loading IPOs");
export function emptyCard(title, body, opts={}){
  const t = opts.tile || "brandSoft", f = opts.fg || "brandInk";
  return `<div class="empty sf" role="${opts.role||"status"}" data-testid="${opts.testid||"empty-card"}"><div class="etile" style="background:var(--${t})">${ic(opts.icon||"inbox",26,`var(--${f})`)}</div><div class="etitle">${esc(title)}</div><div class="ebody">${esc(body)}</div>${opts.action||""}</div>`;
}
export const errorCard = (what="IPOs") => emptyCard(`Couldn't load ${what}`, "Check your connection and try again.", {icon:"alert", tile:"downSoft", fg:"down", role:"alert", testid:"error-card", action:`<button class="retry ps" data-act="retry" data-testid="retry-btn">Retry</button>`});
export const STAR_ON = "#D97706";
export function starSvg(on, size=22){ return ic("star", size, on?STAR_ON:"var(--muted)", 2, on?"on":"none"); }
export const starBtn = (id, cls="starbtn", size=22, tid="star") => { const on=isWatched(id); return `<button class="${cls} ps" data-act="star" data-id="${esc(id)}" data-star="${esc(id)}" data-testid="${tid}-${esc(id)}" data-size="${size}" aria-pressed="${on}" aria-label="${on?"Remove from":"Add to"} watchlist">${starSvg(on,size)}</button>`; };
export const ipoHref = i => `/ipo/${encodeURIComponent(i.slug)}`;

export function ipoCard(i){
  const L = i.status === "listed";
  return `<div class="ipocard sf ps" style="position:relative" data-testid="ipo-card-${esc(i.id)}">
    <div class="row" style="align-items:flex-start">${avatar(i.ini,i.tint)}
      <div class="f1" style="margin-left:12px;min-height:44px;display:flex;flex-direction:column;justify-content:center">
        <a href="${ipoHref(i)}" class="ell w8" style="font-size:15px;display:block">${esc(i.name)}<span style="position:absolute;inset:0" aria-hidden="true"></span></a>
        <div class="row" style="margin-top:5px;gap:8px">${statusPill(i.status)}${offerPill(i)}<span class="ell w6 muted" style="font-size:11px">${esc(i.type)} · ${esc(i.exch)}</span></div>
      </div><div style="position:relative;z-index:1">${starBtn(i.id)}</div>
    </div>
    <div class="row" style="margin-top:14px;align-items:flex-start">
      <div class="f1">${lbl("PRICE BAND")}<div class="val7 tn">₹${groupIndian(i.priceLow)}–${groupIndian(i.priceHigh)}</div></div>
      <div class="f1">${lbl("LOT")}<div class="val7 tn">${groupIndian(i.lot)}</div></div>
      <div class="f1" style="display:flex;flex-direction:column;align-items:flex-end">${lbl(L?"LISTED AT":"GMP")}<div style="display:flex;align-items:baseline;gap:4px"><span class="val8 tn">${L?money(i.listingPrice??0):money(i.gmp)}</span>${gainText(L?(i.listingGainPct??0):i.gmpPct,12,700)}</div></div>
    </div>
    <div class="r3"><span class="tn w6 muted" style="font-size:12px;flex:none;white-space:nowrap">${esc(i.openLabel)} – ${esc(i.closeLabel)}</span><span class="ell w7" style="font-size:12px;text-align:right;margin-left:8px">${esc(i.note)}</span></div>
  </div>`;
}
export const compactRow = (i, value, gain, tid) => `<a class="compact ps" href="${ipoHref(i)}"${tid?` data-testid="${tid}-${esc(i.id)}"`:""}>${avatar(i.ini,i.tint)}<div class="f1" style="margin-left:12px"><div class="ell w7" style="font-size:14px">${esc(i.name)}</div><div class="ell w6 muted" style="font-size:12px;margin-top:3px">${esc(i.type)} · ${esc(i.note)}</div></div><div style="display:flex;flex-direction:column;align-items:flex-end;margin-left:8px;flex:none"><span class="val8 tn">${value}</span>${gain!==null?gainText(gain,12,800):""}</div></a>`;
export const listCard = rows => `<div class="listcard sf" style="margin-top:12px">${rows.join('<div class="sep"></div>')}</div>`;

export function badge(n, cls="badge"){ return n>0 ? `<span class="${cls}" aria-hidden="true">${n}</span>` : ""; }
/* test ids as in Expo: home header "home-bell-btn", desktop TopBar "top-bell" (chrome.tsx) */
export const bellBtn = (tid="home-bell-btn") => { const n=alertsLoaded().length; return iconBtn(ic("bell",22,"var(--ink)")+badge(n), `data-act="go" data-href="/alerts" data-testid="${tid}" aria-label="Alerts${n?`, ${n} new`:""}"`); };

export function topBar(title, showSearch=true){
  return `<header class="topbar"><h1 class="w8" style="font-size:24px" tabindex="-1">${esc(title)}</h1><div style="flex:1"></div>
    ${showSearch?`<form class="topsearch" role="search" data-form="topsearch">${ic("search",20,"var(--muted)")}<label class="sr" for="tsq">Search IPOs</label><input id="tsq" name="q" placeholder="Search IPOs…" autocomplete="off" data-testid="top-search-input"></form>`:""}
    <div style="margin-left:12px">${bellBtn("top-bell")}</div></header>`;
}
/* P5: real network state; time = last successful IPO data fetch (kept by api.js / the service worker) */
export const offlineBar = () => { if (!UI.offline) return ""; const t = savedAt();
  return `<div class="offline" role="status">${ic("alert",18,"var(--warn)")}<span>${t?`You're offline. Showing IPO data saved at ${fmtTime(t)}.`:"You're offline. Showing IPO data saved on this device."}</span></div>`; };
/* P4: only offered when the browser can actually install (beforeinstallprompt) or on iOS Safari */
export const canInstall = () => !!UI.installPrompt || UI.ios || isAndroidPhone();
export function getApp(variant){
  if (getappDismissed() || installed() || !canInstall()) return "";
  const btn = `<button class="storebtn ps" data-act="install" data-testid="install-app-btn">Install app</button>`;
  if (isAndroidPhone()) return `<div style="padding:8px 16px 0"><div class="appbar" role="region" aria-label="Download app">${logoMark(40)}<div class="f1"><div class="apptitle">Get the IPO Saathi app</div><div class="appbody">For your Android phone.</div></div><button class="storebtn ps" data-act="install" data-testid="download-app-btn">Download</button><button data-act="dismissApp" aria-label="Dismiss" data-testid="getapp-close-bar" style="margin-left:8px">${ic("x",18,"var(--brandInk)")}</button></div></div>`;
  if (variant === "sidebar") return `<div class="appcard"><button data-act="dismissApp" aria-label="Dismiss" data-testid="getapp-close-sidebar" style="position:absolute;top:10px;right:10px">${ic("x",16,"var(--brandInk)")}</button><div class="apptitle">Get the app</div><div class="appbody">Track IPOs on the go.</div><div style="display:flex;flex-direction:column;gap:8px;margin-top:10px">${btn}</div></div>`;
  return `<div style="padding:8px 16px 0"><div class="appbar" role="region" aria-label="Install app">${logoMark(40)}<div class="f1"><div class="apptitle">Get the IPO Saathi app</div><div class="appbody">Faster alerts on your phone.</div></div><div class="row" style="gap:8px">${btn}</div><button data-act="dismissApp" aria-label="Dismiss" data-testid="getapp-close-bar" style="margin-left:8px">${ic("x",18,"var(--brandInk)")}</button></div></div>`;
}
const SIDE = [["home","Home","/","house"],["ipos","IPOs","/ipos","layers"],["calendar","Calendar","/calendar","cal"],["allotment","Allotment","/allotment","check"],["watchlist","Watchlist","/watchlist","bookmark"],["alerts","Alerts","/alerts","bell"],["profile","Profile","/profile","user"]];
const TABS = [["home","Home","/","house"],["ipos","IPOs","/ipos","layers"],["calendar","Calendar","/calendar","cal"],["allotment","Allotment","/allotment","check"],["profile","Profile","/profile","user"]];
export function darkOn(){ return document.documentElement.dataset.theme === "dark"; }
export function tabsLayout(key, inner){
  if (bp() === "desktop"){
    const n = alertsLoaded().length;
    return `<div class="dsk"><nav class="side" aria-label="Main"><div style="padding:0 6px;margin-bottom:8px">${logoLockup("md")}</div>
      <div style="display:flex;flex-direction:column;gap:4px;margin-top:8px">${SIDE.map(([k,l,r,icn])=>`<a class="navi ps" href="${r}" data-testid="side-${k}" ${key===k?'aria-current="page"':""}>${ic(icn,22)}<span>${l}</span>${k==="alerts"?badge(n,"navbadge"):""}</a>`).join("")}</div>
      <div style="flex:1"></div>${getApp("sidebar")}
      <div class="sidefoot"><button class="row" role="switch" aria-checked="${darkOn()}" data-act="toggleDark" data-testid="sidebar-dark-switch" style="justify-content:space-between;width:100%"><span class="w7" style="font-size:13px">Dark mode</span><span class="track"></span></button><div class="w5 muted" style="font-size:11px">GMP is indicative, not advice</div></div>
    </nav><main id="main" class="dmain" tabindex="-1">${offlineBar()}${inner}</main></div>`;
  }
  const hk = {search:"ipos",watchlist:"ipos",alerts:"home"}[key] || key;
  return `${offlineBar()}${getApp("bar")}<main id="main" class="mmain" tabindex="-1">${inner}</main>
    <nav class="tabbar" aria-label="Main">${TABS.map(([k,l,r,icn])=>`<a href="${r}" data-testid="tab-${k}" ${hk===k?'aria-current="page"':""}>${ic(icn,24)}<span>${l}</span></a>`).join("")}</nav>`;
}
export function backHeader(title){
  return `<div class="row" style="padding:0 16px;gap:12px"><button class="ib ps" data-act="back" aria-label="Back" data-testid="back-btn">${ic("back",22,"var(--ink)")}</button><h1 class="f1 ell w8" style="font-size:24px" tabindex="-1">${esc(title)}</h1></div>`;
}

/* Responsive (responsive.ts): mobile < 768 ≤ tablet < 1024 ≤ desktop */
export const bp = () => UI.w >= 1024 ? "desktop" : UI.w >= 768 ? "tablet" : "mobile";
export const ipoCols = () => bp()==="desktop" ? (UI.w>=1280?3:2) : bp()==="tablet" ? 2 : 1;
export const ipoGrid = (list, cols) => `<div class="grid">${list.map(i=>`<div style="width:${cols===1?"100%":`calc((100% - ${14*(cols-1)}px) / ${cols})`}">${ipoCard(i)}</div>`).join("")}</div>`;
export { subsStr, priceBand, money, groupIndian };
