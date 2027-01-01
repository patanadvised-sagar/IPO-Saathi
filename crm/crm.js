/* Back office entry: hash router (#/, #/login, #/ipos, #/ipos/new, #/ipos/<id>, #/gmp, #/sync, #/push,
   #/users, #/audit), screens, actions and forms. Screens and copy are copied from the prototype's
   BACK OFFICE section (design/prototypes/12/index.html rev 2 = frontend/app/admin/*, src/admin/*);
   the localStorage store is replaced by /<CRM_PATH>/api (docs/plans/12.md §3). Light palette only.
   No inline handlers (CSP): everything goes through data-act / data-form / data-input. */
import { esc, ic, groupIndian, fmtTs, fmtDate, fmtTime, spinner, logoLockup, toast, confirmDlg, setHTML, OFFLINE_MSG } from "/js/kit.js";
import { UI, API, aapi, loadMe, cache, onRender, R, AD, invalidate, ashell, STT, aLoading, aError, st } from "./core.js";
import { lScreen, LACT, lInput, lChange, lPaint } from "./leaflets.js";
import { pScreen, PACT, PFORMS, pChange } from "./partners.js";   /* work item 15 (additive) */
import { iScreen, IACT, IFORMS, iChange } from "./integrations.js";   /* NSE eIPO connection (additive) */

const GENERIC_LOGIN = "Email, password or code is incorrect";
const AUDIT_ACTIONS = ["login","login_failed","ipo_create","ipo_update","ipo_delete","gmp_update","logo_upload","push","sync","integration_update","integration_test","integration_password","integration_allotment","integration_send"];
const SCHEDULE = "Full sync 09:00 & 16:00 IST · Light sync (GMP & subscription) every 30 min, 09:00–17:30 IST · Mon–Fri";

/* =====================================================================
   Router
   ===================================================================== */
const route = () => { const h = location.hash.slice(1) || "/"; return h.split("?")[0].replace(/\/+$/, "") || "/"; };
const go = p => { location.hash = "#" + p; };
const focusSoon = sel => { const el = document.querySelector(sel); if (el) el.focus(); };
const okOrNull = (e) => e && e.s === "ok" ? e.d : null;

/* =====================================================================
   Screens
   ===================================================================== */
function aLogin(){
  const A = UI.alog, locked = UI.lockedUntil > Date.now();
  const lockTxt = locked ? fmtTime(UI.lockedUntil) : "";
  const busy = A.busy;
  return `<div class="adm" style="min-height:100vh;background:var(--bg);display:flex;align-items:center;justify-content:center;padding:24px;color:var(--ink)"><main id="main" tabindex="-1" style="width:400px;max-width:100%;background:var(--card);border-radius:20px;border:1px solid var(--line);padding:28px">
    <div style="display:flex;justify-content:center;margin-bottom:18px">${logoLockup("lg")}</div><h1 class="sr" tabindex="-1">Back office sign in</h1>
    <p class="w5 muted" style="font-size:13px;margin:4px 0 20px">${A.step==="cred"?"Sign in to manage IPOs and notifications.":"Enter the 6-digit code from your authenticator app."}</p>
    ${locked?`<p role="alert" class="w6" style="font-size:13px;color:var(--warn);background:var(--warnSoft);padding:12px;border-radius:10px;margin-bottom:8px">Too many attempts. Sign-in is locked until ${esc(lockTxt)}.</p>`:""}
    ${A.step==="cred" ? `<form data-form="alogin" novalidate><label class="alabel12" for="ae">Email</label><input id="ae" name="email" type="email" data-testid="admin-email" autocomplete="username" class="ainp" style="height:48px;border-radius:12px;font-size:15px;padding:0 14px" placeholder="admin@email.com" value="${esc(A.email)}" ${locked?"disabled":""} ${A.err?'aria-describedby="aerr"':""}>
        <label class="alabel12" for="ap">Password</label><input id="ap" name="password" type="password" data-testid="admin-password" autocomplete="current-password" class="ainp" style="height:48px;border-radius:12px;font-size:15px;padding:0 14px" placeholder="••••••••" ${locked?"disabled":""} ${A.err?'aria-describedby="aerr"':""}>
        ${A.err?`<p role="alert" id="aerr" class="w6" style="font-size:13px;color:var(--down);margin-top:12px">${esc(A.err)}</p>`:""}
        <button class="abtn" style="width:100%;height:50px;border-radius:14px;margin-top:20px" ${locked||busy?"disabled":""} data-testid="admin-login-btn">${busy?spinner(true):"Sign in"}</button></form>`
      : `<form data-form="atotp" novalidate><label class="alabel12" for="at">Authenticator code</label><input id="at" name="totp" data-testid="admin-totp" inputmode="numeric" autocomplete="one-time-code" maxlength="6" class="ainp tn" style="height:48px;border-radius:12px;font-size:20px;letter-spacing:6px;text-align:center;font-weight:800" placeholder="000000" ${locked?"disabled":""} ${A.err?'aria-describedby="aerr"':""}>
        ${A.err?`<p role="alert" id="aerr" class="w6" style="font-size:13px;color:var(--down);margin-top:12px">${esc(A.err)}</p>`:""}
        <button class="abtn" style="width:100%;height:50px;border-radius:14px;margin-top:20px" ${locked||busy?"disabled":""} data-testid="admin-totp-btn">${busy?spinner(true):"Verify"}</button>
        <div style="text-align:center;margin-top:14px"><button type="button" class="w7" style="font-size:13px;color:var(--brandInk)" data-act="aRestart">Use a different account</button></div></form>`}
  </main></div>`;
}

const stat = (l,v,t) => `<div class="acard" style="flex:1;min-width:180px;padding:20px"><div class="w8 tn" style="font-size:28px;color:${t||"var(--ink)"}">${v}</div><div class="w6 muted" style="font-size:13px;margin-top:4px">${l}</div></div>`;
function aDash(){
  const e = R.dash(), ds = st(e);
  if (ds!=="ok") return ashell("/", "Dashboard", ds==="loading"?aLoading("stats"):aError("the dashboard"));
  const c = e.d;
  return ashell("/", "Dashboard", `<h2 class="asec" style="margin-top:8px">IPO status</h2><div style="display:flex;gap:16px;margin-bottom:20px;flex-wrap:wrap">${stat("Open",c.open,"var(--up)")}${stat("Upcoming",c.upcoming,"var(--blue)")}${stat("Closed",c.closed,"var(--warn)")}${stat("Listed",c.listed,"var(--brandInk)")}</div>
    <h2 class="asec">Overview</h2><div style="display:flex;gap:16px;margin-bottom:20px;flex-wrap:wrap">${stat("Total IPOs",c.total)}${stat("Devices / members",`${groupIndian(c.devices)} / ${groupIndian(c.members)}`)}${stat("Today's alerts",c.todaysAlerts)}${stat("Last data sync",`<span style="font-size:18px">${c.lastSync?esc(fmtTs(c.lastSync)):"—"}</span>`)}</div>
    ${!c.total?`<div class="acard"><p class="aempty">No IPOs yet. Add one from IPOs → New IPO, or run a data sync.</p></div>`:""}`);
}

