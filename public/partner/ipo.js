/* IPO Saathi Partner — IPO section: IPO dashboard (bulk apply, apply single, modify / cancel, bid and
   allotment status), add client, client bulk upload and form printing. Uses the portal's shell and
   transport, handed in by partner.js. No inline handlers (CSP): data-act / data-form / data-input only.
   Applications are saved as "queued" and sent to the exchange by the bidding connector. */
import { esc, ic, groupIndian, spinner, toast, confirmDlg, setHTML } from "/js/kit.js";

export const IPO_NAV = [["/ipo", "Dashboard"], ["/ipo/clients", "Add client"], ["/ipo/upload", "Client bulk upload"], ["/ipo/forms", "Form printing"]];
const CAT = { retail: "Individual", hni: "HNI", employee: "Employee" };
const CAT_LONG = { retail: "Individual investor", hni: "High Networth Individual", employee: "Employee" };
const CUTOFF_OK = new Set(["retail", "employee"]);
const BS = { queued: "Queued", submitted: "Sent to exchange", accepted: "Accepted", rejected: "Rejected", cancel_requested: "Cancel sent", cancelled: "Cancelled", allotted: "Allotted", not_allotted: "Not allotted" };
const IS = { upcoming: "Upcoming", open: "Open", closed: "Closed", listed: "Listed" };
/* History labels; exchange entries come as nse_… / bse_… */
const HACT = { placed: "Placed", modified: "Modified", cancelled: "Cancelled", cancel_requested: "Cancel requested", accepted: "Accepted by exchange", rejected: "Rejected by exchange", modify_refused: "Change refused", cancel_refused: "Cancel refused", modify_rejected: "Change refused", cancel_rejected: "Cancel refused", status: "Status update", not_sent: "Not sent to exchange", not_found: "Not found at exchange", no_answer: "No answer yet, checking" };
const EDITABLE = new Set(["queued", "submitted", "accepted"]);
const UPI_MAX = 500000, RETAIL_MAX = 200000, EMPLOYEE_MAX = 500000;
const MONS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const sd = s => { if (!s) return "—"; const d = new Date(String(s).slice(0, 10) + "T00:00:00Z"); return `${d.getUTCDate()} ${MONS[d.getUTCMonth()]}`; };
const range = (a, b) => { const y = String(b).slice(0, 4); return String(a).slice(0, 4) === y ? `${sd(a)} – ${sd(b)} ${y}` : `${sd(a)} ${String(a).slice(0, 4)} – ${sd(b)} ${y}`; };
const blankClient = () => ({ name: "", pan: "", dob: "", mobile: "", email: "", familyGroup: "", subBroker: "", category: "retail", dpType: "CDSL", dpId: "", dpClientId: "", boId: "", upi: "", bankName: "", bankAccount: "", ifsc: "" });

