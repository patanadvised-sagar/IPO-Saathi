/* PUBLIC SCREENS — copied from the prototype (home, ipos, ipoTable, detail, search, calendar, alerts,
   watchlist, allotment, notifNote, profile, login, legal, notFound). Changes are limited to:
   reading data from the async cache (loading / error / ok), real paths instead of #/ hashes,
   data-act instead of inline onclick, server `today`, and the masked phone from the API. */
import { esc, ic, groupIndian, money, priceBand, subsStr, MON, MONL, WD, D, daysFrom, logoMark, logoLockup, spinner, dstateOf } from "./kit.js";
import { UI, R, TODAY, allIpos, isWatched, watchIds, settings, member, meKnown, reminderSet, config, cache, isAndroidPhone, isStandalone } from "./store.js";
import { avatar, ST_LABEL, statusPill, gainText, lbl, chip, iconBtn, loadingBlock, emptyCard, errorCard, starSvg, starBtn, ipoHref, ipoCard, compactRow, listCard,
  bellBtn, topBar, offlineBar, tabsLayout, backHeader, bp, ipoCols, ipoGrid, darkOn, skel, skelIpoCard, skelOpenCard, skelRow, skelBusy } from "./ui.js";
import { pushAvailable, notifPermission } from "./push.js";
import { offerCard, profileRows, inviteCard } from "./partners-ui.js";   /* work item 15 (additive) */

const RANK = {open:0,upcoming:1,closed:2,listed:3};
export function sortIpos(list, sort){
  if (sort === "gmp") return list.slice().sort((a,b)=>b.gmpPct-a.gmpPct);
  return list.slice().sort((a,b)=> RANK[a.status]-RANK[b.status] || ((a.status==="open"||a.status==="upcoming") ? (a.open<b.open?-1:a.open>b.open?1:0) : (a.list<b.list?1:a.list>b.list?-1:0)));
}
function counts(list){ const c={all:list.length,open:0,upcoming:0,closed:0,listed:0}; list.forEach(i=>c[i.status]++); return c; }
const serverCounts = (r, list) => { const s = r && r.d && r.d.counts; return s ? { all: s.all ?? list.length, open: s.open||0, upcoming: s.upcoming||0, closed: s.closed||0, listed: s.listed||0 } : counts(list); };

export function home(){
  const r = R.ipos(), ds = dstateOf(r);
  if (ds === "loading"){ /* skeleton home: hero, quick links, open-now carousel, a list card */
    const dk = bp() === "desktop";
    const heroSk = `<div class="skhero" style="min-height:268px;height:100%">${skel(104,26,999,"onbrand")}<div style="margin-top:16px">${skel("46%",52,12,"onbrand")}</div><div style="margin-top:14px">${skel("82%",14,8,"onbrand")}</div><div class="row" style="gap:10px;margin-top:18px">${[0,1,2].map(()=>`<span class="f1">${skel("100%",54,14,"onbrand")}</span>`).join("")}</div><div class="row" style="gap:10px;margin-top:16px">${skel(132,44,14,"onbrand")}${skel(120,44,14,"onbrand")}</div></div>`;
    const quickSk = `<div class="quick sf" aria-hidden="true"><div style="display:flex;flex-wrap:wrap;row-gap:16px">${Array.from({length:8},()=>`<div style="width:${dk?50:25}%;display:flex;flex-direction:column;align-items:center;gap:8px">${skel(52,52,18)}${skel(52,10)}</div>`).join("")}</div></div>`;
    const secSk = (mt) => `<div class="sechead" style="margin-top:${mt}px" aria-hidden="true">${skel(110,18)}${skel(48,14)}</div>`;
    const openSk = dk ? `<div class="grid" style="gap:24px;margin-top:12px">${[0,1,2].map(()=>`<div style="width:calc((100% - 48px) / 3)">${skelOpenCard(true)}</div>`).join("")}</div>`
      : `<div class="carousel" aria-hidden="true">${skelOpenCard()}${skelOpenCard()}</div>`;
    const listSk = `<div class="listcard sf" style="margin-top:12px">${[0,1,2].map(skelRow).join('<div class="sep"></div>')}</div>`;
    if (dk) return tabsLayout("home", `${topBar("Home")}<div class="deskwrap" role="status" aria-busy="true"><span class="sr">Loading IPOs…</span>
      <div style="display:flex;gap:24px;align-items:stretch"><div style="flex:2">${heroSk}</div><div style="flex:1">${quickSk}</div></div>${secSk(24)}${openSk}
      <div style="display:flex;gap:24px;margin-top:24px"><div class="f1">${secSk(0)}${listSk}</div><div class="f1">${secSk(0)}${listSk}</div></div></div>`);
    return tabsLayout("home", `<div style="padding:20px 16px 24px;${bp()==="tablet"?"max-width:720px;margin:0 auto":""}">
      <header class="row" style="gap:10px;margin-bottom:20px">${logoMark(44)}<div class="f1">${skel(110,12)}<h1 class="w8" style="font-size:18px;margin-top:4px">Hello, Investor</h1></div>
        ${iconBtn(ic("search",22,"var(--ink)"),`data-act="go" data-href="/search" aria-label="Search" data-testid="home-search-btn"`)}${bellBtn()}</header>
      <div role="status" aria-busy="true"><span class="sr">Loading IPOs…</span>${heroSk}<div style="margin-top:20px">${quickSk}</div>${secSk(24)}${openSk}${secSk(24)}${listSk}</div></div>`);
  }
  const T = TODAY(), list = allIpos(), c = serverCounts(r, list);
  const open = list.filter(i=>i.status==="open"), upcoming = list.filter(i=>i.status==="upcoming").slice(0,3), listed = list.filter(i=>i.status==="listed").slice(0,3);
  const closingToday = open.filter(i=>i.close===T), allotToday = list.filter(i=>i.allot===T).length;
  const listingWeek = list.filter(i=>{const d=daysFrom(T,i.list);return d>=0&&d<=6}).length;
  const heroNote = closingToday.length ? `${closingToday.map(i=>i.name).join(", ")} closes today. Approve UPI mandates before 5 PM.` : "Track GMP, live subscription and allotment in one place.";
  const desk = bp() === "desktop";
  const hero = `<section class="hero" aria-label="Today"><div class="hc1"></div><div class="hc2"></div>
    <div class="heropill"><i></i>Bidding live</div>
    <div class="row" style="gap:14px;margin-top:14px;position:relative"><span class="tn w8" style="font-size:56px;line-height:60px">${c.open}</span><span class="w7" style="font-size:16px;line-height:20px">IPOs open<br>for bidding</span></div>
    <p class="w5" style="color:rgba(255,255,255,.88);font-size:13px;line-height:18px;margin-top:12px;position:relative">${esc(heroNote)}</p>
    <div class="row" style="gap:10px;margin-top:16px;position:relative">${[[c.upcoming,"Upcoming"],[allotToday,"Allotment today"],[listingWeek,"Listing this week"]].map(([n,l])=>`<div class="herotile"><div class="tn w8" style="font-size:20px">${n}</div><div class="w6" style="color:rgba(255,255,255,.85);font-size:11px;margin-top:2px">${l}</div></div>`).join("")}</div>
    <div class="row" style="gap:10px;margin-top:16px;position:relative"><a class="herobtn ps" href="/ipos?status=open" data-testid="hero-live-btn" style="background:#fff;color:var(--heroBtnInk)">View live IPOs</a><a class="herobtn ps" href="/calendar" data-testid="hero-calendar-btn" style="background:rgba(255,255,255,.16);color:#fff">IPO calendar</a></div>
  </section>`;
  const QA = [["purple","activity","Live IPOs","/ipos?status=open"],["blue","clock","Upcoming","/ipos?status=upcoming"],["purple","trend","Top GMP","/ipos?sort=gmp"],["orange","check","Allotment","/allotment"],["blue","landmark","Mainboard","/ipos?type=Mainboard"],["orange","store","SME","/ipos?type=SME"],["green","flag","Listed","/ipos?status=listed"],["purple","bookmark","Watchlist","/watchlist"]];
  const TINT = {purple:["brandSoft","brandInk"],green:["upSoft","up"],blue:["blueSoft","blue"],orange:["warnSoft","warn"]};
  const cols = desk ? 2 : 4;
  const quick = `<nav class="quick sf" aria-label="Quick links"><div style="display:flex;flex-wrap:wrap">${QA.map(([t,icn,l,r])=>`<a class="qa ps" href="${r}" data-testid="quick-${l}" style="width:${100/cols}%"><span class="qatile" style="background:var(--${TINT[t][0]})">${ic(icn,24,`var(--${TINT[t][1]})`)}</span>${l}</a>`).join("")}</div></nav>`;
  const sec = (t, r, style="") => `<div class="sechead" style="${style}"><h2 class="sectitle">${t}</h2><a class="seeall" href="${r}" data-testid="see-all-${t}" aria-label="See all ${t.toLowerCase()}">See all</a></div>`;
  const openCard = (i, full) => `<div class="opencard sf ps" data-testid="open-card-${esc(i.id)}" style="position:relative;${full?"width:100%":""}">
    <div class="row">${avatar(i.ini,i.tint)}<div class="f1" style="margin-left:12px"><a href="${ipoHref(i)}" class="ell w8" style="font-size:15px;display:block">${esc(i.name)}<span style="position:absolute;inset:0"></span></a><div class="ell w6 muted" style="font-size:12px;margin-top:3px">${esc(i.type)} · ${esc(i.exch)}</div></div></div>
    <div class="row" style="justify-content:space-between;margin-top:16px;align-items:flex-start"><div class="f1">${lbl("GMP (EST.)")}<div style="display:flex;align-items:baseline;gap:5px;margin-top:4px"><span class="tn w8" style="font-size:24px">${money(i.gmp)}</span>${gainText(i.gmpPct,13,800)}</div></div>
      <div style="display:flex;flex-direction:column;align-items:flex-end">${lbl("SUBSCRIBED")}<span class="tn w8" style="font-size:17px;margin-top:4px">${i.subsTotal!==null?subsStr(i.subsTotal):"—"}</span></div></div>
    <div class="row" style="justify-content:space-between;margin-top:16px;padding-top:12px;border-top:1px solid var(--line);gap:8px"><span class="tn w6 muted" style="font-size:12px;min-width:0">₹${groupIndian(i.priceLow)}–${groupIndian(i.priceHigh)} · Lot ${groupIndian(i.lot)}</span><span class="notepill" style="flex:none">${esc(i.note)}</span></div>
  </div>`;
  const err = ds === "error" ? `<div style="margin-top:12px">${errorCard()}</div>` : null;
  const openBlock = err || (open.length ? (desk ? `<div class="grid" style="gap:24px;margin-top:12px">${open.map(i=>`<div style="width:calc((100% - 48px) / 3)">${openCard(i,true)}</div>`).join("")}</div>` : `<div class="carousel" role="list" aria-label="Open IPOs" data-testid="open-carousel">${open.map(i=>openCard(i)).join("")}</div>`) : `<div style="margin-top:12px">${emptyCard("Nothing open right now","New IPOs show here as soon as bidding starts.")}</div>`);
  const upBlock = err ? "" : upcoming.length ? listCard(upcoming.map(i=>compactRow(i,money(i.gmp),i.gmpPct,"upcoming-row"))) : `<div style="margin-top:12px">${emptyCard("No upcoming IPOs","We'll list new IPOs here once dates are announced.")}</div>`;
  const liBlock = err ? "" : listed.length ? listCard(listed.map(i=>compactRow(i,money(i.listingPrice??0),i.listingGainPct??0,"listed-row"))) : `<div style="margin-top:12px">${emptyCard("No recent listings","Recently listed IPOs and their listing gains show here.")}</div>`;
  const footer = `<p class="foot">GMP is unofficial and indicative only, not investment advice.</p>`;
  if (desk){
    return tabsLayout("home", `${topBar("Home")}<div class="deskwrap fade">
      <div style="display:flex;gap:24px;align-items:stretch"><div style="flex:2">${hero}</div><div style="flex:1">${quick}</div></div>
      ${sec("Open now","/ipos?status=open","margin-top:24px")}${openBlock}
      ${err?"":`<div style="display:flex;gap:24px;margin-top:24px"><div class="f1">${sec("Upcoming","/ipos?status=upcoming","margin-top:0")}${upBlock}</div><div class="f1">${sec("Recently listed","/ipos?status=listed","margin-top:0")}${liBlock}</div></div>`}
      ${footer}</div>`);
  }
  const h = `<div class="fade" data-testid="home-scroll" style="padding:20px 16px 24px;${bp()==="tablet"?"max-width:720px;margin:0 auto":""}">
    <header class="row" style="gap:10px;margin-bottom:20px">${logoMark(44)}<div class="f1"><div class="w6 muted" style="font-size:12px">${WD[D(T).getUTCDay()]}, ${D(T).getUTCDate()} ${MON[D(T).getUTCMonth()]}</div><h1 class="w8" style="font-size:18px;margin-top:2px" tabindex="-1">Hello, Investor</h1></div>
      ${iconBtn(ic("search",22,"var(--ink)"),`data-act="go" data-href="/search" aria-label="Search" data-testid="home-search-btn"`)}${bellBtn()}</header>
    ${hero}<div style="margin-top:20px">${quick}</div>
    ${sec("Open now","/ipos?status=open")}${openBlock}
    ${err?"":sec("Upcoming","/ipos?status=upcoming")+upBlock+sec("Recently listed","/ipos?status=listed")+liBlock}
    ${footer}</div>`;
  return tabsLayout("home", h);
}