function aIpos(){
  const e = R.ipos(), ds = st(e);
  let rows = okOrNull(e) || []; const t = UI.aipoQ.trim().toLowerCase();
  if (t) rows = rows.filter(i=>i.name.toLowerCase().includes(t));
  if (UI.aipoStatus!=="all") rows = rows.filter(i=>i.status===UI.aipoStatus);
  if (UI.aipoType!=="all") rows = rows.filter(i=>i.type===UI.aipoType);
  const PG = 20, pages = Math.max(1, Math.ceil(rows.length/PG)); UI.aipoPage = Math.max(0, Math.min(UI.aipoPage, pages-1));
  const page = rows.slice(UI.aipoPage*PG, UI.aipoPage*PG+PG);
  const filter = (k, opts) => `<div class="afilter" role="group" aria-label="${k==="aipoStatus"?"Status":"Type"}">${opts.map(o=>`<button aria-pressed="${UI[k]===o}" data-act="aFilter" data-k="${k}" data-v="${o}">${o==="all"?"All":o}</button>`).join("")}</div>`;
  const W = ["flex:2.2","flex:1","flex:1","flex:1.4","flex:1.1","flex:.8","flex:.9","flex:1.4"];
  const empty = (okOrNull(e) || []).length ? "No IPOs match." : "No IPOs yet. Press “New IPO” to add one.";
  const table = ds==="loading" ? aLoading() : ds==="error" ? aError("IPOs") : `<div class="acard" style="overflow-x:auto"><div style="min-width:760px" role="table" aria-label="IPOs"><div class="athead" role="row">${["NAME","TYPE","STATUS","DATES","PRICE","GMP","SUBS","UPDATED"].map((h,n)=>`<span class="ath" role="columnheader" style="${W[n]}">${h}</span>`).join("")}</div>
    <div id="aiporows">${page.map(i=>{const s=STT[i.status]||STT.upcoming, lk=Object.entries(i.locks).filter(([,v])=>v).map(([k])=>k);
      return `<a class="atr" role="row" href="#/ipos/${encodeURIComponent(i.id)}" data-testid="admin-ipo-row-${esc(i.id)}"><span role="cell" class="atd w7 row" style="${W[0]};gap:6px;min-width:0"><span class="ell">${esc(i.name)}</span>${lk.length?`<span title="Locked: ${lk.join(", ")}" aria-label="Locked: ${lk.join(", ")}">${ic("lock",13,"var(--warn)",2.2)}</span>`:""}</span><span role="cell" class="atd" style="${W[1]}">${esc(i.type)}</span><span role="cell" style="${W[2]}"><span class="apill" style="background:var(--${s[0]});color:var(--${s[1]})">${esc(i.status)}</span></span><span role="cell" class="atd" style="${W[3]}">${esc(i.openLabel)} – ${esc(i.closeLabel)}</span><span role="cell" class="atd tn" style="${W[4]}">₹${groupIndian(i.priceLow)}–${groupIndian(i.priceHigh)}</span><span role="cell" class="atd tn" style="${W[5]}">₹${groupIndian(i.gmp)}</span><span role="cell" class="atd tn" style="${W[6]}">${i.subsTotal!==null?`${i.subsTotal}x`:"—"}</span><span role="cell" class="atd muted ell" style="${W[7]}">${i.updatedAt?esc(fmtDate(i.updatedAt)):"—"}</span></a>`}).join("")}
    ${!rows.length?`<p class="aempty" role="status">${empty}</p>`:""}</div></div>
    ${pages>1?`<div class="row" style="justify-content:space-between;padding:10px 16px;border-top:1px solid var(--line)"><span class="atd muted">Page ${UI.aipoPage+1} of ${pages}</span><span class="row" style="gap:8px"><button class="achip" data-act="aPage" data-v="-1" ${UI.aipoPage===0?"disabled":""}>Previous</button><button class="achip" data-act="aPage" data-v="1" ${UI.aipoPage>=pages-1?"disabled":""}>Next</button></span></div>`:""}</div>`;
  return ashell("/ipos", "IPOs", `<div class="row" style="gap:12px;margin-bottom:20px;flex-wrap:wrap"><label class="sr" for="aq">Search IPOs</label><input id="aq" class="ainp" style="width:240px;height:42px;border-radius:12px;background:var(--card);padding:0 14px" placeholder="Search by name…" value="${esc(UI.aipoQ)}" data-input="aipoQ" data-testid="admin-ipo-search" autocomplete="off">${filter("aipoStatus",["all","open","upcoming","closed","listed"])}${filter("aipoType",["all","Mainboard","SME"])}<div style="flex:1"></div><a class="abtn" href="#/ipos/new" data-testid="admin-new-ipo" style="height:42px;padding:0 16px;font-size:14px;gap:6px">${ic("plus",18,"#fff",2.4)}New IPO</a></div>${table}`);
}

const day = v => v ? String(v).slice(0,10) : "";
const BLANK = () => ({name:"",ini:"",tint:1,type:"Mainboard",exch:"NSE · BSE",priceLow:"",priceHigh:"",lot:"",sizeCr:"",open:"",close:"",allot:"",list:"",gmp:0,history:"",subsOn:false,qib:"",nii:"",retail:"",total:"",listingPrice:"",leadManagers:"",registrar:"",about:"",logo:null,logoUrl:null,locks:{gmp:false,subs:false,dates:false},...detailsToDraft({})});
const fromRaw = raw => ({ ...raw, open:day(raw.open), close:day(raw.close), allot:day(raw.allot), list:day(raw.list), sizeCr: raw.sizeCr ?? "", listingPrice: raw.listingPrice ?? "",
  subsOn: !!raw.subs, ...(raw.subs || {}), history: (raw.gmpHistory || []).join(", "), locks: { ...raw.locks }, ...detailsToDraft(raw.details) });
/* Issue-detail fields (work item 13) live in the draft as d_<key> / d_res_<key> so they never clash with the
   subscription fields (qib, nii, retail). */