export function createIpo(X){
  const { S, papi, cache, shell, loading, errorBox, tbl, inr, day, pill, errMsg, focusSoon, st, ok } = X;
  const render = soft => X.render(soft);
  const I = S.ipo = { f: "all", q: "", cl: { loadedFor: undefined, tab: 0, err: {}, busy: false, v: null, search: false, group: "" }, up: { tab: "valid", q: "", page: 0, name: "", data: "", busy: false, err: "", res: null },
    al: { fy: "all", ipoId: "", status: "", applied: { fy: "all", ipoId: "", status: "" }, page: 0, ipoFromUrl: null }, bulk: {}, ap: {}, md: {}, fm: { ipoId: "", sel: {} } };
  const R = {
    dash: () => cache.need("ipo:dash", () => papi("/ipo/dashboard")),
    ipo: id => cache.need("ipo:i:" + id, () => papi(`/ipo/${encodeURIComponent(id)}`)),
    clients: () => cache.need("ipo:clients", () => papi("/clients")),
  };
  const refresh = () => { cache.clear("ipo:"); };
  const query = () => new URLSearchParams((location.hash.split("?")[1] || ""));
  const ipill = s => `<span class="pl i-${esc(s)}">${IS[s] || esc(s)}</span>`;
  const bpill = s => `<span class="pl b-${esc(s)}">${BS[s] || esc(s)}</span>`;
  const shares = n => `${groupIndian(n)} share${n === 1 ? "" : "s"}`;
  const fld = (E, k) => E[k] ? `aria-invalid="true" aria-describedby="fe-${k}"` : "";
  const fm = (E, k) => E[k] ? `<p class="ferr" id="fe-${k}">${esc(E[k])}</p>` : "";
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(cur) === String(v) ? "selected" : ""}>${esc(l)}</option>`;
  const ipoIni = n => esc(String(n || "?").replace(/[^A-Za-z ]/g, "").split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join("").toUpperCase() || "IPO");
  const back = (href = "#/ipo", l = "IPO dashboard") => `<a class="btnq" href="${href}">${ic("back", 16)} ${l}</a>`;

  /* ---------- bid rules (mirror lib/broker-ipo.js checkBid; the server checks again) ---------- */
  function limits(ipo){ return ipo.limits; }
  function checkBid(ipo, b, client){
    const E = {}, qty = Number(b.qty), cutoff = !!b.cutoff, price = cutoff ? ipo.priceHigh : Number(b.price);
    if (!CAT[b.category]) E.category = "Choose a category.";
    if (!(Number.isInteger(qty) && qty > 0)) E.qty = "Enter the number of shares.";
    else if (qty % ipo.lot) E.qty = `Use multiples of the lot size (${ipo.lot} shares).`;
    if (cutoff && !CUTOFF_OK.has(b.category)) E.cutoff = "Only Individual and Employee bids can use cut-off. HNI bids at a price.";
    if (!(Number.isInteger(price) && price > 0)) E.price = "Enter a whole-rupee price.";
    else if (price < ipo.priceLow || price > ipo.priceHigh) E.price = `Price must be ₹${ipo.priceLow} to ₹${ipo.priceHigh}.`;
    if (Object.keys(E).length) return { E };
    const amt = qty * price, lots = qty / ipo.lot, L = limits(ipo);
    if (L){
      if (b.category === "retail"){
        if (L.sme && lots !== L.retail.minLots) E.qty = `SME individual investors apply for exactly ${L.retail.minLots} lots (${L.retail.minShares} shares).`;
        else if (!L.sme && amt > RETAIL_MAX) E.qty = `Individual bids are at most ₹2,00,000 (${L.retail.maxLots} lots, ${groupIndian(L.retail.maxShares)} shares). Use HNI above that.`;
      }
      if (b.category === "employee" && amt > EMPLOYEE_MAX) E.qty = "Employee bids are at most ₹5,00,000.";
      if (b.category === "hni" && lots < L.hni.minLots) E.qty = `HNI starts at ${L.hni.minLots} lots (${groupIndian(L.hni.minShares)} shares, above ₹2 lakh).`;
    }
    const pay = amt > UPI_MAX || !(client && client.upi) ? "asba" : "upi";
    if (pay === "asba" && !(client && client.hasBank)) E.payment = amt > UPI_MAX ? "Above ₹5 lakh UPI can't be used. Add a bank account to this client." : "This client has no UPI ID or bank account.";
    return { E, amount: amt, pay, lots };
  }
  const defaultQty = (ipo, cat) => { const L = ipo.limits; if (!L) return ipo.lot; const k = cat === "hni" ? "hni" : "retail"; return (L[k].minLots || 1) * ipo.lot; };

  /* ---------- shared bits ---------- */
  function ipoHeader(ipo){
    const logo = ipo.logoUrl ? `<img src="${esc(ipo.logoUrl)}" alt="" class="ilogo">` : `<span class="ilogo">${ipoIni(ipo.name)}</span>`;
    return `<section class="card2 ihead"><div class="row" style="gap:16px;flex-wrap:wrap">${logo}<div class="f1"><h2 class="w8" style="font-size:18px">${esc(ipo.name)}</h2><p class="sub">Public issue of equity shares · ${esc(ipo.type)}${ipo.exch ? ` · ${esc(ipo.exch)}` : ""}</p></div>${ipill(ipo.status)}</div>
      <div class="istats">${[["Issue period", range(ipo.open, ipo.close)], ["Price band (₹)", `${groupIndian(ipo.priceLow)} – ${groupIndian(ipo.priceHigh)}`], ["Lot size", shares(ipo.lot)], ["Min. investment", ipo.limits ? inr(ipo.limits.lotAmount * (ipo.limits.retail.minLots || 1)) : "—"], ["Issue size", ipo.sizeCr ? `₹${groupIndian(ipo.sizeCr)} Cr` : "—"]].map(([l, v]) => `<div><span class="lbl2">${l}</span><b>${v}</b></div>`).join("")}</div></section>`;
  }
  const closedNote = ipo => ipo.canBid ? "" : `<p class="warnb" style="margin-bottom:16px">Bidding for this IPO has closed. You can still see the status of your applications.</p>`;
  const queueNote = `<p class="note">Applications are saved with an IPO Saathi application number and queued. They are sent to the exchange automatically once exchange bidding is switched on for your account.</p>`;

  /* =====================================================================
     IPO dashboard
     ===================================================================== */
  function dashScreen(){
    const e = R.dash(), s = st(e);
    const actions = `<a class="btnq" href="#/ipo/clients">${ic("plus", 16)} Add client</a><a class="btnq" href="#/ipo/upload">${ic("file", 16)} Bulk upload</a>`;
    if (s !== "ok") return shell("/ipo", "IPO dashboard", "", s === "loading" ? loading() : errorBox("IPOs"), actions);
    const d = e.d, T = d.totals;
    const kpis = `<div class="kpis">${[["Your clients", groupIndian(T.clients), `<a href="#/ipo/clients">Manage clients</a>`], ["Applications this month", groupIndian(T.bidsThisMonth), "Not counting cancelled"], ["Amount this month", inr(T.amountThisMonth), "Blocked through UPI / ASBA"], ["Queued", groupIndian(T.queued), "Waiting to go to the exchange"]].map(([l, v, sub]) => `<div class="card2 kpi"><span>${l}</span><b>${v}</b><span>${sub}</span></div>`).join("")}</div>`;
    const chips = [["all", "All"], ["open", "Open"], ["upcoming", "Upcoming"], ["closed", "Closed"]];
    const list = d.ipos.filter(i => I.f === "all" || (I.f === "closed" ? ["closed", "listed"].includes(i.status) : i.status === I.f));
    const act = (i, path, icon, label, full) => i.canBid ? `<a class="iact" href="#/ipo/i/${esc(i.id)}/${path}" title="${full}" aria-label="${full}: ${esc(i.name)}">${ic(icon, 17)}</a>` : `<span class="iact off" title="Bidding closed" aria-hidden="true">${ic(icon, 17)}</span>`;
    const rows = list.map(i => `<tr><td><a class="w7" href="#/ipo/i/${esc(i.id)}/apply">${esc(i.name)}</a><div class="tsub">${esc(i.type)}${i.bids ? ` · ${i.bids} application${i.bids === 1 ? "" : "s"}` : ""}</div></td>
      <td title="${esc(day(i.open))} to ${esc(day(i.close))}">${sd(i.open)} – ${sd(i.close)}</td><td>₹${groupIndian(i.priceLow)}–${groupIndian(i.priceHigh)}</td><td class="r">${groupIndian(i.lot)}</td>
      <td><a href="#/ipo/i/${esc(i.id)}/status">View</a></td><td><a href="#/ipo/allotment?ipo=${esc(i.id)}">View</a></td><td title="${esc(day(i.list))}">${sd(i.list)}</td><td class="r">₹${groupIndian(i.listingPrice != null ? i.priceHigh : i.priceHigh)}</td><td>${ipill(i.status)}</td>
      <td><div class="iacts">${act(i, "bulk", "users", "Bulk", "Bulk apply")}${act(i, "apply", "user", "Single", "Apply single")}${act(i, "modify", "refresh", "Modify", "Modify / Cancel")}</div></td></tr>`);
    return shell("/ipo", "IPO dashboard", "Apply for your clients, change or cancel applications, and track their status", `${kpis}
      <div class="row" style="justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px"><h2 class="w8" style="font-size:16px">IPO</h2><div class="chips" role="group" aria-label="Filter IPOs">${chips.map(([k, l]) => `<button class="chipp" aria-pressed="${I.f === k}" data-act="ipoF" data-v="${k}">${l}</button>`).join("")}</div></div>
      <div class="legend" aria-hidden="true"><span>${ic("users", 15)} Bulk apply</span><span>${ic("user", 15)} Apply single</span><span>${ic("refresh", 15)} Modify / cancel</span></div>
      ${tbl("IPOs", ["Issue name", "Open – close", "Price band", ">Bid lot", "Bid status", "Allotment", "Listing", ">Issue price", "Status", "Action"], rows, "No IPOs here right now.").replace('class="tb"', 'class="tb dense"')}
      <div style="margin-top:14px">${queueNote}</div>`, actions);
  }

  /* =====================================================================
     Bulk apply
     ===================================================================== */
  function bulkState(ipo){
    let B = I.bulk[ipo.id];
    if (!B){ const cat = "retail"; B = I.bulk[ipo.id] = { groups: [], q: "", category: cat, price: String(ipo.priceHigh), qty: String(defaultQty(ipo, cat)), cutoff: true, rows: {}, sel: {}, res: null, busy: false, err: "" }; }
    return B;
  }
  const rowVal = (B, id) => ({ category: B.category, qty: B.qty, price: B.price, cutoff: B.cutoff, ...(B.rows[id] || {}) });

  function bulkScreen(id){
    const e = R.ipo(id), ce = R.clients(), de = R.dash(), s = [st(e), st(ce)];
    const title = "IPO bulk bidding";
    if (s.includes("notfound")) return shell("/ipo", title, "", `<div class="card2"><p class="empty2">IPO not found.</p></div>`, back());
    if (s.includes("error")) return shell("/ipo", title, "", errorBox("this page"), back());
    if (s.includes("loading")) return shell("/ipo", title, "", loading(), back());
    const ipo = e.d.ipo, bids = e.d.bids, { clients, groups } = ce.d, B = bulkState(ipo);
    const applied = {}; for (const b of bids) if (!["cancelled", "rejected"].includes(b.status)) applied[b.clientId] = b;
    const t = B.q.trim().toLowerCase();
    const shown = clients.filter(c => c.active && (!B.groups.length || B.groups.includes(c.familyGroup || "—")) && (!t || c.name.toLowerCase().includes(t) || c.pan.toLowerCase().includes(t)));
    const selectable = shown.filter(c => !applied[c.id]);
    const selIds = selectable.filter(c => B.sel[c.id]).map(c => c.id);
    let total = 0, bad = 0;
    for (const cid of selIds){ const c = clients.find(x => x.id === cid); const r = checkBid(ipo, rowVal(B, cid), c); if (r.amount && !Object.keys(r.E).length) total += r.amount; else bad++; }
    const biddable = ((ok(de) || {}).ipos || []).filter(i => i.canBid);
    const allSel = selectable.length > 0 && selectable.every(c => B.sel[c.id]);
    const groupChips = groups.length || clients.some(c => !c.familyGroup) ? `<div class="chips" role="group" aria-label="Family group"><button class="chipp" aria-pressed="${!B.groups.length}" data-act="bGroup" data-v="">All groups</button>${[...groups, ...(clients.some(c => !c.familyGroup) ? ["—"] : [])].map(g => `<button class="chipp" aria-pressed="${B.groups.includes(g)}" data-act="bGroup" data-v="${esc(g)}">${g === "—" ? "No group" : esc(g)}</button>`).join("")}</div>` : "";
    const filters = `<section class="card2 sec" style="margin-bottom:16px">
      ${groupChips ? `<span class="flbl" style="margin-top:0">Family group</span>${groupChips}` : ""}
      <div class="frow" style="margin-top:6px">
        <div><label class="flbl" for="b-issue">Issue</label><select id="b-issue" class="inp2" data-change="bIssue">${biddable.map(i => opt(i.id, i.name, ipo.id)).join("")}${biddable.some(i => i.id === ipo.id) ? "" : opt(ipo.id, ipo.name, ipo.id)}</select></div>
        <div><label class="flbl" for="b-q">PAN or name</label><input id="b-q" class="inp2" placeholder="Search clients" value="${esc(B.q)}" data-input="bq" autocomplete="off"></div>
      </div>
      <div class="frow">
        <div><label class="flbl" for="b-cat">Category</label><select id="b-cat" class="inp2" data-change="bSet" data-k="category">${Object.entries(CAT).map(([k, l]) => opt(k, l, B.category)).join("")}</select></div>
        <div><label class="flbl" for="b-price">Price (₹)</label><input id="b-price" class="inp2" inputmode="numeric" value="${esc(B.cutoff ? String(ipo.priceHigh) : B.price)}" ${B.cutoff ? "disabled" : ""} data-input="bSet" data-k="price">
          <label class="ck"><input type="checkbox" data-change="bSet" data-k="cutoff" ${B.cutoff ? "checked" : ""} ${CUTOFF_OK.has(B.category) ? "" : "disabled"}> Cut-off price</label></div>
        <div><label class="flbl" for="b-qty">Quantity (shares)</label><input id="b-qty" class="inp2" inputmode="numeric" value="${esc(B.qty)}" data-input="bSet" data-k="qty"><p class="hint">Lot of ${groupIndian(ipo.lot)} shares</p></div>
        <div style="flex:0 0 auto;display:flex;align-items:flex-start;padding-top:32px"><button class="btnp" data-act="bApplySet" style="min-width:120px">Set</button></div>
      </div>
      <p class="hint" style="margin-top:6px">“Set” copies category, price and quantity to the selected clients (or to all clients shown, if none are selected). You can still change any row below.</p></section>`;
    const rows = shown.map(c => {
      const a = applied[c.id];
      const who = `<td><span class="w7">${esc(c.name)}</span><div class="tsub">${esc(c.familyGroup || "No group")}${c.subBroker ? ` · ${esc(c.subBroker)}` : ""}</div></td><td class="mono">${esc(c.pan)}</td><td class="mono">${esc(c.demat)}</td><td>${c.upi ? esc(c.upi) : ""}${c.hasBank ? `<div class="tsub">${esc(c.bankName || "Bank")} ${esc(c.bankMasked)}</div>` : ""}</td>`;
      if (a) return `<tr class="done"><td></td>${who}<td colspan="4">${bpill(a.status)} <span class="mono">${esc(a.appNo)}</span> · ${groupIndian(a.qty)} @ ${a.cutoff ? "cut-off" : "₹" + a.price}</td></tr>`;
      const v = rowVal(B, c.id), chk = B.sel[c.id] ? checkBid(ipo, v, c) : null, err = chk && Object.values(chk.E)[0];
      return `<tr${B.sel[c.id] ? ' class="sel"' : ""}><td><input type="checkbox" aria-label="Select ${esc(c.name)}" data-change="bSel" data-id="${esc(c.id)}" ${B.sel[c.id] ? "checked" : ""}></td>${who}
        <td><select class="inp2 sm" style="width:118px" aria-label="Category for ${esc(c.name)}" data-change="bRow" data-id="${esc(c.id)}" data-k="category">${Object.entries(CAT).map(([k, l]) => opt(k, l, v.category)).join("")}</select></td>
        <td><input id="bq-${esc(c.id)}" class="inp2 sm" style="width:90px" inputmode="numeric" aria-label="Quantity for ${esc(c.name)}" value="${esc(v.qty)}" data-input="bRow" data-id="${esc(c.id)}" data-k="qty"></td>
        <td>${v.cutoff ? `<span class="w7">Cut-off</span>` : `<input id="bp-${esc(c.id)}" class="inp2 sm" style="width:80px" inputmode="numeric" aria-label="Price for ${esc(c.name)}" value="${esc(v.price)}" data-input="bRow" data-id="${esc(c.id)}" data-k="price">`}</td>
        <td class="r">${chk && !err ? inr(chk.amount) : err ? `<span class="ferr" style="margin:0;white-space:normal;display:block;max-width:220px">${esc(err)}</span>` : "—"}</td></tr>`;
    });
    const table = `<div class="card2 tw"><table class="tb" aria-label="Clients"><thead><tr><th><input type="checkbox" aria-label="Select all" data-change="bAll" ${allSel ? "checked" : ""} ${selectable.length ? "" : "disabled"}></th>${["Investor", "PAN", "DP & client ID", "UPI / bank", "Category", "Quantity", "Price", ">Amount"].map(h => `<th${h[0] === ">" ? ' class="r"' : ""}>${h.replace(">", "")}</th>`).join("")}</tr></thead>
      <tbody>${rows.join("") || `<tr><td colspan="9"><p class="empty2">${clients.length ? "No clients match." : `No clients yet. <a href="#/ipo/clients">Add a client</a> or <a href="#/ipo/upload">upload a list</a>.`}</p></td></tr>`}</tbody></table></div>`;
    const res = B.res ? bulkResult(ipo, B.res) : "";
    const bar = `<div class="sbar"><div class="f1"><b>${selIds.length}</b> selected${selIds.length ? ` · total ${inr(total)}` : ""}${bad ? ` · <span class="neg">${bad} need fixing</span>` : ""}</div>${B.err ? `<p class="ferr" role="alert" style="margin:0 12px">${esc(B.err)}</p>` : ""}<button class="btnp" data-act="bInit" ${!ipo.canBid || !selIds.length || bad || B.busy ? "disabled" : ""}>${B.busy ? spinner(true) : "Initiate bid"}</button></div>`;
    return shell("/ipo", title, esc(ipo.name), `${closedNote(ipo)}${res}${filters}${table}${ipo.canBid ? bar : ""}`, `${back()}<a class="btnq" href="#/ipo/i/${esc(ipo.id)}/status">Bid status</a>`);
  }
  function bulkResult(ipo, r){
    const okRows = r.results.filter(x => x.ok), bad = r.results.filter(x => !x.ok);
    return `<section class="card2 sec rescard" style="margin-bottom:16px" role="status"><div class="row" style="justify-content:space-between;gap:12px;flex-wrap:wrap"><div><h2>${r.placed} application${r.placed === 1 ? "" : "s"} placed${r.failed ? `, ${r.failed} not placed` : ""}</h2><p class="sub">Status: queued for the exchange.</p></div>
      <div class="row" style="gap:8px;flex-wrap:wrap">${r.placed ? `<a class="btnq" href="#/ipo/forms?ipo=${esc(ipo.id)}">${ic("file", 16)} Print forms</a>` : ""}<a class="btnq" href="#/ipo/i/${esc(ipo.id)}/status">Bid status</a><button class="btns" data-act="bDismiss">Close</button></div></div>
      ${bad.length ? `<div style="margin-top:12px">${tbl("Not placed", ["Investor", "Reason"], bad.map(x => `<tr><td class="w7">${esc(x.clientName || "—")}</td><td style="white-space:normal" class="neg">${esc(x.error)}</td></tr>`), "")}</div>` : ""}
      ${okRows.length ? `<details style="margin-top:12px"><summary class="w7" style="cursor:pointer">Application numbers</summary><div style="margin-top:8px">${tbl("Placed", ["Investor", "Application no.", ">Shares", ">Amount"], okRows.map(x => `<tr><td>${esc(x.clientName)}</td><td class="mono">${esc(x.bid.appNo)}</td><td class="r">${groupIndian(x.bid.qty)}</td><td class="r">${inr(x.bid.amount)}</td></tr>`), "")}</div></details>` : ""}</section>`;
  }

  /* =====================================================================
     Apply single
     ===================================================================== */
  function apState(ipo){
    let A = I.ap[ipo.id];
    if (!A) A = I.ap[ipo.id] = { search: true, group: "", clientId: "", step: 0, c: blankClient(), b: { category: "retail", qty: String(defaultQty(ipo, "retail")), price: String(ipo.priceHigh), cutoff: true }, err: {}, busy: false, done: null };
    return A;
  }
  function applyScreen(id){
    const e = R.ipo(id), ce = R.clients(), s = [st(e), st(ce)];
    const title = "Apply single";
    if (s.includes("notfound")) return shell("/ipo", title, "", `<div class="card2"><p class="empty2">IPO not found.</p></div>`, back());
    if (s.includes("error")) return shell("/ipo", title, "", errorBox("this page"), back());
    if (s.includes("loading")) return shell("/ipo", title, "", loading(), back());
    const ipo = e.d.ipo, { clients, groups } = ce.d, A = apState(ipo), E = A.err;
    if (A.done) return shell("/ipo", title, esc(ipo.name), `${ipoHeader(ipo)}<section class="card2 sec donecard" role="status"><div class="okmark">${ic("check", 28)}</div><h2 style="font-size:20px">Application placed</h2>
      <p class="sub">${esc(A.done.clientName)} · ${groupIndian(A.done.qty)} shares @ ${A.done.cutoff ? "cut-off" : "₹" + A.done.price} · ${inr(A.done.amount)} via ${A.done.payMode === "upi" ? "UPI " + esc(A.done.upi) : "bank ASBA"}</p>
      <div class="codebox" style="justify-content:center;margin:16px auto;max-width:420px"><div><div class="lbl2">Application number</div><div class="codebig" style="font-size:24px">${esc(A.done.appNo)}</div></div></div>${bpill(A.done.status)}
      <div class="row" style="gap:10px;justify-content:center;margin-top:18px;flex-wrap:wrap"><a class="btnq" href="#/ipo/forms?ipo=${esc(ipo.id)}&ids=${esc(A.done.id)}">${ic("file", 16)} Print form</a><button class="btnp" data-act="apAgain">Apply for another investor</button><a class="btnq" href="#/ipo">IPO dashboard</a></div>
      <div style="margin-top:16px;text-align:left">${queueNote}</div></section>`, back());
    const inGroup = clients.filter(c => c.active && (!A.group || c.familyGroup === A.group));
    const picked = A.search && A.clientId ? clients.find(c => c.id === A.clientId) : null;
    const lock = picked ? "disabled" : "";
    const C = picked ? { ...picked, boId: picked.dpType === "CDSL" ? picked.demat : "", bankAccount: "" } : A.c;
    const stepper = `<ol class="wsteps" aria-label="Steps">${["Personal details", "Bidding details"].map((l, i) => `<li class="${i < A.step ? "done" : i === A.step ? "cur" : ""}" ${i === A.step ? 'aria-current="step"' : ""}><span class="dot">${i < A.step ? ic("check", 14) : i + 1}</span><span>${l}</span></li>`).join("")}</ol>`;
    const search = `<label class="ck" style="margin-bottom:6px"><input type="checkbox" data-change="apSearch" ${A.search ? "checked" : ""}> <span class="w7" style="color:var(--brandInk)">Search by investor</span></label>
      ${A.search ? `<div class="frow"><div><label class="flbl" for="ap-g">Family name</label><select id="ap-g" class="inp2" data-change="apGroup">${opt("", "All families", A.group)}${groups.map(g => opt(g, g, A.group)).join("")}</select></div>
        <div><label class="flbl" for="ap-c">Investor name</label><select id="ap-c" class="inp2" data-change="apClient" ${fld(E, "clientId")}>${opt("", inGroup.length ? "Select investor" : "No clients yet", A.clientId)}${inGroup.map(c => opt(c.id, `${c.name} · ${c.panMasked}`, A.clientId)).join("")}</select>${fm(E, "clientId")}</div></div>` : `<p class="hint">Enter a new investor below. They're saved to your clients when you submit.</p>`}`;
    let body;
    if (A.step === 0 && A.search && !picked){
      body = `${search}<p class="hint" style="margin-top:12px">${clients.length ? "Pick a family and investor to fill their details, or untick “Search by investor” to apply for someone new." : `You have no saved clients yet. Untick “Search by investor” to enter a new investor, or <a href="#/ipo/clients">add clients</a> first.`}</p>${E.clientId ? "" : ""}
        <div class="btnrow"><a class="btnq" href="#/ipo">Back</a><button class="btnp" data-act="apNext" ${ipo.canBid ? "" : "disabled"}>Next</button></div>`;
    } else if (A.step === 0){
      body = `${search}<div class="frow" style="margin-top:8px">
        <div><label class="flbl" for="ap-pan">PAN</label><input id="ap-pan" class="inp2 up" maxlength="10" autocomplete="off" value="${esc(C.pan)}" data-input="apC" data-k="pan" ${lock} ${fld(E, "pan")}>${fm(E, "pan")}</div>
        <div><label class="flbl" for="ap-name">Full name</label><input id="ap-name" class="inp2" value="${esc(C.name)}" data-input="apC" data-k="name" ${lock} ${fld(E, "name")}>${fm(E, "name")}</div>
        <div><label class="flbl" for="ap-mob">Mobile no.</label><input id="ap-mob" class="inp2" data-mobile inputmode="numeric" value="${esc(C.mobile)}" data-input="apC" data-k="mobile" ${lock} ${fld(E, "mobile")}>${fm(E, "mobile")}</div>
        <div><label class="flbl" for="ap-em">Email ID</label><input id="ap-em" class="inp2" type="email" value="${esc(C.email)}" data-input="apC" data-k="email" ${lock} ${fld(E, "email")}>${fm(E, "email")}</div></div>
        <div class="frow">
        <div><label class="flbl" for="ap-dpt">DP type</label><select id="ap-dpt" class="inp2" data-change="apCsel" data-k="dpType" ${lock} ${fld(E, "dpType")}>${opt("CDSL", "CDSL", C.dpType)}${opt("NSDL", "NSDL", C.dpType)}</select>${fm(E, "dpType")}</div>
        ${C.dpType === "NSDL" ? `<div><label class="flbl" for="ap-dp">DP ID</label><input id="ap-dp" class="inp2 up" placeholder="IN301234" value="${esc(C.dpId)}" data-input="apC" data-k="dpId" ${lock} ${fld(E, "dpId")}>${fm(E, "dpId")}</div><div><label class="flbl" for="ap-cid">Client ID</label><input id="ap-cid" class="inp2" inputmode="numeric" placeholder="8 digits" value="${esc(C.dpClientId)}" data-input="apC" data-k="dpClientId" ${lock} ${fld(E, "dpClientId")}>${fm(E, "dpClientId")}</div>`
          : `<div style="flex:2"><label class="flbl" for="ap-bo">BO ID (16 digits)</label><input id="ap-bo" class="inp2" inputmode="numeric" value="${esc(C.boId)}" data-input="apC" data-k="boId" ${lock} ${fld(E, "boId")}>${fm(E, "boId")}</div>`}
        <div><label class="flbl" for="ap-upi">UPI ID</label><input id="ap-upi" class="inp2" placeholder="name@bank" value="${esc(C.upi)}" data-input="apC" data-k="upi" ${lock} ${fld(E, "upi")}>${fm(E, "upi")}</div></div>
        ${picked ? `<p class="hint" style="margin-top:10px">Saved client. To change these details, <a href="#/ipo/clients/${esc(picked.id)}">edit the client</a>.${picked.hasBank ? ` Bank on file: ${esc(picked.bankName || "Bank")} ${esc(picked.bankMasked)}.` : ""}</p>`
          : `<details class="more" ${C.bankAccount || E.bankAccount || E.ifsc ? "open" : ""}><summary>Bank account for ASBA (needed above ₹5 lakh, or without UPI)</summary><div class="frow"><div><label class="flbl" for="ap-bn">Bank name</label><input id="ap-bn" class="inp2" value="${esc(C.bankName)}" data-input="apC" data-k="bankName"></div><div><label class="flbl" for="ap-ba">Account number</label><input id="ap-ba" class="inp2" inputmode="numeric" value="${esc(C.bankAccount)}" data-input="apC" data-k="bankAccount" ${fld(E, "bankAccount")}>${fm(E, "bankAccount")}</div><div><label class="flbl" for="ap-if">IFSC</label><input id="ap-if" class="inp2 up" value="${esc(C.ifsc)}" data-input="apC" data-k="ifsc" ${fld(E, "ifsc")}>${fm(E, "ifsc")}</div><div><label class="flbl" for="ap-fg">Family group</label><input id="ap-fg" class="inp2" list="grp-list" value="${esc(C.familyGroup)}" data-input="apC" data-k="familyGroup"></div></div></details><datalist id="grp-list">${groups.map(g => `<option value="${esc(g)}">`).join("")}</datalist>`}
        ${E._form ? `<p class="ferr" role="alert">${esc(E._form)}</p>` : ""}
        <div class="btnrow"><a class="btnq" href="#/ipo">Back</a><button class="btnp" data-act="apNext" ${ipo.canBid ? "" : "disabled"}>Next</button></div>`;
    } else {
      const b = A.b, pu = picked && b.upiId ? picked.upis.find(u => u.id === b.upiId) : null, client = picked ? { ...picked, upi: pu ? pu.upi : picked.upi } : { upi: C.upi, hasBank: !!C.bankAccount }, chk = checkBid(ipo, b, client), L = ipo.limits, lots = Number(b.qty) / ipo.lot;
      const showE = { ...chk.E, ...E };
      const hint = L ? { retail: L.sme ? `${L.retail.minLots} lots (${groupIndian(L.retail.minShares)} shares)` : `1 to ${L.retail.maxLots} lots, up to ₹2 lakh`, hni: `${L.hni.minLots}+ lots, above ₹2 lakh, bid at a price`, employee: "Up to ₹5 lakh" }[b.category] : "";
      const accPick = picked && (picked.demats.length > 1 || picked.upis.length > 1 || picked.banks.length > 1) ? `<div class="frow" style="margin-top:4px">
          ${picked.demats.length > 1 ? `<div><label class="flbl" for="ap-dm">Demat account</label><select id="ap-dm" class="inp2" data-change="apAcc" data-k="dematId">${picked.demats.map(d => opt(d.id, `${d.dpType} ${d.text}${d.isDefault ? " (default)" : ""}`, b.dematId || (picked.demats.find(x => x.isDefault) || picked.demats[0]).id)).join("")}</select></div>` : ""}
          ${picked.upis.length > 1 ? `<div><label class="flbl" for="ap-up">UPI ID</label><select id="ap-up" class="inp2" data-change="apAcc" data-k="upiId">${picked.upis.map(u => opt(u.id, `${u.upi}${u.isDefault ? " (default)" : ""}`, b.upiId || (picked.upis.find(x => x.isDefault) || picked.upis[0]).id)).join("")}</select></div>` : ""}
          ${picked.banks.length > 1 ? `<div><label class="flbl" for="ap-bk">Bank for ASBA</label><select id="ap-bk" class="inp2" data-change="apAcc" data-k="bankId">${picked.banks.map(x => opt(x.id, `${x.bankName} ${x.accMasked}${x.isDefault ? " (default)" : ""}`, b.bankId || (picked.banks.find(y => y.isDefault) || picked.banks[0]).id)).join("")}</select></div>` : ""}</div>` : "";
      body = `<div class="pickd"><span class="av2">${ipoIni(C.name)}</span><div class="f1"><b>${esc(C.name)}</b><span class="mono">${esc(picked ? picked.pan : C.pan.toUpperCase())}</span></div><button class="btns" data-act="apBack">Change</button></div>${accPick}
        <span class="flbl">Category</span><div class="chips" role="group" aria-label="Category">${Object.entries(CAT).map(([k, l]) => `<button class="chipp" aria-pressed="${b.category === k}" data-act="apCat" data-v="${k}">${l}</button>`).join("")}</div>${hint ? `<p class="hint">${esc(hint)}</p>` : ""}
        <div class="frow" style="margin-top:6px"><div><label class="flbl" for="ap-q">Quantity (shares)</label><div class="stepbox"><button class="btns" data-act="apLot" data-v="-1" aria-label="One lot less">−</button><input id="ap-q" class="inp2" inputmode="numeric" value="${esc(b.qty)}" data-input="apB" data-k="qty" ${showE.qty ? 'aria-invalid="true" aria-describedby="fe-qty"' : ""}><button class="btns" data-act="apLot" data-v="1" aria-label="One lot more">+</button></div><p class="hint">${Number.isInteger(lots) && lots > 0 ? `${lots} lot${lots === 1 ? "" : "s"} · ` : ""}lot of ${groupIndian(ipo.lot)}</p>${fm(showE, "qty")}</div>
          <div><label class="flbl" for="ap-p">Bid price (₹)</label><input id="ap-p" class="inp2" inputmode="numeric" value="${esc(b.cutoff ? String(ipo.priceHigh) : b.price)}" ${b.cutoff ? "disabled" : ""} data-input="apB" data-k="price" ${showE.price ? 'aria-invalid="true" aria-describedby="fe-price"' : ""}>
            <label class="ck"><input type="checkbox" data-change="apCut" ${b.cutoff ? "checked" : ""} ${CUTOFF_OK.has(b.category) ? "" : "disabled"}> Cut-off price</label>${fm(showE, "price")}${fm(showE, "cutoff")}</div></div>
        <div class="sumbox"><div><span class="lbl2">Shares</span><b>${Number(b.qty) > 0 ? groupIndian(Number(b.qty)) : "—"}</b></div><div><span class="lbl2">Price</span><b>${b.cutoff ? `Cut-off (₹${groupIndian(ipo.priceHigh)})` : `₹${esc(b.price || "—")}`}</b></div><div><span class="lbl2">Amount to block</span><b>${chk.amount ? inr(chk.amount) : "—"}</b></div><div><span class="lbl2">Payment</span><b>${chk.pay === "upi" ? `UPI ${esc(client.upi)}` : chk.pay === "asba" ? "Bank ASBA" : "—"}</b></div></div>
        ${showE.payment ? `<p class="ferr" role="alert">${esc(showE.payment)}</p>` : ""}${E._form ? `<p class="ferr" role="alert">${esc(E._form)}</p>` : ""}
        ${chk.pay === "upi" ? `<p class="hint" style="margin-top:10px">The investor gets a UPI mandate request on ${esc(client.upi)} once the bid reaches the exchange, and must approve it before 5 PM on ${day(ipo.close)}.</p>` : ""}
        <div class="btnrow"><button class="btnq" data-act="apBack">Back</button><button class="btnp" data-act="apSubmit" ${A.busy || !ipo.canBid ? "disabled" : ""}>${A.busy ? spinner(true) : "Submit"}</button></div>`;
    }
    return shell("/ipo", title, esc(ipo.name), `${closedNote(ipo)}${ipoHeader(ipo)}<section class="card2 sec"><h2>Apply now</h2>${stepper}${body}</section>`, `${back()}<a class="btnq" href="#/ipo/i/${esc(ipo.id)}/bulk">${ic("users", 16)} Bulk apply</a>`);
  }

  /* =====================================================================
     Modify / cancel
     ===================================================================== */
  function mdState(id){ return I.md[id] || (I.md[id] = { search: true, group: "", clientId: "", bidId: "", view: false, edit: null, err: {}, busy: false }); }
  function modifyScreen(id){
    const e = R.ipo(id), ce = R.clients(), de = R.dash(), s = [st(e), st(ce)];
    const title = "Modify / cancel application";
    if (s.includes("notfound")) return shell("/ipo", title, "", `<div class="card2"><p class="empty2">IPO not found.</p></div>`, back());
    if (s.includes("error")) return shell("/ipo", title, "", errorBox("this page"), back());
    if (s.includes("loading")) return shell("/ipo", title, "", loading(), back());
    const ipo = e.d.ipo, bids = e.d.bids, { clients, groups } = ce.d, M = mdState(ipo.id), E = M.err;
    const withBids = ((ok(de) || {}).ipos || []).filter(i => i.bids > 0 || i.id === ipo.id);
    const inGroup = clients.filter(c => (!M.group || c.familyGroup === M.group) && bids.some(b => b.clientId === c.id));
    const appList = bids.filter(b => (!M.search || ((!M.group || b.familyGroup === M.group) && (!M.clientId || b.clientId === M.clientId))));
    const bid = M.view ? bids.find(b => b.id === M.bidId) : null;
    const form = `<section class="card2 sec" style="max-width:980px;margin:0 auto 16px">
      <label class="ck" style="margin-bottom:6px"><input type="checkbox" data-change="mdSearch" ${M.search ? "checked" : ""}> <span class="w7" style="color:var(--brandInk)">Search by investor</span></label>
      ${M.search ? `<div class="frow"><div><label class="flbl" for="md-g">Family name</label><select id="md-g" class="inp2" data-change="mdGroup">${opt("", "All families", M.group)}${groups.map(g => opt(g, g, M.group)).join("")}</select></div><div><label class="flbl" for="md-c">Investor name</label><select id="md-c" class="inp2" data-change="mdClient">${opt("", "All investors", M.clientId)}${inGroup.map(c => opt(c.id, c.name, M.clientId)).join("")}</select></div></div>` : ""}
      <div class="frow"><div><label class="flbl" for="md-i">Company name</label><select id="md-i" class="inp2" data-change="mdIssue">${withBids.map(i => opt(i.id, i.name, ipo.id)).join("")}</select></div>
        <div><label class="flbl" for="md-a">Application number</label><select id="md-a" class="inp2" data-change="mdApp" ${fld(E, "bidId")}>${opt("", appList.length ? "Select application number" : "No applications", M.bidId)}${appList.map(b => opt(b.id, `${b.appNo} · ${b.clientName} · ${BS[b.status]}`, M.bidId)).join("")}</select>${fm(E, "bidId")}</div>
        <div style="flex:0 0 auto;display:flex;gap:8px;align-items:flex-start;padding-top:32px"><button class="btnp" data-act="mdView">View status</button><a class="btnq" style="height:44px" href="#/ipo">Back</a></div></div></section>`;
    let card = "";
    if (bid){
      const editable = EDITABLE.has(bid.status) && ipo.canBid, ed = M.edit || { category: bid.category, qty: String(bid.qty), price: String(bid.price), cutoff: bid.cutoff };
      const client = clients.find(c => c.id === bid.clientId) || { upi: bid.upi, hasBank: bid.payMode === "asba" };
      const chk = editable ? checkBid(ipo, ed, client) : null, showE = { ...(chk ? chk.E : {}), ...E };
      const hrow = h => `<li><b>${esc(HACT[h.action] || HACT[String(h.action).replace(/^(nse|bse)_/, "")] || h.action)}${h.source ? ` (${esc(h.source)})` : ""}</b> · ${esc(new Date(h.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }))}${h.to ? ` · ${groupIndian(h.to.qty)} @ ${h.to.cutoff ? "cut-off" : "₹" + h.to.price}` : h.qty ? ` · ${groupIndian(h.qty)} @ ${h.cutoff ? "cut-off" : "₹" + h.price}` : ""}${h.reason || h.status ? ` · ${esc(h.reason || h.status)}` : ""}</li>`;
      card = `<section class="card2 sec" style="max-width:980px;margin:0 auto"><div class="row" style="justify-content:space-between;gap:12px;flex-wrap:wrap"><div><div class="lbl2">Application</div><h2 class="mono" style="font-size:20px">${esc(bid.appNo)}</h2></div>${bpill(bid.status)}</div>
        <dl class="dgrid">${[["Investor", bid.clientName], ["PAN", bid.panMasked], ["Category", CAT[bid.category]], ["Shares", groupIndian(bid.qty)], ["Price", bid.cutoff ? `Cut-off (₹${bid.price})` : `₹${bid.price}`], ["Amount", inr(bid.amount)], ["Payment", bid.payMode === "upi" ? `UPI ${bid.upi}` : "Bank ASBA"], ["Exchange", bid.exchange || "Not routed"], ["Exchange ref.", bid.exchRef || "Not sent yet"]].map(([l, v]) => `<div><dt>${l}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>
        ${bid.exchMsg ? `<p class="${bid.status === "accepted" && ["mandate_accepted", "mandate_pending", "not_received"].includes(bid.subStatus) && !/refused|not (accepted|sent)/i.test(bid.exchMsg) ? "note" : "warnb"}">${esc(bid.exchange ? `${bid.exchange}: ` : "")}${esc(bid.exchMsg)}</p>` : ""}
        ${editable ? `<h3 class="w8" style="font-size:15px;margin-top:18px">Modify</h3><div class="frow"><div><label class="flbl" for="md-cat">Category</label><select id="md-cat" class="inp2" data-change="mdEdit" data-k="category">${Object.entries(CAT).map(([k, l]) => opt(k, l, ed.category)).join("")}</select></div>
          <div><label class="flbl" for="md-q">Quantity (shares)</label><input id="md-q" class="inp2" inputmode="numeric" value="${esc(ed.qty)}" data-input="mdEdit" data-k="qty" ${showE.qty ? 'aria-invalid="true" aria-describedby="fe-qty"' : ""}>${fm(showE, "qty")}</div>
          <div><label class="flbl" for="md-p">Price (₹)</label><input id="md-p" class="inp2" inputmode="numeric" value="${esc(ed.cutoff ? String(ipo.priceHigh) : ed.price)}" ${ed.cutoff ? "disabled" : ""} data-input="mdEdit" data-k="price">${fm(showE, "price")}<label class="ck"><input type="checkbox" data-change="mdEdit" data-k="cutoff" ${ed.cutoff ? "checked" : ""} ${CUTOFF_OK.has(ed.category) ? "" : "disabled"}> Cut-off price</label>${fm(showE, "cutoff")}</div>
          <div><span class="flbl">New amount</span><b style="display:block;font-size:18px;margin-top:10px">${chk && chk.amount ? inr(chk.amount) : "—"}</b></div></div>
          ${showE.payment ? `<p class="ferr">${esc(showE.payment)}</p>` : ""}${E._form ? `<p class="ferr" role="alert">${esc(E._form)}</p>` : ""}
          <div class="btnrow"><button class="btnq dang" data-act="mdCancel" ${M.busy ? "disabled" : ""}>Cancel application</button><button class="btnp" data-act="mdSave" ${M.busy ? "disabled" : ""}>${M.busy ? spinner(true) : "Save changes"}</button></div>`
          : `<p class="note" style="margin-top:14px">${bid.status === "cancelled" ? "This application was cancelled." : ipo.canBid ? "This application can't be changed in its current status." : "Bidding has closed, so this application can't be changed."}</p>`}
        ${bid.history.length ? `<h3 class="w8" style="font-size:15px;margin-top:18px">History</h3><ul class="hist">${bid.history.slice().reverse().map(hrow).join("")}</ul>` : ""}</section>`;
    }
    return shell("/ipo", title, esc(ipo.name), `${form}${card}`, back());
  }

  /* =====================================================================
     Bid status (counts by status, ASBA / UPI) — the dashboard's "View" under Bid status
     ===================================================================== */
  function statusScreen(id){
    const e = R.ipo(id), de = R.dash(), s = st(e);
    const title = "Bid status";
    if (s === "notfound") return shell("/ipo", title, "", `<div class="card2"><p class="empty2">IPO not found.</p></div>`, back());
    if (s !== "ok") return shell("/ipo", title, "", s === "loading" ? loading() : errorBox("applications"), back());
    const { ipo, bids, summary } = e.d, pick = query().get("s") || "";
    const ipos = ((ok(de) || {}).ipos || []);
    const filters = `<section class="card2 sec" style="margin-bottom:16px"><div class="frow"><div style="max-width:260px"><label class="flbl" for="bs-t" style="margin-top:0">Issue type</label><select id="bs-t" class="inp2" disabled><option>IPO</option></select></div>
      <div><label class="flbl" for="bs-i" style="margin-top:0">Issue name</label><select id="bs-i" class="inp2" data-change="bsIssue">${(ipos.some(i => i.id === ipo.id) ? ipos : [ipo, ...ipos]).map(i => opt(i.id, i.name, ipo.id)).join("")}</select></div></div></section>`;
    const rows = summary.map(r => `<tr class="${r.level ? "sub" : "top"}${pick === r.key ? " sel" : ""}"><td>${r.total ? `<a href="#/ipo/i/${esc(ipo.id)}/status?s=${r.key}">${esc(r.label)}</a>` : esc(r.label)}</td><td class="r">${r.asba}</td><td class="r">${r.upi}</td><td class="r w8">${r.total}</td></tr>`);
    const table = `<div class="card2 tw"><table class="tb bstat" aria-label="Bid status"><thead><tr><th>Issue status</th><th class="r">ASBA</th><th class="r">UPI</th><th class="r">Total</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
    let list = "";
    if (pick){
      const lbl = (summary.find(r => r.key === pick) || {}).label || "";
      const sel = bids.filter(b => (b.statusKeys || []).includes(pick));
      list = `<div class="row" style="justify-content:space-between;margin:20px 0 10px;gap:12px"><h2 class="w8" style="font-size:16px">${esc(lbl)} <span class="w6" style="color:var(--muted);font-size:13px">· ${sel.length}</span></h2><a class="btns" href="#/ipo/i/${esc(ipo.id)}/status">Close</a></div>
        ${tbl(lbl, ["Application no.", "Investor", "PAN", "DP & client ID", "Category", ">Shares", ">Price", ">Amount", "Payment", "Status", ""], sel.map(b => `<tr><td class="mono">${esc(b.appNo)}</td><td class="w7">${esc(b.clientName)}${b.source === "link" ? '<div class="tsub">Applied via your link</div>' : ""}</td><td class="mono">${esc(b.panMasked)}</td><td class="mono">${esc(b.demat)}</td><td>${CAT[b.category]}</td><td class="r">${groupIndian(b.qty)}</td><td class="r">${b.cutoff ? "Cut-off" : "₹" + b.price}</td><td class="r">${inr(b.amount)}</td><td>${b.payMode === "upi" ? `UPI ${esc(b.upi)}` : `ASBA ${esc(b.bankName)}`}</td><td>${bpill(b.status)}${b.exchMsg ? `<div class="tsub">${esc(b.exchMsg)}</div>` : ""}</td><td>${EDITABLE.has(b.status) && ipo.canBid ? `<button class="btns" data-act="stModify" data-ipo="${esc(ipo.id)}" data-id="${esc(b.id)}">Modify</button>` : ""}</td></tr>`), "No applications.")}`;
    }
    return shell("/ipo", title, esc(ipo.name), `${filters}${table}${list}<p class="hint" style="margin-top:12px">Click a status to see its applications. “Pending for bid” are saved and waiting to be sent to the exchange.</p>`, `${back()}<a class="btnq" href="#/ipo/allotment?ipo=${esc(ipo.id)}">Allotment report</a>`);
  }

  /* =====================================================================
     Allotment report — the dashboard's "View" under Allotment status
     ===================================================================== */
  function allotScreen(){
    const qp = query(), A = I.al;
    if (qp.get("ipo") && A.ipoFromUrl !== qp.get("ipo")){ A.ipoFromUrl = qp.get("ipo"); A.ipoId = qp.get("ipo"); A.applied = { fy: A.fy, ipoId: A.ipoId, status: A.status }; A.page = 0; }
    const key = `ipo:allot:${A.applied.fy}|${A.applied.ipoId}|${A.applied.status}`;
    const e = cache.need(key, () => papi(`/allotment?fy=${encodeURIComponent(A.applied.fy)}&ipoId=${encodeURIComponent(A.applied.ipoId)}&status=${encodeURIComponent(A.applied.status)}`)), s = st(e);
    const d = ok(e) || { years: [], ipos: [], rows: [] };
    const filters = `<section class="card2 sec" style="margin-bottom:16px"><div class="frow">
      <div><label class="flbl" for="al-t" style="margin-top:0">Issue type</label><select id="al-t" class="inp2" disabled><option>IPO</option></select></div>
      <div><label class="flbl" for="al-fy" style="margin-top:0">Financial year</label><select id="al-fy" class="inp2" data-change="alSet" data-k="fy">${opt("all", "All", A.fy)}${d.years.map(y => opt(y, y, A.fy)).join("")}</select></div>
      <div style="flex:2"><label class="flbl" for="al-i" style="margin-top:0">Issue name</label><select id="al-i" class="inp2" data-change="alSet" data-k="ipoId">${opt("", "All issues", A.ipoId)}${d.ipos.filter(i => A.fy === "all" || i.fy === A.fy).map(i => opt(i.id, i.name, A.ipoId)).join("")}</select></div>
      <div><label class="flbl" for="al-s" style="margin-top:0">Status</label><select id="al-s" class="inp2" data-change="alSet" data-k="status">${opt("", "All statuses", A.status)}${opt("allotted", "Allotted", A.status)}${opt("not_allotted", "Not allotted", A.status)}${opt("awaiting", "Awaiting allotment", A.status)}</select></div></div>
      <div class="row" style="gap:10px;margin-top:14px"><button class="btnp" data-act="alSearch">Search</button><button class="btnq" data-act="alExcel" ${d.rows.length ? "" : "disabled"} title="Download Excel">${ic("file", 16)} Excel</button></div></section>`;
    if (s !== "ok") return shell("/ipo", "Allotment report", "", `${filters}${s === "loading" ? loading() : errorBox("the allotment report")}`, back());
    const PER = 25, total = d.rows.length, pages = Math.max(1, Math.ceil(total / PER)); A.page = Math.min(A.page, pages - 1);
    const shown = d.rows.slice(A.page * PER, A.page * PER + PER);
    const res = { allotted: '<span class="pl b-allotted">Allotted</span>', not_allotted: '<span class="pl b-not_allotted">Not allotted</span>', awaiting: '<span class="pl b-wait">Awaiting</span>' };
    const rows = shown.map(r => `<tr><td class="w7">${esc(r.ipoName)}</td><td class="mono">${esc(r.appNo)}</td><td>${esc(r.clientName)}</td><td class="mono">${esc(r.panMasked)}</td><td class="mono">${esc(r.demat)}</td><td>${CAT[r.category]}</td><td class="r">${groupIndian(r.qty)}</td><td class="r">${inr(r.amount)}</td><td class="r">${groupIndian(r.allottedQty)}</td><td class="r">${inr(r.allottedAmount)}</td><td>${res[r.status]}${r.remark && !/^(allotted|not allotted|awaiting)/i.test(r.remark) ? `<div class="tsub">${esc(r.remark)}</div>` : ""}</td></tr>`);
    const pager = `<div class="pager"><span>Showing ${total ? A.page * PER + 1 : 0} to ${Math.min(total, A.page * PER + PER)} of ${total} entries</span><div class="row" style="gap:6px"><button class="btns" data-act="alPage" data-v="-1" ${A.page ? "" : "disabled"} aria-label="Previous page">←</button><button class="btns" data-act="alPage" data-v="1" ${A.page < pages - 1 ? "" : "disabled"} aria-label="Next page">→</button></div></div>`;
    return shell("/ipo", "Allotment report", "Applications that reached the exchange, with their allotment result", `${filters}${tbl("Allotment report", ["Issue name", "Appl no.", "Investor name", "PAN", "DP & Benf ID", "Category", ">Share applied", ">Applied amt.", ">Allotted share", ">Allotted amt.", "Remark"], rows, "No data for these filters. Applications show here once they're sent to the exchange.").replace('class="tb"', 'class="tb dense"')}${pager}`, back());
  }

  /* =====================================================================
     Add / edit client — 4 tabs like the broker's existing portal
     ===================================================================== */
  const TAX = { IND: "IND · Individual", HUF: "HUF", NRI: "NRI", CORP: "CORP · Body corporate", TRUST: "TRUST", OTH: "OTH · Others" };
  const CL_TABS = ["First applicant details", "Depository details", "Bank details", "Bank UPI details"];
  const TAB_OF = k => k.startsWith("demats") ? 1 : k.startsWith("banks") ? 2 : k.startsWith("upis") ? 3 : 0;
  const BANKS = ["Airtel Payments Bank", "AU Small Finance Bank Ltd", "Axis Bank Ltd", "Bandhan Bank Ltd", "Bank of Baroda", "Bank of India", "Bank of Maharashtra", "Canara Bank", "Central Bank of India", "City Union Bank Ltd", "CSB Bank Ltd", "DBS Bank India Ltd", "DCB Bank Ltd", "Equitas Small Finance Bank Ltd", "Federal Bank Ltd", "HDFC Bank Ltd", "HSBC", "ICICI Bank Ltd", "IDBI Bank Ltd", "IDFC First Bank Ltd", "Indian Bank", "Indian Overseas Bank", "IndusInd Bank Ltd", "Jammu & Kashmir Bank Ltd", "Karnataka Bank Ltd", "Karur Vysya Bank Ltd", "Kotak Mahindra Bank Ltd", "Punjab & Sind Bank", "Punjab National Bank", "RBL Bank Ltd", "Saraswat Co-operative Bank Ltd", "South Indian Bank Ltd", "Standard Chartered Bank", "State Bank of India", "Tamilnad Mercantile Bank Ltd", "The Ahmedabad Mercantile Co-op Bank Ltd", "The Kalupur Commercial Co-op Bank Ltd", "UCO Bank", "Ujjivan Small Finance Bank Ltd", "Union Bank of India", "YES Bank Ltd"];
  const blankFull = () => ({ name: "", pan: "", taxStatus: "IND", mobile: "", email: "", pincode: "", address: "", city: "", familyGroup: "", subBroker: "", category: "retail", active: true, demats: [{ dpType: "CDSL", dpId: "", clientId: "", isDefault: true }], banks: [{ bankName: "", account: "", branch: "", ifsc: "", isDefault: true }], upis: [{ upi: "", isDefault: true }] });
  const fromClient = c => ({ name: c.name, pan: c.pan, taxStatus: c.taxStatus, mobile: c.mobile, email: c.email, pincode: c.pincode, address: c.address, city: c.city, familyGroup: c.familyGroup, subBroker: c.subBroker, category: c.category, active: c.active,
    demats: c.demats.map(d => ({ id: d.id, dpType: d.dpType, dpId: d.dpType === "CDSL" ? d.text : d.dpId.replace(/^IN/, ""), clientId: d.dpType === "CDSL" ? "" : d.clientId, isDefault: d.isDefault })),
    banks: c.banks.length ? c.banks.map(b => ({ id: b.id, bankName: b.bankName, account: "", accMasked: b.accMasked, branch: b.branch, ifsc: b.ifsc, isDefault: b.isDefault })) : [{ bankName: "", account: "", branch: "", ifsc: "", isDefault: true }],
    upis: c.upis.length ? c.upis.map(u => ({ id: u.id, upi: u.upi, isDefault: u.isDefault })) : [{ upi: "", isDefault: true }] });
  function clientLocalCheck(v, tab, editing){
    const E = {};
    if (tab === 0){
      if (!v.name.trim()) E.name = "Enter the first applicant name as on PAN.";
      if (!editing){ const p = v.pan.trim().toUpperCase(); if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(p)) E.pan = "PAN should be 5 letters, 4 digits, 1 letter (e.g. ABCDE1234F)."; else { const need = { IND: "P", NRI: "P", HUF: "H", CORP: "C", TRUST: "T" }[v.taxStatus]; if (need && p[3] !== need) E.taxStatus = `This PAN's 4th letter is ${p[3]}, which doesn't match ${v.taxStatus}.`; } }
      if (v.mobile && !/^(\+?91|0)?[6-9]\d{9}$/.test(v.mobile.replace(/[\s-]/g, ""))) E.mobile = "Enter a valid 10-digit mobile number.";
      if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.email)) E.email = "Enter a valid email address.";
      if (v.pincode && !/^[1-9]\d{5}$/.test(v.pincode.trim())) E.pincode = "PIN code is 6 digits.";
    }
    if (tab === 1){
      const filled = v.demats.filter(d => d.dpId || d.clientId);
      if (!filled.length) E["demats.0.dpId"] = "Add at least one demat account.";
      v.demats.forEach((d, i) => { if (!d.dpId && !d.clientId) return; if (d.dpType === "NSDL"){ if (!/^(IN)?\d{6}$/i.test(d.dpId.trim())) E[`demats.${i}.dpId`] = "6 digits after IN"; if (!/^\d{8}$/.test(d.clientId.trim())) E[`demats.${i}.clientId`] = "8 digits"; } else if (!/^\d{16}$/.test(d.dpId.replace(/\s/g, ""))) E[`demats.${i}.dpId`] = "16-digit BO ID"; });
    }
    if (tab === 2) v.banks.forEach((b, i) => { if (!b.bankName && !b.account && !b.accMasked) return; if (!b.bankName) E[`banks.${i}.bankName`] = "Choose the bank"; if (!b.accMasked && !/^\d{6,18}$/.test(b.account.replace(/\s/g, ""))) E[`banks.${i}.account`] = "6 to 18 digits"; if (b.account && !/^\d{6,18}$/.test(b.account.replace(/\s/g, ""))) E[`banks.${i}.account`] = "6 to 18 digits"; });
    if (tab === 3){
      v.upis.forEach((u, i) => { if (u.upi && !/^[a-zA-Z0-9.\-_]{2,64}@[a-zA-Z][a-zA-Z0-9]{1,64}$/.test(u.upi.trim())) E[`upis.${i}.upi`] = "Looks like 9876543210@ybl"; });
      if (!v.upis.some(u => u.upi.trim()) && !v.banks.some(b => b.account || b.accMasked)) E["upis.0.upi"] = "Add a UPI ID here or a bank account, so applications can be paid.";
    }
    return E;
  }
  const clientPayload = v => ({ ...v, pan: v.pan.toUpperCase(),
    demats: v.demats.filter(d => d.dpId || d.clientId).map(d => ({ id: d.id, dpType: d.dpType, dpId: d.dpType === "NSDL" && /^\d{6}$/.test(d.dpId.trim()) ? "IN" + d.dpId.trim() : d.dpId, clientId: d.clientId, isDefault: d.isDefault })),
    banks: v.banks.filter(b => b.bankName || b.account || b.accMasked).map(b => ({ id: b.id, bankName: b.bankName, account: b.account, branch: b.branch, ifsc: b.ifsc, isDefault: b.isDefault })),
    upis: v.upis.filter(u => u.upi.trim()).map(u => ({ id: u.id, upi: u.upi.trim(), isDefault: u.isDefault })) });

  function clientScreen(editId){
    const ce = R.clients(), s = st(ce), C = I.cl;
    if (s !== "ok") return shell("/ipo/clients", "Add client", "", s === "loading" ? loading() : errorBox("your clients"));
    const { clients, groups } = ce.d;
    const editing = editId ? clients.find(c => c.id === editId) : null;
    if (editId && !editing) return shell("/ipo/clients", "Edit client", "", `<div class="card2"><p class="empty2">Client not found.</p></div>`, back("#/ipo/clients", "Add client"));
    if ((editId || null) !== C.loadedFor){ C.loadedFor = editId || null; C.tab = 0; C.err = {}; C.busy = false; C.v = editing ? fromClient(editing) : blankFull(); C.customerId = ""; if (editing){ C.group = editing.familyGroup || ""; } }
    const qc = !editId ? query().get("customer") : "";
    if (qc && C.customerId !== qc){ C.customerId = qc; C.tab = 0; C.err = {}; }
    if (!qc && !editId) C.customerId = "";
    const cust = C.customerId ? ok(cache.need("c:" + C.customerId, () => papi(`/customers/${encodeURIComponent(C.customerId)}`))) : null;
    const already = cust && (cust.ipoClients || []).length ? cust.ipoClients[0] : null;
    const linkBanner = C.customerId ? `<div class="linkban" role="note">${ic("link", 18)}<div class="f1"><b>Adding app customer ${cust ? esc(cust.customer.phoneMasked) : "…"} as an IPO client</b><span>Fill in their PAN, demat and bank details. The client is tagged <span class="tag app">App user</span> and both lists stay linked.</span>${already ? `<span class="neg">They're already your IPO client: <a href="#/ipo/clients/${esc(already.id)}">${esc(already.name)}</a>.</span>` : ""}</div><a class="btns" href="#/ipo/clients">Cancel</a></div>` : "";
    const v = C.v, E = C.err;
    const inp = (k, label, attrs = "", cls = "") => `<div><label class="flbl" for="cl-${k}">${label}</label><input id="cl-${k}" class="inp2 ${cls}" value="${esc(v[k])}" data-input="cl" data-k="${k}" ${attrs} ${fld(E, k)}>${fm(E, k)}</div>`;
    const lf = (list, i, k) => `${list}.${i}.${k}`;
    const linp = (list, i, k, attrs = "", cls = "") => { const key = lf(list, i, k), x = v[list][i][k] ?? ""; return `<input id="cl-${list}-${i}-${k}" class="inp2 ${cls}" value="${esc(x)}" data-input="clL" data-list="${list}" data-i="${i}" data-k="${k}" ${attrs} ${E[key] ? `aria-invalid="true" aria-describedby="fe-${esc(key)}"` : ""}>${E[key] ? `<p class="ferr" id="fe-${esc(key)}">${esc(E[key])}</p>` : ""}`; };
    const def = (list, i) => `<label class="ck" style="margin:0"><input type="radio" name="def-${list}" data-change="clDef" data-list="${list}" data-i="${i}" ${v[list][i].isDefault ? "checked" : ""}> <span class="sr">Default</span></label>`;
    const opts = (list, i) => `<div class="row" style="gap:6px"><button class="btns addb" data-act="clRowAdd" data-list="${list}" ${v[list].length >= 5 ? "disabled" : ""} aria-label="Add another">${ic("plus", 14)} Add</button>${v[list].length > 1 ? `<button class="btns delb" data-act="clRowDel" data-list="${list}" data-i="${i}" aria-label="Delete row ${i + 1}">${ic("trash", 14)}</button>` : ""}</div>`;
    const errIn = t => Object.keys(E).some(k => k !== "_form" && TAB_OF(k) === t);
    const tabs = `<div class="ctabs" role="tablist">${CL_TABS.map((l, i) => `<button role="tab" aria-selected="${C.tab === i}" class="ctab${C.tab === i ? " on" : ""}" data-act="clTab" data-v="${i}">${l}${errIn(i) ? ' <span class="edot" aria-label="has errors"></span>' : ""}</button>`).join("")}</div>`;
    let body;
    if (C.tab === 0) body = `<div class="frow">${inp("name", "First applicant name", 'autocomplete="off"', "up")}${editing ? `<div><label class="flbl" for="cl-pan">PAN number</label><input id="cl-pan" class="inp2" value="${esc(editing.pan)}" disabled><p class="hint">PAN can't be changed.</p></div>` : inp("pan", "PAN number", 'maxlength="10" autocomplete="off" placeholder="ABCDE1234F"', "up")}
        <div><label class="flbl" for="cl-taxStatus">Select status</label><select id="cl-taxStatus" class="inp2" data-change="clSel" data-k="taxStatus" ${fld(E, "taxStatus")}>${Object.entries(TAX).map(([k, l]) => opt(k, l, v.taxStatus)).join("")}</select>${fm(E, "taxStatus")}</div></div>
      <div class="frow">${inp("mobile", "Mobile number", 'data-mobile inputmode="numeric" placeholder="98765 43210"')}${inp("email", "Email address", 'type="email"')}${inp("pincode", "PIN code", 'inputmode="numeric" maxlength="6"')}</div>
      <div class="frow"><div style="flex:2"><label class="flbl" for="cl-address">Address</label><input id="cl-address" class="inp2" value="${esc(v.address)}" data-input="cl" data-k="address" ${fld(E, "address")}>${fm(E, "address")}</div>${inp("city", "City", 'list="city-list"', "up")}</div>
      <div class="frow">${inp("familyGroup", "Group name", 'list="grp-list" placeholder="e.g. MEHTA"', "up")}${inp("subBroker", "Sub-broker code", 'placeholder="Optional"', "up")}<div><label class="flbl" for="cl-category">Usual category</label><select id="cl-category" class="inp2" data-change="clSel" data-k="category">${Object.entries(CAT).map(([k, l]) => opt(k, l, v.category)).join("")}</select></div></div>
      <datalist id="grp-list">${groups.map(g => `<option value="${esc(g)}">`).join("")}</datalist><datalist id="city-list">${["AHMEDABAD", "BENGALURU", "CHENNAI", "DELHI", "HYDERABAD", "KOLKATA", "MUMBAI", "MUMBAI", "PUNE", "RAJKOT", "SURAT", "VADODARA"].map(c => `<option value="${c}">`).join("")}</datalist>`;
    else if (C.tab === 1) body = `<div class="tw"><table class="tb ltab"><thead><tr><th style="width:170px">Depository</th><th>DP ID / Client ID</th><th style="width:80px">Default</th><th style="width:150px">Option</th></tr></thead><tbody>${v.demats.map((d, i) => `<tr>
        <td><select class="inp2" aria-label="Depository ${i + 1}" data-change="clLsel" data-list="demats" data-i="${i}" data-k="dpType">${opt("NSDL", "NSDL", d.dpType)}${opt("CDSL", "CDSL", d.dpType)}</select></td>
        <td>${d.dpType === "NSDL" ? `<div class="row" style="gap:10px;align-items:flex-start"><div class="inprefix"><span>IN</span><div>${linp("demats", i, "dpId", 'inputmode="numeric" maxlength="8" placeholder="301234" aria-label="DP ID"')}</div></div><div style="flex:1">${linp("demats", i, "clientId", 'inputmode="numeric" maxlength="8" placeholder="Client ID (8 digits)" aria-label="Client ID"')}</div></div>` : linp("demats", i, "dpId", 'inputmode="numeric" maxlength="16" placeholder="16-digit BO ID, e.g. 1208160012345678" aria-label="BO ID"')}</td>
        <td>${def("demats", i)}</td><td>${opts("demats", i)}</td></tr>`).join("")}</tbody></table></div><p class="hint">The default demat account is used for applications unless you pick another one.</p>`;
    else if (C.tab === 2) body = `<div class="tw"><table class="tb ltab"><thead><tr><th>Bank name</th><th>Bank A/c no.</th><th>Location</th><th>IFSC <span class="w5">(optional)</span></th><th style="width:80px">Default</th><th style="width:150px">Option</th></tr></thead><tbody>${v.banks.map((b, i) => `<tr>
        <td><select class="inp2" aria-label="Bank ${i + 1}" data-change="clLsel" data-list="banks" data-i="${i}" data-k="bankName" ${E[`banks.${i}.bankName`] ? 'aria-invalid="true"' : ""}>${opt("", "Select bank", b.bankName)}${[...new Set([...BANKS, ...(b.bankName ? [b.bankName] : [])])].sort().map(n => opt(n, n, b.bankName)).join("")}</select>${E[`banks.${i}.bankName`] ? `<p class="ferr">${esc(E[`banks.${i}.bankName`])}</p>` : ""}</td>
        <td>${linp("banks", i, "account", `inputmode="numeric" placeholder="${b.accMasked ? `Saved ${esc(b.accMasked)} (blank keeps it)` : "Bank A/c no."}" aria-label="Account number"`)}</td>
        <td>${linp("banks", i, "branch", 'list="city-list2" placeholder="Select location" aria-label="Location"', "up")}</td><td>${linp("banks", i, "ifsc", 'maxlength="11" placeholder="HDFC0001234" aria-label="IFSC"', "up")}</td>
        <td>${def("banks", i)}</td><td>${opts("banks", i)}</td></tr>`).join("")}</tbody></table></div><datalist id="city-list2">${["AHMEDABAD", "BENGALURU", "CHENNAI", "DELHI", "HYDERABAD", "KOLKATA", "MUMBAI", "MUMBAI", "PUNE", "RAJKOT", "SURAT", "VADODARA"].map(c => `<option value="${c}">`).join("")}</datalist>
      <p class="hint">Bank accounts are used for ASBA applications (needed above ₹5 lakh, or when the client has no UPI). Account numbers are stored encrypted.</p>`;
    else body = `<div class="tw"><table class="tb ltab"><thead><tr><th>Bank UPI ID</th><th style="width:110px">UPI default</th><th style="width:150px">Option</th></tr></thead><tbody>${v.upis.map((u, i) => `<tr><td>${linp("upis", i, "upi", 'placeholder="9800011122@ybl" autocomplete="off" aria-label="UPI ID"')}</td><td>${def("upis", i)}</td><td>${opts("upis", i)}</td></tr>`).join("")}</tbody></table></div>
      <p class="hint">The client approves the mandate for each application in this UPI app. UPI works for applications up to ₹5 lakh.</p>`;
    const inGroup = clients.filter(c => !C.group || c.familyGroup === C.group);
    const search = `<label class="ck" style="margin:0 0 6px"><input type="checkbox" data-change="clSearch" ${C.search ? "checked" : ""}> <span class="w7" style="color:var(--brandInk)">Search by investor</span></label>
      ${C.search ? `<div class="frow" style="margin-bottom:6px"><div><label class="flbl" for="cl-sg">Family name</label><select id="cl-sg" class="inp2" data-change="clGroup">${opt("", "Select family", C.group)}${groups.map(g => opt(g, g, C.group)).join("")}</select></div><div><label class="flbl" for="cl-si">Investor name</label><select id="cl-si" class="inp2" data-change="clPick">${opt("", inGroup.length ? "Select investor" : "No clients yet", editId || "")}${inGroup.map(c => opt(c.id, `${c.name} · ${c.panMasked}`, editId || "")).join("")}</select></div></div>` : ""}`;
    const form = `<section class="card2 sec"><div class="row" style="justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:8px"><h2>${editing ? `Edit ${esc(editing.name)}` : "New client"}</h2>${editing ? `<a class="btns" href="#/ipo/clients">${ic("plus", 14)} New client instead</a>` : ""}</div>
      ${linkBanner}${C.customerId ? "" : search}${tabs}${E._form ? `<p class="ferr" role="alert" style="margin-top:12px">${esc(E._form)}</p>` : ""}<div class="ctabbody">${body}</div>
      <div class="btnrow"><button class="btnq" data-act="clPrev" ${C.tab ? "" : "disabled"}>Previous</button>${C.tab < 3 ? `<button class="btnp" data-act="clNext">Next</button>` : `<button class="btnp" data-act="clSave" ${C.busy ? "disabled" : ""}>${C.busy ? spinner(true) : editing ? "Update client" : "Save client"}</button>`}</div></section>`;
    const t = I.q.trim().toLowerCase(), cf = I.clf || "all";
    const list = clients.filter(c => (!t || c.name.toLowerCase().includes(t) || c.pan.toLowerCase().includes(t) || (c.familyGroup || "").toLowerCase().includes(t))
      && (cf === "all" || (cf === "app" ? c.appUser : cf === "noapp" ? !c.appUser : cf === "inactive" ? !c.active : true)));
    const nApp = clients.filter(c => c.appUser).length;
    const rows = list.map(c => `<tr${c.id === editId ? ' class="sel"' : ""}${c.active ? "" : ' class="done"'}><td class="w7">${esc(c.name)}${c.appUser ? ` <a class="tag app" href="#/customers/${esc(c.customerId)}" title="Uses the IPO Saathi app. Open as customer">${ic("phone", 11)} App user</a>` : ""}<div class="tsub">${esc(c.taxStatus)}${c.mobile ? ` · ${esc(c.mobile)}` : ""}${c.bids ? ` · ${c.bids} appl.` : ""}</div></td><td class="mono">${esc(c.pan)}</td><td>${esc(c.familyGroup || "—")}</td><td class="mono">${esc(c.demat)}${c.demats.length > 1 ? `<div class="tsub">+${c.demats.length - 1} more</div>` : ""}</td><td>${esc(c.upi || "—")}${c.upis.length > 1 ? `<div class="tsub">+${c.upis.length - 1} more</div>` : ""}</td><td>${c.hasBank ? `${esc(c.bankName)} ${esc(c.bankMasked)}` : "—"}</td><td><button class="tog${c.active ? " on" : ""}" role="switch" aria-checked="${c.active}" data-act="clActive" data-id="${esc(c.id)}" data-v="${c.active ? "0" : "1"}" aria-label="${esc(c.name)} active"><i></i><span>${c.active ? "Active" : "Inactive"}</span></button></td><td><div class="row" style="gap:6px"><a class="btns" href="#/ipo/clients/${esc(c.id)}">Edit</a><button class="btns" data-act="clDel" data-id="${esc(c.id)}" data-v="${esc(c.name)}" aria-label="Remove ${esc(c.name)}">${ic("trash", 14)}</button></div></td></tr>`);
    const listCard = `<div class="row" style="justify-content:space-between;gap:12px;flex-wrap:wrap;margin:22px 0 10px"><div><h2 class="w8" style="font-size:16px">Your clients <span class="w6" style="color:var(--muted);font-size:13px">· ${clients.length}${nApp ? ` · ${nApp} on the app` : ""}</span></h2>
      <div class="chips" role="group" aria-label="Filter clients" style="margin-top:8px">${[["all", "All"], ["app", "App users"], ["noapp", "Not on app"], ["inactive", "Inactive"]].map(([k, l]) => `<button class="chipp sm" aria-pressed="${cf === k}" data-act="clF" data-v="${k}">${l}</button>`).join("")}</div></div><div class="row" style="gap:8px"><label class="sr" for="cl-q">Search clients</label><input id="cl-q" class="inp2" style="width:240px" placeholder="Search name, PAN or group" value="${esc(I.q)}" data-input="clQ" autocomplete="off"><a class="btnq" href="#/ipo/upload">${ic("file", 16)} Bulk upload</a></div></div>
      ${tbl("Your clients", ["First applicant", "PAN", "Group", "Demat (default)", "UPI (default)", "Bank (default)", "Active", ""], rows, clients.length ? "No clients match." : "No clients yet. Add one above or upload a list.").replace('class="tb"', 'class="tb dense"')}`;
    return shell("/ipo/clients", editing ? "Edit client" : "Add client", "Your own investors, ready for single and bulk IPO applications", `${form}${listCard}`);
  }

  /* =====================================================================
     Client bulk upload — file + submit, downloads, upload history (valid / invalid)
     ===================================================================== */
  function uploadScreen(){
    const U = I.up, hk = `ipo:hist:${U.tab}`;
    const he = cache.need(hk, () => papi(`/clients/uploads?valid=${U.tab === "valid" ? 1 : 0}`)), hs = st(he), h = ok(he) || { rows: [], columns: [], uploads: [] };
    const top = `<section class="card2 sec" style="margin-bottom:16px"><div class="row" style="gap:12px;flex-wrap:wrap;justify-content:space-between">
      <div class="row" style="gap:10px;flex-wrap:wrap"><label class="filepick" for="up-file">${ic("file", 16)} <span>${U.name ? esc(U.name) : "Choose file"}</span></label><input id="up-file" type="file" accept=".xls,.xlsx,.csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" class="sr" data-change="upFile">
        <button class="btnp" data-act="upSubmit" ${U.data && !U.busy ? "" : "disabled"}>${U.busy ? spinner(true) : "Submit"}</button>
        <button class="btnq" data-act="upTemplate" title="Download the upload template">${ic("file", 16)} Template</button></div>
      <div class="row" style="gap:10px;flex-wrap:wrap"><button class="btnq" data-act="upExport">${ic("users", 16)} Download existing clients</button><button class="btnp" data-act="shareLink">${ic("share", 16)} Share IPO bidding link</button></div></div>
      <p class="hint" style="margin-top:10px">Upload the template as .xls, .xlsx or .csv (up to 2,000 rows). A new PAN adds a client, a PAN you already have updates that client and adds any new demat, bank or UPI. Put <b>D</b> in the Action column to make a client inactive.</p>
      ${U.err ? `<p class="ferr" role="alert">${esc(U.err)}</p>` : ""}
      ${U.res ? `<div class="${U.res.invalid ? "warnb" : "okb"}" role="status" style="margin-top:12px"><b>${esc(U.res.fileName)}:</b> ${U.res.added} added, ${U.res.updated} updated${U.res.deactivated ? `, ${U.res.deactivated} made inactive` : ""}${U.res.invalid ? `, <b>${U.res.invalid} invalid</b> (see Invalid data below)` : ""}.${U.res.linkedCustomers ? ` ${U.res.linkedCustomers} of them already use the IPO Saathi app and are now in your Customers.` : ""}</div>` : ""}
      <details class="more"><summary>Template columns</summary><div style="margin-top:8px">${tbl("Template columns", ["Column", "What to enter"], [["Group", "Family / group name, e.g. MEHTA"], ["First Applicant", "Name as on PAN (required)"], ["First Applicant PAN", "10-character PAN (required)"], ["Address, City, Pincode", "Postal address, 6-digit PIN"], ["Tel/Mobile, Email", "Needed for the bidding link"], ["NSDL/CDSL", "Depository (required)"], ["DP ID", "NSDL: IN301234 · CDSL: 16-digit BO ID (required)"], ["Client ID", "NSDL: 8 digits · CDSL: leave blank"], ["ASBA Bank Name, Branch, Account No", "Bank for ASBA (UPI or bank required)"], ["UPI", "UPI ID, e.g. 9800011122@ybl"], ["Status", "IND, HUF, NRI, CORP, TRUST or OTH (blank = IND)"], ["Active/InActive", "Active or InActive (blank = Active)"], ["Action", "Blank or A = add / update, M = modify only, D = make inactive"]].map(([a, b]) => `<tr><td class="w7">${esc(a)}</td><td style="white-space:normal">${esc(b)}</td></tr>`), "")}</div></details></section>`;
    const q = U.q.trim().toLowerCase();
    const all = h.rows.filter(r => !q || Object.values(r.data).some(x => String(x).toLowerCase().includes(q)) || r.remarks.toLowerCase().includes(q));
    const PER = 25, pages = Math.max(1, Math.ceil(all.length / PER)); U.page = Math.min(U.page, pages - 1);
    const cols = h.columns.length ? h.columns : ["Group", "First Applicant", "First Applicant PAN"];
    const rows = all.slice(U.page * PER, U.page * PER + PER).map(r => `<tr>${cols.map(c => `<td${/PAN|DP ID|Client ID|Account/.test(c) ? ' class="mono"' : ""}>${esc(r.data[c] || "")}</td>`).join("")}<td style="white-space:normal;min-width:220px" class="${U.tab === "invalid" ? "neg" : ""}">${esc(r.remarks)}<div class="tsub">${esc(r.fileName)} · row ${r.line}</div></td></tr>`);
    const hist = `<section class="card2 sec"><h2>Upload history</h2>
      <div class="row" style="justify-content:space-between;gap:12px;flex-wrap:wrap;margin-top:10px"><div class="row" style="gap:6px"><div class="ctabs" role="tablist" style="margin:0">${[["valid", "Valid data"], ["invalid", "Invalid data"]].map(([k, l]) => `<button role="tab" aria-selected="${U.tab === k}" class="ctab${U.tab === k ? " on" : ""}" data-act="upTab" data-v="${k}">${l}</button>`).join("")}</div><button class="btns" data-act="upHistXls" title="Download as Excel" aria-label="Download ${U.tab} data as Excel" ${h.rows.length ? "" : "disabled"}>${ic("file", 14)}</button></div>
        <div><label class="sr" for="up-q">Search</label><input id="up-q" class="inp2" style="width:240px" placeholder="Search" value="${esc(U.q)}" data-input="upQ" autocomplete="off"></div></div>
      <div class="card2 tw" style="margin-top:12px">${hs === "loading" ? loading() : hs === "error" ? errorBox("the upload history") : `<table class="tb" aria-label="Upload history"><thead><tr>${cols.map(c => `<th>${esc(c)}</th>`).join("")}<th>Remarks</th></tr></thead><tbody>${rows.join("") || `<tr><td colspan="${cols.length + 1}"><p class="empty2">No record found.</p></td></tr>`}</tbody></table>`}</div>
      <div class="pager"><span>Showing ${all.length ? U.page * PER + 1 : 0} to ${Math.min(all.length, U.page * PER + PER)} of ${all.length} entries</span><div class="row" style="gap:6px"><button class="btns" data-act="upPage" data-v="-1" ${U.page ? "" : "disabled"} aria-label="Previous page">←</button><button class="btns" data-act="upPage" data-v="1" ${U.page < pages - 1 ? "" : "disabled"} aria-label="Next page">→</button></div></div></section>`;
    return shell("/ipo/upload", "Client bulk upload", "Add or update many clients at once from Excel", `${top}${hist}`, `<a class="btnq" href="#/ipo/clients">${ic("users", 16)} Add client</a>`);
  }



  /* =====================================================================
     Form printing
     ===================================================================== */
  function formsScreen(){
    const de = R.dash(), s = st(de), qp = query();
    if (s !== "ok") return shell("/ipo/forms", "Form printing", "", s === "loading" ? loading() : errorBox("IPOs"));
    const withBids = de.d.ipos.filter(i => i.bids > 0);
    if (qp.get("ipo") && I.fm.ipoId !== qp.get("ipo")){ I.fm.ipoId = qp.get("ipo"); I.fm.sel = {}; for (const id of (qp.get("ids") || "").split(",").filter(Boolean)) I.fm.sel[id] = true; }
    if (!I.fm.ipoId && withBids.length) I.fm.ipoId = withBids[0].id;
    const pick = `<section class="card2 sec" style="margin-bottom:16px"><div class="frow"><div><label class="flbl" for="fm-i" style="margin-top:0">IPO</label><select id="fm-i" class="inp2" data-change="fmIssue">${withBids.length ? withBids.map(i => opt(i.id, `${i.name} · ${i.bids} application${i.bids === 1 ? "" : "s"}`, I.fm.ipoId)).join("") : opt("", "No applications yet", "")}</select></div></div>
      <p class="hint" style="margin-top:8px">Prints one application form per page, with the acknowledgement slip, filled from the application. Cancelled and rejected applications are left out.</p></section>`;
    if (!I.fm.ipoId) return shell("/ipo/forms", "Form printing", "", `${pick}<div class="card2"><p class="empty2">Place an application first. Forms are printed from applications.</p></div>`);
    const e = R.ipo(I.fm.ipoId), s2 = st(e);
    if (s2 !== "ok") return shell("/ipo/forms", "Form printing", "", `${pick}${s2 === "loading" ? loading() : errorBox("applications")}`);
    const bids = e.d.bids.filter(b => !["cancelled", "rejected"].includes(b.status));
    const sel = bids.filter(b => I.fm.sel[b.id]), all = bids.length && sel.length === bids.length;
    const rows = bids.map(b => `<tr${I.fm.sel[b.id] ? ' class="sel"' : ""}><td><input type="checkbox" aria-label="Select ${esc(b.clientName)}" data-change="fmSel" data-id="${esc(b.id)}" ${I.fm.sel[b.id] ? "checked" : ""}></td><td class="mono">${esc(b.appNo)}</td><td class="w7">${esc(b.clientName)}</td><td>${esc(b.familyGroup || "—")}</td><td>${CAT[b.category]}</td><td class="r">${groupIndian(b.qty)}</td><td class="r">${inr(b.amount)}</td><td>${bpill(b.status)}</td></tr>`);
    const table = `<div class="card2 tw"><table class="tb" aria-label="Applications"><thead><tr><th><input type="checkbox" aria-label="Select all" data-change="fmAll" ${all ? "checked" : ""} ${bids.length ? "" : "disabled"}></th>${["Application no.", "Investor", "Family group", "Category", ">Shares", ">Amount", "Status"].map(h => `<th${h[0] === ">" ? ' class="r"' : ""}>${h.replace(">", "")}</th>`).join("")}</tr></thead><tbody>${rows.join("") || `<tr><td colspan="8"><p class="empty2">No applications to print for this IPO.</p></td></tr>`}</tbody></table></div>`;
    const bar = `<div class="sbar"><div class="f1"><b>${sel.length}</b> form${sel.length === 1 ? "" : "s"} selected</div><button class="btnp" data-act="fmPrint" ${sel.length && !I.fm.busy ? "" : "disabled"}>${I.fm.busy ? spinner(true) : `${ic("file", 16)} Print ${sel.length || ""} form${sel.length === 1 ? "" : "s"}`}</button></div>`;
    return shell("/ipo/forms", "Form printing", "Print filled application forms for your clients to sign", `${pick}${table}${bar}`);
  }
  const box = (s, n) => `<span class="boxes">${Array.from({ length: n }, (_, i) => `<i>${esc((s || "")[i] || "")}</i>`).join("")}</span>`;
  const tick = on => `<span class="tick">${on ? "✓" : ""}</span>`;
  function formHtml(d, f){
    const ipo = d.ipo, k = f.category;
    const slip = `<div class="ack"><div class="row" style="justify-content:space-between"><b>ACKNOWLEDGEMENT SLIP FOR INVESTOR</b><span>Application no. <b class="mono">${esc(f.appNo)}</b></span></div>
      <div class="agrid"><div>IPO: <b>${esc(ipo.name)}</b></div><div>Name: <b>${esc(f.name)}</b></div><div>PAN: <b>${esc(f.pan)}</b></div><div>Shares: <b>${groupIndian(f.qty)}</b> @ <b>${f.cutoff ? "Cut-off" : "₹" + f.price}</b></div><div>Amount blocked: <b>₹${groupIndian(f.amount)}</b></div><div>${f.payMode === "upi" ? `UPI: <b>${esc(f.upi)}</b>` : `Bank: <b>${esc(f.bankName)}</b> A/c <b>${esc(f.bankAccount)}</b>`}</div></div>
      <div class="row" style="justify-content:space-between;margin-top:10px"><span>Broker: ${esc(d.broker.firm)} (${esc(d.broker.code)})</span><span class="stamp">Stamp &amp; signature of broker</span></div></div>`;
    return `<article class="pform"><header class="row" style="justify-content:space-between;align-items:flex-start;gap:12px"><div><div class="ptitle">APPLICATION FORM · PUBLIC ISSUE OF EQUITY SHARES</div><div class="pipo">${esc(ipo.name)}</div><div>${esc(ipo.type)}${ipo.exch ? " · " + esc(ipo.exch) : ""} · Issue opens ${esc(day(ipo.open))}, closes ${esc(day(ipo.close))} · Price band ₹${groupIndian(ipo.priceLow)}–₹${groupIndian(ipo.priceHigh)} · Lot ${groupIndian(ipo.lot)}</div></div>
        <div class="appbox"><div>Application no.</div><b class="mono">${esc(f.appNo)}</b></div></header>
      <div class="brk"><div><span>Broker / Syndicate member</span><b>${esc(d.broker.firm)}</b></div><div><span>Broker code</span><b>${esc(d.broker.code)}</b></div><div><span>Sub-broker code</span><b>${esc(f.subBroker || "—")}</b></div><div><span>Date</span><b>${esc(day(f.createdAt))}</b></div></div>
      <section><h4>1. Name and contact details of the sole / first applicant</h4><div class="fl"><span>Name</span><b>${esc(f.name)}</b></div><div class="g2p"><div class="fl"><span>Mobile</span><b>${esc(f.mobile || "")}</b></div><div class="fl"><span>Email</span><b>${esc(f.email || "")}</b></div></div></section>
      <section><h4>2. PAN of the sole / first applicant</h4>${box(f.pan, 10)}</section>
      <section><h4>3. Investor's depository account details</h4><div>${tick(f.dpType === "NSDL")} NSDL &nbsp; ${tick(f.dpType === "CDSL")} CDSL</div><div style="margin-top:6px">${f.dpType === "NSDL" ? `DP ID ${box(f.dpId, 8)} &nbsp; Client ID ${box(f.dpClientId, 8)}` : `BO ID ${box(f.dpId + f.dpClientId, 16)}`}</div></section>
      <section><h4>4. Category</h4><div class="cats">${Object.entries(CAT).map(([c, l]) => `<span>${tick(k === c)} ${l}</span>`).join("")}</div></section>
      <section><h4>5. Bid options</h4><table class="ptb"><thead><tr><th>Bid option</th><th>No. of equity shares bid (in multiples of ${groupIndian(ipo.lot)})</th><th>Bid price (₹)</th><th>Cut-off</th><th>Amount (₹)</th></tr></thead><tbody>
        <tr><td>Option 1</td><td><b>${groupIndian(f.qty)}</b> (${esc(words(f.qty))})</td><td><b>${f.cutoff ? "—" : groupIndian(f.price)}</b></td><td>${tick(f.cutoff)}</td><td><b>${groupIndian(f.amount)}</b></td></tr><tr><td>Option 2</td><td></td><td></td><td></td><td></td></tr><tr><td>Option 3</td><td></td><td></td><td></td><td></td></tr></tbody></table></section>
      <section><h4>6. Payment details</h4><div>${tick(f.payMode === "upi")} UPI &nbsp; ${tick(f.payMode === "asba")} ASBA (bank account)</div><div class="g2p" style="margin-top:6px">${f.payMode === "upi" ? `<div class="fl"><span>UPI ID</span><b>${esc(f.upi)}</b></div><div class="fl"><span>Amount blocked (₹)</span><b>${groupIndian(f.amount)} (${esc(words(f.amount))} rupees)</b></div>` : `<div class="fl"><span>Bank name</span><b>${esc(f.bankName)}</b></div><div class="fl"><span>Account no.</span><b class="mono">${esc(f.bankAccount)}</b></div><div class="fl"><span>IFSC</span><b>${esc(f.ifsc)}</b></div><div class="fl"><span>Amount blocked (₹)</span><b>${groupIndian(f.amount)}</b></div>`}</div></section>
      <section class="decl"><p>I/We confirm that I/we have read and understood the terms of the Red Herring Prospectus and the General Information Document, and hereby agree to the terms and conditions of this application. I/We authorise ${f.payMode === "upi" ? "the UPI mandate" : "the SCSB"} to block the amount above for the purpose of this application.</p>
        <div class="sigs"><div>Signature of sole / first applicant</div><div>${f.payMode === "upi" ? "UPI ID holder" : "Signature of bank account holder"}</div><div>Broker stamp &amp; signature</div></div></section>
      <div class="cut">✂ - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -</div>${slip}</article>`;
  }
  function words(n){
    n = Math.round(Number(n) || 0); if (!n) return "zero";
    const a = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"], t = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
    const two = x => x < 20 ? a[x] : t[Math.floor(x / 10)] + (x % 10 ? " " + a[x % 10] : "");
    const three = x => (x >= 100 ? a[Math.floor(x / 100)] + " hundred" + (x % 100 ? " " : "") : "") + (x % 100 ? two(x % 100) : "");
    const parts = []; const cr = Math.floor(n / 1e7), lk = Math.floor(n / 1e5) % 100, th = Math.floor(n / 1000) % 100, rest = n % 1000;
    if (cr) parts.push(three(cr) + " crore"); if (lk) parts.push(two(lk) + " lakh"); if (th) parts.push(two(th) + " thousand"); if (rest) parts.push(three(rest));
    return parts.join(" ");
  }

  /* =====================================================================
     Router, actions, forms, inputs
     ===================================================================== */
  function screen(r){
    const seg = r.split("/").filter(Boolean);
    if (seg[0] !== "ipo") return null;
    if (seg.length === 1) return dashScreen();
    if (seg[1] === "clients") return clientScreen(seg[2] ? decodeURIComponent(seg[2]) : null);
    if (seg[1] === "upload") return uploadScreen();
    if (seg[1] === "forms") return formsScreen();
    if (seg[1] === "allotment") return allotScreen();
    if (seg[1] === "i" && seg[2]){
      const id = decodeURIComponent(seg[2]);
      if (seg[3] === "bulk") return bulkScreen(id);
      if (seg[3] === "apply") return applyScreen(id);
      if (seg[3] === "modify") return modifyScreen(id);
      if (seg[3] === "status") return statusScreen(id);
    }
    return shell("/ipo", "Not found", "", `<div class="card2"><p class="empty2">This page doesn't exist.</p></div>`, back());
  }
  const curIpoId = () => { const seg = location.hash.slice(1).split("?")[0].split("/").filter(Boolean); return seg[0] === "ipo" && seg[1] === "i" ? decodeURIComponent(seg[2] || "") : ""; };
  const curIpo = () => { const e = cache.peek("ipo:i:" + curIpoId()); return e && e.s === "ok" ? e.d.ipo : null; };
  const clientsData = () => ok(cache.peek("ipo:clients")) || { clients: [], groups: [] };
  const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  function downloadB64(name, b64){
    const bin = atob(b64), bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: XLSX_MIME }));
    const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  async function fetchFile(path, el){
    if (el) el.disabled = true;
    try { const f = await papi(path); downloadB64(f.fileName, f.data); } catch (e){ toast(errMsg(e), 24); } finally { if (el) el.disabled = false; }
  }
  /* new investor in Apply single: flat form → client payload, and server field keys back to form keys */
  const taxFromPan = p => ({ P: "IND", H: "HUF", C: "CORP", T: "TRUST" })[String(p).toUpperCase()[3]] || "OTH";
  const apClientPayload = c => { const pan = c.pan.trim().toUpperCase(); return { name: c.name, pan, taxStatus: taxFromPan(pan), mobile: c.mobile, email: c.email, familyGroup: c.familyGroup, category: "retail",
    demats: [c.dpType === "NSDL" ? { dpType: "NSDL", dpId: c.dpId, clientId: c.dpClientId, isDefault: true } : { dpType: "CDSL", dpId: c.boId, clientId: "", isDefault: true }],
    banks: c.bankAccount ? [{ bankName: c.bankName, account: c.bankAccount, ifsc: c.ifsc, branch: "", isDefault: true }] : [], upis: c.upi.trim() ? [{ upi: c.upi.trim(), isDefault: true }] : [] }; };
  const AP_KEYS = { "demats.0.dpId": c => c.dpType === "NSDL" ? "dpId" : "boId", "demats.0.clientId": () => "dpClientId", "demats.0.dpType": () => "dpType", "upis.0.upi": () => "upi", "banks.0.account": () => "bankAccount", "banks.0.bankName": () => "bankName", "banks.0.ifsc": () => "ifsc", taxStatus: () => "pan" };
  const apFields = (f, c) => { const o = {}; for (const [k, v] of Object.entries(f || {})) o[AP_KEYS[k] ? AP_KEYS[k](c) : k] = v; return o; };
  function apLocalCheck(c){
    const E = {}, pan = c.pan.trim().toUpperCase();
    if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) E.pan = "PAN should be 5 letters, 4 digits, 1 letter (e.g. ABCDE1234F).";
    if (!c.name.trim()) E.name = "Enter the investor's name as on PAN.";
    if (c.mobile && !/^(\+?91|0)?[6-9]\d{9}$/.test(c.mobile.replace(/[\s-]/g, ""))) E.mobile = "Enter a valid 10-digit mobile number.";
    if (c.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(c.email)) E.email = "Enter a valid email address.";
    if (c.dpType === "NSDL"){ if (!/^(IN)?\d{6}$/i.test(c.dpId.trim())) E.dpId = "DP ID is IN followed by 6 digits."; if (!/^\d{8}$/.test(c.dpClientId.trim())) E.dpClientId = "Client ID is 8 digits."; }
    else if (!/^\d{16}$/.test(c.boId.replace(/\s/g, ""))) E.boId = "BO ID is 16 digits.";
    if (c.upi && !/^[a-zA-Z0-9.\-_]{2,64}@[a-zA-Z][a-zA-Z0-9]{1,64}$/.test(c.upi.trim())) E.upi = "Looks like 9876543210@ybl";
    if (c.bankAccount && !/^\d{6,18}$/.test(c.bankAccount.replace(/\s/g, ""))) E.bankAccount = "6 to 18 digits.";
    if (c.bankAccount && !c.bankName.trim()) E.bankAccount = "Enter the bank name too.";
    if (!c.upi.trim() && !c.bankAccount) E.upi = "Add a UPI ID, or a bank account below for ASBA.";
    return E;
  }
  function infoModal(title, html){
    const old = document.getElementById("ipo-modal"); if (old) old.remove();
    const w = document.createElement("div"); w.id = "ipo-modal"; w.className = "imodal"; w.setAttribute("role", "dialog"); w.setAttribute("aria-modal", "true"); w.setAttribute("aria-labelledby", "ipo-modal-t");
    setHTML(w, `<div class="imodal-box"><h2 id="ipo-modal-t">${esc(title)}</h2><div class="imodal-body">${html}</div><div class="btnrow" style="justify-content:flex-end"><button class="btnp" data-modal-close>Okay</button></div></div>`);
    const close = () => { w.remove(); document.removeEventListener("keydown", onKey); };
    const onKey = ev => { if (ev.key === "Escape") close(); };
    w.addEventListener("click", ev => { if (ev.target === w || ev.target.closest("[data-modal-close]")) close(); });
    document.addEventListener("keydown", onKey); document.body.appendChild(w); setTimeout(() => { const b = w.querySelector("[data-modal-close]"); if (b) b.focus(); }, 30);
    return w;
  }
  async function placeBulk(ipo, B, rows){
    B.busy = true; B.err = ""; render(true);
    try {
      const r = await papi("/bids", { method: "POST", body: { ipoId: ipo.id, bids: rows } });
      B.busy = false; B.res = r; B.sel = {}; refresh(); render(); toast(`${r.placed} application${r.placed === 1 ? "" : "s"} placed${r.failed ? `, ${r.failed} not placed` : ""}.`, 24); scrollTo(0, 0);
    } catch (e){ B.busy = false; B.err = errMsg(e); render(true); }
  }

  const ACT = {
    ipoF(el){ I.f = el.dataset.v; render(); },
    bGroup(el){ const ipo = curIpo(); if (!ipo) return; const B = bulkState(ipo), g = el.dataset.v; if (!g) B.groups = []; else B.groups = B.groups.includes(g) ? B.groups.filter(x => x !== g) : [...B.groups, g]; render(true); },
    bApplySet(){
      const ipo = curIpo(); if (!ipo) return; const B = bulkState(ipo);
      const { clients } = clientsData(); const bids = (ok(cache.peek("ipo:i:" + ipo.id)) || {}).bids || [];
      const applied = new Set(bids.filter(b => !["cancelled", "rejected"].includes(b.status)).map(b => b.clientId));
      const t = B.q.trim().toLowerCase();
      const shown = clients.filter(c => c.active && !applied.has(c.id) && (!B.groups.length || B.groups.includes(c.familyGroup || "—")) && (!t || c.name.toLowerCase().includes(t) || c.pan.toLowerCase().includes(t)));
      const target = shown.some(c => B.sel[c.id]) ? shown.filter(c => B.sel[c.id]) : shown;
      for (const c of target){ delete B.rows[c.id]; B.sel[c.id] = true; }
      render(true); toast(`Set for ${target.length} client${target.length === 1 ? "" : "s"}.`, 24);
    },
    bInit(){
      const ipo = curIpo(); if (!ipo) return; const B = bulkState(ipo), { clients } = clientsData();
      const ids = Object.keys(B.sel).filter(id => B.sel[id] && clients.some(c => c.id === id));
      if (!ids.length) return;
      const rows = ids.map(id => { const v = rowVal(B, id); return { clientId: id, category: v.category, qty: Number(v.qty), price: Number(v.price), cutoff: !!v.cutoff }; });
      const total = ids.reduce((a, id) => a + (checkBid(ipo, rowVal(B, id), clients.find(c => c.id === id)).amount || 0), 0);
      confirmDlg(`Place ${ids.length} application${ids.length === 1 ? "" : "s"}?`, `${ipo.name}: total ${inr(total)} will be blocked from your clients' UPI / bank accounts once the bids reach the exchange.`, "Initiate bid", () => placeBulk(ipo, B, rows));
    },
    bDismiss(){ const ipo = curIpo(); if (ipo){ bulkState(ipo).res = null; render(true); } },
    apAgain(){ const ipo = curIpo(); if (ipo){ delete I.ap[ipo.id]; render(); } },
    apBack(){ const ipo = curIpo(); if (ipo){ const A = apState(ipo); A.step = 0; A.err = {}; render(); } },
    apCat(el){ const ipo = curIpo(); if (!ipo) return; const A = apState(ipo); A.b.category = el.dataset.v; if (!CUTOFF_OK.has(A.b.category)) A.b.cutoff = false; A.b.qty = String(defaultQty(ipo, A.b.category)); A.err = {}; render(true); },
    apLot(el){ const ipo = curIpo(); if (!ipo) return; const A = apState(ipo); const q = Math.max(ipo.lot, (Math.round((Number(A.b.qty) || 0) / ipo.lot) + Number(el.dataset.v)) * ipo.lot); A.b.qty = String(q); A.err = {}; render(true); },
    apNext(){
      const ipo = curIpo(); if (!ipo) return; const A = apState(ipo);
      if (A.search && A.clientId){ A.step = 1; A.err = {}; const c = clientsData().clients.find(x => x.id === A.clientId); if (c && c.category && CAT[c.category]){ A.b.category = c.category; A.b.cutoff = CUTOFF_OK.has(c.category); A.b.qty = String(defaultQty(ipo, c.category)); } render(); return; }
      if (A.search && !A.clientId){ A.err = { clientId: "Select an investor, or untick “Search by investor” to enter a new one." }; render(true); focusSoon("#ap-c"); return; }
      const E = apLocalCheck(A.c);
      A.err = E; if (Object.keys(E).length){ render(true); focusSoon("[aria-invalid=true]"); return; }
      A.step = 1; render();
    },
    async apSubmit(){
      const ipo = curIpo(); if (!ipo) return; const A = apState(ipo); if (A.busy) return;
      const picked = A.search && A.clientId ? clientsData().clients.find(c => c.id === A.clientId) : null;
      const pu = picked && A.b.upiId ? picked.upis.find(u => u.id === A.b.upiId) : null;
      const chk = checkBid(ipo, A.b, picked ? { ...picked, upi: pu ? pu.upi : picked.upi } : { upi: A.c.upi, hasBank: !!A.c.bankAccount });
      if (Object.keys(chk.E).length){ A.err = {}; render(true); focusSoon("[aria-invalid=true]"); return; }
      const bid = { category: A.b.category, qty: Number(A.b.qty), price: Number(A.b.price), cutoff: !!A.b.cutoff };
      const acc = {}; for (const k of ["dematId", "upiId", "bankId"]) if (A.b[k]) acc[k] = A.b[k];
      const body = picked ? { ipoId: ipo.id, bids: [{ ...bid, ...acc, clientId: picked.id }] } : { ipoId: ipo.id, client: apClientPayload(A.c), bid };
      A.busy = true; A.err = {}; render(true);
      try {
        const r = await papi("/bids", { method: "POST", body });
        A.busy = false; const res = r.results[0];
        if (!res || !res.ok){ A.err = { ...apFields(res && res.fields, A.c), _form: res ? res.error : "Not placed." }; render(true); return; }
        A.done = { ...res.bid, clientName: res.clientName }; refresh(); render(); toast("Application placed.", 24);
      } catch (e){ A.busy = false; if (e.fields && !picked){ A.step = 0; A.err = { ...apFields(e.fields, A.c), _form: errMsg(e) }; } else A.err = { _form: errMsg(e) }; render(); }
    },
    mdView(){ const ipo = curIpo(); if (!ipo) return; const M = mdState(ipo.id); if (!M.bidId){ M.err = { bidId: "Select an application number." }; render(true); return; } M.err = {}; M.view = true; M.edit = null; render(true); },
    async mdSave(){
      const ipo = curIpo(); if (!ipo) return; const M = mdState(ipo.id); if (M.busy) return;
      const bid = ((ok(cache.peek("ipo:i:" + ipo.id)) || {}).bids || []).find(b => b.id === M.bidId); if (!bid) return;
      const ed = M.edit || { category: bid.category, qty: String(bid.qty), price: String(bid.price), cutoff: bid.cutoff };
      M.busy = true; M.err = {}; render(true);
      try { await papi(`/bids/${encodeURIComponent(bid.id)}`, { method: "PUT", body: { category: ed.category, qty: Number(ed.qty), price: Number(ed.price), cutoff: !!ed.cutoff } }); M.busy = false; M.edit = null; refresh(); render(); toast("Application updated.", 24); }
      catch (e){ M.busy = false; M.err = { ...(e.fields || {}), _form: errMsg(e) }; render(true); }
    },
    mdCancel(){
      const ipo = curIpo(); if (!ipo) return; const M = mdState(ipo.id);
      const bid = ((ok(cache.peek("ipo:i:" + ipo.id)) || {}).bids || []).find(b => b.id === M.bidId); if (!bid) return;
      confirmDlg("Cancel this application?", `${bid.appNo} for ${bid.clientName}. ${bid.exchRef ? "The cancel request is sent to the exchange." : "It hasn't reached the exchange yet, so it's cancelled right away."}`, "Cancel application", async () => {
        try { await papi(`/bids/${encodeURIComponent(bid.id)}/cancel`, { method: "POST", body: {} }); refresh(); render(); toast("Application cancelled.", 24); } catch (e){ toast(errMsg(e), 24); }
      });
    },
    stModify(el){ const M = mdState(el.dataset.ipo); M.bidId = el.dataset.id; M.view = true; M.edit = null; M.search = false; location.hash = `#/ipo/i/${encodeURIComponent(el.dataset.ipo)}/modify`; },
    /* bid status / allotment */
    alSearch(){ const A = I.al; A.applied = { fy: A.fy, ipoId: A.ipoId, status: A.status }; A.page = 0; cache.clear("ipo:allot:"); render(); },
    alExcel(el){ const A = I.al.applied; fetchFile(`/allotment/export?fy=${encodeURIComponent(A.fy)}&ipoId=${encodeURIComponent(A.ipoId)}&status=${encodeURIComponent(A.status)}`, el); },
    clF(el){ I.clf = el.dataset.v; render(true); },
    alPage(el){ I.al.page = Math.max(0, I.al.page + Number(el.dataset.v)); render(true); },
    /* add / edit client */
    clTab(el){ const C = I.cl, t = Number(el.dataset.v); if (t > C.tab){ for (let i = C.tab; i < t; i++){ const E = clientLocalCheck(C.v, i, !!C.loadedFor); if (Object.keys(E).length){ C.tab = i; C.err = E; render(); focusSoon("[aria-invalid=true]"); return; } } } C.tab = t; C.err = {}; render(); },
    clPrev(){ const C = I.cl; C.tab = Math.max(0, C.tab - 1); C.err = {}; render(); },
    clNext(){
      const C = I.cl, E = clientLocalCheck(C.v, C.tab, !!C.loadedFor); C.err = E;
      if (Object.keys(E).length){ render(true); focusSoon("[aria-invalid=true]"); return; }
      C.tab = Math.min(3, C.tab + 1); render();
    },
    async clSave(){
      const C = I.cl; if (C.busy) return;
      const editing = C.loadedFor ? clientsData().clients.find(c => c.id === C.loadedFor) : null;
      for (let t = 0; t < 4; t++){ const E = clientLocalCheck(C.v, t, !!editing); if (Object.keys(E).length){ C.tab = t; C.err = E; render(); focusSoon("[aria-invalid=true]"); return; } }
      C.busy = true; C.err = {}; render(true);
      const body = clientPayload(C.v); let res = null;
      try {
        if (editing) res = await papi(`/clients/${encodeURIComponent(editing.id)}`, { method: "PUT", body });
        else res = await papi("/clients", { method: "POST", body: C.customerId ? { ...body, customerId: C.customerId } : body });
        C.busy = false; refresh();
        const isApp = res && res.client && res.client.appUser;
        infoModal("Important message", `<p>${editing ? "Client updated successfully." : "Client created successfully."}</p><p class="hint">${esc(body.name)} · ${esc(editing ? editing.panMasked : body.pan)}</p>${isApp ? `<p class="hint"><span class="tag app">App user</span> Linked to their IPO Saathi app account.</p>` : ""}${res && res.linkedCustomers ? `<p class="hint">They use the IPO Saathi app, so they're now in your Customers too.</p>` : ""}`);
        C.loadedFor = undefined; cache.clear("c:"); cache.clear("customers");
        if (editing || C.customerId) location.hash = "#/ipo/clients"; else render();
      } catch (e){
        C.busy = false;
        if (e.fields && Object.keys(e.fields).length){ C.err = { ...e.fields, _form: errMsg(e) }; C.tab = TAB_OF(Object.keys(e.fields)[0]); } else C.err = { _form: errMsg(e) };
        render(); focusSoon("[aria-invalid=true]");
      }
    },
    clRowAdd(el){ const L = I.cl.v[el.dataset.list]; if (L.length >= 5) return; L.push(el.dataset.list === "demats" ? { dpType: "CDSL", dpId: "", clientId: "", isDefault: false } : el.dataset.list === "banks" ? { bankName: "", account: "", branch: "", ifsc: "", isDefault: false } : { upi: "", isDefault: false }); render(true); },
    clRowDel(el){ const L = I.cl.v[el.dataset.list], i = Number(el.dataset.i); if (L.length < 2) return; const wasDef = L[i].isDefault; L.splice(i, 1); if (wasDef) L[0].isDefault = true; I.cl.err = {}; render(true); },
    async clActive(el){
      el.disabled = true;
      try { await papi(`/clients/${encodeURIComponent(el.dataset.id)}/active`, { method: "POST", body: { active: el.dataset.v === "1" } }); cache.clear("ipo:clients"); render(true); toast(el.dataset.v === "1" ? "Client is active." : "Client is inactive. They won't show in bulk apply.", 24); }
      catch (e){ el.disabled = false; toast(errMsg(e), 24); }
    },
    clDel(el){
      confirmDlg(`Remove ${el.dataset.v}?`, "They're removed from your client list. Past applications stay in your records.", "Remove", async () => {
        try { await papi(`/clients/${encodeURIComponent(el.dataset.id)}`, { method: "DELETE", body: {} }); refresh(); if (I.cl.loadedFor === el.dataset.id) location.hash = "#/ipo/clients"; render(); toast("Client removed.", 24); }
        catch (e){ toast(errMsg(e), 24); }
      });
    },
    /* client bulk upload */
    async upSubmit(){
      const U = I.up; if (U.busy || !U.data) return; U.busy = true; U.err = ""; U.res = null; render(true);
      try {
        U.res = await papi("/clients/upload", { method: "POST", body: { fileName: U.name, data: U.data } });
        U.busy = false; U.data = ""; U.tab = U.res.invalid && !(U.res.added + U.res.updated + U.res.deactivated) ? "invalid" : "valid"; U.page = 0;
        refresh(); render(); toast(`${U.res.added} added, ${U.res.updated} updated${U.res.invalid ? `, ${U.res.invalid} invalid` : ""}.`, 24);
      } catch (e){ U.busy = false; U.err = (e.fields && (e.fields.file || e.fields.data)) || errMsg(e); render(); }
    },
    upTemplate(el){ fetchFile("/clients/template", el); },
    upExport(el){ fetchFile("/clients/export", el); },
    upHistXls(el){ fetchFile(`/clients/uploads/export?valid=${I.up.tab === "valid" ? 1 : 0}`, el); },
    upTab(el){ I.up.tab = el.dataset.v; I.up.page = 0; render(); },
    upPage(el){ I.up.page = Math.max(0, I.up.page + Number(el.dataset.v)); render(true); },
    async shareLink(el){
      el.disabled = true;
      try {
        const d = await papi("/bidding-link"); el.disabled = false;
        const msg = `Apply for IPOs through ${d.firm}: ${d.url}`;
        const m = infoModal("Share IPO bidding link", `<p>Send this link to your clients. They pick an open IPO, enter their PAN and the mobile number you saved for them, and the application is placed under your broker code.</p>
          <div class="linkbox"><input class="inp2" readonly value="${esc(d.url)}" aria-label="Bidding link" id="ipo-link"><button class="btnq" data-copy>${ic("copy", 16)} Copy</button></div>
          <div class="row" style="gap:8px;margin-top:10px;flex-wrap:wrap"><a class="btnq" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(msg)}">${ic("share", 16)} Share on WhatsApp</a><a class="btnq" href="mailto:?subject=${encodeURIComponent("Apply for IPOs")}&body=${encodeURIComponent(msg)}">Email</a></div>
          <p class="hint">Only clients saved in your list (and active) can apply through it.</p>`);
        m.querySelector("[data-copy]").addEventListener("click", async ev => { const inp = m.querySelector("#ipo-link"); try { await navigator.clipboard.writeText(d.url); } catch { inp.select(); document.execCommand("copy"); } ev.currentTarget.textContent = "Copied"; });
      } catch (e){ el.disabled = false; toast(errMsg(e), 24); }
    },
    async fmPrint(){
      if (I.fm.busy) return; const ids = Object.keys(I.fm.sel).filter(k => I.fm.sel[k]); if (!ids.length) return;
      I.fm.busy = true; render(true);
      try {
        const d = await papi(`/forms?ipoId=${encodeURIComponent(I.fm.ipoId)}&ids=${ids.map(encodeURIComponent).join(",")}`);
        I.fm.busy = false; render(true);
        let p = document.getElementById("printarea"); if (!p){ p = document.createElement("div"); p.id = "printarea"; document.body.appendChild(p); }
        p.innerHTML = d.forms.map(f => formHtml(d, f)).join("");
        if (!d.forms.length){ toast("Nothing to print.", 24); return; }
        setTimeout(() => { window.print(); }, 50);
      } catch (e){ I.fm.busy = false; render(true); toast(errMsg(e), 24); }
    },
  };

  /* data-change handlers (selects, checkboxes, file) */
  const CHANGE = {
    bIssue(el){ location.hash = `#/ipo/i/${encodeURIComponent(el.value)}/bulk`; },
    bSet(el){
      const ipo = curIpo(); if (!ipo) return; const B = bulkState(ipo), k = el.dataset.k;
      if (k === "cutoff") B.cutoff = el.checked; else B[k] = el.value;
      if (k === "category"){ if (!CUTOFF_OK.has(B.category)) B.cutoff = false; B.qty = String(defaultQty(ipo, B.category)); }
      render(true);
    },
    bSel(el){ const ipo = curIpo(); if (!ipo) return; const B = bulkState(ipo); B.sel[el.dataset.id] = el.checked; render(true); },
    bAll(el){
      const ipo = curIpo(); if (!ipo) return; const B = bulkState(ipo), { clients } = clientsData(), bids = (ok(cache.peek("ipo:i:" + ipo.id)) || {}).bids || [];
      const applied = new Set(bids.filter(b => !["cancelled", "rejected"].includes(b.status)).map(b => b.clientId)), t = B.q.trim().toLowerCase();
      for (const c of clients) if (c.active && !applied.has(c.id) && (!B.groups.length || B.groups.includes(c.familyGroup || "—")) && (!t || c.name.toLowerCase().includes(t) || c.pan.toLowerCase().includes(t))) B.sel[c.id] = el.checked;
      render(true);
    },
    bRow(el){ const ipo = curIpo(); if (!ipo) return; const B = bulkState(ipo), id = el.dataset.id, r = B.rows[id] = { ...(B.rows[id] || {}) }; r[el.dataset.k] = el.value; if (el.dataset.k === "category"){ if (!CUTOFF_OK.has(el.value)) r.cutoff = false; r.qty = String(defaultQty(ipo, el.value)); } B.sel[id] = true; render(true); },
    apSearch(el){ const ipo = curIpo(); if (!ipo) return; const A = apState(ipo); A.search = el.checked; A.clientId = ""; A.err = {}; render(true); },
    apGroup(el){ const ipo = curIpo(); if (!ipo) return; const A = apState(ipo); A.group = el.value; A.clientId = ""; render(true); },
    apClient(el){ const ipo = curIpo(); if (!ipo) return; const A = apState(ipo); A.clientId = el.value; A.b.dematId = A.b.upiId = A.b.bankId = ""; A.err = {}; render(true); },
    apCsel(el){ const ipo = curIpo(); if (!ipo) return; apState(ipo).c[el.dataset.k] = el.value; render(true); },
    apCut(el){ const ipo = curIpo(); if (!ipo) return; const A = apState(ipo); A.b.cutoff = el.checked; if (el.checked) A.b.price = String(ipo.priceHigh); render(true); },
    mdSearch(el){ const ipo = curIpo(); if (!ipo) return; const M = mdState(ipo.id); M.search = el.checked; M.group = ""; M.clientId = ""; render(true); },
    mdGroup(el){ const ipo = curIpo(); if (!ipo) return; const M = mdState(ipo.id); M.group = el.value; M.clientId = ""; M.bidId = ""; M.view = false; render(true); },
    mdClient(el){ const ipo = curIpo(); if (!ipo) return; const M = mdState(ipo.id); M.clientId = el.value; M.view = false; const bids = (ok(cache.peek("ipo:i:" + ipo.id)) || {}).bids || []; const mine = bids.filter(b => b.clientId === el.value); M.bidId = mine.length === 1 ? mine[0].id : ""; render(true); },
    mdIssue(el){ location.hash = `#/ipo/i/${encodeURIComponent(el.value)}/modify`; },
    mdApp(el){ const ipo = curIpo(); if (!ipo) return; const M = mdState(ipo.id); M.bidId = el.value; M.view = false; M.err = {}; render(true); },
    mdEdit(el){
      const ipo = curIpo(); if (!ipo) return; const M = mdState(ipo.id), bid = ((ok(cache.peek("ipo:i:" + ipo.id)) || {}).bids || []).find(b => b.id === M.bidId); if (!bid) return;
      const ed = M.edit = M.edit || { category: bid.category, qty: String(bid.qty), price: String(bid.price), cutoff: bid.cutoff };
      if (el.dataset.k === "cutoff") ed.cutoff = el.checked; else ed[el.dataset.k] = el.value;
      if (el.dataset.k === "category" && !CUTOFF_OK.has(ed.category)) ed.cutoff = false;
      M.err = {}; render(true);
    },
    apAcc(el){ const ipo = curIpo(); if (!ipo) return; apState(ipo).b[el.dataset.k] = el.value; render(true); },
    bsIssue(el){ location.hash = `#/ipo/i/${encodeURIComponent(el.value)}/status`; },
    alSet(el){ const A = I.al; A[el.dataset.k] = el.value; if (el.dataset.k === "fy") A.ipoId = ""; render(true); },
    clSel(el){ I.cl.v[el.dataset.k] = el.value; if (I.cl.err[el.dataset.k]){ delete I.cl.err[el.dataset.k]; render(true); } },
    clLsel(el){ const row = I.cl.v[el.dataset.list][Number(el.dataset.i)]; row[el.dataset.k] = el.value; if (el.dataset.k === "dpType"){ row.dpId = ""; row.clientId = ""; } I.cl.err = {}; render(true); },
    clDef(el){ I.cl.v[el.dataset.list].forEach((r, i) => { r.isDefault = i === Number(el.dataset.i); }); render(true); },
    clSearch(el){ I.cl.search = el.checked; render(true); },
    clGroup(el){ I.cl.group = el.value; render(true); },
    clPick(el){ location.hash = el.value ? `#/ipo/clients/${encodeURIComponent(el.value)}` : "#/ipo/clients"; },
    upFile(el){
      const f = el.files && el.files[0]; if (!f) return;
      const U = I.up; U.name = f.name; U.err = ""; U.res = null; U.data = "";
      if (!/\.(xlsx?|csv)$/i.test(f.name)){ U.err = "Choose an Excel (.xls, .xlsx) or .csv file."; render(); return; }
      if (f.size > 5 * 1024 * 1024){ U.err = "The file is larger than 5 MB. Split it into smaller files."; render(); return; }
      const rd = new FileReader();
      rd.onload = () => { const r = String(rd.result || ""); U.data = r.slice(r.indexOf(",") + 1); render(true); };
      rd.onerror = () => { U.err = "Couldn't read that file."; render(); };
      rd.readAsDataURL(f);
    },
    fmIssue(el){ I.fm.ipoId = el.value; I.fm.sel = {}; location.hash = "#/ipo/forms"; render(); },
    fmSel(el){ I.fm.sel[el.dataset.id] = el.checked; render(true); },
    fmAll(el){ const bids = ((ok(cache.peek("ipo:i:" + I.fm.ipoId)) || {}).bids || []).filter(b => !["cancelled", "rejected"].includes(b.status)); for (const b of bids) I.fm.sel[b.id] = el.checked; render(true); },
  };

  /* data-input handlers (text typing; soft re-render keeps focus) */
  function onInput(el){
    const k = el.dataset.input, ipo = curIpo();
    if (k === "bq" && ipo){ bulkState(ipo).q = el.value; return render(true), true; }
    if (k === "bSet" && ipo){ bulkState(ipo)[el.dataset.k] = el.value.replace(/[^\d]/g, ""); return render(true), true; }
    if (k === "bRow" && ipo){ const B = bulkState(ipo), id = el.dataset.id; B.rows[id] = { ...(B.rows[id] || {}), [el.dataset.k]: el.value.replace(/[^\d]/g, "") }; B.sel[id] = true; return render(true), true; }
    if (k === "apC" && ipo){ const A = apState(ipo); A.c[el.dataset.k] = el.value; if (A.err[el.dataset.k]){ delete A.err[el.dataset.k]; render(true); } return true; }
    if (k === "apB" && ipo){ const A = apState(ipo); A.b[el.dataset.k] = el.value.replace(/[^\d]/g, ""); A.err = {}; return render(true), true; }
    if (k === "mdEdit" && ipo){ CHANGE.mdEdit(el); return true; }
    if (k === "cl"){ I.cl.v[el.dataset.k] = el.value; if (I.cl.err[el.dataset.k]){ delete I.cl.err[el.dataset.k]; render(true); } return true; }
    if (k === "clL"){ const key = `${el.dataset.list}.${el.dataset.i}.${el.dataset.k}`; I.cl.v[el.dataset.list][Number(el.dataset.i)][el.dataset.k] = el.value; if (I.cl.err[key]){ delete I.cl.err[key]; render(true); } return true; }
    if (k === "upQ"){ I.up.q = el.value; I.up.page = 0; return render(true), true; }
    if (k === "clQ"){ I.q = el.value; return render(true), true; }
    return false;
  }
  function onChange(el){ const k = el.dataset.change; if (CHANGE[k]){ CHANGE[k](el); return true; } return false; }

  return { screen, ACT, onInput, onChange };
}