export function ipos(q){
  const st = ["all","open","upcoming","closed","listed"].includes(q.status) ? q.status : "all";
  const ty = ["Mainboard","SME"].includes(q.type) ? q.type : "all";
  const so = q.sort === "gmp" ? "gmp" : "date";
  const r = R.ipos(), ds = dstateOf(r), all = allIpos(), c = serverCounts(r, all);
  let list = all.filter(i=>(st==="all"||i.status===st)&&(ty==="all"||i.type===ty)); list = sortIpos(list, so);
  const desk = bp()==="desktop";
  const sc = ["all","open","upcoming","closed","listed"].map(k=>chip(`${k==="all"?"All":ST_LABEL[k]} · ${c[k]}`, st===k, "ipof", `data-k="status" data-v="${k}" data-testid="status-chip-${k}"`)).join("");
  const tc = chip("All types",ty==="all","ipof",'data-k="type" data-v="all" data-testid="type-chip-all"')+chip("Mainboard",ty==="Mainboard","ipof",'data-k="type" data-v="Mainboard" data-testid="type-chip-mainboard"')+chip("SME",ty==="SME","ipof",'data-k="type" data-v="SME" data-testid="type-chip-sme"')+`<span class="divider"></span>`+chip("By date",so==="date","ipof",'data-k="sort" data-v="date" data-testid="sort-chip-date"')+chip("Top GMP %",so==="gmp","ipof",'data-k="sort" data-v="gmp" data-testid="sort-chip-gmp"');
  const emptyMsg = emptyCard("Nothing here","No IPOs match these filters. Try another status or type.", {action: (st!=="all"||ty!=="all") ? `<button class="retry ps" data-act="clearf">Clear filters</button>` : ""});
  const countTxt = `<p class="count" aria-live="polite">${list.length} ${list.length===1?"IPO":"IPOs"}</p>`;
  const body = ds==="loading" ? loadingBlock(3, desk ? (UI.view==="table" ? 1 : ipoCols()) : bp()==="tablet" ? 2 : 1) : ds==="error" ? errorCard() : !list.length ? emptyMsg
    : desk ? (UI.view==="table" ? ipoTable(list) : ipoGrid(list, ipoCols())) : bp()==="tablet" ? ipoGrid(list,2) : `<div class="stack14" data-testid="ipos-list">${list.map(ipoCard).join("")}</div>`;
  if (desk){
    const toggle = `<div class="toggle" role="group" aria-label="View">${[["cards","grid","Cards"],["table","rows","Table"]].map(([m,icn,l])=>`<button data-act="view" data-v="${m}" data-testid="view-${m}" aria-pressed="${UI.view===m}">${ic(icn,16)}${l}</button>`).join("")}</div>`;
    return tabsLayout("ipos", `${topBar("IPOs")}<div class="deskwrap fade"><div style="display:flex;flex-direction:column;gap:12px"><div class="chipwrap" role="group" aria-label="Status">${sc}</div><div class="chipwrap" role="group" aria-label="Type and sort">${tc}<span class="divider"></span>${toggle}</div></div>
      <div style="margin-top:16px">${countTxt}</div><div style="margin-top:12px">${body}</div></div>`);
  }
  const tw = bp()==="tablet" ? "max-width:720px;margin:0 auto;width:100%;" : "";
  return tabsLayout("ipos", `<div class="fade"><div style="padding-top:12px"><div class="row" style="justify-content:space-between;padding:0 16px;${tw}"><h1 class="w8" style="font-size:24px" tabindex="-1">IPOs</h1>${iconBtn(ic("search",22,"var(--ink)"),`data-act="go" data-href="/search" aria-label="Search" data-testid="ipos-search-btn"`)}</div>
    <div class="chiprow" role="group" aria-label="Status">${sc}</div><div class="chiprow" role="group" aria-label="Type and sort">${tc}</div>
    <div style="padding:0 16px;margin:2px 0 8px;${tw}">${countTxt}</div></div>
    <div style="padding:6px 16px 24px;${tw}">${body}</div></div>`);
}
function ipoTable(list){
  const C = {co:"flex:2.4",st:"flex:1",pr:"flex:1.1",lot:"flex:.8",g:"flex:1.1",sub:"flex:1",d:"flex:1.2",star:"width:36px"};
  return `<div class="tbl sf" role="table" aria-label="IPOs"><div class="thead" role="row">${[["COMPANY","co"],["STATUS","st"],["PRICE BAND","pr"],["LOT","lot"],["GMP","g"],["SUBSCRIBED","sub"],["DATES","d"],["","star"]].map(([t,k])=>`<span class="th" role="columnheader" style="${C[k]}">${t}</span>`).join("")}</div>
    ${list.map(i=>{const L=i.status==="listed";return `<div class="trow" role="row" data-href="${ipoHref(i)}">
      <div class="row" role="cell" style="${C.co}">${avatar(i.ini,i.tint)}<div class="f1" style="margin-left:12px"><a href="${ipoHref(i)}" class="ell w7" style="font-size:14px;display:block">${esc(i.name)}</a><div class="ell w6 muted" style="font-size:12px;margin-top:2px">${esc(i.type)} · ${esc(i.exch)}</div></div></div>
      <div role="cell" style="${C.st}">${statusPill(i.status)}</div><span role="cell" class="cell tn" style="${C.pr}">${priceBand(i.priceLow,i.priceHigh)}</span><span role="cell" class="cell tn" style="${C.lot}">${groupIndian(i.lot)}</span>
      <div role="cell" style="${C.g};display:flex;align-items:baseline;gap:5px"><span class="cell tn w8">${L?money(i.listingPrice??0):money(i.gmp)}</span>${gainText(L?(i.listingGainPct??0):i.gmpPct,12,700)}</div>
      <span role="cell" class="cell tn" style="${C.sub}">${i.subsTotal!==null?subsStr(i.subsTotal):"—"}</span><span role="cell" class="cell tn muted" style="${C.d}">${esc(i.openLabel)} – ${esc(i.closeLabel)}</span>
      <div role="cell" style="${C.star};display:flex;justify-content:flex-end">${starBtn(i.id,"ps",20,"table-star")}</div></div>`}).join("")}</div>`;
}

/* SEO head (ipo/[id].tsx <Head>, _layout.tsx defaults). Crawlers that run JS see the per-IPO text. */
const META_DEFAULT = { desc:"IPO Saathi: live GMP, subscription, allotment status and IPO calendar. Har IPO mein aapka saathi.", ogTitle:"IPO Saathi — Indian IPO tracker", ogDesc:"Live GMP, subscription, allotment and IPO calendar for Indian IPOs." };
function setMeta(desc, ogTitle, ogDesc){
  for (const [sel, v] of [['meta[name="description"]',desc],['meta[property="og:title"]',ogTitle],['meta[property="og:description"]',ogDesc]]){
    const m = document.querySelector(sel); if (m && m.getAttribute("content") !== v) m.setAttribute("content", v);
  }
}

/* ---- IPO detail · Overview sections (work item 13, prototype v0.2 parity) ---- */
const crore = v => `₹${groupIndian(v)} Cr`;
const pctTxt = v => `${Number(v).toFixed(Number.isInteger(Number(v)) ? 0 : 2).replace(/\.?0+$/,"")}%`;
const secCard = (title, inner, extra="") => `<section class="card sf" style="margin-top:14px" ${extra}>${lbl(title)}${inner}</section>`;
const bar3 = (segs, label) => `<div class="bar3" role="img" aria-label="${esc(label)}">${segs.filter(g=>g.w>0).map(g=>`<span class="${g.cls}" style="width:${g.w}%"></span>`).join("")}</div>
  <div class="lgdrow">${segs.map(g=>`<span class="lgd"><i class="${g.cls}"></i>${esc(g.label)}</span>`).join("")}</div>`;
const RES_LABEL = { qib:"QIB", nii:"NII", retail:"Retail", employee:"Employee", shareholder:"Shareholder", marketMaker:"Market maker" };

export function calcState(i){
  const L = i.limits; if (!L) return null;
  const cur = UI.calc && UI.calc.id === i.id ? UI.calc : { id:i.id, cat:"retail", lots:null };
  const c = L[cur.cat] || L.retail, hi = c.maxLots == null ? c.minLots + 60 : c.maxLots;
  const lots = Math.min(hi, Math.max(c.minLots, cur.lots == null ? c.minLots : cur.lots));
  return { cat: L[cur.cat] ? cur.cat : "retail", c, lots, lo:c.minLots, hi };
}