const D_KEYS = ["nseSymbol","bseSymbol","freshCr","ofsCr","faceValue","marketCapCr","promoterPre","promoterPost","issueType","employeeDiscount","drhpUrl","rhpUrl","refundDate","dematDate"];
const RES_KEYS = [["qib","QIB %"],["nii","NII %"],["retail","Retail %"],["employee","Employee %"],["shareholder","Shareholder %"],["marketMaker","Market maker %"]];
function detailsToDraft(det){
  const d = det || {}, out = {};
  D_KEYS.forEach(k => { out["d_" + k] = d[k] ?? ""; });
  RES_KEYS.forEach(([k]) => { out["d_res_" + k] = (d.reservation || {})[k] ?? ""; });
  out.d_objects = (d.objects || []).join("\n");
  return out;
}
function draftToDetails(f){
  const num = k => f[k] === "" || f[k] == null ? null : Number(f[k]), txt = k => String(f[k] ?? "").trim();
  const det = {};
  ["freshCr","ofsCr","faceValue","marketCapCr","promoterPre","promoterPost","employeeDiscount"].forEach(k => { const v = num("d_" + k); if (v !== null) det[k] = v; });
  ["nseSymbol","bseSymbol","issueType","drhpUrl","rhpUrl","refundDate","dematDate"].forEach(k => { const v = txt("d_" + k); if (v) det[k] = v; });
  const res = {}; RES_KEYS.forEach(([k]) => { const v = num("d_res_" + k); if (v !== null) res[k] = v; });
  if (Object.keys(res).length) det.reservation = res;
  const objs = String(f.d_objects || "").split("\n").map(x => x.trim()).filter(Boolean);
  if (objs.length) det.objects = objs;
  return det;
}
/* server field "details.reservation.qib" → form field "d_res_qib"; "details.freshCr" → "d_freshCr" */
const detailErrMap = e => { const m = {}; if (e && e.fields) Object.keys(e.fields).forEach(k => { if (k.startsWith("details.reservation.")) m[k] = "d_res_" + k.slice(20); else if (k === "details.reservation") m[k] = "d_res_qib"; else if (k.startsWith("details.")) m[k] = "d_" + k.slice(8); }); return m; };
function aEdit(id){
  const isNew = id==="new";
  let raw = null;
  if (!isNew){
    const e = R.ipo(id), ds = st(e);
    if (ds==="loading") return ashell("/ipos","Edit IPO",aLoading("form"));
    if (ds==="error") return ashell("/ipos","Edit IPO",aError("this IPO"));
    if (ds==="notfound" || !e.d) return ashell("/ipos","Edit IPO",`<div class="acard" role="status" style="padding:24px;text-align:center"><p class="atd muted">IPO not found. It may have been deleted.</p><a class="abtn" href="#/ipos" style="height:40px;margin-top:12px;font-size:13px">Back to IPOs</a></div>`);
    raw = e.d;
  }
  const f = UI.editDraft && UI.editDraft._id===id ? UI.editDraft : (raw ? fromRaw(raw) : BLANK());
  const E = UI.editErr;
  const fld = (k,label,flex=1,type="text",extra="") => `<div style="flex:${flex}"><label class="alabel" for="f-${k}">${label}</label><input id="f-${k}" name="${k}" type="${type}" class="ainp" value="${esc(f[k]??"")}" ${E[k]?`aria-invalid="true" aria-describedby="e-${k}"`:""} ${extra}>${E[k]?`<p class="aerr" id="e-${k}">${esc(E[k])}</p>`:""}</div>`;
  const sec = (title, inner, lockKey) => `<section class="acard" style="padding:20px;margin-bottom:16px"><div class="row" style="justify-content:space-between;margin-bottom:12px"><h2 class="w8" style="font-size:15px">${title}</h2>${lockKey?`<button type="button" class="lockbtn" aria-pressed="${!!f.locks[lockKey]}" data-act="aLock" data-k="${lockKey}" data-testid="lock-${title}" aria-label="${title} ${f.locks[lockKey]?"locked":"unlocked"}: sync ${f.locks[lockKey]?"will not":"may"} overwrite">${ic(f.locks[lockKey]?"lock":"unlock",14,"currentColor",2.2)}${f.locks[lockKey]?"Locked":"Unlocked"}</button>`:""}</div>${inner}</section>`;
  const errCount = Object.keys(E).filter(k=>k!=="_form").length;
  const logoPrev = UI.uploading ? `<span class="row w6 muted" style="font-size:12px;gap:8px">${spinner()}Uploading…</span>`
    : f.logoUrl ? `<img src="${esc(f.logoUrl)}" alt="Logo preview" width="44" height="44" style="border-radius:10px;object-fit:cover">`
    : `<span class="w5 muted" style="font-size:12px">No logo · PNG, JPG or WebP, up to 1 MB</span>`;
  const saving = UI.saving;
  const body = `${errCount?`<div role="alert" class="w6" style="font-size:13px;color:var(--down);background:var(--downSoft);padding:12px;border-radius:10px;margin-bottom:16px">Fix ${errCount} field${errCount>1?"s":""} below before saving.</div>`:E._form?`<div role="alert" class="w6" style="font-size:13px;color:var(--down);background:var(--downSoft);padding:12px;border-radius:10px;margin-bottom:16px">${esc(E._form)}</div>`:""}
    <form data-form="aIpo" data-id="${esc(id)}" novalidate>
    ${sec("Basics",`<div class="arow">${fld("name","Name",2)}${fld("ini","Initials",1,"text",'maxlength="2"')}</div><div class="arow">${fld("tint","Tint (1-5)",1,"number",'min="1" max="5"')}${fld("type","Type (Mainboard/SME)")}${fld("exch","Exchange",2)}</div><div class="arow">${fld("priceLow","Price low",1,"number")}${fld("priceHigh","Price high",1,"number")}${fld("lot","Lot",1,"number")}${fld("sizeCr","Issue size (Cr)",1,"number")}</div>
      <div class="row" style="gap:14px;margin-top:8px;flex-wrap:wrap"><label class="upl w7 ps" style="height:40px;padding:0 14px;border-radius:10px;background:var(--brandSoft);color:var(--brandInk);font-size:13px;display:inline-flex;align-items:center;cursor:pointer">Upload logo<input type="file" name="logoFile" accept="image/png,image/jpeg,image/webp" class="sr" data-input="logo" data-testid="pick-logo" ${UI.uploading?"disabled":""}></label>${logoPrev}${E.logo?`<p class="aerr" role="alert">${esc(E.logo)}</p>`:""}</div>`)}
    ${sec("Dates",`<div class="arow">${fld("open","Open",1,"date")}${fld("close","Close",1,"date")}${fld("allot","Allotment",1,"date")}${fld("list","Listing",1,"date")}</div>`,"dates")}
    ${sec("GMP",`<div class="arow">${fld("gmp","Current GMP",1,"number")}${fld("history","GMP history (comma)",3)}</div>`,"gmp")}
    ${sec("Subscription",`<label class="row" style="gap:8px;margin-bottom:10px;cursor:pointer"><input type="checkbox" name="subsOn" class="acheck" ${f.subsOn?"checked":""} data-input="subsOn" data-testid="subs-toggle"><span class="w6" style="font-size:13px">Subscription data available</span></label>${f.subsOn?`<div class="arow">${fld("qib","QIB",1,"number",'step="0.1"')}${fld("nii","NII",1,"number",'step="0.1"')}${fld("retail","Retail",1,"number",'step="0.1"')}${fld("total","Total",1,"number",'step="0.1"')}</div>`:""}`,"subs")}
    ${sec("Listing & details",`<div class="arow">${fld("listingPrice","Listing price (optional)",1,"number",'step="0.1"')}${fld("leadManagers","Lead managers",2)}${fld("registrar","Registrar",2)}</div><div><label class="alabel" for="f-about">About</label><textarea id="f-about" name="about" class="ainp">${esc(f.about)}</textarea></div>`)}
    ${sec("Issue details",`<p class="w5 muted" style="font-size:12px;margin-bottom:10px">Optional. Shown on the IPO page; empty fields are hidden.</p>
      <div class="arow">${fld("d_freshCr","Fresh issue (Cr)",1,"number",'step="0.01" min="0"')}${fld("d_ofsCr","Offer for sale (Cr)",1,"number",'step="0.01" min="0"')}${fld("d_faceValue","Face value (₹)",1,"number",'step="0.01" min="0"')}${fld("d_marketCapCr","Market cap (Cr)",1,"number",'step="0.01" min="0"')}</div>
      <div class="arow">${fld("d_promoterPre","Promoter holding before (%)",1,"number",'step="0.01" min="0" max="100"')}${fld("d_promoterPost","Promoter holding after (%)",1,"number",'step="0.01" min="0" max="100"')}${fld("d_issueType","Issue type",1,"text",'placeholder="Book building"')}${fld("d_employeeDiscount","Employee discount (₹/share)",1,"number",'step="0.01" min="0"')}</div>
      <p class="w7" style="font-size:13px;margin:8px 0 6px">Reservation</p>
      <div class="arow">${RES_KEYS.map(([k,l]) => fld("d_res_" + k, l, 1, "number", 'step="0.01" min="0" max="100"')).join("")}</div>
      <div style="margin-top:4px"><label class="alabel" for="f-d_objects">Objects of the issue (one per line, up to 8)</label><textarea id="f-d_objects" name="d_objects" class="ainp" ${E.d_objects?'aria-invalid="true" aria-describedby="e-d_objects"':""}>${esc(f.d_objects ?? "")}</textarea>${E.d_objects?`<p class="aerr" id="e-d_objects">${esc(E.d_objects)}</p>`:""}</div>
      <div class="arow" style="margin-top:8px">${fld("d_drhpUrl","DRHP link (https://…)",2,"url")}${fld("d_rhpUrl","RHP link (https://…)",2,"url")}</div>
      <div class="arow">${fld("d_nseSymbol","NSE symbol (for live NSE data)",1,"text",'maxlength="12" placeholder="e.g. TESTIPO" style="text-transform:uppercase"')}${fld("d_bseSymbol","BSE symbol (for BSE allotment)",1,"text",'maxlength="12" placeholder="Same as NSE if empty" style="text-transform:uppercase"')}<div style="flex:2"><p class="w5 muted" style="font-size:12px;margin-top:26px">NSE symbol is filled in automatically when the IPO comes from NSE. BSE allotment uses the BSE symbol, or the NSE symbol when it is empty.</p></div></div>
      <div class="arow">${fld("d_refundDate","Refund date (optional)",1,"date")}${fld("d_dematDate","Demat credit date (optional)",1,"date")}<div style="flex:2"><p class="w5 muted" style="font-size:12px;margin-top:26px">If left empty, both show as one working day after allotment.</p></div></div>`)}
    <div class="row" style="gap:12px;margin-top:8px"><button class="abtn" data-testid="admin-save-ipo" ${saving?"disabled":""}>${saving?spinner(true):isNew?"Create IPO":"Save changes"}</button>${isNew?"":`<button type="button" class="adel" data-act="aDelete" data-id="${esc(id)}" data-testid="admin-delete-ipo">${ic("trash",18,"var(--down)")}Delete</button>`}</div></form>`;
  return ashell("/ipos", isNew ? "New IPO" : `Edit · ${f.name||""}`, body);
}

