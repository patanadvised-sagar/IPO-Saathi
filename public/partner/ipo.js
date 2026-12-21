/* IPO Saathi Partner — IPO section: IPO dashboard (bulk apply, apply single, modify / cancel, bid and
   allotment status), add client, client bulk upload and form printing. Uses the portal's shell and
   transport, handed in by partner.js. No inline handlers (CSP): data-act / data-form / data-input only.
   Applications are saved as "queued" and sent to the exchange by the bidding connector. */
import { esc, ic, groupIndian, spinner, toast, confirmDlg } from "/js/kit.js";

export const IPO_NAV = [["/ipo", "Dashboard"], ["/ipo/clients", "Add client"], ["/ipo/upload", "Client bulk upload"], ["/ipo/forms", "Form printing"]];
const CAT = { retail: "Retail", shni: "S-HNI", bhni: "B-HNI", employee: "Employee", shareholder: "Shareholder" };
const CUTOFF_OK = new Set(["retail", "employee", "shareholder"]);
const BS = { queued: "Queued", submitted: "Sent to exchange", accepted: "Accepted", rejected: "Rejected", cancel_requested: "Cancel sent", cancelled: "Cancelled", allotted: "Allotted", not_allotted: "Not allotted" };
const IS = { upcoming: "Upcoming", open: "Open", closed: "Closed", listed: "Listed" };
const EDITABLE = new Set(["queued", "submitted", "accepted"]);
const UPI_MAX = 500000, RETAIL_MAX = 200000, EMPLOYEE_MAX = 500000;
const CSV_TEMPLATE = "name,pan,mobile,email,dob,family_group,sub_broker,dp_type,dp_id,client_id,upi,bank_name,bank_account,ifsc,category\r\n"
  + "Ravi Kumar Shah,ABCDE1234F,9876543210,ravi@example.com,1985-04-12,Shah Family,SB01,CDSL,1208160012345678,,ravi@okhdfc,,,,retail\r\n"
  + "Meena Shah,ABCDE5678K,9876500000,,1988-09-30,Shah Family,SB01,NSDL,IN301234,10293847,,HDFC Bank,50100123456789,HDFC0001234,retail\r\n";
const CSV_HELP = [["name", "Investor name as on PAN", "Yes"], ["pan", "10-character PAN", "Yes"], ["dp_type", "NSDL or CDSL", "Yes"], ["dp_id", "NSDL: DP ID (IN301234). CDSL: 16-digit BO ID", "Yes"], ["client_id", "NSDL: 8-digit client ID. CDSL: leave blank", "NSDL"], ["upi", "UPI ID (name@bank)", "UPI or bank"], ["bank_name, bank_account, ifsc", "For ASBA, and for bids above ₹5 lakh", "UPI or bank"], ["mobile, email, dob", "Contact details, date as YYYY-MM-DD", "No"], ["family_group", "Group clients together, e.g. Shah Family", "No"], ["sub_broker", "Your sub-broker code for this client", "No"], ["category", "retail, shni, bhni, employee or shareholder", "No (retail)"]];
const MONS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const sd = s => { if (!s) return "—"; const d = new Date(String(s).slice(0, 10) + "T00:00:00Z"); return `${d.getUTCDate()} ${MONS[d.getUTCMonth()]}`; };
const range = (a, b) => { const y = String(b).slice(0, 4); return String(a).slice(0, 4) === y ? `${sd(a)} – ${sd(b)} ${y}` : `${sd(a)} ${String(a).slice(0, 4)} – ${sd(b)} ${y}`; };
const blankClient = () => ({ name: "", pan: "", dob: "", mobile: "", email: "", familyGroup: "", subBroker: "", category: "retail", dpType: "CDSL", dpId: "", dpClientId: "", boId: "", upi: "", bankName: "", bankAccount: "", ifsc: "" });