function calcCard(i){
  const L = i.limits, S = calcState(i); if (!L || !S) return "";
  const cats = [["retail", L.sme ? "Individual" : "Retail"], ["shni","S-HNI"], ["bhni","B-HNI"]];
  const row = (label, n) => n == null
    ? `<div class="ctrow"><span class="w7 muted">${label}</span><span class="tn w7">No cap</span><span class="tn w7">—</span><span class="tn w7">—</span></div>`
    : `<div class="ctrow"><span class="w7 muted">${label}</span><span class="tn w7">${n}</span><span class="tn w7">${groupIndian(n*i.lot)}</span><span class="tn w7">${money(n*L.lotAmount)}</span></div>`;
  const profit = S.lots * i.lot * i.gmp;
  const note = L.sme
    ? "SME rules: individual investors bid 2 lots. S-HNI from 3 lots up to ₹10 lakh, B-HNI above. Estimate only, not advice."
    : "Retail: up to ₹2 lakh · S-HNI: ₹2–10 lakh · B-HNI: above ₹10 lakh. Estimate only, not advice.";
  return secCard("HOW MUCH CAN I APPLY?", `
    <div class="row" style="gap:8px;margin-top:12px" role="group" aria-label="Investor category">${cats.map(([k,l])=>`<button class="chip ps" style="flex:1;justify-content:center;padding:0 8px" aria-pressed="${S.cat===k}" data-act="calcCat" data-id="${esc(i.id)}" data-v="${k}" data-testid="calc-cat-${k}">${l}</button>`).join("")}</div>
    <div class="ctbl" style="margin-top:14px"><div class="ctrow cthead"><span></span><span>Lots</span><span>Shares</span><span>Amount</span></div>${row("Min", S.c.minLots)}${row("Max", S.c.maxLots)}</div>
    <div class="row" style="gap:12px;margin-top:14px;padding-top:14px;border-top:1px solid var(--line)">
      <div class="stepper f1" role="group" aria-label="Number of lots" style="justify-content:space-between">
        <button class="ps" data-act="calcLots" data-id="${esc(i.id)}" data-v="-1" data-cat="${S.cat}" data-cur="${S.lots}" aria-label="One lot fewer" ${S.lots<=S.lo?"disabled":""}>−</button>
        <div style="text-align:center"><div class="tn w8" style="font-size:17px" aria-live="polite" data-testid="calc-lots">${S.lots} ${S.lots===1?"lot":"lots"} · ${groupIndian(S.lots*i.lot)} shares</div><div class="tn w6 muted" style="font-size:12px;margin-top:2px">${money(S.lots*L.lotAmount)} at upper price</div></div>
        <button class="ps" data-act="calcLots" data-id="${esc(i.id)}" data-v="1" data-cat="${S.cat}" data-cur="${S.lots}" aria-label="One lot more" ${S.lots>=S.hi?"disabled":""}>+</button>
      </div></div>
    <div class="row" style="justify-content:space-between;margin-top:12px;border-radius:14px;background:var(--bg);padding:12px 14px">
      <span class="w7" style="font-size:13px">Est. profit at current GMP</span>
      ${i.gmp > 0 ? `<span class="tn w8 up" style="font-size:15px" data-testid="calc-profit">+${money(profit)}</span>` : `<span class="w7 muted" style="font-size:13px" data-testid="calc-profit">GMP not available</span>`}</div>
    <p class="w5 muted" style="font-size:12px;line-height:17px;margin-top:10px">${note}</p>`, 'data-testid="calc-card"');
}

function issueCard(i){
  const d = i.details || {};
  const has = ["freshCr","ofsCr","faceValue","marketCapCr","promoterPre","promoterPost","issueType"].some(k => d[k] != null);
  if (!has) return "";
  const total = (d.freshCr ?? 0) + (d.ofsCr ?? 0) || i.sizeCr || 0;
  const split = d.freshCr != null && d.ofsCr != null && total > 0
    ? `<div style="margin-top:12px">${bar3([{cls:"s1",w:d.freshCr/total*100,label:`Fresh issue ${crore(d.freshCr)}`},{cls:"s2",w:d.ofsCr/total*100,label:`Offer for sale ${crore(d.ofsCr)}`}], `Fresh issue ${crore(d.freshCr)}, offer for sale ${crore(d.ofsCr)}`)}</div>` : "";
  const stats = [
    d.faceValue != null && ["Face value", `₹${groupIndian(d.faceValue)}/share`],
    d.marketCapCr != null && ["Market cap", crore(d.marketCapCr)],
    (d.promoterPre != null || d.promoterPost != null) && ["Promoter holding", `${d.promoterPre!=null?pctTxt(d.promoterPre):"—"} → ${d.promoterPost!=null?pctTxt(d.promoterPost):"—"}`],
    d.issueType && ["Issue type", d.issueType],
  ].filter(Boolean);
  return `<section class="card sf" style="margin-top:14px" data-testid="issue-card"><div class="row" style="justify-content:space-between">${lbl("ISSUE STRUCTURE")}${i.sizeCr?`<span class="tn w8" style="font-size:13px">${crore(i.sizeCr)}</span>`:""}</div>${split}
    ${stats.length?`<div class="g2" style="margin-top:14px;${split?"padding-top:14px;border-top:1px solid var(--line)":""}">${stats.map(([l,v])=>`<div>${lbl(l)}<div class="tn w8" style="font-size:15px;margin-top:4px">${esc(v)}</div></div>`).join("")}</div>`:""}</section>`;
}

function reservationCard(i){
  const r = (i.details || {}).reservation; if (!r) return "";
  const keys = Object.keys(RES_LABEL).filter(k => r[k] > 0);
  if (!keys.length) return "";
  const cls = ["s1","s2","s3","s4","s5","s6"];
  const segs = keys.map((k,n) => ({ cls: cls[n], w: r[k], label: `${RES_LABEL[k]} ${pctTxt(r[k])}` }));
  const disc = (i.details || {}).employeeDiscount;
  return secCard("RESERVATION", `<div style="margin-top:12px">${bar3(segs, segs.map(s=>s.label).join(", "))}</div>
    ${disc?`<p class="w7" style="font-size:13px;margin-top:12px;padding-top:12px;border-top:1px solid var(--line)">Employee discount ₹${groupIndian(disc)}/share</p>`:""}`, 'data-testid="reservation-card"');
}

function objectsCard(i){
  const d = i.details || {};
  const ofsOnly = d.freshCr === 0 && d.ofsCr > 0;
  if (!ofsOnly && !(d.objects && d.objects.length)) return "";
  const body = ofsOnly
    ? `<p class="w4" style="font-size:14px;line-height:21px;margin-top:10px">The company receives no money from this issue. All proceeds go to the selling shareholders.</p>`
    : `<ul class="objs">${d.objects.map(o=>`<li>${esc(o)}</li>`).join("")}</ul>`;
  return secCard("OBJECTS OF THE ISSUE", body, 'data-testid="objects-card"');
}

function lmCard(i){
  const s = i.leadManagerStats || []; if (!s.length) return "";
  return `<section class="card sf" style="margin-top:14px;padding:0;overflow:hidden" data-testid="lm-card"><div style="padding:14px 16px 4px">${lbl("LEAD MANAGER TRACK RECORD")}</div>${s.map(m=>`
    <div class="row lmrow"><div class="etile" style="width:40px;height:40px;border-radius:12px;margin:0;background:var(--brandSoft)">${ic("landmark",20,"var(--brandInk)")}</div>
      <div class="f1" style="margin-left:12px;min-width:0"><div class="w7" style="font-size:14px">${esc(m.name)}</div><div class="tn w6 muted" style="font-size:12px;margin-top:3px">${m.listed ? `${m.listed} IPO${m.listed===1?"":"s"} tracked · ${m.inProfitPct}% listed in profit` : "No listings tracked yet"}</div></div>
      ${m.avgGainPct!=null?`<div style="text-align:right;flex:none">${gainText(m.avgGainPct,14,800)}<div class="w6 muted" style="font-size:11px;margin-top:2px">avg listing gain</div></div>`:""}</div>`).join("")}</section>`;
}

function docsCard(i){
  const d = i.details || {};
  const docs = [d.drhpUrl && ["Draft red herring prospectus","DRHP",d.drhpUrl], d.rhpUrl && ["Red herring prospectus","RHP",d.rhpUrl]].filter(Boolean);
  if (!docs.length) return "";
  return `<section class="card sf" style="margin-top:14px;padding:0;overflow:hidden" data-testid="docs-card"><div style="padding:14px 16px 4px">${lbl("DOCUMENTS")}</div>${docs.map(([t,s,u])=>`
    <a class="row lmrow ps" href="${esc(u)}" target="_blank" rel="noopener noreferrer"><div class="etile" style="width:40px;height:40px;border-radius:12px;margin:0;background:var(--blueSoft)">${ic("file",20,"var(--blue)")}</div>
      <div class="f1" style="margin-left:12px"><div class="w7" style="font-size:14px;color:var(--ink)">${t}</div><div class="w6 muted" style="font-size:12px;margin-top:3px">${s} · opens in a new tab</div></div>${ic("external",18,"var(--muted)")}</a>`).join("")}</section>`;
}

function faqCard(i){
  const L = i.limits, d = i.details || {}, tl = i.timeline || [];
  const refund = tl.find(s=>s.label==="Refunds initiated");
  const qa = [
    [`When does the ${i.name} IPO open and close?`, `Bidding runs from ${i.openLabel} to ${i.closeLabel}, 10 AM to 5 PM. UPI mandates must be approved by 5 PM on ${i.closeLabel}.`],
    ["What is the lot size and minimum investment?", `1 lot is ${groupIndian(i.lot)} shares. ${L && L.sme ? `Individual investors must bid 2 lots, which is ${money(i.minInvestment)} at the upper price.` : `At the upper price of ₹${groupIndian(i.priceHigh)}, the minimum retail bid is ${money(i.minInvestment)}.`}`],
    ["When is the allotment date?", `Allotment is expected on ${i.allotLabel}.${refund?` Refunds and demat credit follow on ${refund.dateLabel}.`:""}`],
    ["When will it list?", `Listing is expected on ${i.listLabel} on ${i.exch || "the exchange"}.`],
  ];
  if (d.freshCr != null && d.ofsCr != null) qa.push(["Is this a fresh issue or an offer for sale?",
    d.ofsCr === 0 ? `It is entirely a fresh issue of ${crore(d.freshCr)}. All money goes to the company.`
    : d.freshCr === 0 ? `It is entirely an offer for sale of ${crore(d.ofsCr)}. The company receives no money.`
    : `It combines a fresh issue of ${crore(d.freshCr)} and an offer for sale of ${crore(d.ofsCr)}.`]);
  return `<section class="card sf" style="margin-top:14px;padding:0;overflow:hidden" data-testid="faq-card"><div style="padding:14px 16px 4px">${lbl("FAQS")}</div>${qa.map(([q,a])=>`
    <details class="faq"><summary class="w7">${esc(q)}${ic("chevDown",18,"var(--muted)")}</summary><p class="w5 muted">${esc(a)}</p></details>`).join("")}</section>`;
}