function aGmp(){
  const e = R.ipos(), ds = st(e), rows = (okOrNull(e) || []).filter(i=>i.status==="open"||i.status==="upcoming");
  const body = ds==="loading"?aLoading():ds==="error"?aError("IPOs"):`<div class="acard" style="overflow:hidden">${rows.map(i=>`<form class="agrow" data-form="gmp" data-id="${esc(i.id)}" novalidate>
      <div style="flex:2;min-width:200px"><div class="w7" style="font-size:14px">${esc(i.name)}${i.locks.gmp?` <span class="apill" style="background:var(--warnSoft);color:var(--warn);margin-left:6px">${ic("lock",11,"var(--warn)",2.4)} Sync locked</span>`:""}</div><div class="w6 muted" style="font-size:12px;margin-top:2px">${esc(i.type)} · current ₹${groupIndian(i.gmp)} · ${i.gmpPct}% · history ${i.gmpHistory.slice(-7).map(v=>"₹"+v).join(" ")}</div>${UI.gmpErr[i.id]?`<p class="aerr" id="ge-${esc(i.id)}">${esc(UI.gmpErr[i.id])}</p>`:""}</div>
      <label class="sr" for="g-${esc(i.id)}">New GMP for ${esc(i.name)}</label><input id="g-${esc(i.id)}" name="gmp" data-testid="gmp-input-${esc(i.id)}" inputmode="decimal" class="ainp w7" style="width:120px;height:42px" placeholder="${i.gmp}" ${UI.gmpErr[i.id]?`aria-invalid="true" aria-describedby="ge-${esc(i.id)}"`:""}>
      <button class="abtn" data-testid="gmp-save-${esc(i.id)}" style="height:42px;padding:0 18px;font-size:13px;border-radius:10px" ${UI.gmpBusy[i.id]?"disabled":""}>${UI.gmpBusy[i.id]?spinner(true):"Save"}</button></form>`).join("")}${!rows.length?`<p class="aempty" role="status">No open or upcoming IPOs.</p>`:""}</div>`;
  return ashell("/gmp","GMP quick update",`<p class="w5 muted" style="font-size:13px;margin-bottom:16px">Enter today's GMP for each live or upcoming IPO. Saving appends it to the 7-session history.</p>${body}`);
}

function aSync(){
  const e = R.sync(), ds = st(e);
  if (ds!=="ok") return ashell("/sync","Data sync", ds==="loading"?aLoading():aError("sync status"));
  const sy = e.d, ok = sy.provider.configured;
  const SP = {ok:["upSoft","up","Success"],error:["downSoft","down","Failed"],disabled:["warnSoft","warn","Disabled"]};
  const pill = s => { const p = SP[s] || SP.error; return `<span style="padding:4px 10px;border-radius:8px;font-weight:700;font-size:11px;background:var(--${p[0]});color:var(--${p[1]})">${p[2]}</span>`; };
  const H = [["Time","flex:2"],["Source","flex:.9"],["Trigger","flex:.9"],["Mode","flex:.7"],["Status","width:90px;text-align:center"],["Fetched","width:64px;text-align:right"],["Added","width:56px;text-align:right"],["Updated","width:64px;text-align:right"],["Locked","width:60px;text-align:right"],["Duration","width:70px;text-align:right"]];
  return ashell("/sync","Data sync",`<div class="acard row" style="gap:20px;padding:20px;margin-bottom:24px;flex-wrap:wrap"><div class="f1" style="display:flex;flex-direction:column;gap:6px;min-width:240px">
      <div class="row" style="gap:12px"><span class="w8" style="font-size:16px">Provider: ${esc(sy.provider.name)}</span><span style="padding:4px 10px;border-radius:8px;font-weight:700;font-size:11px;background:var(--${ok?"upSoft":"warnSoft"});color:var(--${ok?"up":"warn"})">${ok?"Connected":"Not configured"}</span></div>
      <span class="w6 muted" style="font-size:13px">${esc(sy.provider.schedule || SCHEDULE)}</span>
      ${sy.provider.sources && sy.provider.sources.length > 1 ? `<span class="w6 muted" style="font-size:12.5px">${sy.provider.sources.map(x => `${esc(x.name)}: ${x.configured ? "on" : "off"}`).join(" · ")} · <a href="#/integrations" style="color:var(--brandInk)">Integrations</a></span>` : ""}
      <span class="w6 muted" style="font-size:13px">Last sync: ${sy.lastSync?esc(fmtTs(sy.lastSync)):"—"}</span>
      ${ok?"":`<p class="w5" style="font-size:12.5px;color:var(--warn);margin-top:4px;max-width:560px;line-height:18px">No data source is on. Connect NSE under <a href="#/integrations" style="color:var(--brandInk);text-decoration:underline">Integrations</a>, or add APIFY_TOKEN and APIFY_ACTOR_ID to the server. Admin-locked fields are never overwritten by a sync.</p>`}</div>
    <button class="abtn" style="height:46px;padding:0 22px;font-size:14px" data-act="runSync" data-testid="run-sync" ${UI.syncing?"disabled":""}>${UI.syncing?spinner(true):ic("refresh",18,"#fff",2.4)}<span>${UI.syncing?"Running…":"Run now"}</span></button></div>
    <h2 class="asec">Recent sync runs</h2><div class="acard" style="overflow-x:auto"><div style="min-width:820px" role="table" aria-label="Sync runs"><div class="atr" role="row" style="background:var(--bg);min-height:44px;gap:10px;padding-top:12px;padding-bottom:12px">${H.map(([h,s])=>`<span role="columnheader" class="w7 muted" style="font-size:12px;${s}">${h}</span>`).join("")}</div>
    ${sy.logs.map(l=>`<div class="atr" role="row" style="padding-top:12px;padding-bottom:12px;gap:10px"><div role="cell" style="flex:2"><div class="atd">${esc(fmtTs(l.ts))}</div>${l.message?`<div class="w5 muted ell" style="font-size:11.5px;margin-top:2px">${esc(l.message)}</div>`:""}</div><span role="cell" class="atd" style="flex:.9">${esc(l.source)}</span><span role="cell" class="atd" style="flex:.9">${esc(l.trigger)}</span><span role="cell" class="atd" style="flex:.7">${esc(l.mode)}</span><span role="cell" style="width:90px;text-align:center">${pill(l.status)}</span><span role="cell" class="atd tn" style="width:64px;text-align:right">${l.fetched}</span><span role="cell" class="atd tn" style="width:56px;text-align:right;color:var(--up)">${l.added}</span><span role="cell" class="atd tn" style="width:64px;text-align:right;color:var(--blue)">${l.updated}</span><span role="cell" class="atd tn" style="width:60px;text-align:right;color:var(--warn)">${l.skippedLocked}</span><span role="cell" class="atd tn muted" style="width:70px;text-align:right">${(l.ms/1000).toFixed(1)} s</span></div>`).join("")}
    ${!sy.logs.length?`<p class="aempty" role="status">No sync runs yet. Press “Run now” to trigger one.</p>`:""}</div></div>`);
}