export function createIpo(X){
  const { S, papi, cache, shell, loading, errorBox, tbl, inr, day, pill, errMsg, focusSoon, st, ok } = X;
  const render = soft => X.render(soft);
  const I = S.ipo = { f: "all", q: "", cl: { id: null, v: blankClient(), step: 0, err: {}, busy: false, loadedFor: null }, up: { name: "", csv: "", res: null, busy: false, err: "" }, bulk: {}, ap: {}, md: {}, fm: { ipoId: "", sel: {} }, tab: "bid" };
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
    if (cutoff && !CUTOFF_OK.has(b.category)) E.cutoff = "Only retail, employee and shareholder bids can use cut-off.";
    if (!(Number.isInteger(price) && price > 0)) E.price = "Enter a whole-rupee price.";
    else if (price < ipo.priceLow || price > ipo.priceHigh) E.price = `Price must be ₹${ipo.priceLow} to ₹${ipo.priceHigh}.`;
    if (Object.keys(E).length) return { E };
    const amt = qty * price, lots = qty / ipo.lot, L = limits(ipo);
    if (L){
      if ((b.category === "retail" || b.category === "shareholder")){
        if (L.sme && b.category === "retail" && lots !== L.retail.minLots) E.qty = `SME individual investors apply for exactly ${L.retail.minLots} lots (${L.retail.minShares} shares).`;
        else if (!L.sme && amt > RETAIL_MAX) E.qty = `Retail is at most ₹2,00,000 (${L.retail.maxLots} lots, ${groupIndian(L.retail.maxShares)} shares).`;
      }
      if (b.category === "employee" && amt > EMPLOYEE_MAX) E.qty = "Employee bids are at most ₹5,00,000.";
      if (b.category === "shni"){ if (lots < L.shni.minLots) E.qty = `S-HNI starts at ${L.shni.minLots} lots (${groupIndian(L.shni.minShares)} shares).`; else if (L.shni.maxLots != null && lots > L.shni.maxLots) E.qty = `S-HNI is at most ${L.shni.maxLots} lots (₹10 lakh). Use B-HNI above that.`; }
      if (b.category === "bhni" && lots < L.bhni.minLots) E.qty = `B-HNI starts at ${L.bhni.minLots} lots (above ₹10 lakh).`;
    }
    const pay = amt > UPI_MAX || !(client && client.upi) ? "asba" : "upi";
    if (pay === "asba" && !(client && client.hasBank)) E.payment = amt > UPI_MAX ? "Above ₹5 lakh UPI can't be used. Add a bank account to this client." : "This client has no UPI ID or bank account.";
    return { E, amount: amt, pay, lots };
  }
  const defaultQty = (ipo, cat) => { const L = ipo.limits; if (!L) return ipo.lot; const k = cat === "shni" ? "shni" : cat === "bhni" ? "bhni" : "retail"; return (L[k].minLots || 1) * ipo.lot; };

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
      <td><a href="#/ipo/i/${esc(i.id)}/status">View</a></td><td><a href="#/ipo/i/${esc(i.id)}/status?tab=allot">View</a></td><td title="${esc(day(i.list))}">${sd(i.list)}</td><td class="r">₹${groupIndian(i.listingPrice != null ? i.priceHigh : i.priceHigh)}</td><td>${ipill(i.status)}</td>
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
    const shown = clients.filter(c => (!B.groups.length || B.groups.includes(c.familyGroup || "—")) && (!t || c.name.toLowerCase().includes(t) || c.pan.toLowerCase().includes(t)));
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
    const inGroup = clients.filter(c => !A.group || c.familyGroup === A.group);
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
        <div><label class="flbl" for="ap-mob">Mobile no.</label><input id="ap-mob" class="inp2" inputmode="numeric" value="${esc(C.mobile)}" data-input="apC" data-k="mobile" ${lock} ${fld(E, "mobile")}>${fm(E, "mobile")}</div>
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
      const b = A.b, client = picked || { upi: C.upi, hasBank: !!C.bankAccount }, chk = checkBid(ipo, b, client), L = ipo.limits, lots = Number(b.qty) / ipo.lot;
      const showE = { ...chk.E, ...E };
      const hint = L ? { retail: L.sme ? `${L.retail.minLots} lots (${groupIndian(L.retail.minShares)} shares)` : `1 to ${L.retail.maxLots} lots, up to ₹2 lakh`, shni: `${L.shni.minLots} to ${L.shni.maxLots} lots, ₹2–10 lakh`, bhni: `${L.bhni.minLots}+ lots, above ₹10 lakh`, employee: "Up to ₹5 lakh", shareholder: "Up to ₹2 lakh" }[b.category] : "";
      body = `<div class="pickd"><span class="av2">${ipoIni(C.name)}</span><div class="f1"><b>${esc(C.name)}</b><span class="mono">${esc(picked ? picked.pan : C.pan.toUpperCase())}</span></div><button class="btns" data-act="apBack">Change</button></div>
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
      const hrow = h => `<li><b>${esc({ placed: "Placed", modified: "Modified", cancelled: "Cancelled", cancel_requested: "Cancel requested" }[h.action] || h.action)}</b> · ${esc(new Date(h.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }))}${h.to ? ` · ${groupIndian(h.to.qty)} @ ${h.to.cutoff ? "cut-off" : "₹" + h.to.price}` : h.qty ? ` · ${groupIndian(h.qty)} @ ${h.cutoff ? "cut-off" : "₹" + h.price}` : ""}</li>`;
      card = `<section class="card2 sec" style="max-width:980px;margin:0 auto"><div class="row" style="justify-content:space-between;gap:12px;flex-wrap:wrap"><div><div class="lbl2">Application</div><h2 class="mono" style="font-size:20px">${esc(bid.appNo)}</h2></div>${bpill(bid.status)}</div>
        <dl class="dgrid">${[["Investor", bid.clientName], ["PAN", bid.panMasked], ["Category", CAT[bid.category]], ["Shares", groupIndian(bid.qty)], ["Price", bid.cutoff ? `Cut-off (₹${bid.price})` : `₹${bid.price}`], ["Amount", inr(bid.amount)], ["Payment", bid.payMode === "upi" ? `UPI ${bid.upi}` : "Bank ASBA"], ["Exchange ref.", bid.exchRef || "Not sent yet"]].map(([l, v]) => `<div><dt>${l}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>
        ${bid.exchMsg ? `<p class="warnb">${esc(bid.exchMsg)}</p>` : ""}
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
     Bid status / allotment status
     ===================================================================== */
  function statusScreen(id){
    const e = R.ipo(id), s = st(e), tab = query().get("tab") === "allot" ? "allot" : "bid";
    const title = tab === "allot" ? "Allotment status" : "Bid status";
    if (s === "notfound") return shell("/ipo", title, "", `<div class="card2"><p class="empty2">IPO not found.</p></div>`, back());
    if (s !== "ok") return shell("/ipo", title, "", s === "loading" ? loading() : errorBox("applications"), back());
    const { ipo, bids, today } = e.d;
    const tabs = `<div class="chips" role="tablist" style="margin-bottom:14px"><a class="chipp" role="tab" aria-selected="${tab === "bid"}" aria-pressed="${tab === "bid"}" href="#/ipo/i/${esc(ipo.id)}/status">Bid status</a><a class="chipp" role="tab" aria-selected="${tab === "allot"}" aria-pressed="${tab === "allot"}" href="#/ipo/i/${esc(ipo.id)}/status?tab=allot">Allotment status</a></div>`;
    const counts = Object.entries(bids.reduce((a, b) => (a[b.status] = (a[b.status] || 0) + 1, a), {})).map(([k, n]) => `${BS[k]} ${n}`).join(" · ");
    let body;
    if (tab === "bid"){
      const rows = bids.map(b => `<tr><td class="mono">${esc(b.appNo)}</td><td class="w7">${esc(b.clientName)}</td><td class="mono">${esc(b.panMasked)}</td><td>${CAT[b.category]}</td><td class="r">${groupIndian(b.qty)}</td><td class="r">${b.cutoff ? "Cut-off" : "₹" + b.price}</td><td class="r">${inr(b.amount)}</td><td>${b.payMode === "upi" ? "UPI" : "ASBA"}</td><td>${bpill(b.status)}${b.exchMsg ? `<div class="tsub">${esc(b.exchMsg)}</div>` : ""}</td><td>${day(b.updatedAt)}</td><td>${EDITABLE.has(b.status) && ipo.canBid ? `<button class="btns" data-act="stModify" data-ipo="${esc(ipo.id)}" data-id="${esc(b.id)}">Modify</button>` : ""}</td></tr>`);
      body = tbl("Bid status", ["Application no.", "Investor", "PAN", "Category", ">Shares", ">Price", ">Amount", "Pay", "Status", "Updated", ""], rows, "No applications for this IPO yet.");
    } else {
      const live = bids.filter(b => !["cancelled", "rejected"].includes(b.status));
      const out = today >= ipo.allot;
      const rows = live.map(b => `<tr><td class="mono">${esc(b.appNo)}</td><td class="w7">${esc(b.clientName)}</td><td class="mono">${esc(b.panMasked)}</td><td class="r">${groupIndian(b.qty)}</td><td>${b.status === "allotted" ? bpill("allotted") : b.status === "not_allotted" ? bpill("not_allotted") : `<span class="pl b-wait">${out ? "Awaiting result" : "Allotment on " + esc(day(ipo.allot))}</span>`}</td><td class="r">${b.status === "allotted" ? groupIndian(b.allottedQty) : "—"}</td></tr>`);
      body = `<p class="note" style="margin-bottom:14px">Allotment ${out ? "was" : "is expected"} on ${day(ipo.allot)}; shares are credited to demat by ${day(ipo.list)} (listing day). Results show here once the registrar's data is in.</p>${tbl("Allotment status", ["Application no.", "Investor", "PAN", ">Applied", "Allotment", ">Allotted"], rows, "No applications for this IPO.")}`;
    }
    return shell("/ipo", title, `${esc(ipo.name)}${counts ? " · " + esc(counts) : ""}`, `${tabs}${body}`, `${back()}${ipo.canBid ? `<a class="btnq" href="#/ipo/i/${esc(ipo.id)}/bulk">${ic("users", 16)} Bulk apply</a>` : ""}`);
  }

  /* =====================================================================
     Add / edit client
     ===================================================================== */
  const CL_STEPS = ["Personal details", "Demat account", "Bank & UPI"];
  const CL_FIELDS = [["name", "pan", "dob", "mobile", "email", "familyGroup", "subBroker", "category"], ["dpType", "dpId", "dpClientId", "boId"], ["upi", "bankName", "bankAccount", "ifsc"]];
  function clientStepCheck(v, step, editing){
    const E = {};
    if (step === 0){
      if (!v.name.trim()) E.name = "Enter the investor name as on PAN.";
      if (!editing && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(v.pan.trim().toUpperCase())) E.pan = "PAN should be 5 letters, 4 digits, 1 letter (e.g. ABCDE1234F).";
      if (v.mobile && !/^(\+?91|0)?[6-9]\d{9}$/.test(v.mobile.replace(/[\s-]/g, ""))) E.mobile = "Enter a valid 10-digit mobile number.";
      if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.email)) E.email = "Enter a valid email address.";
    }
    if (step === 1){
      if (v.dpType === "NSDL"){ if (!/^IN\d{6}$/.test(v.dpId.trim().toUpperCase())) E.dpId = "NSDL DP ID looks like IN301234."; if (!/^\d{8}$/.test(v.dpClientId.trim())) E.dpClientId = "NSDL client ID is 8 digits."; }
      else if (!/^\d{16}$/.test(v.boId.replace(/\s/g, ""))) E.boId = "CDSL BO ID is 16 digits.";
    }
    if (step === 2){
      if (v.upi && !/^[a-zA-Z0-9.\-_]{2,64}@[a-zA-Z][a-zA-Z0-9]{1,64}$/.test(v.upi.trim())) E.upi = "UPI ID looks like name@bank.";
      if (v.bankAccount && !/^\d{6,18}$/.test(v.bankAccount.replace(/\s/g, ""))) E.bankAccount = "Account number is 6 to 18 digits.";
      if ((v.bankAccount || (editing && editing.hasBank)) && v.ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(v.ifsc.trim().toUpperCase())) E.ifsc = "IFSC looks like HDFC0001234.";
      if (v.bankAccount && !v.ifsc) E.ifsc = "Enter the IFSC for this account.";
      if (!v.upi.trim() && !v.bankAccount && !(editing && editing.hasBank)) E.upi = "Enter a UPI ID or a bank account, so applications can be paid.";
    }
    return E;
  }
  function clientScreen(editId){
    const ce = R.clients(), s = st(ce), C = I.cl;
    const title = editId ? "Edit client" : "Add client";
    if (s !== "ok") return shell("/ipo/clients", title, "", s === "loading" ? loading() : errorBox("your clients"));
    const { clients, groups } = ce.d;
    const editing = editId ? clients.find(c => c.id === editId) : null;
    if (editId && !editing) return shell("/ipo/clients", title, "", `<div class="card2"><p class="empty2">Client not found.</p></div>`, back("#/ipo/clients", "All clients"));
    if ((editId || null) !== C.loadedFor){
      C.loadedFor = editId || null; C.step = 0; C.err = {}; C.busy = false;
      C.v = editing ? { ...blankClient(), ...editing, boId: editing.dpType === "CDSL" ? editing.demat : "", dpId: editing.dpType === "NSDL" ? editing.dpId : "", dpClientId: editing.dpType === "NSDL" ? editing.dpClientId : "", bankAccount: "", dob: editing.dob || "" } : blankClient();
    }
    const v = C.v, E = C.err;
    const inp = (k, label, attrs = "", cls = "") => `<div><label class="flbl" for="cl-${k}">${label}</label><input id="cl-${k}" class="inp2 ${cls}" value="${esc(v[k])}" data-input="cl" data-k="${k}" ${attrs} ${fld(E, k)}>${fm(E, k)}</div>`;
    const stepper = `<ol class="wsteps three" aria-label="Steps">${CL_STEPS.map((l, i) => `<li class="${i < C.step ? "done" : i === C.step ? "cur" : ""}" ${i === C.step ? 'aria-current="step"' : ""}><button type="button" class="dotbtn" data-act="clGo" data-v="${i}" ${i > C.step ? "disabled" : ""}><span class="dot">${i < C.step ? ic("check", 14) : i + 1}</span><span>${l}</span></button></li>`).join("")}</ol>`;
    let body;
    if (C.step === 0) body = `<div class="frow">${inp("name", "Investor name (as on PAN)", 'autocomplete="off"')}${editing ? `<div><label class="flbl" for="cl-pan">PAN</label><input id="cl-pan" class="inp2" value="${esc(editing.pan)}" disabled><p class="hint">PAN can't be changed.</p></div>` : inp("pan", "PAN", 'maxlength="10" autocomplete="off" placeholder="ABCDE1234F"', "up")}${inp("dob", "Date of birth", 'type="date"')}</div>
      <div class="frow">${inp("mobile", "Mobile no.", 'inputmode="numeric" placeholder="98765 43210"')}${inp("email", "Email ID", 'type="email"')}</div>
      <div class="frow">${inp("familyGroup", "Family group", 'list="grp-list" placeholder="e.g. Shah Family"')}${inp("subBroker", "Sub-broker code", 'placeholder="Optional"', "up")}<div><label class="flbl" for="cl-category">Usual category</label><select id="cl-category" class="inp2" data-change="clSel" data-k="category">${Object.entries(CAT).map(([k, l]) => opt(k, l, v.category)).join("")}</select></div></div>
      <datalist id="grp-list">${groups.map(g => `<option value="${esc(g)}">`).join("")}</datalist>`;
    else if (C.step === 1) body = `<span class="flbl">Depository</span><div class="chips" role="group" aria-label="Depository">${["CDSL", "NSDL"].map(t => `<button type="button" class="chipp" aria-pressed="${v.dpType === t}" data-act="clDp" data-v="${t}">${t}</button>`).join("")}</div>
      ${v.dpType === "NSDL" ? `<div class="frow">${inp("dpId", "DP ID", 'placeholder="IN301234" maxlength="8"', "up")}${inp("dpClientId", "Client ID", 'inputmode="numeric" placeholder="8 digits" maxlength="8"')}</div><p class="hint">Both are on the client's NSDL demat statement or CML.</p>`
        : `<div class="frow">${inp("boId", "BO ID (16 digits)", 'inputmode="numeric" maxlength="19" placeholder="1208160012345678"')}</div><p class="hint">The 16-digit beneficiary owner ID from the client's CDSL CML.</p>`}`;
    else body = `<div class="frow">${inp("upi", "UPI ID", 'placeholder="name@okhdfc" autocomplete="off"')}</div><p class="hint">Used for applications up to ₹5 lakh. The client approves the mandate in their UPI app.</p>
      <h3 class="w8" style="font-size:14px;margin-top:16px">Bank account for ASBA <span class="w6" style="color:var(--muted);font-size:12px">· needed above ₹5 lakh or if there's no UPI</span></h3>
      <div class="frow">${inp("bankName", "Bank name")}${inp("bankAccount", "Account number", `inputmode="numeric" ${editing && editing.hasBank ? `placeholder="Saved: ${esc(editing.bankMasked)} (leave blank to keep)"` : ""}`)}${inp("ifsc", "IFSC", 'maxlength="11" placeholder="HDFC0001234"', "up")}</div>
      <div class="review"><h3 class="w8" style="font-size:14px;margin-bottom:8px">Check before saving</h3><dl class="dgrid">${[["Name", v.name], ["PAN", editing ? editing.pan : v.pan.toUpperCase()], ["Mobile", v.mobile || "—"], ["Family group", v.familyGroup || "—"], ["Demat", v.dpType === "NSDL" ? `NSDL ${v.dpId.toUpperCase()} ${v.dpClientId}` : `CDSL ${v.boId}`], ["Category", CAT[v.category]]].map(([l, x]) => `<div><dt>${l}</dt><dd>${esc(x)}</dd></div>`).join("")}</dl></div>`;
    const form = `<section class="card2 sec"><div class="row" style="justify-content:space-between;gap:12px"><h2>${editing ? `Edit ${esc(editing.name)}` : "New client"}</h2>${editing ? `<a class="btns" href="#/ipo/clients">Add a new client instead</a>` : ""}</div>${stepper}
      ${E._form ? `<p class="ferr" role="alert">${esc(E._form)}</p>` : ""}${body}
      <div class="btnrow">${C.step > 0 ? `<button class="btnq" data-act="clPrev">Back</button>` : "<span></span>"}${C.step < 2 ? `<button class="btnp" data-act="clNext">Next</button>` : `<button class="btnp" data-act="clSave" ${C.busy ? "disabled" : ""}>${C.busy ? spinner(true) : editing ? "Save changes" : "Save client"}</button>`}</div></section>`;
    const t = I.q.trim().toLowerCase();
    const list = clients.filter(c => !t || c.name.toLowerCase().includes(t) || c.pan.toLowerCase().includes(t) || (c.familyGroup || "").toLowerCase().includes(t));
    const rows = list.map(c => `<tr${c.id === editId ? ' class="sel"' : ""}><td class="w7">${esc(c.name)}</td><td class="mono">${esc(c.pan)}</td><td>${esc(c.familyGroup || "—")}</td><td class="mono">${esc(c.dpType)} ${esc(c.demat)}</td><td>${esc(c.upi || "—")}</td><td>${c.hasBank ? `${esc(c.bankName || "Bank")} ${esc(c.bankMasked)}` : "—"}</td><td class="r">${c.bids}</td><td><div class="row" style="gap:6px"><a class="btns" href="#/ipo/clients/${esc(c.id)}">Edit</a><button class="btns" data-act="clDel" data-id="${esc(c.id)}" data-v="${esc(c.name)}" aria-label="Remove ${esc(c.name)}">${ic("trash", 14)}</button></div></td></tr>`);
    const listCard = `<div class="row" style="justify-content:space-between;gap:12px;flex-wrap:wrap;margin:22px 0 10px"><h2 class="w8" style="font-size:16px">Your clients <span class="w6" style="color:var(--muted);font-size:13px">· ${clients.length}</span></h2><div class="row" style="gap:8px"><label class="sr" for="cl-q">Search clients</label><input id="cl-q" class="inp2" style="width:240px" placeholder="Search name, PAN or group" value="${esc(I.q)}" data-input="clQ" autocomplete="off"><a class="btnq" href="#/ipo/upload">${ic("file", 16)} Bulk upload</a></div></div>
      ${tbl("Your clients", ["Name", "PAN", "Family group", "Demat", "UPI ID", "Bank", ">Applications", ""], rows, clients.length ? "No clients match." : "No clients yet. Add one above or upload a list.")}`;
    return shell("/ipo/clients", title, "Your own investors, ready for single and bulk IPO applications", `${form}${listCard}`);
  }

  /* =====================================================================
     Client bulk upload
     ===================================================================== */
  function uploadScreen(){
    const U = I.up, r = U.res;
    const step1 = `<section class="card2 sec"><div class="row" style="gap:14px;align-items:flex-start;flex-wrap:wrap"><span class="num">1</span><div class="f1"><h2>Download the template</h2><p class="sub">Fill one row per client in Excel or Google Sheets, then save it as CSV.</p>
      <button class="btnq" style="margin-top:12px" data-act="upTemplate">${ic("file", 16)} Download template (CSV)</button>
      <details class="more"><summary>What goes in each column</summary><div style="margin-top:8px">${tbl("Columns", ["Column", "What to enter", "Required"], CSV_HELP.map(([c, w, r]) => `<tr><td class="mono">${esc(c)}</td><td style="white-space:normal">${esc(w)}</td><td>${esc(r)}</td></tr>`), "")}</div></details></div></div></section>`;
    const step2 = `<section class="card2 sec"><div class="row" style="gap:14px;align-items:flex-start;flex-wrap:wrap"><span class="num">2</span><div class="f1"><h2>Upload the file</h2><p class="sub">We check every row first. Nothing is saved until you confirm.</p>
      <label class="drop" for="up-file">${ic("inbox", 26)}<span class="w7">${U.name ? esc(U.name) : "Choose a CSV file"}</span><span class="hint">${U.name ? "Choose another file" : "Up to 2,000 clients per file"}</span></label><input id="up-file" type="file" accept=".csv,text/csv" class="sr" data-change="upFile">
      ${U.err ? `<p class="ferr" role="alert">${esc(U.err)}</p>` : ""}${U.busy ? `<p class="hint" style="margin-top:10px">${spinner()} Checking…</p>` : ""}</div></div></section>`;
    let step3 = "";
    if (r){
      const tag = { ok: ["Ready", "s-active"], added: ["Added", "s-paid"], exists: ["Already added", "s-ended"], error: ["Error", "s-rejected"] };
      const rows = r.rows.filter(x => !I.up.onlyErr || x.status === "error").map(x => `<tr><td class="r">${x.line}</td><td class="w7">${esc(x.name || "—")}</td><td class="mono">${esc(x.pan || "—")}</td><td><span class="pl ${tag[x.status][1]}">${tag[x.status][0]}</span></td><td style="white-space:normal" class="${x.status === "error" ? "neg" : ""}">${esc(x.errors.join(" "))}</td></tr>`);
      step3 = `<section class="card2 sec"><div class="row" style="gap:14px;align-items:flex-start;flex-wrap:wrap"><span class="num">3</span><div class="f1"><h2>${r.dryRun ? "Check and import" : "Done"}</h2>
        <div class="kpis" style="margin:12px 0">${(r.dryRun ? [["Ready to add", r.ready], ["Already in your list", r.existing], ["With errors", r.errors]] : [["Added", r.added], ["Already in your list", r.existing], ["Skipped (errors)", r.errors]]).map(([l, n]) => `<div class="card2 kpi"><span>${l}</span><b>${groupIndian(n)}</b></div>`).join("")}</div>
        ${r.errors ? `<label class="ck"><input type="checkbox" data-change="upOnlyErr" ${I.up.onlyErr ? "checked" : ""}> Show only rows with errors</label>` : ""}
        <div style="margin-top:10px;max-height:420px;overflow:auto" class="card2">${tbl("Upload check", [">Row", "Name", "PAN", "Result", "Details"], rows, "No rows.")}</div>
        <div class="btnrow">${r.dryRun ? `<span class="hint">${r.errors ? "Rows with errors are skipped. Fix them in the file and upload again any time." : ""}</span><button class="btnp" data-act="upImport" ${!r.ready || U.busy ? "disabled" : ""}>${U.busy ? spinner(true) : `Add ${groupIndian(r.ready)} client${r.ready === 1 ? "" : "s"}`}</button>` : `<button class="btnq" data-act="upReset">Upload another file</button><a class="btnp" href="#/ipo">Go to IPO dashboard</a>`}</div></div></div></section>`;
    }
    return shell("/ipo/upload", "Client bulk upload", "Add many clients at once from a CSV file", `<div class="stack">${step1}${step2}${step3}</div>`, `<a class="btnq" href="#/ipo/clients">${ic("users", 16)} Your clients</a>`);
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
  function download(name, text){
    const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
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
      const shown = clients.filter(c => !applied.has(c.id) && (!B.groups.length || B.groups.includes(c.familyGroup || "—")) && (!t || c.name.toLowerCase().includes(t) || c.pan.toLowerCase().includes(t)));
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
      const E = { ...clientStepCheck(A.c, 0, null), ...clientStepCheck(A.c, 1, null), ...clientStepCheck(A.c, 2, null) };
      A.err = E; if (Object.keys(E).length){ render(true); focusSoon("[aria-invalid=true]"); return; }
      A.step = 1; render();
    },
    async apSubmit(){
      const ipo = curIpo(); if (!ipo) return; const A = apState(ipo); if (A.busy) return;
      const picked = A.search && A.clientId ? clientsData().clients.find(c => c.id === A.clientId) : null;
      const chk = checkBid(ipo, A.b, picked || { upi: A.c.upi, hasBank: !!A.c.bankAccount });
      if (Object.keys(chk.E).length){ A.err = {}; render(true); focusSoon("[aria-invalid=true]"); return; }
      const bid = { category: A.b.category, qty: Number(A.b.qty), price: Number(A.b.price), cutoff: !!A.b.cutoff };
      const body = picked ? { ipoId: ipo.id, bids: [{ ...bid, clientId: picked.id }] } : { ipoId: ipo.id, client: { ...A.c, pan: A.c.pan.toUpperCase() }, bid };
      A.busy = true; A.err = {}; render(true);
      try {
        const r = await papi("/bids", { method: "POST", body });
        A.busy = false; const res = r.results[0];
        if (!res || !res.ok){ A.err = { ...(res && res.fields || {}), _form: res ? res.error : "Not placed." }; render(true); return; }
        A.done = { ...res.bid, clientName: res.clientName }; refresh(); render(); toast("Application placed.", 24);
      } catch (e){ A.busy = false; if (e.fields && !picked){ A.step = 0; A.err = { ...e.fields, _form: errMsg(e) }; } else A.err = { _form: errMsg(e) }; render(); }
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
    clGo(el){ I.cl.step = Number(el.dataset.v); I.cl.err = {}; render(); },
    clPrev(){ I.cl.step = Math.max(0, I.cl.step - 1); I.cl.err = {}; render(); },
    clDp(el){ I.cl.v.dpType = el.dataset.v; I.cl.err = {}; render(true); },
    clNext(){
      const C = I.cl, editing = C.loadedFor ? clientsData().clients.find(c => c.id === C.loadedFor) : null;
      const E = clientStepCheck(C.v, C.step, editing); C.err = E;
      if (Object.keys(E).length){ render(true); focusSoon("[aria-invalid=true]"); return; }
      C.step++; render(); focusSoon(`#cl-${CL_FIELDS[C.step][0]}`);
    },
    async clSave(){
      const C = I.cl; if (C.busy) return;
      const editing = C.loadedFor ? clientsData().clients.find(c => c.id === C.loadedFor) : null;
      for (let s = 0; s < 3; s++){ const E = clientStepCheck(C.v, s, editing); if (Object.keys(E).length){ C.step = s; C.err = E; render(); focusSoon("[aria-invalid=true]"); return; } }
      C.busy = true; render(true);
      const body = { ...C.v, pan: C.v.pan.toUpperCase() };
      try {
        if (editing) await papi(`/clients/${encodeURIComponent(editing.id)}`, { method: "PUT", body });
        else await papi("/clients", { method: "POST", body });
        C.busy = false; refresh(); C.loadedFor = "__reset"; toast(editing ? "Client updated." : `${C.v.name} added.`, 24);
        if (editing) location.hash = "#/ipo/clients"; else render();
      } catch (e){
        C.busy = false;
        if (e.fields){ C.err = e.fields; const s = CL_FIELDS.findIndex(fs => fs.some(f => e.fields[f])); if (s >= 0) C.step = s; } else C.err = { _form: errMsg(e) };
        render(); focusSoon("[aria-invalid=true]");
      }
    },
    clDel(el){
      confirmDlg(`Remove ${el.dataset.v}?`, "They're removed from your client list. Past applications stay in your records.", "Remove", async () => {
        try { await papi(`/clients/${encodeURIComponent(el.dataset.id)}`, { method: "DELETE", body: {} }); refresh(); if (I.cl.loadedFor === el.dataset.id) location.hash = "#/ipo/clients"; render(); toast("Client removed.", 24); }
        catch (e){ toast(errMsg(e), 24); }
      });
    },
    upTemplate(){ download("iposaathi-clients-template.csv", CSV_TEMPLATE); },
    async upImport(){
      const U = I.up; if (U.busy || !U.csv) return; U.busy = true; render(true);
      try { U.res = await papi("/clients/import", { method: "POST", body: { csv: U.csv, dryRun: false } }); U.busy = false; refresh(); render(); toast(`${U.res.added} client${U.res.added === 1 ? "" : "s"} added.`, 24); }
      catch (e){ U.busy = false; U.err = errMsg(e); render(); }
    },
    upReset(){ I.up = { name: "", csv: "", res: null, busy: false, err: "" }; render(); },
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
      for (const c of clients) if (!applied.has(c.id) && (!B.groups.length || B.groups.includes(c.familyGroup || "—")) && (!t || c.name.toLowerCase().includes(t) || c.pan.toLowerCase().includes(t))) B.sel[c.id] = el.checked;
      render(true);
    },
    bRow(el){ const ipo = curIpo(); if (!ipo) return; const B = bulkState(ipo), id = el.dataset.id, r = B.rows[id] = { ...(B.rows[id] || {}) }; r[el.dataset.k] = el.value; if (el.dataset.k === "category"){ if (!CUTOFF_OK.has(el.value)) r.cutoff = false; r.qty = String(defaultQty(ipo, el.value)); } B.sel[id] = true; render(true); },
    apSearch(el){ const ipo = curIpo(); if (!ipo) return; const A = apState(ipo); A.search = el.checked; A.clientId = ""; A.err = {}; render(true); },
    apGroup(el){ const ipo = curIpo(); if (!ipo) return; const A = apState(ipo); A.group = el.value; A.clientId = ""; render(true); },
    apClient(el){ const ipo = curIpo(); if (!ipo) return; const A = apState(ipo); A.clientId = el.value; A.err = {}; render(true); },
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
    clSel(el){ I.cl.v[el.dataset.k] = el.value; },
    upOnlyErr(el){ I.up.onlyErr = el.checked; render(true); },
    upFile(el){
      const f = el.files && el.files[0]; if (!f) return;
      const U = I.up; U.name = f.name; U.err = ""; U.res = null;
      if (f.size > 2 * 1024 * 1024){ U.err = "The file is larger than 2 MB. Split it into smaller files."; render(); return; }
      if (/\.xlsx?$/i.test(f.name)){ U.err = "That's an Excel file. In Excel use File › Save As › CSV, then upload the .csv file."; render(); return; }
      const rd = new FileReader();
      rd.onload = async () => {
        U.csv = String(rd.result || ""); U.busy = true; render();
        try { U.res = await papi("/clients/import", { method: "POST", body: { csv: U.csv, dryRun: true } }); U.busy = false; render(); }
        catch (e){ U.busy = false; U.err = (e.fields && e.fields.csv) || errMsg(e); render(); }
      };
      rd.onerror = () => { U.err = "Couldn't read that file."; render(); };
      rd.readAsText(f);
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
    if (k === "clQ"){ I.q = el.value; return render(true), true; }
    return false;
  }
  function onChange(el){ const k = el.dataset.change; if (CHANGE[k]){ CHANGE[k](el); return true; } return false; }

  return { screen, ACT, onInput, onChange };
}