function overviewPanel(i, tlCard){
  const L = i.status === "listed" && i.listingPrice != null;
  const listCardHtml = L ? secCard("LISTING PERFORMANCE", `<div class="g3" style="margin-top:12px">${[["Issue price",money(i.priceHigh),""],["Listing price",money(i.listingPrice),""],["Listing gain",null,i.listingGainPct]].map(([l,v,g])=>`<div>${lbl(l)}<div class="tn w8" style="font-size:15px;margin-top:4px">${v!=null?v:gainText(g,15,800)}</div></div>`).join("")}</div>`, 'data-testid="listing-card"') : "";
  const info = [["Exchange",i.exch],["Registrar",i.registrar],["Bid timing","10 AM – 5 PM, UPI cut-off 5 PM"]].filter(([,v])=>v);
  return `${offerCard(i)}${listCardHtml}${calcCard(i)}${tlCard}${issueCard(i)}${reservationCard(i)}${objectsCard(i)}${lmCard(i)}
    <div class="card sf" style="margin-top:14px">${info.map(([l,v])=>`<div class="inforow"><span class="w6 muted" style="font-size:13px;flex:none;white-space:nowrap">${l}</span><span class="w7" style="font-size:13px;text-align:right">${esc(v)}</span></div>`).join("")}</div>
    ${docsCard(i)}
    ${i.about?`<div class="card sf" style="margin-top:14px">${lbl("ABOUT THE COMPANY")}<p class="w4" style="font-size:14px;line-height:22px;margin-top:10px">${esc(i.about)}</p></div>`:""}
    ${faqCard(i)}`;
}
const minsAgo = ts => { const m = Math.round((Date.now() - new Date(ts).getTime())/60000); return isNaN(m) || m < 0 ? null : m < 1 ? "just now" : m < 60 ? `${m} min ago` : null; };
export function detail(slug, q){
  const r = R.detail(slug), ds = r.s === "notfound" ? "ok" : dstateOf(r);
  if (ds === "loading"){ /* skeleton detail: header, GMP highlight, stats card, tabs, timeline */
    const dk = bp()==="desktop";
    const sk = `<div class="row" style="margin-top:14px">${skel(60,60,20)}<div class="f1" style="margin-left:14px;display:flex;flex-direction:column;gap:9px">${skel("60%",20)}${skel("38%",14,999)}</div></div>
      <div class="gmphl" aria-hidden="true"><div class="f1" style="display:flex;flex-direction:column;gap:8px">${skel(150,10)}${skel(120,30)}${skel(130,12)}</div><div style="display:flex;flex-direction:column;gap:8px;align-items:flex-end">${skel(80,10)}${skel(70,18)}</div></div>
      <div class="card sf" style="margin-top:14px" aria-hidden="true">${[0,1].map(r=>`<div class="row" style="gap:12px;${r?"margin-top:16px":""}">${[0,1].map(()=>`<div class="f1" style="display:flex;flex-direction:column;gap:6px">${skel("45%",10)}${skel("70%",16)}</div>`).join("")}</div>`).join("")}</div>
      <div style="margin-top:14px">${skel("100%",44,14)}</div>
      <div class="card sf" style="margin-top:14px" aria-hidden="true">${skel(90,10)}${[0,1,2,3].map(()=>`<div class="row" style="gap:12px;margin-top:16px">${skel(16,16,999)}<span class="f1">${skel("50%",13)}</span>${skel(48,12)}</div>`).join("")}</div>`;
    return `<main id="main" tabindex="-1" aria-busy="true">${offlineBar()}<div style="padding:8px 16px calc(100px + env(safe-area-inset-bottom, 0px));max-width:${dk?"1200px":"720px"};margin:0 auto">
      <div class="row" style="justify-content:space-between">${iconBtn(ic("back",22,"var(--ink)"),'data-act="back" aria-label="Back"')}${skel(44,44,999)}</div>
      <div role="status"><span class="sr">Loading IPO details…</span>${dk?`<div style="max-width:760px">${sk}</div>`:sk}</div></div></main>`;
  }
  if (ds === "error") return `<main id="main" tabindex="-1" style="max-width:720px;margin:0 auto;padding:16px">${backHeader("IPO")}<div style="margin-top:16px">${errorCard("this IPO")}</div></main>`;
  const i = r.s === "notfound" ? null : r.d;
  if (!i) return `<main id="main" tabindex="-1" style="max-width:720px;margin:0 auto;padding:12px 0">${backHeader("Not found")}<div style="padding:16px">${emptyCard("IPO not found","This IPO doesn't exist or was removed. Browse all IPOs instead.",{action:`<a class="retry ps" href="/ipos" style="display:inline-flex;align-items:center">Browse IPOs</a>`})}</div></main>`;
  document.title = `${i.name} IPO: GMP, Price Band, Dates & Subscription | IPO Saathi`;
  { const latest = i.status==="listed" ? `listed at ${money(i.listingPrice ?? 0)}` : `GMP ${money(i.gmp)} (${i.gmpPct >= 0 ? "+" : ""}${i.gmpPct}%)`;
    const d = `${i.name} ${i.type} IPO — price band ${priceBand(i.priceLow, i.priceHigh)}, bidding ${i.openLabel}–${i.closeLabel}, listing ${i.listLabel}. Latest ${latest}.`;
    setMeta(d, document.title, d); }
  const tab = ["overview","subscription","gmp"].includes(q.tab) ? q.tab : "overview";
  const L = i.status==="listed", w = isWatched(i.id), desk = bp()==="desktop";
  const header = `<div class="row" style="margin-top:14px">${avatar(i.ini,i.tint,60)}<div class="f1" style="margin-left:14px"><h1 class="w8" style="font-size:21px" tabindex="-1">${esc(i.name)}</h1><div class="row" style="gap:8px;margin-top:6px">${statusPill(i.status)}<span class="ell w6 muted" style="font-size:12px">${esc(i.type)} · ${esc(i.exch)}</span></div></div></div>`;
  const gmphl = `<div class="gmphl"><div class="f1">${lbl(L?"LISTING PRICE":"GREY MARKET PREMIUM","var(--brandInk)")}<div class="tn w8" style="font-size:32px;margin:4px 0;color:var(--brandInk)">${L?money(i.listingPrice??0):money(i.gmp)}</div><div style="display:flex;align-items:baseline;gap:5px">${gainText(L?(i.listingGainPct??0):i.gmpPct,14,800)}<span class="w5 muted" style="font-size:12px">${L?"vs issue price":"est. listing gain"}</span></div></div>
    <div style="display:flex;flex-direction:column;align-items:flex-end">${lbl(L?"ISSUE PRICE":"EST. LISTING")}<div class="tn w8" style="font-size:19px;margin-top:6px">${L?money(i.priceHigh):money(i.priceHigh+i.gmp)}</div></div></div>`;
  const stat = (l,v) => `<div class="f1">${lbl(l)}<div class="tn w8" style="font-size:16px;margin-top:4px">${v}</div></div>`;
  const stats = `<div class="card sf" style="margin-top:14px"><div class="row" style="gap:12px;align-items:flex-start">${stat("PRICE BAND",priceBand(i.priceLow,i.priceHigh))}${stat("LOT SIZE",`${groupIndian(i.lot)} shares`)}</div><div class="row" style="gap:12px;margin-top:16px;align-items:flex-start">${stat("MIN. INVESTMENT",money(i.minInvestment))}${stat("ISSUE SIZE",`₹${groupIndian(i.sizeCr)} Cr`)}</div></div>`;
  const seg = `<div class="seg" role="tablist" aria-label="IPO details">${[["overview","Overview"],["subscription","Subscription"],["gmp","GMP"]].map(([k,l])=>`<button class="ps" role="tab" id="tab-${k}" aria-controls="tabpanel" aria-selected="${tab===k}" data-act="dtab" data-v="${k}" data-testid="seg-${k}">${l}</button>`).join("")}</div>`;
  const tl = i.timeline;
  const tlCard = `<div class="card sf" style="margin-top:14px">${lbl("TIMELINE")}<ol style="margin-top:12px;list-style:none">${tl.map((s,n)=>{const last=n===tl.length-1, nx=tl[n+1];
    const dot = s.state==="done" ? "background:var(--brandInk)" : s.state==="current" ? "background:var(--card);border:4px solid var(--brandInk)" : "background:var(--card);border:2px solid var(--line)";
    return `<li style="display:flex"><div style="width:24px;display:flex;flex-direction:column;align-items:center"><span class="tldot" style="${dot}"></span>${last?"":`<span style="width:2px;flex:1;margin:4px 0;background:${nx&&nx.state==="done"?"var(--brandInk)":"var(--line)"}"></span>`}</div>
      <div class="f1" style="display:flex;justify-content:space-between;padding-bottom:${last?0:20}px;margin-left:12px"><span class="w7" style="font-size:14px">${esc(s.label)}<span class="sr"> · ${s.state==="done"?"done":s.state==="current"?"current step":"upcoming"}</span></span><span class="tn w7" style="font-size:13px;margin-left:8px;flex:none;white-space:nowrap;color:${s.isToday?"var(--brandInk)":"var(--muted)"}">${s.isToday?"Today":esc(s.dateLabel)}</span></div></li>`}).join("")}</ol></div>`;
  let panel;
  if (tab==="overview"){
    panel = overviewPanel(i, desk ? "" : tlCard);
  } else if (tab==="subscription"){
    if (!i.subs) panel = `<div class="card sf" style="margin-top:14px;display:flex;flex-direction:column;align-items:center;padding:28px 16px;text-align:center"><div class="etile" style="background:var(--blueSoft)">${ic("clock",26,"var(--blue)")}</div><div class="etitle">Bidding hasn't started</div><div class="ebody" style="padding:0 8px">Bidding opens on ${esc(i.openLabel)}. Live category-wise subscription shows here once bids start.</div></div>`;
    else { const s=i.subs, mx=Math.max(s.qib,s.nii,s.retail,s.total), ago = minsAgo(i.lastSyncedAt || i.updatedAt);
      panel = `<div class="card sf" style="margin-top:14px"><div class="row" style="justify-content:space-between">${lbl("SUBSCRIPTION STATUS")}<span class="w6 muted" style="font-size:12px">${i.status==="open"?(ago?`Live · updated ${ago}`:"Live"):"Final"}</span></div>
        <div style="display:flex;align-items:baseline;gap:6px;margin:10px 0 16px"><span class="tn w8" style="font-size:34px">${subsStr(s.total)}</span><span class="w6 muted" style="font-size:14px">overall</span></div>
        ${[["QIB",s.qib],["NII (HNI)",s.nii],["Retail",s.retail],["Total",s.total,1]].map(([l,v,t])=>`<div style="margin-bottom:14px"><div class="row" style="justify-content:space-between;margin-bottom:6px"><span class="w7" style="font-size:13px">${l}</span><span class="tn w7" style="font-size:13px">${subsStr(v)}</span></div><div class="trk" role="img" aria-label="${l} ${subsStr(v)}"><div class="fill" style="--w:${Math.max(v/(mx||1)*100,3)}%;background:${t?"var(--brandInk)":"var(--bar)"}"></div></div></div>`).join("")}
        <p class="w5 muted" style="font-size:12px;line-height:17px;margin-top:4px">QIB: institutions · NII: high-net-worth individuals · Retail: bids up to ₹2 lakh</p></div>`; }
  } else {
    const h=i.gmpHistory.slice(-7), mx=Math.max(...h,1), labels=["D-6","D-5","D-4","D-3","D-2","D-1",L?"Final":"Today"].slice(7-h.length);
    panel = `<div class="card sf" style="margin-top:14px">${lbl("GMP TREND · LAST 7 SESSIONS")}<div class="gchart" role="img" aria-label="GMP over the last 7 sessions: ${h.map((v,n)=>`${labels[n]} ₹${v}`).join(", ")}">${h.map((v,n)=>`<div class="gcol"><span class="tn w8 muted" style="font-size:11px;margin-bottom:6px">₹${v}</span><div class="garea"><div class="gfill" style="--h:${Math.max(v/mx*100,4)}px;background:${n===h.length-1?"var(--brandInk)":"var(--bar)"}"></div></div><span class="w6 muted" style="font-size:11px;margin-top:8px">${labels[n]}</span></div>`).join("")}</div></div>
      <div class="card sf" style="margin-top:14px;display:flex;align-items:center;gap:14px"><div class="etile" style="background:var(--warnSoft);margin-bottom:0">${ic("shieldAlert",24,"var(--warn)")}</div><p class="f1 w5 muted" style="font-size:13px;line-height:18px">GMP is unofficial grey-market data shown for information only. It is not investment advice and can change sharply before listing.</p></div>`;
  }
  let cta;
  const id = esc(i.id);
  if (i.status==="open") cta = `<button class="primary ps" data-testid="detail-primary-btn" data-act="cta" data-k="apply" data-id="${id}" ${desk?'style="width:100%;flex:none"':""}>Apply via broker</button>`;
  else if (i.status==="upcoming") cta = reminderSet().has(i.id)
    ? `<button class="primary ps" data-testid="detail-primary-btn" data-act="cta" data-k="unremind" data-id="${id}" aria-pressed="true" ${desk?'style="width:100%;flex:none"':""}>${ic("bell",18,"#fff")}Reminder set · ${esc(i.openLabel)}</button>`
    : `<button class="primary ps" data-testid="detail-primary-btn" data-act="cta" data-k="remind" data-id="${id}" ${desk?'style="width:100%;flex:none"':""}>Remind me</button>`;
  else if (i.allotPassed) cta = `<a class="primary ps" data-testid="detail-primary-btn" href="/allotment?ipo=${encodeURIComponent(i.id)}" ${desk?'style="width:100%;flex:none"':""}>Check allotment</a>`;
  else cta = `<button class="primary ps" data-testid="detail-primary-btn" data-act="cta" data-k="allot" data-id="${id}" ${desk?'style="width:100%;flex:none"':""}>Allotment ${esc(i.allotLabel)}</button>`;
  const watch = `<button class="watchbtn ps" data-act="star" data-id="${id}" data-testid="detail-watch-btn" aria-pressed="${w}" ${desk?'style="width:100%"':""}>${w?"Watching":"Watch"}</button>`;
  const content = `${header}${gmphl}${stats}${seg}<div id="tabpanel" role="tabpanel" aria-labelledby="tab-${tab}">${panel}</div>`;
  if (desk){
    return `<main id="main" tabindex="-1" class="fade">${offlineBar()}<div style="max-width:1200px;margin:0 auto;padding:20px 32px 48px">
      <nav aria-label="Breadcrumb" class="w6 muted" style="font-size:13px"><a href="/ipos" data-testid="breadcrumb-ipos">IPOs</a>&nbsp; / &nbsp;<span aria-current="page">${esc(i.name)}</span></nav>
      <div style="display:flex;gap:24px;margin-top:12px;align-items:flex-start"><div style="flex:1.6;min-width:0">${content}</div>
      <aside style="flex:1;position:sticky;top:104px"><div class="card sf">${watch}<div style="height:10px"></div>${cta}</div>${tlCard}</aside></div></div></main>`;
  }
  return `<main id="main" tabindex="-1" class="fade">${offlineBar()}<div data-testid="detail-scroll" style="padding:8px 16px calc(100px + env(safe-area-inset-bottom, 0px));${bp()==="tablet"?"max-width:720px;margin:0 auto":""}">
    <div class="row" style="justify-content:space-between">${iconBtn(ic("back",22,"var(--ink)"),'data-act="back" aria-label="Back" data-testid="detail-back"')}<button class="ib ps" data-act="star" data-id="${id}" data-testid="detail-star" aria-pressed="${w}" aria-label="${w?"Remove from":"Add to"} watchlist">${starSvg(w)}</button></div>
    ${content}</div><div class="bottombar">${watch}${cta}</div></main>`;
}