/* P6: audience estimate — only when the server reports delivery on (all: subscribed count; watchers: per-IPO count if sent) */
function pushReach(d, target, ipoId){
  if (!d.delivery.on) return null;
  if (target === "all") return d.delivery.subscribed;
  if (!ipoId || !d.delivery.watchers) return null;
  const n = d.delivery.watchers[ipoId]; return n === undefined || n === null ? null : Number(n);
}
function aPush(){
  const e = R.push(), ie = R.ipos(), ds = st(e);
  if (ds!=="ok") return ashell("/push","Push notifications", ds==="loading"?aLoading():aError("push messages"));
  const E = UI.pushErr, d = e.d, ipos = okOrNull(ie) || [], list = d.messages, D = UI.pushDraft || {};
  const name = id => (ipos.find(i=>i.id===id) || {}).name;
  const reach = pushReach(d, UI.pushTarget, UI.pushIpo);
  const banner = d.delivery.on
    ? `<p class="w5" style="font-size:13px;color:var(--up);background:var(--upSoft);padding:12px;border-radius:10px;margin-bottom:16px">Web Push is on · ${groupIndian(d.delivery.subscribed)} devices have allowed notifications. Devices that turned an alert type off in Profile are skipped.</p>`
    : `<p class="w5" style="font-size:13px;color:var(--warn);background:var(--warnSoft);padding:12px;border-radius:10px;margin-bottom:16px">Delivery to devices is not switched on yet. Messages are composed and stored here now. Set the Web Push keys (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY) to turn it on.</p>`;
  const ipoChips = st(ie)==="loading" ? `<div style="margin-top:10px">${spinner()}</div>` : st(ie)==="error" ? `<p class="aerr">Couldn't load IPOs. <button type="button" class="w7" style="color:var(--brandInk)" data-act="retry">Retry</button></p>`
    : !ipos.length ? `<p class="w6 muted" style="font-size:12px;margin-top:10px">No IPOs yet.</p>`
    : `<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px" role="group" aria-label="IPO">${ipos.map(i=>`<button type="button" class="achip" aria-pressed="${UI.pushIpo===i.id}" data-act="pushIpo" data-id="${esc(i.id)}">${esc(i.name)}</button>`).join("")}</div>`;
  const busy = UI.pushBusy;
  return ashell("/push","Push notifications",`${banner}
    <form class="acard" style="padding:20px;margin-bottom:24px" data-form="push" novalidate>
      <label class="alabel12" for="pt">Title</label><input id="pt" name="title" data-testid="push-title" class="ainp" maxlength="80" placeholder="e.g. Nimbus Payments opens today" value="${esc(D.title||"")}" ${E.title?'aria-invalid="true" aria-describedby="pte"':""}>${E.title?`<p class="aerr" id="pte">${esc(E.title)}</p>`:""}
      <label class="alabel12" for="pbd">Body</label><textarea id="pbd" name="body" data-testid="push-body" class="ainp" maxlength="240" placeholder="Message body…" ${E.body?'aria-invalid="true" aria-describedby="pbe"':""}>${esc(D.body||"")}</textarea>${E.body?`<p class="aerr" id="pbe">${esc(E.body)}</p>`:""}
      <span class="alabel12" id="ptl">Target</span><div class="row" style="gap:8px;flex-wrap:wrap" role="group" aria-labelledby="ptl">${[["all","All devices"],["watchers","Watchers of an IPO"]].map(([k,l])=>`<button type="button" class="achip" aria-pressed="${UI.pushTarget===k}" data-act="pushTarget" data-v="${k}" data-testid="push-target-${k}">${l}</button>`).join("")}</div>
      ${UI.pushTarget==="watchers"?`${ipoChips}${E.ipo?`<p class="aerr" role="alert">${esc(E.ipo)}</p>`:""}`:""}
      ${reach!==null?`<p class="w6 muted" style="font-size:12px;margin-top:10px" aria-live="polite">Reaches about ${groupIndian(reach)} device${reach===1?"":"s"}.</p>`:""}
      <label class="alabel12" for="ps">Schedule (optional, IST — leave empty to send now)</label><input id="ps" name="schedule" type="datetime-local" data-testid="push-schedule" class="ainp" value="${esc(D.schedule||"")}" data-input="pushSchedule" ${E.schedule?'aria-invalid="true" aria-describedby="pse"':""}>${E.schedule?`<p class="aerr" id="pse">${esc(E.schedule)}</p>`:""}
      <button class="abtn" style="width:100%;margin-top:20px" id="pushbtn" data-testid="push-send" ${busy?"disabled":""}>${busy?spinner(true):D.schedule?"Schedule":"Send now"}</button></form>
    <h2 class="asec">Recent messages</h2><div class="acard" style="overflow:hidden">${list.map(m=>{
      const who = m.target==="all" ? "All devices" : `Watchers of ${esc(name(m.ipoId) || "an IPO")}`;
      const when = m.status==="scheduled" ? `for ${esc(fmtTs(m.scheduledAt))}` : `sent ${esc(fmtTs(m.at))}`;
      const del = m.delivered!==null ? ` · delivered to ${groupIndian(m.delivered)}${m.failed?`, ${groupIndian(m.failed)} failed`:""}` : m.status!=="scheduled" ? " · stored only, not delivered" : "";
      const sch = m.status==="scheduled";
      return `<div class="atr" style="padding-top:14px;padding-bottom:14px;gap:12px"><div class="f1"><div class="w7" style="font-size:14px">${esc(m.title)}</div><div class="w5 muted" style="font-size:12px;margin-top:2px">${esc(m.body)}</div><div class="w5 muted" style="font-size:11.5px;margin-top:4px">${who} · ${when}${del}</div></div><span class="apill" style="flex:none;padding:4px 10px;background:var(--${sch?"blueSoft":"upSoft"});color:var(--${sch?"blue":"up"})">${esc(m.status)}</span></div>`;}).join("")}${!list.length?`<p class="aempty" role="status">No messages yet.</p>`:""}</div>`);
}

function aUsers(){
  const e = R.users(), ds = st(e), rows = okOrNull(e) || [];
  const W = ["flex:2.4","flex:1.4","flex:1","flex:1","flex:1.6"];
  const body = ds==="loading"?aLoading():ds==="error"?aError("users"):`<div class="acard" style="overflow-x:auto"><div style="min-width:640px" role="table" aria-label="Devices and members"><div class="athead" role="row">${["DEVICE ID","MEMBER","WATCHLIST","PANS","LAST SEEN"].map((h,n)=>`<span role="columnheader" class="ath" style="${W[n]}">${h}</span>`).join("")}</div>
    ${rows.map(u=>`<div class="atr" role="row" style="min-height:52px"><span role="cell" class="atd ell" style="${W[0]}">${esc(u.id)}</span><span role="cell" class="atd w7" style="${W[1]}">${u.member?`+91 ${esc(u.member)}`:`<span class="muted w6">Visitor</span>`}</span><span role="cell" class="atd w7 tn" style="${W[2]}">${u.watch}</span><span role="cell" class="atd w7 tn" style="${W[3]}">${u.pans}</span><span role="cell" class="atd w7 muted" style="${W[4]}">${u.last?esc(fmtTs(u.last)):"—"}</span></div>`).join("")}${!rows.length?`<p class="aempty" role="status">No devices yet.</p>`:""}</div></div>`;
  return ashell("/users","Users",`<p class="w5 muted" style="font-size:13px;margin-bottom:16px">${ds==="ok"?`${groupIndian(rows.length)} devices — `:""}PANs are stored encrypted and never shown here.</p>${body}`);
}

function aAudit(){
  const e = R.audit(UI.auditAct), ds = st(e), rows = okOrNull(e) || [];
  const acts = [...new Set([...AUDIT_ACTIONS, ...UI.auditSeen])];
  const W = ["flex:1.6","flex:1.6","flex:1.2","flex:2"];
  const body = ds==="loading"?aLoading():ds==="error"?aError("the audit log"):`<div class="acard" style="overflow-x:auto"><div style="min-width:640px" role="table" aria-label="Audit log"><div class="athead" role="row">${["WHEN","WHO","ACTION","DETAIL"].map((h,n)=>`<span role="columnheader" class="ath" style="${W[n]}">${h}</span>`).join("")}</div>
    ${rows.map(a=>`<div class="atr" role="row" style="min-height:52px"><span role="cell" class="atd muted" style="${W[0]}">${esc(fmtTs(a.ts))}</span><span role="cell" class="atd ell" style="${W[1]}">${esc(a.actor)}</span><span role="cell" style="${W[2]}"><span class="apill" style="text-transform:none;padding:4px 10px;background:var(--brandSoft);color:var(--brandInk)">${esc(a.action)}</span></span><span role="cell" class="atd muted ell" style="${W[3]}">${esc(a.target)}${a.detail?` · ${esc(a.detail)}`:""}</span></div>`).join("")}${!rows.length?`<p class="aempty" role="status">No activity yet.</p>`:""}</div></div>`;
  return ashell("/audit","Audit log",`<div class="row" style="gap:12px;margin-bottom:16px"><label class="w7 muted" style="font-size:12px" for="aa">Action</label><select id="aa" class="ainp" style="width:220px;height:40px;background:var(--card)" data-input="auditAct"><option value="">All actions</option>${acts.map(a=>`<option value="${esc(a)}" ${UI.auditAct===a?"selected":""}>${esc(a)}</option>`).join("")}</select></div>${body}`);
}

function screen(sub){
  const seg = sub.split("/").filter(Boolean);
  if (sub === "/login") return aLogin();
  if (sub === "/") return aDash();
  if (sub === "/ipos") return aIpos();
  if (seg[0] === "ipos" && seg[1] && seg.length === 2) return aEdit(decodeURIComponent(seg[1]));
  if (sub === "/gmp") return aGmp();
  if (sub === "/sync") return aSync();
  if (sub === "/push") return aPush();
  if (sub === "/users") return aUsers();
  if (sub === "/audit") return aAudit();
  { const p = lScreen(sub) || pScreen(sub); if (p) return p; }
  { const p = iScreen(sub); if (p) return p; }
  return ashell(sub, "Not found", `<p class="aempty" role="status">This page doesn't exist.</p>`);
}
const bootLoading = () => `<main id="main" tabindex="-1" class="adm center" style="min-height:100vh;background:var(--bg)" aria-busy="true">${spinner()}<span class="sr">Loading the back office…</span></main>`;
const bootError = () => `<main id="main" tabindex="-1" class="adm center" style="min-height:100vh;background:var(--bg);padding:24px"><div style="width:400px;max-width:100%"><h1 class="sr" tabindex="-1">Back office</h1>${aError("the back office")}</div></main>`;

/* =====================================================================
   Render (soft re-renders keep focus, caret and typed values)
   ===================================================================== */
const TITLE = "IPO Saathi · Back office";
let lastRoute = null, firstRender = true;
function focusSelector(el){
  if (!el || el === document.body) return null;
  if (el.id) return "#" + CSS.escape(el.id);
  const d = el.dataset || {};
  if (d.act){ let s = `[data-act="${CSS.escape(d.act)}"]`; for (const k of ["id","k","v"]) if (d[k] !== undefined) s += `[data-${k}="${CSS.escape(d[k])}"]`; return s; }
  if (el.matches && el.matches("a[href]")) return `a[href="${CSS.escape(el.getAttribute("href"))}"]`;
  return null;
}
function snapshot(root){
  const a = document.activeElement, inside = a && root.contains(a);
  const snap = { sel: inside ? focusSelector(a) : null, caret: null, values: {} };
  if (inside && typeof a.selectionStart === "number"){ try { snap.caret = [a.selectionStart, a.selectionEnd]; } catch {} }
  root.querySelectorAll("input[id], textarea[id]").forEach(el => { if (!["file","checkbox","radio","hidden"].includes(el.type)) snap.values[el.id] = el.value; });
  return snap;
}
function restore(snap){
  for (const [id, v] of Object.entries(snap.values)){ const el = document.getElementById(id); if (el && el.value !== v) el.value = v; }
  if (!snap.sel) return;
  const el = document.querySelector(snap.sel);
  if (el && !el.disabled){ el.focus({ preventScroll:true }); if (snap.caret && typeof el.setSelectionRange === "function"){ try { el.setSelectionRange(snap.caret[0], snap.caret[1]); } catch {} } }
}
function render(){
  const app = document.getElementById("app"), sub = route();
  if (!UI.known){ setHTML(app, bootLoading()); return; }
  if (UI.bootErr){ setHTML(app, bootError()); return; }
  if (!UI.me && sub !== "/login"){ location.replace("#/login"); return; }   /* hashchange renders */
  if (UI.me && sub === "/login"){ location.replace("#/"); return; }
  const navigated = sub !== lastRoute;
  if (navigated){
    lastRoute = sub;
    UI.editErr = {}; UI.editDraft = null; UI.pushErr = {}; UI.gmpErr = {};
    if (!firstRender) scrollTo(0, 0);
    if (document.getElementById("dlg").open) document.getElementById("dlg").close();
  }
  const snap = navigated ? null : snapshot(app);
  /* error-boundary.tsx (mounted around the admin routes too): a crash shows a reload screen */
  let html;
  try { html = screen(sub); } catch (err){
    console.error("[render] crash:", err);
    setHTML(app, `<main id="main" tabindex="-1" class="adm center" style="min-height:100vh;background:var(--bg);padding:24px" data-testid="error-fallback"><div role="alert" style="display:flex;flex-direction:column;align-items:center;gap:12px;text-align:center"><h1 class="w7" style="font-size:22px" tabindex="-1">Something went wrong</h1><p class="w5 muted" style="font-size:15px">Please reload the app to continue.</p><button class="abtn" style="min-width:180px;margin-top:8px" data-act="reload" data-testid="error-fallback-reload">Reload app</button></div></main>`);
    firstRender = false; return;
  }
  setHTML(app, html); lPaint();
  if (snap) restore(snap);
  if (navigated){
    const h1 = app.querySelector("h1[tabindex]");
    document.title = h1 && sub !== "/login" ? `${h1.textContent} · ${TITLE}` : TITLE;
    if (h1 && !firstRender) h1.focus({ preventScroll:true });
  }
  firstRender = false;
}
onRender(() => render());

/* =====================================================================
   Helpers for forms
   ===================================================================== */
function draftFromForm(){
  const f = document.querySelector("[data-form=aIpo]"); if (!f) return UI.editDraft;
  const id = f.dataset.id;
  const base = UI.editDraft && UI.editDraft._id===id ? UI.editDraft : (() => { const e = cache.peek("ipo:" + id); return e && e.d ? fromRaw(e.d) : BLANK(); })();
  const d = { _id:id, locks:{ ...base.locks }, logo:base.logo, logoUrl:base.logoUrl };
  new FormData(f).forEach((v,k) => { if (k !== "logoFile") d[k] = v; });
  d.subsOn = f.elements.subsOn.checked;
  return d;
}
const pushDraft = () => { const f = document.querySelector("[data-form=push]"); if (!f) return UI.pushDraft || {}; const v = n => (f.elements.namedItem(n) || {}).value || ""; return { title:v("title"), body:v("body"), schedule:v("schedule") }; };
/* "2026-10-14T09:30" in IST → ISO */
const istToIso = v => { const t = new Date(`${v}:00+05:30`); return isNaN(t) ? null : t.toISOString(); };
function serverFieldErrors(e, map = {}){
  const out = {};
  if (e && e.fields) for (const [k, v] of Object.entries(e.fields)) out[map[k] || k] = String(v);
  return out;
}
const errMsg = e => e && e.offline ? OFFLINE_MSG : (e && e.message) || "Something went wrong. Try again.";