export function search(q){
  if (q.q !== undefined && UI.searchQ === "" ) UI.searchQ = q.q;
  const desk = bp()==="desktop", wide = desk || bp()==="tablet";
  return tabsLayout("search", `<div class="fade"><div style="padding:${desk?16:12}px 0 12px"><div style="${wide?`max-width:720px;margin:0 auto;${desk?"padding:0 16px":""}`:""}">
    ${backHeader("Search")}<div style="padding:0 16px;margin-top:14px"><div class="row" style="height:52px;border-radius:16px;border:1.5px solid var(--line);background:var(--card);padding:0 14px;gap:10px" role="search">${ic("search",20,"var(--muted)")}<label class="sr" for="sq">Search IPOs by company name</label><input id="sq" class="f1 w6" style="border:0;background:none;font-size:15px;color:var(--ink)" placeholder="Company name, e.g. Nimbus" value="${esc(UI.searchQ)}" autocomplete="off" data-input="search" data-testid="search-input"></div></div></div></div>
    <div id="sres" style="padding:0 16px 24px;${wide?"max-width:720px;margin:0 auto":""}">${searchResults()}</div></div>`);
}
export function searchResults(){
  const ds = dstateOf(R.ipos()); if (ds==="loading") return loadingBlock(); if (ds==="error") return errorCard();
  const all = allIpos(), t = UI.searchQ.trim().toLowerCase();
  let list, heading;
  if (!t){ list = all.filter(i=>i.status==="open"||i.status==="upcoming").sort((a,b)=>b.gmpPct-a.gmpPct).slice(0,5); heading = "Trending by GMP"; }
  else { list = all.filter(i=>i.name.toLowerCase().includes(t)); heading = `${list.length} result${list.length===1?"":"s"}`; }
  /* search.tsx: list header marginBottom 8 + the list's 14px gap */
  return `<p class="w7 muted" style="font-size:12px;margin-bottom:22px" aria-live="polite">${heading}</p>${list.length?`<div class="stack14" data-testid="search-list">${list.map(ipoCard).join("")}</div>`:t?emptyCard("No matches","No IPOs found for that name. Try a different company."):emptyCard("Nothing trending","Open and upcoming IPOs show here, ranked by GMP.")}`;
}