function loginFail(e){
  const A = UI.alog; A.busy = false;
  if (e.status === 423){
    const until = e.data && e.data.lockedUntil ? new Date(e.data.lockedUntil).getTime() : NaN;
    UI.lockedUntil = isNaN(until) ? Date.now() + 15*60*1000 : until;
    A.err = isNaN(until) ? e.message : "";
    setTimeout(() => render(), Math.max(1000, UI.lockedUntil - Date.now() + 500));
  } else A.err = e.status === 401 || e.status === 400 ? (e.message || GENERIC_LOGIN) : errMsg(e);
  render(); focusSoon(A.step === "cred" ? "#ae" : "#at");
}

/* =====================================================================
   Actions (data-act)
   ===================================================================== */
const ACT = {
  reload(){ location.reload(); },
  retry(){
    if (UI.bootErr){ boot(); return; }
    cache.retryFailed(); render();
  },
  aRestart(){ UI.alog = { step:"cred", err:"", email:"", busy:false }; UI.csrf = null; render(); focusSoon("#ae"); },
  async aLogout(){
    try { await aapi("/logout", { method:"POST", body:{}, auth:true }); } catch {}
    UI.me = null; UI.csrf = null; cache.clear(); UI.auditSeen = new Set();
    UI.alog = { step:"cred", err:"", email:"", busy:false };
    go("/login");
  },
  aFilter(el){ UI[el.dataset.k] = el.dataset.v; UI.aipoPage = 0; render(); focusSoon(`[data-act=aFilter][data-k="${el.dataset.k}"][data-v="${CSS.escape(el.dataset.v)}"]`); },
  aPage(el){ UI.aipoPage += Number(el.dataset.v); render(); },
  aLock(el){ const f = draftFromForm(); f.locks = { ...f.locks, [el.dataset.k]: !f.locks[el.dataset.k] }; UI.editDraft = f; render(); focusSoon(`[data-act=aLock][data-k="${el.dataset.k}"]`); },
  aDelete(el){
    const id = el.dataset.id, e = cache.peek("ipo:" + id), i = (e && e.d) || { name: (UI.editDraft && UI.editDraft.name) || "this IPO" };
    confirmDlg(`Delete ${i.name}?`, `${i.name} will be hidden from the app and the back office. This is a soft delete, so the record is kept and can be restored from the database.`, "Delete", async () => {
      try { await aapi(`/ipos/${encodeURIComponent(id)}`, { method:"DELETE" }); }
      catch (err){ if (err.status !== 404){ toast(errMsg(err), 96); return; } }
      invalidate("ipos", "ipo:" + id, "dash", "audit"); UI.editDraft = null;
      go("/ipos"); toast("IPO deleted.", 96);
    });
  },
  pushTarget(el){ UI.pushDraft = pushDraft(); UI.pushTarget = el.dataset.v; const E = { ...UI.pushErr }; delete E.ipo; UI.pushErr = E; render(); focusSoon(`[data-act=pushTarget][data-v="${el.dataset.v}"]`); },
  pushIpo(el){ UI.pushDraft = pushDraft(); UI.pushIpo = el.dataset.id; const E = { ...UI.pushErr }; delete E.ipo; UI.pushErr = E; render(); focusSoon(`[data-act=pushIpo][data-id="${CSS.escape(el.dataset.id)}"]`); },
  async runSync(){
    if (UI.syncing) return;
    UI.syncing = true; render();
    try {
      const raw = await aapi("/sync/run", { method:"POST", body:{} });
      const l = AD.log((raw && (raw.log || raw)) || {});
      toast(l.status === "ok" ? `Synced · +${l.added} new, ${l.updated} updated` : l.status === "disabled" ? "Sync is disabled — connect NSE under Integrations or add Apify keys" : `Sync failed${l.message ? `: ${l.message}` : ""}`, 96);   /* admin/sync.tsx copy */
    } catch (e){ toast(e.status === 409 ? (e.message || "A sync is already running.") : e.offline ? OFFLINE_MSG : (e.message || "Sync failed"), 96); }
    UI.syncing = false;
    invalidate("dash", "ipos", "audit"); cache.clear("ipo:");
    cache.refresh("sync"); render(); focusSoon("[data-act=runSync]");
  },
};

/* =====================================================================
   Forms (data-form)
   ===================================================================== */
const FORMS = {
  async alogin(f){
    const A = UI.alog; if (UI.lockedUntil > Date.now() || A.busy) return;
    A.email = f.email.value.trim();
    const pw = f.password.value;
    if (!A.email || !pw){ A.err = "Enter your email and password."; render(); focusSoon(A.email ? "#ap" : "#ae"); return; }
    A.busy = true; A.err = ""; render();
    try {
      const d = await aapi("/login", { method:"POST", body:{ email:A.email, password:pw }, auth:true });
      if (d && d.csrf) UI.csrf = d.csrf;
      A.step = "totp"; A.busy = false; A.err = ""; render(); focusSoon("#at");
    } catch (e){ loginFail(e); }
  },
  async atotp(f){
    const A = UI.alog; if (UI.lockedUntil > Date.now() || A.busy) return;
    const code = f.totp.value.replace(/\s/g, "");
    if (!/^\d{6}$/.test(code)){ A.err = "Enter the 6-digit code."; render(); focusSoon("#at"); return; }
    A.busy = true; A.err = ""; render();
    try {
      const d = await aapi("/login/totp", { method:"POST", body:{ code }, auth:true });
      if (d && d.csrf) UI.csrf = d.csrf;
      await loadMe();
      if (!UI.me) throw Object.assign(new Error(GENERIC_LOGIN), { status:401 });
      UI.alog = { step:"cred", err:"", email:"", busy:false }; UI.lockedUntil = 0;
      cache.clear(); go("/");
    } catch (e){ loginFail(e); }
  },
  async aIpo(f){
    if (UI.saving) return;
    const d = draftFromForm(), E = {}, n = k => d[k]==="" || d[k]==null ? NaN : Number(d[k]);
    if (!d.name.trim()) E.name = "Name is required.";
    if (!/^[A-Za-z]{1,2}$/.test(d.ini.trim())) E.ini = "1–2 letters.";
    if (!(n("tint")>=1 && n("tint")<=5)) E.tint = "Use 1 to 5.";
    if (!["Mainboard","SME"].includes(d.type.trim())) E.type = "Mainboard or SME.";
    if (!d.exch.trim()) E.exch = "Exchange is required.";
    if (!(n("priceLow")>0)) E.priceLow = "Enter a price above 0.";
    if (!(n("priceHigh")>0)) E.priceHigh = "Enter a price above 0.";
    else if (n("priceLow")>n("priceHigh")) E.priceHigh = "Must be at least the low price.";
    if (!(n("lot")>0)) E.lot = "Enter a lot size.";
    if (!(n("sizeCr")>0)) E.sizeCr = "Enter the issue size.";
    ["open","close","allot","list"].forEach(k => { if (!/^\d{4}-\d{2}-\d{2}$/.test(d[k])) E[k] = "Pick a date."; });
    if (!E.close && !E.open && d.close < d.open) E.close = "Must be on or after open.";
    if (!E.allot && !E.close && d.allot < d.close) E.allot = "Must be on or after close.";
    if (!E.list && !E.allot && d.list < d.allot) E.list = "Must be on or after allotment.";
    if (isNaN(n("gmp"))) E.gmp = "Enter a number.";
    const hist = String(d.history).split(",").map(s => s.trim()).filter(Boolean).map(Number);
    if (hist.some(isNaN)) E.history = "Numbers separated by commas.";
    if (d.subsOn) ["qib","nii","retail","total"].forEach(k => { if (!(n(k)>=0)) E[k] = "Enter a number."; });
    if (d.listingPrice !== "" && !(n("listingPrice")>0)) E.listingPrice = "Enter a price above 0.";
    UI.editErr = E; UI.editDraft = d;
    if (Object.keys(E).length){ render(); focusSoon("[aria-invalid=true]"); toast("Fix the highlighted fields.", 96); return; }
    const isNew = d._id === "new";
    const body = { name:d.name.trim(), ini:d.ini.trim().toUpperCase(), tint:n("tint"), type:d.type.trim(), exch:d.exch.trim(),
      priceLow:n("priceLow"), priceHigh:n("priceHigh"), lot:n("lot"), sizeCr:n("sizeCr"),
      open:d.open, close:d.close, allot:d.allot, list:d.list, gmp:n("gmp"), gmpHistory:(hist.length ? hist : [n("gmp")]).slice(-7),
      subs: d.subsOn ? { qib:n("qib"), nii:n("nii"), retail:n("retail"), total:n("total") } : null,
      listingPrice: d.listingPrice === "" ? null : n("listingPrice"),
      leadManagers:d.leadManagers, registrar:d.registrar, about:d.about, logo:d.logo || null, locks:d.locks, details: draftToDetails(d) };
    UI.saving = true; render();
    try {
      await aapi(isNew ? "/ipos" : `/ipos/${encodeURIComponent(d._id)}`, { method: isNew ? "POST" : "PUT", body });
    } catch (e){
      UI.saving = false;
      const FE = serverFieldErrors(e, { slug:"name", gmpHistory:"history", ...detailErrMap(e) });
      if (!Object.keys(FE).length && e.status === 409) FE.name = e.message;
      if (Object.keys(FE).length){ UI.editErr = FE; render(); focusSoon("[aria-invalid=true]"); toast("Fix the highlighted fields.", 96); }
      else { UI.editErr = { _form: errMsg(e) }; render(); toast(errMsg(e), 96); }
      return;
    }
    UI.saving = false; UI.editDraft = null; UI.editErr = {};
    invalidate("ipos", "dash", "audit"); cache.clear("ipo:");
    go("/ipos"); toast("Saved.", 96);
  },
  async gmp(f){
    const id = f.dataset.id, raw = f.gmp.value.trim(), v = Number(raw);
    const i = ((cache.peek("ipos") || {}).d || []).find(x => x.id === id) || { name:"this IPO" };
    if (UI.gmpBusy[id]) return;
    if (raw === "" || isNaN(v)){ UI.gmpErr[id] = "Enter a number"; render(); focusSoon("#g-" + CSS.escape(id)); toast("Enter a number", 96); return; }
    delete UI.gmpErr[id]; UI.gmpBusy[id] = true; render();
    try { await aapi(`/ipos/${encodeURIComponent(id)}/gmp`, { method:"POST", body:{ gmp:v } }); }
    catch (e){
      UI.gmpBusy[id] = false;
      UI.gmpErr[id] = (e.fields && e.fields.gmp) || errMsg(e); render(); focusSoon("#g-" + CSS.escape(id)); toast(UI.gmpErr[id], 96); return;
    }
    UI.gmpBusy[id] = false;
    const inp = document.getElementById("g-" + id); if (inp) inp.value = "";
    invalidate("dash", "audit", "ipo:" + id); cache.refresh("ipos");
    render(); toast(`GMP updated for ${i.name}`, 96);
  },
  async push(f){
    if (UI.pushBusy) return;
    const d = pushDraft(), E = {};
    if (!d.title.trim()) E.title = "Title is required.";
    if (!d.body.trim()) E.body = "Body is required.";
    if (UI.pushTarget === "watchers" && !UI.pushIpo) E.ipo = "Pick an IPO.";
    const when = d.schedule ? istToIso(d.schedule) : null;
    if (d.schedule && (!when || new Date(when) <= new Date())) E.schedule = "Pick a time in the future.";
    UI.pushErr = E; UI.pushDraft = d;
    if (Object.keys(E).length){ render(); focusSoon("[data-form=push] [aria-invalid=true]"); toast(E.title || E.body ? "Title and body required" : (E.ipo || E.schedule), 96); return; }
    const body = { title:d.title.trim(), body:d.body.trim(), target: UI.pushTarget === "all" ? "all" : `ipo:${UI.pushIpo}` };
    if (when) body.scheduledAt = when;
    UI.pushBusy = true; render();
    try { await aapi("/push", { method:"POST", body }); }
    catch (e){
      UI.pushBusy = false;
      const FE = serverFieldErrors(e, { scheduledAt:"schedule", target:"ipo" });
      UI.pushErr = FE; render();
      if (Object.keys(FE).length) focusSoon("[data-form=push] [aria-invalid=true]");
      toast(Object.keys(FE).length ? Object.values(FE)[0] : errMsg(e), 96); return;
    }
    UI.pushBusy = false; UI.pushDraft = null; UI.pushErr = {};
    ["pt","pbd","ps"].forEach(x => { const el = document.getElementById(x); if (el) el.value = ""; });
    invalidate("audit"); cache.refresh("push");
    render(); toast(when ? "Scheduled." : "Message queued to send.", 96);
  },
};

Object.assign(ACT, PACT, IACT, LACT); Object.assign(FORMS, PFORMS, IFORMS);

/* =====================================================================
   Event wiring (no inline handlers — CSP)
   ===================================================================== */
document.addEventListener("click", e => {
  if (e.target.closest("#skip")){ e.preventDefault(); const m = document.getElementById("main"); if (m) m.focus(); return; }
  const el = e.target.closest("[data-act]");
  if (el && ACT[el.dataset.act]){ e.preventDefault(); if (!el.disabled) ACT[el.dataset.act](el); }
});
document.addEventListener("submit", e => { const f = e.target.closest("[data-form]"); if (f && FORMS[f.dataset.form]){ e.preventDefault(); FORMS[f.dataset.form](f, e); } });
document.addEventListener("input", e => {
  const k = e.target.dataset.input; if (!k || lInput(e.target)) return;
  if (k === "aipoQ"){ UI.aipoQ = e.target.value; UI.aipoPage = 0; render(); }
  if (k === "pushSchedule"){ const b = document.getElementById("pushbtn"); if (b && !UI.pushBusy) b.textContent = e.target.value ? "Schedule" : "Send now"; }
});
document.addEventListener("change", async e => {
  const k = e.target.dataset.input; if (!k) return;
  if (lChange(e.target) || iChange(e)) return;
  if (await pChange(e)) return;
  if (k === "auditAct"){ UI.auditAct = e.target.value; render(); focusSoon("#aa"); }
  if (k === "subsOn"){ UI.editDraft = draftFromForm(); render(); focusSoon("[data-input=subsOn]"); }
  if (k === "logo"){
    const file = e.target.files && e.target.files[0]; if (!file) return;
    const d = draftFromForm();
    const setErr = msg => { UI.editErr = { ...UI.editErr, logo:msg }; UI.editDraft = d; render(); focusSoon("[data-input=logo]"); };
    if (!["image/png","image/jpeg","image/webp"].includes(file.type)) return setErr("Use a PNG, JPG or WebP image.");
    if (file.size > 1024*1024) return setErr("Logo must be 1 MB or smaller.");
    UI.editDraft = d; UI.uploading = true; render();
    try {
      const r = await aapi("/logo", { method:"POST", body:file, raw:true, headers:{ "Content-Type": file.type } });
      const cur = UI.editDraft && UI.editDraft._id === d._id ? UI.editDraft : d;
      cur.logo = (r && r.file) || null; cur.logoUrl = (r && r.url) || (r && r.file ? `/logo/${r.file}` : null);
      const E = { ...UI.editErr }; delete E.logo; UI.editErr = E; UI.editDraft = cur;
      UI.uploading = false; invalidate("audit"); render(); focusSoon("[data-input=logo]"); toast("Logo uploaded.", 96);
    } catch (err){ UI.uploading = false; setErr(errMsg(err)); }
  }
});
addEventListener("hashchange", () => render());

/* =====================================================================
   Boot
   ===================================================================== */
async function boot(){
  UI.known = false; UI.bootErr = false; render();
  try { await loadMe(); }
  catch { UI.bootErr = true; }
  UI.known = true;
  render();
}
if (!API) console.warn("Back office: CRM path missing from the URL");
boot();