export function calendar(q){
  const T = TODAY();
  const m = /^\d{4}-(0[1-9]|1[0-2])$/.test(q.m||"") ? q.m : T.slice(0,7);
  const r = R.calendar(m), ds = dstateOf(r);
  if (ds==="loading"){ /* skeleton month grid + agenda */
    const dk = bp()==="desktop", ch = dk ? 72 : 46;
    const mk = `<section class="card sf" style="${dk?"flex:1.4;min-width:0":""}" aria-hidden="true"><div class="row" style="justify-content:space-between;margin-bottom:14px">${skel(130,18)}<div class="row" style="gap:8px">${skel(36,36,12)}${skel(36,36,12)}</div></div>
      ${Array.from({length:6},()=>`<div style="display:flex;gap:4px;margin-bottom:4px">${Array.from({length:7},()=>`<span class="f1">${skel("100%",ch,12)}</span>`).join("")}</div>`).join("")}</section>`;
    const ag = `<section style="${dk?"flex:1;min-width:0;":""}margin-top:20px" aria-hidden="true">${skel(170,18)}<div class="listcard sf" style="margin-top:12px">${[0,1].map(skelRow).join('<div class="sep"></div>')}</div></section>`;
    const sk = `<div role="status" aria-busy="true"><span class="sr">Loading the calendar…</span>${dk?`<div style="display:flex;gap:24px;align-items:flex-start">${mk}${ag}</div>`:mk+ag}</div>`;
    if (dk) return tabsLayout("calendar", `${topBar("IPO calendar",false)}<div class="deskwrap">${sk}</div>`);
    return tabsLayout("calendar", `<div style="padding:12px 16px 24px;${bp()==="tablet"?"max-width:720px;margin:0 auto":""}"><h1 class="w8" style="font-size:24px;margin-bottom:14px">IPO calendar</h1>${sk}</div>`);
  }
  const [Y,M] = m.split("-").map(Number), desk = bp()==="desktop";
  const todayDay = T.slice(0,7)===m ? Number(T.slice(8)) : null;
  const KINDS = [["open","Opens"],["close","Closes"],["allot","Allotment"],["list","Listing"]];
  const TINT = {Opens:["upSoft","up"],Closes:["warnSoft","warn"],Allotment:["blueSoft","blue"],Listing:["brandSoft","brandInk"]};
  const byDay = {};
  if (ds!=="error") (r.d||[]).forEach(e=>{ if (!TINT[e.kind] || String(e.date).slice(0,7)!==m) return; const d=e.day; (byDay[d]=byDay[d]||[]).push(e); });
  Object.values(byDay).forEach(l=>l.sort((a,b)=>KINDS.findIndex(k=>k[1]===a.kind)-KINDS.findIndex(k=>k[1]===b.kind)));
  const first = Object.keys(byDay).map(Number).sort((a,b)=>a-b)[0];
  const sel = UI.calSel[m] ?? todayDay ?? first ?? 1;
  const dim = new Date(Date.UTC(Y,M,0)).getUTCDate(), fdow = (new Date(Date.UTC(Y,M-1,1)).getUTCDay()+6)%7;
  const cells = Array(fdow).fill(null).concat(Array.from({length:dim},(_,k)=>k+1)); while (cells.length%7) cells.push(null);
  const cellH = desk ? 72 : 46;
  const wk = d => { const w=new Date(Date.UTC(Y,M-1,d)).getUTCDay(); return w===0||w===6; };
  const prev = M===1?`${Y-1}-12`:`${Y}-${String(M-1).padStart(2,"0")}`, next = M===12?`${Y+1}-01`:`${Y}-${String(M+1).padStart(2,"0")}`;
  let grid = "";
  for (let r=0;r<cells.length/7;r++){
    grid += `<div role="row" style="display:flex;gap:4px;margin-bottom:4px">` + cells.slice(r*7,r*7+7).map(d=>{
      if (d===null) return `<div role="gridcell" style="flex:1;height:${cellH}px"></div>`;
      const ev = byDay[d]||[], isT = d===todayDay, isS = d===sel;
      const marks = desk ? `<div style="display:flex;gap:3px;flex-wrap:wrap;justify-content:center">${ev.slice(0,2).map(e=>`<span class="inich" style="background:${isS?"rgba(255,255,255,.25)":`var(--${TINT[e.kind][0]})`};color:${isS?"#fff":`var(--${TINT[e.kind][1]})`}">${esc(e.ini)}</span>`).join("")}</div>`
        : `<div style="display:flex;gap:2px;height:5px;align-items:center">${ev.slice(0,4).map(e=>`<span class="cdot" style="background:${isS?"#fff":`var(--${TINT[e.kind][1]})`}"></span>`).join("")}</div>`;
      return `<button role="gridcell" class="daycell ps tn ${isT?"today":""}" style="height:${cellH}px;color:${isS?"var(--onBrand)":wk(d)?"var(--muted)":"var(--ink)"};font-weight:${isT?800:600}" aria-pressed="${isS}" data-act="calday" data-m="${m}" data-d="${d}" data-testid="cal-day-${d}" aria-label="${d} ${MONL[M-1]}${isT?", today":""}${ev.length?`, ${ev.length} event${ev.length>1?"s":""}`:""}">${d}${marks}</button>`;
    }).join("") + `</div>`;
  }
  const monthCard = `<section class="card sf" style="${desk?"flex:1.4;min-width:0":""}" aria-label="${MONL[M-1]} ${Y}">
    <div class="row" style="justify-content:space-between;margin-bottom:14px"><h2 class="w8" style="font-size:16px" aria-live="polite">${MONL[M-1]} ${Y}</h2><div class="row" style="gap:8px"><a class="mnav ps" href="/calendar?m=${prev}" aria-label="Previous month">${ic("chevL",18)}</a><a class="mnav ps" href="/calendar?m=${next}" aria-label="Next month">${ic("chev",18)}</a></div></div>
    <div role="grid"><div role="row" style="display:flex;gap:4px;margin-bottom:6px">${["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].map(w=>`<span role="columnheader" class="f1 w7 muted" style="text-align:center;font-size:11px">${w}</span>`).join("")}</div>${grid}</div>
    <div style="display:flex;flex-wrap:wrap;gap:14px;margin-top:12px">${KINDS.map(([,k])=>`<span class="row" style="gap:6px"><span class="cdot" style="background:var(--${TINT[k][1]})"></span><span class="w6 muted" style="font-size:12px">${k}</span></span>`).join("")}</div></section>`;
  const dev = byDay[sel]||[], wd = WD[new Date(Date.UTC(Y,M-1,sel)).getUTCDay()];
  const events = `<section style="${desk?"flex:1;min-width:0":""}"><div style="display:flex;align-items:baseline;justify-content:space-between;margin:20px 0 12px"><h2 class="w8" style="font-size:17px;min-width:0">${wd}, ${sel} ${MON[M-1]}${sel===todayDay?" (today)":""}</h2><span class="w6 muted" style="font-size:13px;margin-left:8px;flex:none;white-space:nowrap">${dev.length} ${dev.length===1?"event":"events"}</span></div>
    ${ds==="error" ? errorCard("the calendar") : !Object.keys(byDay).length ? emptyCard("No IPO events this month","Try another month. Dates show here once they are announced.") : !dev.length ? `<div class="card sf" style="text-align:center;padding:24px 16px"><p class="w5 muted" style="font-size:13px;line-height:18px">No IPO events on this day. Days with dots have activity.</p></div>`
      : `<div class="sf" style="border-radius:20px;overflow:hidden">${dev.map(e=>`<a class="row ps" href="${ipoHref(e)}" data-testid="event-${esc(e.ipoId||e.slug)}-${esc(e.kind)}" style="padding:14px 16px">${avatar(e.ini,e.tint)}<div class="f1" style="margin-left:12px"><div class="ell w7" style="font-size:14px">${esc(e.name)}</div><div class="tn w6 muted" style="font-size:12px;margin-top:3px">${esc(e.type)} · ₹${groupIndian(e.priceLow)}–${groupIndian(e.priceHigh)}</div></div><span class="kindpill" style="background:var(--${TINT[e.kind][0]});color:var(--${TINT[e.kind][1]})">${e.kind}</span></a>`).join('<div class="sepm"></div>')}</div>`}</section>`;
  if (desk) return tabsLayout("calendar", `${topBar("IPO calendar",false)}<div class="deskwrap fade"><div style="display:flex;gap:24px;align-items:flex-start">${monthCard}${events}</div></div>`);
  return tabsLayout("calendar", `<div class="fade" style="padding:12px 16px 24px;${bp()==="tablet"?"max-width:720px;margin:0 auto":""}"><h1 class="w8" style="font-size:24px;margin-bottom:14px" tabindex="-1">IPO calendar</h1>${monthCard}${events}</div>`);
}

export function alerts(){
  const r = R.alerts(), ds = dstateOf(r), desk = bp()==="desktop", wide = desk||bp()==="tablet";
  const TINT = {close:["warnSoft","warn"],open:["upSoft","up"],allotment:["blueSoft","blue"],listing:["brandSoft","brandInk"]};
  const list = (r.d||[]).filter(a=>TINT[a.kind]);
  const body = ds==="loading" ? loadingBlock() : ds==="error" ? errorCard("alerts") : !list.length ? emptyCard("No alerts right now","We'll notify you when an IPO opens, closes, allotment is out or a stock lists.")
    : `<ul class="stack14" style="list-style:none" data-testid="alerts-list">${list.map(a=>`<li><a class="sf ps" data-testid="alert-${esc(a.id||`${a.kind}-${a.slug}`)}" style="display:flex;align-items:flex-start;border-radius:20px;padding:16px;gap:12px" href="${a.kind==="allotment"?`/allotment?ipo=${encodeURIComponent(a.ipoId)}`:`/ipo/${encodeURIComponent(a.slug)}`}"><span class="center" style="width:40px;height:40px;border-radius:12px;flex:none;background:var(--${TINT[a.kind][0]})">${ic("bell",20,`var(--${TINT[a.kind][1]})`)}</span><span class="f1"><span class="w8" style="font-size:14px;display:block">${esc(a.title)}</span><span class="w5 muted" style="font-size:13px;margin-top:3px;line-height:18px;display:block">${esc(a.body)}</span></span><span class="w7 muted" style="font-size:11px;margin-left:6px;flex:none;white-space:nowrap">${esc(a.time)}</span></a></li>`).join("")}</ul>`;
  const wrap = `<div style="padding:0 ${desk?32:16}px 24px;${wide?"max-width:720px;margin:0 auto":""}">${body}</div>`;
  if (desk) return tabsLayout("alerts", `${topBar("Alerts",false)}<div class="fade">${wrap}</div>`);
  return tabsLayout("alerts", `<div class="fade"><div style="padding:12px 0">${backHeader("Alerts")}</div>${wrap}</div>`);
}

export function watchlist(){
  const ds = dstateOf(R.ipos(), R.watch()), desk = bp()==="desktop", wide = desk||bp()==="tablet";
  const ids = watchIds(), list = allIpos().filter(i=>ids.includes(i.id));
  const body = ds==="loading" ? loadingBlock() : ds==="error" ? errorCard("your watchlist") : !list.length ? emptyCard("No IPOs saved yet","Tap the star on any IPO to track it here and get alerts on key dates.") : `<div class="stack14" data-testid="watchlist-list">${list.map(ipoCard).join("")}</div>`;
  const wrap = `<div style="padding:6px ${desk?32:16}px 24px;${wide?"max-width:720px;margin:0 auto":""}">${body}</div>`;
  if (desk) return tabsLayout("watchlist", `${topBar("Watchlist",false)}<div class="fade">${wrap}</div>`);
  return tabsLayout("watchlist", `<div class="fade"><div style="padding:12px 0">${backHeader("Watchlist")}</div>${wrap}</div>`);
}

export function allotment(q){
  const desk = bp()==="desktop", tb = desk ? topBar("Allotment",false) : "";
  const me = R.me();
  if (!meKnown()){
    if (me.s === "error") return tabsLayout("allotment", `${tb}<div class="fade" style="padding:${desk?8:12}px ${desk?32:16}px 32px">${errorCard("allotment data")}</div>`);
    return tabsLayout("allotment", `${tb}${allotSkeleton(desk)}`);
  }
  if (!member()){
    return tabsLayout("allotment", `${tb}<div class="fade center" style="flex-direction:column;padding:28px;min-height:${desk?"calc(100vh - 72px)":"calc(100vh - 160px)"};text-align:center">
      <div class="center" style="width:72px;height:72px;border-radius:24px;background:var(--brandSoft);margin-bottom:18px">${ic("check",34,"var(--brandInk)",2.2)}</div>
      <h1 class="w8" style="font-size:24px" tabindex="-1">Sign in to check allotment</h1>
      <p class="w6 muted" style="font-size:13px;margin-top:8px;max-width:420px">Save your PANs securely and check every one of them in a single tap. Your PANs are encrypted and shown only to you.</p>
      <a class="ps center" data-testid="allotment-signin" href="/login?next=${encodeURIComponent("/allotment"+(q.ipo?`?ipo=${q.ipo}`:""))}" style="height:52px;padding:0 40px;border-radius:14px;margin-top:24px;background:var(--brand);color:#fff;font-weight:700;font-size:16px">Sign in</a></div>`);
  }
  const pr = R.pans(), ds = dstateOf(R.ipos(), pr);
  if (ds==="loading") return tabsLayout("allotment", `${tb}${allotSkeleton(desk)}`);
  const T = TODAY(), A = UI.allot, pans = pr.d || [];
  const eligible = allIpos().filter(i=>i.allot<=T).sort((a,b)=>a.allot<b.allot?1:-1);
  const qi = q.ipo ? (eligible.find(e=>e.id===q.ipo || e.slug===q.ipo) || {}).id : null;
  if (!A.sel || !eligible.some(e=>e.id===A.sel)) A.sel = qi || eligible[0]?.id || null;
  const selI = eligible.find(e=>e.id===A.sel);
  const wrap = desk||bp()==="tablet" ? "max-width:720px;margin:0 auto;width:100%;" : "";
  let inner = `${desk?"":`<h1 class="w8" style="font-size:24px" tabindex="-1">Allotment</h1>`}<p class="w6 muted" style="font-size:13px;margin-top:4px">Check every saved PAN for an IPO in one tap.</p>`;
  if (ds==="error"){ inner += `<div style="margin-top:18px">${errorCard("allotment data")}</div>`; }
  else {
    inner += `<div style="margin-top:18px">${lbl("CHOOSE IPO")}</div>`;
    inner += eligible.length ? `<div class="chiprow" style="padding:10px 0" role="group" aria-label="IPO">${eligible.map(i=>chip(i.name,A.sel===i.id,"allotSel",`data-id="${esc(i.id)}" data-testid="allot-ipo-${esc(i.id)}"`)).join("")}</div>`
      : `<div style="margin-top:10px">${emptyCard("No allotments yet","IPOs show here once their allotment date has passed.")}</div>`;
    if (selI) inner += `<div class="card sf row"><div>${avatar(selI.ini,selI.tint)}</div><div class="f1" style="margin-left:12px"><div class="ell w8" style="font-size:14px">${esc(selI.name)}</div><div class="ell w6 muted" style="font-size:12px;margin-top:3px">Allotment ${esc(selI.allotLabel)}${selI.registrar?` · Registrar: ${esc(selI.registrar)}`:""}</div></div></div>`;
    if (A.summary) inner += `<div class="row" role="status" data-testid="allot-summary" style="border-radius:20px;padding:18px;margin-top:14px;gap:14px;background:var(--brand);color:#fff"><span class="w8" style="font-size:34px">${A.summary.count}</span><span class="f1 w6" style="font-size:13px;color:rgba(255,255,255,.92);line-height:18px">of ${A.summary.total} PAN${A.summary.total===1?"":"s"} allotted. ${A.summary.count>0?`Shares credit to demat before listing on ${esc(selI?.listLabel??"")}.`:"Blocked UPI funds are released automatically."}</span></div>`;
    inner += `<section class="card sf" style="margin-top:14px" aria-label="Saved PANs"><div class="row" style="justify-content:space-between;margin-bottom:4px">${lbl(`SAVED PANS · ${pans.length}`)}<button class="w7" style="font-size:13px;color:var(--brandInk)" data-act="panForm" data-testid="add-pan-toggle" aria-expanded="${A.form}">+ Add PAN</button></div>
      ${!pans.length ? `<p class="w5 muted" style="font-size:13px;margin-top:10px">No PANs saved. Add one to check allotment.</p>` : `<ul style="list-style:none">${pans.map((p,n)=>{const r=A.res&&A.res[p.id];
        const c = !r ? ["bg","muted","Not checked"] : r.allotted ? ["upSoft","up",`Allotted · ${r.lots} lot${r.lots===1?"":"s"}`] : ["downSoft","down","Not allotted"];
        return `<li class="row" style="padding:12px 0;gap:8px;${n?"border-top:1px solid var(--line)":""}"><span class="center w8" style="width:40px;height:40px;border-radius:999px;background:var(--brandSoft);color:var(--brandInk);font-size:16px;flex:none" aria-hidden="true">${esc(p.nickname.charAt(0).toUpperCase())}</span><span class="f1" style="margin-left:12px"><span class="ell w7" style="font-size:14px;display:block">${esc(p.nickname)}</span><span class="w6 muted" style="font-size:12px;margin-top:2px;display:block"><span class="sr">PAN </span>${esc(p.masked)}</span></span><span class="w7" style="padding:5px 10px;border-radius:999px;font-size:11px;flex:none;white-space:nowrap;background:var(--${c[0]});color:var(--${c[1]})">${c[2]}</span><button class="center" style="width:28px;height:28px;flex:none" data-act="rmPan" data-id="${esc(p.id)}" data-testid="remove-pan-${esc(p.id)}" aria-label="Remove ${esc(p.nickname)}'s PAN">${ic("x",18,"var(--muted)")}</button></li>`}).join("")}</ul>`}</section>`;
    if (A.form) inner += `<form class="card sf" style="margin-top:14px;display:flex;flex-direction:column;gap:12px" data-form="pan" novalidate>
      <label class="sr" for="pn">Nickname</label><input id="pn" name="nickname" class="inp" data-testid="pan-nickname-input" placeholder="Nickname (e.g. Self, Spouse)" autocomplete="off" maxlength="40" ${A.errField==="nickname"?'aria-invalid="true" aria-describedby="panerr"':""}>
      <label class="sr" for="pp">PAN</label><input id="pp" name="pan" class="inp" data-testid="pan-number-input" placeholder="PAN (ABCDE1234F)" maxlength="10" autocapitalize="characters" autocomplete="off" data-input="pan" ${A.errField==="pan"?'aria-invalid="true" aria-describedby="panerr"':""}>
      ${A.err?`<p class="err" id="panerr" role="alert">${esc(A.err)}</p>`:""}<button class="primary ps" data-testid="save-pan-btn" style="flex:none;width:100%" ${A.saving?"disabled":""}>${A.saving?spinner(true):"Save PAN"}</button></form>`;
    inner += `<button class="primary ps" style="margin-top:14px;width:100%" data-act="checkAllot" data-testid="check-allotment-btn" ${!pans.length||!selI||A.checking?"disabled":""}>${A.checking?spinner(true):`${ic("check",20,"#fff")}<span>Check ${pans.length?`all ${pans.length} PAN${pans.length===1?"":"s"}`:"PANs"}</span>`}</button>
      <p class="w5 muted" style="font-size:12px;text-align:center;margin-top:14px">Allotment results are simulated in this version.</p>`;
  }
  return tabsLayout("allotment", `${tb}<div class="fade" style="padding:${desk?8:12}px ${desk?32:16}px 32px;${wrap}">${inner}</div>`);
}

/* Allotment skeleton: IPO chips, selected IPO card, saved PANs card, check button (aria-busy="true") */
function allotSkeleton(desk){
  const wrap = desk||bp()==="tablet" ? "max-width:720px;margin:0 auto;width:100%;" : "";
  return `<div style="padding:${desk?8:12}px ${desk?32:16}px 32px;${wrap}" role="status" aria-busy="true"><span class="sr">Loading allotment…</span>
    ${desk?"":`<h1 class="w8" style="font-size:24px">Allotment</h1>`}<div style="margin-top:8px">${skel("60%",13)}</div>
    <div class="row" style="gap:8px;margin-top:22px" aria-hidden="true">${[120,150,110].map(w=>skel(w,40,999)).join("")}</div>
    <div class="card sf row" style="margin-top:14px" aria-hidden="true">${skel(44,44,14)}<div class="f1" style="margin-left:12px;display:flex;flex-direction:column;gap:8px">${skel("55%",14)}${skel("70%",12)}</div></div>
    <div class="card sf" style="margin-top:14px" aria-hidden="true">${skel(110,10)}${[0,1].map(()=>`<div class="row" style="gap:10px;margin-top:14px">${skel(40,40,999)}<div class="f1" style="display:flex;flex-direction:column;gap:6px">${skel("40%",13)}${skel("30%",11)}</div>${skel(80,22,999)}</div>`).join("")}</div>
    <div style="margin-top:14px" aria-hidden="true">${skel("100%",54,14)}</div></div>`;
}

/* Rev 2 (P2): real browser notification permission, shown above the alert switches.
   Hidden when this browser or the server can't deliver Web Push (reminders then stay in-app alerts). */
function notifNote(){
  if (!pushAvailable()) return "";
  const p = notifPermission();
  if (p === "granted") return `<div class="notifnote" style="background:var(--upSoft);color:var(--up)">${ic("bell",18,"var(--up)")}<span class="f1">Notifications are on for this ${UI.standalone?"app":"browser"}.</span></div>`;
  if (p === "denied") return `<div class="notifnote" role="note" style="background:var(--warnSoft);color:var(--warn)">${ic("alert",18,"var(--warn)")}<span class="f1">Notifications are blocked in this browser. Allow them for IPO Saathi in your browser's site settings to get alerts.</span></div>`;
  return `<div class="notifnote" style="background:var(--brandSoft);color:var(--brandInk)">${ic("bell",18,"var(--brandInk)")}<span class="f1">Turn on notifications to get the alerts below on this device.</span><button class="w8 ps" data-act="askNotif" style="color:var(--brandInk);font-size:13px;text-decoration:underline">Turn on</button></div>`;
}
export function profile(){
  const desk = bp()==="desktop", m = member(), st = settings();
  const pans = m ? R.pans() : null, panCount = pans && pans.d ? pans.d.length : null;
  const wrap = desk||bp()==="tablet" ? "max-width:720px;margin:0 auto;width:100%;" : "";
  /* test ids as in profile.tsx: setting-dark/open/allotment/listing, profile-watchlist/pans/privacy/terms/signout/delete */
  const sw = (label, sub, on, act, tid) => `<div class="setrow"><div class="f1" style="margin-right:12px"><div class="w7" style="font-size:15px" id="l-${act}">${label}</div><div class="w6 muted" style="font-size:12px;margin-top:2px">${sub}</div></div><button role="switch" aria-checked="${on}" aria-labelledby="l-${act}" data-act="${act}" data-testid="setting-${tid}" style="flex:none"><span class="track"></span></button></div>`;
  const link = (label, right, href, icn, danger, act, tidKey) => {
    const inner = icn ? `<span class="row" style="gap:12px">${ic(icn,20,danger?"var(--down)":"var(--muted)")}<span style="color:${danger?"var(--down)":"var(--ink)"}">${label}</span></span>${danger?"":ic("chev",20,"var(--muted)")}` : `<span>${label}</span><span class="row" style="gap:8px">${right!==undefined?`<span class="muted">${right}</span>`:""}${ic("chev",20,"var(--muted)")}</span>`;
    const tid = `profile-${tidKey}`;
    return act ? `<button class="linkrow ps" data-act="${act}" data-testid="${tid}">${inner}</button>` : `<a class="linkrow ps" href="${href}" data-testid="${tid}">${inner}</a>`;
  };
  const meLoading = !meKnown() && R.me().s !== "error";
  const inner = `${desk?"":`<h1 class="w8" style="font-size:24px;margin-bottom:14px" tabindex="-1">Profile</h1>`}
    <div class="card sf row" style="gap:14px"><span class="center w8" style="width:60px;height:60px;border-radius:999px;background:var(--brandSoft);color:var(--brandInk);font-size:20px;flex:none" aria-hidden="true">${m?"IN":"?"}</span>
      <div class="f1"><div class="w8" style="font-size:17px">${meLoading?spinner():m?`+91 ${esc(String(m.phoneMasked||"").replace(/^\+91\s*/,""))}`:"Guest"}</div><div class="w6 muted" style="font-size:13px;margin-top:3px">${m?`${watchIds().length} watching · ${panCount??"…"} PANs`:"Sign in to save PANs and sync across devices"}</div></div>
      ${m||meLoading?"":`<a class="row ps" href="/login?next=%2Fprofile" data-testid="profile-signin" style="gap:6px;padding:0 14px;height:38px;border-radius:10px;background:var(--brand);color:#fff;font-weight:700;font-size:13px">${ic("login",16,"#fff",2.4)}Sign in</a>`}</div>
    <div class="sf" style="border-radius:20px;margin-top:14px;overflow:hidden">${link("Watchlist",watchIds().length,"/watchlist",null,false,null,"watchlist")}<div class="sepm"></div>${link("Saved PANs",m?(panCount??"…"):"Sign in",m?"/allotment":"/login?next=%2Fallotment",null,false,null,"pans")}</div>
    ${isAndroidPhone()&&!isStandalone()?`<div class="sf" style="border-radius:20px;margin-top:14px;overflow:hidden">${link("Download the Android app",undefined,"","download",false,"install","getapp")}</div>`:""}
    ${profileRows(link)}
    <div class="card sf" style="margin-top:14px">${lbl("SETTINGS")}${notifNote()}
      ${sw("Dark mode","Switch between light and dark themes",darkOn(),"toggleDark","dark")}
      ${sw("IPO opening alerts","Get notified when bidding opens",st.alertOpen,"setOpen","open")}
      ${sw("Allotment alerts","Know the moment allotment is out",st.alertAllot,"setAllot","allotment")}
      ${sw("Listing day alerts","A reminder on listing morning",st.alertListing,"setList","listing")}</div>
    <div class="sf" style="border-radius:20px;margin-top:14px;overflow:hidden"><div style="padding:16px 16px 0">${lbl("ACCOUNT & LEGAL")}</div>
      ${link("Privacy Policy",undefined,"/privacy","shield",false,null,"privacy")}<div class="sepm"></div>${link("Terms of Use",undefined,"/terms","file",false,null,"terms")}
      ${m?`<div class="sepm"></div>${link("Sign out",undefined,"","logout",false,"signOut","signout")}`:""}<div class="sepm"></div>${link("Delete my data",undefined,"","trash",true,"deleteData","delete")}</div>
    <div class="card sf" style="margin-top:14px">${logoLockup("md",true)}<div style="height:1px;background:var(--line);margin:14px 0"></div>${lbl("DISCLAIMER")}
      <p class="w5 muted" style="font-size:13px;line-height:19px;margin-top:8px">IPO Saathi shows public IPO information. GMP, subscription and listing figures are unofficial and indicative only, and nothing here is investment advice. Always do your own research before investing.</p>
      <p class="w6 muted" style="font-size:12px;margin-top:12px">Version 1.0</p></div>`;
  return tabsLayout("profile", `${desk?topBar("Profile",false):""}<div class="fade" style="padding:${desk?8:12}px ${desk?32:16}px 24px;${wrap}">${inner}</div>`);
}

export function login(){
  const L = UI.login, ph = L.step==="phone", n = config().otpLength;
  const wide = bp()!=="mobile" ? "max-width:560px;margin:0 auto;" : "";
  return `<main id="main" tabindex="-1" style="min-height:100vh;background:var(--bg)"><div class="fade" style="padding:8px 20px 24px;${wide}">
    <button data-act="back" aria-label="Back" data-testid="login-back" style="width:44px;height:44px;display:flex;align-items:center">${ic("back",24,"var(--ink)",2.2)}</button>
    ${ph ? inviteCard() : ""}
    <div class="center" style="width:64px;height:64px;border-radius:20px;background:var(--brandSoft);margin:12px 0 20px">${ic(ph?"phone":"shieldCheck",30,"var(--brandInk)",2.2)}</div>
    <h1 class="w8" style="font-size:24px" tabindex="-1">${ph?"Sign in to IPO Saathi":"Enter the code"}</h1>
    <p class="w5 muted" style="font-size:14px;line-height:20px;margin:8px 0 24px">${ph?"Sign in with your mobile number to save PANs and sync across devices.":`We sent a ${n}-digit code to +91 ${esc(L.phone)}.`}</p>
    ${ph ? `<form data-form="phone" novalidate><div class="row" style="height:54px;border-radius:14px;border:1.5px solid ${L.phoneErr?"var(--down)":"var(--line)"};background:var(--card);padding:0 14px;gap:8px"><span class="w7 muted" style="font-size:16px" aria-hidden="true">+91</span><label class="sr" for="lp">Mobile number</label><input id="lp" name="phone" data-mobile data-testid="login-phone" class="f1 w7" style="border:0;background:none;font-size:16px;color:var(--ink)" placeholder="98765 43210" inputmode="numeric" autocomplete="tel-national" value="${esc(L.phone)}" ${L.phoneErr?'aria-invalid="true" aria-describedby="lperr"':""}></div>
        ${L.phoneErr?`<p class="err" id="lperr" role="alert" style="margin-top:8px">${esc(L.phoneErr)}</p>`:""}
        <button class="ps center" data-testid="login-send" style="width:100%;height:54px;border-radius:14px;margin-top:20px;background:var(--brand);color:#fff;font-weight:700;font-size:16px;${L.loading?"opacity:.6":""}" ${L.loading?"disabled":""}>${L.loading?spinner(true):"Send code"}</button></form>`
      : `<form data-form="otp" novalidate><label class="sr" for="lc">${n}-digit code</label><input id="lc" name="code" data-testid="login-code" class="tn" style="width:100%;height:60px;border-radius:14px;border:1.5px solid ${L.codeErr?"var(--down)":"var(--line)"};background:var(--card);padding:0 16px;font-weight:800;font-size:24px;letter-spacing:8px;text-align:center;color:var(--ink)" placeholder="${L.devCode?esc(L.devCode):"-".repeat(n)}" inputmode="numeric" autocomplete="one-time-code" maxlength="6" data-input="otp" ${L.codeErr?'aria-invalid="true" aria-describedby="lcerr"':""}>
        ${L.codeErr?`<p class="err" id="lcerr" role="alert" style="margin-top:8px;text-align:center">${esc(L.codeErr)}</p>`:""}
        <button class="ps center" data-testid="login-verify" style="width:100%;height:54px;border-radius:14px;margin-top:20px;background:var(--brand);color:#fff;font-weight:700;font-size:16px;${L.loading?"opacity:.6":""}" ${L.loading?"disabled":""}>${L.loading?spinner(true):"Verify &amp; continue"}</button>
        <div style="text-align:center;margin-top:16px"><button type="button" class="w7" style="font-size:14px;color:var(--brandInk)" data-act="changeNum" data-testid="login-change">Change number</button></div></form>`}
    <p class="w5 muted" style="font-size:12px;text-align:center;margin-top:24px;line-height:18px">By continuing you agree to our <a href="/terms" style="text-decoration:underline">Terms</a> and <a href="/privacy" style="text-decoration:underline">Privacy Policy</a>.</p>
  </div></main>`;
}

const LEGAL = {
  privacy:["Privacy Policy",[["Who we are","IPO Saathi is an Indian IPO tracking app. This policy explains what we collect, why, and how we protect it. It is written for Indian users and complies with the spirit of the Digital Personal Data Protection Act, 2023."],
    ["Information we collect","• Mobile number: used only to sign you in via OTP and to sync your data across devices.\n• PAN numbers you add: stored strongly encrypted at rest and only ever shown to you in masked form (e.g. ABC••••34F). We never display or share your full PAN.\n• Watchlist and alert preferences: the IPOs you follow and the alert toggles you set.\n• A device identifier: a random ID generated on your device to hold your watchlist and settings before you sign in.\n• A push device token (if you enable notifications): used only to deliver the alerts you asked for."],
    ["How we use your data","We use your data solely to run the app: signing you in, saving your watchlist and PANs, checking allotment status, and sending the IPO alerts you opted into. We do not sell your data or use it for advertising."],
    ["GMP and market data","Grey Market Premium (GMP), subscription and listing figures are sourced from third parties, are unofficial and indicative only, and are not investment advice. IPO Saathi is not a SEBI-registered advisor."],
    ["Data security & retention","PANs are encrypted using industry-standard encryption. We keep your data only while your account is active. You can delete all of your data at any time from Profile → Delete my data, which permanently removes your account, PANs, watchlist and settings."],
    ["Your rights","You can access, correct or delete your data at any time from within the app. For any privacy question, contact us at privacy@iposaathi.app."]]],
  terms:["Terms of Use",[["Acceptance","By using IPO Saathi you agree to these Terms. If you do not agree, please do not use the app."],
    ["Not investment advice","IPO Saathi is an information and tracking tool. All content — including GMP, subscription, allotment and listing data — is for general information only, is often unofficial or indicative, and must not be treated as investment, legal or tax advice. We are not a SEBI-registered investment advisor. Always do your own research and consult a qualified advisor before investing."],
    ["No guarantee of accuracy","Data is aggregated from third-party sources and may be delayed, incomplete or inaccurate. We do not guarantee allotment outcomes or listing gains, and we are not liable for any loss arising from reliance on the app."],
    ["Your responsibilities","You are responsible for the accuracy of the PANs and details you enter and for keeping your device and account secure. Do not use the app for any unlawful purpose."],
    ["Allotment checks","Allotment checks are provided for convenience and reflect the best data available to us. The registrar's and exchange's records are the final authority."],
    ["Changes","We may update these Terms from time to time. Continued use after changes means you accept the updated Terms. Questions? Contact support@iposaathi.app."]]],
};
export function legal(k){
  const [title, secs] = LEGAL[k];
  return `<main id="main" tabindex="-1"><header class="row" style="gap:8px;padding:8px 12px 12px;border-bottom:1px solid var(--line)"><button class="center" data-act="back" aria-label="Back" data-testid="legal-back" style="width:40px;height:40px">${ic("back",24,"var(--ink)",2.2)}</button><h1 class="w8" style="font-size:20px" tabindex="-1">${title}</h1></header>
    <div class="fade" style="padding:20px 20px 32px;${bp()!=="mobile"?"max-width:760px;margin:0 auto":""}"><p class="w6 muted" style="font-size:12px;margin-bottom:18px">Last updated June 2026</p>
    ${secs.map(([h,b])=>`<section style="margin-bottom:20px"><h2 class="w8" style="font-size:15px;margin-bottom:6px">${h}</h2><p class="w5 muted" style="font-size:13.5px;line-height:21px;white-space:pre-line">${esc(b)}</p></section>`).join("")}</div></main>`;
}
export const notFound = () => tabsLayout("home", `<div class="fade" style="padding:24px 16px;max-width:720px;margin:0 auto"><h1 class="sr" tabindex="-1">Page not found</h1>${emptyCard("Page not found","The page you're looking for doesn't exist.",{action:`<a class="retry ps" href="/" style="display:inline-flex;align-items:center">Go home</a>`})}</div>`);
export const resetMeta = () => setMeta(META_DEFAULT.desc, META_DEFAULT.ogTitle, META_DEFAULT.ogDesc);
/* App-level crash screen (src/components/error-boundary.tsx): shown if a screen throws while rendering. */
export const crashScreen = () => `<main id="main" tabindex="-1" class="center" style="min-height:100vh;background:var(--bg);padding:24px" data-testid="error-fallback"><div role="alert" style="display:flex;flex-direction:column;align-items:center;gap:12px;text-align:center">
  <h1 class="w7" style="font-size:22px" tabindex="-1">Something went wrong</h1><p class="w5 muted" style="font-size:15px">Please reload the app to continue.</p>
  <button class="ps" data-act="reload" data-testid="error-fallback-reload" style="margin-top:8px;background:var(--brand);color:var(--onBrand);border-radius:12px;padding:14px 24px;min-width:180px;font-weight:600;font-size:15px;text-align:center">Reload app</button></div></main>`;
export { cache };
