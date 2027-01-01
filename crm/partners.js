/* Back office — work item 15: Brokers, Offers (+ approvals), Applications, Rewards, Payouts, Reports.
   Additive module: crm.js asks pScreen() first for these routes and merges PACT / PFORMS.
   Same conventions as crm.js: hash routes, data-act / data-form / data-input, no inline handlers. */
import { esc, ic, groupIndian, fmtTs, fmtDate, spinner, toast, confirmDlg, OFFLINE_MSG } from "/js/kit.js";
import { UI, aapi, cache, ashell, aLoading, aError, st, rerender, setExtraNav } from "./core.js";

/* ---------------- state ---------------- */
const P = {
  route: "", err: {}, busy: false, draft: null,
  offerTab: "all", wiz: null, rFilter: "all", rAct: null, appFind: null, appForm: null,
  payKind: "customer", repFrom: "", repTo: "", moveFor: null,
};
const go = p => { location.hash = "#" + p; };
const focusSoon = sel => setTimeout(() => { const el = document.querySelector(sel); if (el) el.focus(); }, 0);
const errMsg = e => e && e.offline ? OFFLINE_MSG : (e && e.message) || "Something went wrong. Try again.";
const inr = n => (n < 0 ? "−₹" : "₹") + groupIndian(Math.abs(Number(n) || 0));
const ok = e => e && e.s === "ok" ? e.d : null;
const today = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const addDays = (s, n) => { const d = new Date(s + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const day = s => s ? fmtDate(String(s).slice(0, 10) + "T12:00:00Z") : "—";
const pill = (status, label) => `<span class="ps-pill st-${esc(status)}">${esc(label || String(status).replace(/_/g, " "))}</span>`;
const KIND = { customer: "Customers", commission: "Brokers", broker_customer: "Broker offer" };
const kind = k => `<span class="kd kd-${esc(k)}">${KIND[k] || esc(k)}</span>`;
const TRIG = { applied: "On apply", allotted: "On allotment" };
const CATS = [["retail", "Retail"], ["shni", "S-HNI"], ["bhni", "B-HNI"], ["employee", "Employee"], ["shareholder", "Shareholder"]];
const AUD = { direct: "Direct customers", all: "All customers", brokers: "Selected brokers" };
const field = (name, label, value, { type = "text", extra = "", flex = 1, help = "" } = {}) => {
  const e = P.err[name];
  return `<div style="flex:${flex};min-width:160px"><label class="alabel" for="p-${name}">${label}</label><input id="p-${name}" name="${name}" type="${type}" class="ainp" value="${esc(value ?? "")}" ${e ? `aria-invalid="true" aria-describedby="pe-${name}"` : ""} ${extra}>${e ? `<p class="aerr" id="pe-${name}">${esc(e)}</p>` : help ? `<p class="w5 muted" style="font-size:11.5px;margin-top:4px">${help}</p>` : ""}</div>`;
};
const table = (label, heads, rows, empty, minW = 760) => `<div class="acard ptw"><table class="pt" aria-label="${esc(label)}" style="min-width:${minW}px"><thead><tr>${heads.map(h => `<th${h.startsWith(">") ? ' class="r"' : ""}>${esc(h.replace(/^>/, ""))}</th>`).join("")}</tr></thead><tbody>${rows.join("") || `<tr><td colspan="${heads.length}"><p class="aempty" role="status">${empty}</p></td></tr>`}</tbody></table></div>`;
const formErrBanner = () => P.err._form ? `<div role="alert" class="w6" style="font-size:13px;color:var(--down);background:var(--downSoft);padding:12px;border-radius:10px;margin-bottom:16px">${esc(P.err._form)}</div>` : "";
function fail(e, map = {}){
  const f = {};
  if (e && e.fields) for (const [k, v] of Object.entries(e.fields)) f[map[k] || k] = String(v);
  P.err = Object.keys(f).length ? f : { _form: errMsg(e) };
  P.busy = false; rerender();
  focusSoon("[aria-invalid=true]");
  toast(Object.keys(f).length ? Object.values(f)[0] : errMsg(e), 96);
}
function downloadText(name, text, type = "text/csv"){
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const csvCell = v => { const s = v == null ? "" : String(v); const safe = /^[=+\-@]/.test(s) ? `'${s}` : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
const toCsv = rows => rows.map(r => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

/* ---------------- resources ---------------- */
const PR = {
  brokers: () => cache.need("p:brokers", () => aapi("/brokers")),
  requests: () => cache.need("p:reqs", () => aapi("/partner-requests")),
  request: id => cache.need("p:req:" + id, () => aapi(`/partner-requests/${encodeURIComponent(id)}`)),
  broker: id => cache.need("p:broker:" + id, () => aapi(`/brokers/${encodeURIComponent(id)}`)),
  offers: () => cache.need("p:offers", () => aapi("/offers")),
  offer: id => cache.need("p:offer:" + id, () => aapi(`/offers/${encodeURIComponent(id)}`)),
  ipos: () => cache.need("ipos:raw", () => aapi("/ipos")),
  apps: () => cache.need("p:apps", () => aapi("/applications")),
  rewards: f => cache.need("p:rewards:" + f, () => aapi(`/rewards${f && f !== "all" ? `?status=${encodeURIComponent(f)}` : ""}`)),
  payouts: () => cache.need("p:payouts", () => aapi("/payouts")),
  payout: id => cache.need("p:payout:" + id, () => aapi(`/payouts/${encodeURIComponent(id)}`)),
  reports: (a, b) => cache.need(`p:rep:${a}:${b}`, () => aapi(`/reports?from=${a}&to=${b}`)),
};
const clearP = (...keys) => { for (const k of keys) cache.clear(k); };
const iposList = () => { const d = ok(PR.ipos()); return d ? (Array.isArray(d) ? d : d.ipos || d.items || []) : []; };

/* ---------------- nav ---------------- */
const PN = [["/brokers", "Brokers", "briefcase"], ["/leaflets", "IPO leaflets", "megaphone"], ["/offers", "Offers", "gift"], ["/applications", "Applications", "file"], ["/rewards", "Rewards", "wallet"], ["/payouts", "Payouts", "banknote"], ["/reports", "Reports", "chart"]];
setExtraNav(sub => {
  if (UI.me && !cache.peek("p:offers")) PR.offers();   /* approvals badge on every page */
  const pend = (ok(cache.peek("p:offers")) || {}).pending || 0;
  if (UI.me){ if (cache.peek("p:reqs")) cache.refreshIfOlder("p:reqs", 60000); else PR.requests(); }
  const reqs = (ok(cache.peek("p:reqs")) || {}).pending || 0;
  return `<div class="navgrp" aria-hidden="true">Partners &amp; offers</div>${PN.map(([r, l, icn]) => `<a class="anav" href="#${r}" data-testid="admin-nav-${l}" ${sub.startsWith(r) ? 'aria-current="page"' : ""}>${ic(icn, 20)}<span>${l}</span>${r === "/offers" && pend ? `<span class="ncount" aria-label="${pend} waiting for approval">${pend}</span>` : ""}${r === "/brokers" && reqs ? `<span class="ncount" aria-label="${reqs} new partner request${reqs === 1 ? "" : "s"}">${reqs}</span>` : ""}</a>`).join("")}`;
});

/* =====================================================================
   Brokers
   ===================================================================== */
const REQ_ST = { pending: "Needs review", changes: "Waiting for applicant", rejected: "Rejected", approved: "Approved" };
const reqTabs = cur => { const n = (ok(cache.peek("p:reqs")) || {}).pending || 0; return `<nav class="afilter preqtabs" aria-label="Partners">${[["/brokers", "Partners"], ["/brokers/requests", `Requests${n ? ` (${n})` : ""}`]].map(([r, l]) => `<a href="#${r}" ${cur === r ? 'aria-current="page"' : ""}>${l}</a>`).join("")}</nav>`; };
function requestsScreen(){
  const e = PR.requests(), s = st(e), list = (ok(e) || {}).requests || [];
  const rows = list.map(r => `<tr><td><a href="#/brokers/requests/${esc(r.id)}">${esc(r.firm)}</a><div class="w5 muted" style="font-size:12px">${esc(r.name)}</div></td><td class="pmono">${esc(r.ref)}</td><td>${esc(r.bizType)}</td><td>${esc(r.city)}</td><td>${esc(fmtTs(r.submittedAt))}</td><td>${pill(r.status, REQ_ST[r.status])}</td><td><a class="pbtn3 preqopen" href="#/brokers/requests/${esc(r.id)}">${r.status === "pending" ? "Review" : "Open"}</a></td></tr>`);
  return ashell("/brokers", "Partner requests", `${reqTabs("/brokers/requests")}<p class="w5 muted" style="font-size:13px;margin-bottom:16px;max-width:640px">People who signed up at <b>/partner</b>. They can sign in to the partner portal only after you approve them.</p>${s === "loading" ? aLoading() : s === "error" ? aError("partner requests") : table("Partner requests", ["Applicant", "Request", "Type", "City", "Sent", "Status", ""], rows, "No requests yet. New sign-ups from the partner page appear here.")}`);
}
function requestScreen(id){
  const e = PR.request(id), s = st(e);
  if (s !== "ok") return ashell("/brokers", "Partner request", s === "loading" ? aLoading("form") : s === "notfound" ? `<div class="acard"><p class="aempty">Request not found.</p></div>` : aError("this request"));
  const r = e.d.request, d = P.draft && P.draft._id === id ? P.draft : {}, done = r.status === "approved", act = P.reqAct;
  const wa = t => `https://wa.me/91${r.phone}?text=${encodeURIComponent(t)}`;
  const kv = rows => `<dl class="preqkv">${rows.map(([a, b]) => `<div><dt>${a}</dt><dd>${esc(b || "Not given")}</dd></div>`).join("")}</dl>`;
  const head = `<div class="row" style="gap:12px;flex-wrap:wrap;margin-bottom:16px"><a class="pbtn2" href="#/brokers/requests">${ic("back", 16)} All requests</a>${pill(r.status, REQ_ST[r.status])}<span class="w6 muted" style="font-size:13px">${esc(r.ref)}, sent ${esc(fmtTs(r.submittedAt))}${r.rev > 1 ? `, corrected ${r.rev - 1} time${r.rev > 2 ? "s" : ""}` : ""}</span></div>`;
  const warn = done ? "" : `${r.phoneVerified ? "" : `<p class="pwarn" style="margin-bottom:12px"><b>This mobile number is not proven.</b> SMS is not set up, so the code was shown on screen. Call ${esc(r.phone)} and confirm it is really them before you approve.</p>`}${r.matches.map(m => `<p class="pwarn" style="margin-bottom:12px">Same ${esc(m.on.join(" and "))} as an existing partner: <a href="#/brokers/${esc(m.id)}"><b>${esc(m.firm)} (${esc(m.code)})</b></a></p>`).join("")}`;
  const info = `<section class="acard psec"><h2>Business</h2>${kv([["Name", r.firm], ["Type", r.bizType], ["Contact person", r.name], ["Email", r.email]])}<div class="pinline" style="margin-top:16px"><b class="pmono" style="font-size:15px">+91 ${esc(r.phone)}</b><a class="pbtn3 preqopen" href="tel:+91${esc(r.phone)}">${ic("phone", 14)} Call</a><a class="pbtn3 preqopen" href="${esc(wa(done ? `Your IPO Saathi partner account is approved. Your partner code is ${r.brokerCode}. Sign in with this mobile number: ${location.origin}/partner` : `Hello ${r.name}, this is the IPO Saathi team about your partner request ${r.ref}.`))}" target="_blank" rel="noopener">${ic("share", 14)} WhatsApp</a></div></section>
    <section class="acard psec"><h2>Registration and tax</h2>${kv([["SEBI / AP registration no.", r.regNo], ["PAN", r.panMasked], ["GSTIN", r.gstin]])}</section>
    <section class="acard psec"><h2>Address and bank</h2>${kv([["Address", [r.addr, r.landmark, r.city, r.state, r.pincode].filter(Boolean).join(", ")], ["Bank", r.bankAccMasked ? [r.bankName, r.bankAccMasked, r.ifsc].filter(Boolean).join(" · ") : ""]])}</section>`;
  const last = r.note ? `<p class="pinfo" style="margin-bottom:14px"><b>${r.status === "rejected" ? "Reason you gave" : "Your last message"}:</b> ${esc(r.note)}</p>` : "";
  const side = done ? `<section class="acard psec"><h2>Approved</h2><p class="psub">Partner code ${esc(r.brokerCode)}. ${esc(r.decidedBy)}, ${esc(fmtTs(r.decidedAt))}. They can now sign in. Let them know with the WhatsApp button.</p><a class="abtn" style="height:42px;font-size:14px" href="#/brokers/${esc(r.brokerId)}">Open partner</a></section>`
    : `<section class="acard psec"><h2>Your decision</h2>${last}${formErrBanner()}${act ? `<form data-form="pReqNote" data-id="${esc(id)}" data-v="${act}" novalidate><label class="alabel12" for="p-note">${act === "reject" ? "Why is it rejected?" : "What should they correct?"}</label><textarea id="p-note" name="note" class="ainp" maxlength="400" ${P.err.note ? 'aria-invalid="true" aria-describedby="pe-note"' : ""}>${esc(d.note || "")}</textarea>${P.err.note ? `<p class="aerr" id="pe-note">${esc(P.err.note)}</p>` : `<p class="w5 muted" style="font-size:12px;margin-top:4px">The applicant sees this message.</p>`}<div class="row" style="gap:10px;margin-top:14px"><button class="${act === "reject" ? "pbtnd" : "abtn"}" style="height:42px;font-size:14px" ${P.busy ? "disabled" : ""}>${P.busy ? spinner() : act === "reject" ? "Reject request" : "Send back"}</button><button type="button" class="pbtn2" data-act="pReqAct" data-v="">Cancel</button></div></form>`
      : `<form data-form="pReqOk" data-id="${esc(id)}" novalidate>${field("code", "Partner code (optional)", d.code, { extra: 'maxlength="10" style="text-transform:uppercase" autocomplete="off"', help: "Leave blank to make one from the name." })}<button class="abtn" style="width:100%;margin-top:14px" ${P.busy ? "disabled" : ""}>${P.busy ? spinner(true) : "Approve partner"}</button></form><div class="preqmore"><button class="pbtn2" data-act="pReqAct" data-v="changes">Send back</button>${r.status === "rejected" ? "" : `<button class="pbtnd" data-act="pReqAct" data-v="reject">Reject</button>`}</div>`}</section>`;
  return ashell("/brokers", r.firm, `${head}<div class="preq"><div>${warn}${info}</div><aside>${side}</aside></div>`);
}
async function decide(id, body){
  if (P.busy) return;
  const r = ok(cache.peek("p:req:" + id)); if (!r) return;
  P.busy = true; P.err = {}; rerender();
  try { const out = await aapi(`/partner-requests/${encodeURIComponent(id)}/decision`, { method: "POST", body: { ...body, rev: r.request.rev } });
    P.busy = false; P.draft = null; P.reqAct = null; clearP("p:reqs", "p:brokers"); cache.clear("audit"); cache.set("p:req:" + id, out); rerender();
    toast({ approve: `Approved. Partner code ${out.request.brokerCode}`, changes: "Sent back to the applicant.", reject: "Request rejected." }[body.action], 96); }
  catch (e){ if (e.status === 409 && !e.fields){ clearP("p:req:" + id, "p:reqs"); } fail(e); }
}

function brokersScreen(){
  const e = PR.brokers(), s = st(e), list = (ok(e) || {}).brokers || [];
  const act = list.filter(b => b.status === "active").length, cust = list.reduce((a, b) => a + b.customers, 0), due = list.reduce((a, b) => a + b.due, 0);
  const kpis = s === "ok" ? `<div class="pk"><div class="acard"><span>Active brokers</span><b>${act}</b><span>${list.length - act} suspended</span></div><div class="acard"><span>Broker customers</span><b>${groupIndian(cust)}</b><span>Linked by code, link or admin</span></div><div class="acard"><span>Commission due</span><b>${inr(due)}</b><span>Confirmed, not yet in a payout</span></div></div>` : "";
  const rows = list.map(b => `<tr><td><a href="#/brokers/${esc(b.id)}" data-testid="broker-row-${esc(b.code)}">${esc(b.firm)}</a><div class="w5 muted" style="font-size:12px">${esc(b.name)}${b.city ? ` · ${esc(b.city)}` : ""}</div></td><td class="pmono">${esc(b.code)}</td><td>${pill(b.status)}</td><td><a href="#/brokers/${esc(b.id)}/profile">${b.profilePct ?? 0}%</a></td><td class="r">${groupIndian(b.customers)}</td><td class="r">${groupIndian(b.active)}</td><td class="r">${groupIndian(b.applications)}</td><td class="r">${groupIndian(b.allotments)}</td><td class="r">${inr(b.due)}</td></tr>`);
  const body = s === "loading" ? aLoading() : s === "error" ? aError("brokers") : table("Brokers", ["Broker", "Code", "Status", "Profile", ">Customers", ">Active 30d", ">Applications", ">Allotments", ">Due"], rows, "No brokers yet. Press “Add broker” to create the first one.");
  return ashell("/brokers", "Brokers", `${reqTabs("/brokers")}<div class="row" style="justify-content:space-between;margin-bottom:16px;gap:12px;flex-wrap:wrap"><p class="w5 muted" style="font-size:13px;max-width:640px">Brokers sign in at <b>/partner</b> with their mobile and a one-time code. Customers join a broker with the broker's code or link.</p><a class="abtn" href="#/brokers/new" data-testid="add-broker" style="height:42px;padding:0 16px;font-size:14px">${ic("plus", 18, "#fff", 2.4)}Add broker</a></div>${kpis}${body}`);
}

function brokerScreen(id){
  const isNew = id === "new";
  let b = null, customers = [];
  if (!isNew){
    const e = PR.broker(id), s = st(e);
    if (s === "loading") return ashell("/brokers", "Broker", aLoading("form"));
    if (s === "error") return ashell("/brokers", "Broker", aError("this broker"));
    if (s === "notfound") return ashell("/brokers", "Broker", `<div class="acard"><p class="aempty">Broker not found.</p></div>`);
    b = e.d.broker; customers = e.d.customers || [];
  }
  const d = P.draft && P.draft._id === id ? P.draft : (b ? { ...b, phone: "", pan: "", bankAcc: "" } : { status: "active" });
  const link = b ? `${location.origin}/b/${b.code}` : "";
  const form = `<form data-form="pBroker" data-id="${esc(id)}" novalidate>${formErrBanner()}
    <section class="acard psec"><h2>Firm &amp; contact</h2><p class="psub">${isNew ? "The mobile number is how the broker signs in to the partner portal." : `Leave mobile, PAN or account blank to keep what is saved (${esc(b.phoneMasked)}).`}</p>
      <div class="arow">${field("firm", "Firm name", d.firm)}${field("name", "Contact person", d.name)}${field("city", "City", d.city)}</div>
      <div class="arow">${field("phone", isNew ? "Mobile (signs in with OTP)" : "Mobile (blank = keep)", d.phone, { type: "tel", extra: 'data-mobile inputmode="numeric" autocomplete="off"' })}${field("email", "Email", d.email, { type: "email" })}${field("regNo", "SEBI / AP registration no.", d.regNo)}</div></section>
    <section class="acard psec"><h2>Tax &amp; bank (for payouts)</h2><p class="psub">PAN and account number are stored encrypted and shown masked everywhere${b ? ` · saved: ${esc(b.panMasked || "no PAN")} · ${esc(b.bankAccMasked || "no account")}` : ""}.</p>
      <div class="arow">${field("pan", "PAN", d.pan, { extra: 'maxlength="10" autocomplete="off"' })}${field("gstin", "GSTIN (optional)", d.gstin, { extra: 'maxlength="15"' })}</div>
      <div class="arow">${field("bankName", "Bank name", d.bankName)}${field("bankAcc", "Account number", d.bankAcc, { extra: 'inputmode="numeric" autocomplete="off"' })}${field("ifsc", "IFSC", d.ifsc, { extra: 'maxlength="11"' })}${field("upi", "UPI ID (optional)", d.upi)}</div></section>
    <section class="acard psec"><h2>Code &amp; status</h2>
      <div class="arow">${field("code", "Broker code", d.code, { help: isNew ? "Leave blank to make one from the firm name (e.g. SHRM24)." : `Link: ${esc(link)}`, extra: 'maxlength="10" style="text-transform:uppercase"' })}
      <div style="flex:1;min-width:160px"><label class="alabel" for="p-status">Status</label><select id="p-status" name="status" class="ainp">${["active", "suspended"].map(v => `<option value="${v}" ${d.status === v ? "selected" : ""}>${v === "active" ? "Active" : "Suspended (cannot sign in)"}</option>`).join("")}</select></div></div></section>
    <div class="row" style="gap:12px"><button class="abtn" ${P.busy ? "disabled" : ""} data-testid="save-broker">${P.busy ? spinner(true) : isNew ? "Create broker" : "Save changes"}</button><a class="pbtn2" href="#/brokers">Cancel</a></div></form>`;
  const share = b ? `<section class="acard psec"><h2>Profile and branding</h2><p class="psub">Logo, leaflet name, address and nominee. ${b.profilePct ?? 0}% complete. The partner can fill this too.</p><a class="pbtn2" href="#/brokers/${esc(b.id)}/profile">Open profile</a></section><section class="acard psec"><h2>Share with the broker</h2><p class="psub">Customers who open this link and sign in within ${7} days are linked to ${esc(b.firm)}.</p>
    <div class="pinline"><code class="pmono acard" style="padding:9px 12px">${esc(link)}</code><button class="pbtn3" data-act="pCopy" data-v="${esc(link)}">${ic("copy", 14)} Copy link</button><button class="pbtn3" data-act="pCopy" data-v="${esc(b.code)}">Copy code</button></div>
    <div class="pk" style="margin:16px 0 0">${[["Customers", b.customers], ["Active 30d", b.active], ["Applications", b.applications], ["Allotments", b.allotments], ["Due", inr(b.due)], ["Paid", inr(b.paid)]].map(([l, v]) => `<div class="acard" style="min-width:120px"><span>${l}</span><b>${typeof v === "number" ? groupIndian(v) : v}</b></div>`).join("")}</div></section>` : "";
  const brokers = (ok(cache.peek("p:brokers")) || {}).brokers || [];
  const custRows = customers.map(c => `<tr><td>${esc(c.phoneMasked)}</td><td>${day(c.linkedAt)}</td><td>${esc(c.source)}</td><td>${c.lastSeen ? esc(fmtTs(c.lastSeen)) : "—"}</td><td class="r">${c.applications}</td><td class="r">${c.allotments}</td><td>${P.moveFor === c.id
      ? `<form class="pinline" data-form="pMove" data-id="${esc(c.id)}" data-broker="${esc(id)}"><label class="sr" for="mv-b">Move to</label><select id="mv-b" name="brokerId" class="ainp prow-sel"><option value="">Direct (no broker)</option>${brokers.filter(x => x.id !== id).map(x => `<option value="${esc(x.id)}">${esc(x.firm)} (${esc(x.code)})</option>`).join("")}</select><label class="sr" for="mv-r">Reason</label><input id="mv-r" name="reason" class="ainp" placeholder="Reason (required)" style="width:200px"><button class="pbtn3">Move</button><button type="button" class="pbtn3" data-act="pMoveOff">Cancel</button></form>`
      : `<button class="pbtn3" data-act="pMoveFor" data-id="${esc(c.id)}">Move…</button>`}</td></tr>`);
  const custTable = b ? `<h2 class="asec" style="margin-top:8px">Customers (${customers.length})</h2>${table("Broker customers", ["Customer", "Linked", "Via", "Last active", ">Applications", ">Allotments", "Move"], custRows, "No customers yet. Share the link or code.", 880)}` : "";
  if (b && !cache.peek("p:brokers")) PR.brokers();
  return ashell("/brokers", isNew ? "Add broker" : b.firm, `${share}${form}<div style="height:24px"></div>${custTable}`);
}

/* =====================================================================
   Offers
   ===================================================================== */
function offersScreen(){
  const e = PR.offers(), s = st(e), all = (ok(e) || {}).offers || [];
  const tabs = [["all", "All"], ["live", "Live"], ["pending", "Waiting for approval"], ["draft", "Drafts"], ["ended", "Ended"]];
  const rowsOf = P.offerTab === "all" ? all : all.filter(o => P.offerTab === "ended" ? ["ended", "rejected", "paused"].includes(o.status) : o.status === P.offerTab);
  const cap = o => o.budget ? `${inr(o.committed)} / ${inr(o.budget)}<div class="pbar" style="margin-top:4px"><i style="width:${Math.min(100, Math.round(o.committed / o.budget * 100))}%"></i></div>` : `${inr(o.committed)} <span class="muted">· no cap</span>`;
  const rows = rowsOf.map(o => `<tr><td><a href="#/offers/${esc(o.id)}">${esc(o.title)}</a>${o.broker ? `<div class="w5 muted" style="font-size:12px">by ${esc(o.broker.firm)}</div>` : ""}</td><td>${kind(o.kind)}</td><td>${o.kind === "broker_customer" ? "Their customers" : o.kind === "commission" ? (o.audience === "all" ? "All brokers" : `${o.brokerIds.length} broker(s)`) : esc(AUD[o.audience])}</td><td>${esc(o.ipoName || "Any IPO")}</td><td>${TRIG[o.trigger]}</td><td class="r">${inr(o.amount)}</td><td>${pill(o.status, o.status === "pending" ? "Needs approval" : null)}</td><td class="r">${groupIndian(o.rewards)}</td><td class="r">${cap(o)}</td></tr>`);
  const pend = all.filter(o => o.status === "pending");
  const approvals = pend.length ? `<h2 class="asec">Waiting for your approval</h2><div class="pgrid2" style="margin-bottom:20px">${pend.map(o => `<div class="acard psec" style="margin:0"><div class="row" style="justify-content:space-between;gap:8px">${kind("broker_customer")}<span class="w6 muted" style="font-size:12px">${esc(o.broker ? `${o.broker.firm} (${o.broker.code})` : "")} · sent ${esc(day(o.createdAt))}</span></div>
      <h3 class="w8" style="font-size:16px;margin:10px 0 4px">${esc(o.title)}</h3><p class="w6 muted" style="font-size:13px">${inr(o.amount)} ${TRIG[o.trigger].toLowerCase()} · ${esc(o.ipoName || "any IPO")} · ${day(o.startsOn)} – ${day(o.endsOn)}${o.budget ? ` · cap ${inr(o.budget)}` : ""}</p>
      ${o.terms ? `<p class="w5" style="font-size:13px;margin-top:8px">“${esc(o.terms)}”</p>` : ""}
      ${o.trigger === "applied" ? `<p class="pwarn" style="margin-top:10px">Pays on apply: check the wording against SEBI incentive rules before approving.</p>` : ""}
      <p class="pinfo" style="margin-top:10px">Paid by the broker: the cost is taken from their commission in the next broker payout.</p>
      <form data-form="pApprove" data-id="${esc(o.id)}" novalidate style="margin-top:12px"><label class="alabel" for="ar-${esc(o.id)}">Reason (needed to reject)</label><input id="ar-${esc(o.id)}" name="reason" class="ainp">
      <div class="row" style="gap:10px;margin-top:10px"><button class="abtn" style="height:40px;font-size:13px" name="action" value="approve" data-testid="approve-offer">Approve</button><button class="pbtnd" name="action" value="reject">Reject</button></div></form></div>`).join("")}</div>` : "";
  const body = s === "loading" ? aLoading() : s === "error" ? aError("offers") : `${approvals}<div class="row" style="gap:12px;margin-bottom:16px;flex-wrap:wrap"><div class="afilter" role="group" aria-label="Offer status">${tabs.map(([k, l]) => `<button aria-pressed="${P.offerTab === k}" data-act="pOfferTab" data-v="${k}">${l}${k === "pending" && pend.length ? ` (${pend.length})` : ""}</button>`).join("")}</div></div>${table("Offers", ["Offer", "Earns", "Audience", "IPO", "When", ">Amount", "Status", ">Rewards", ">Spend / cap"], rows, all.length ? "No offers in this view." : "No offers yet. Press “New offer”.", 1000)}`;
  return ashell("/offers", "Offers", `<div class="row" style="justify-content:space-between;margin-bottom:16px;gap:12px;flex-wrap:wrap"><p class="w5 muted" style="font-size:13px;max-width:640px">Rewards are earned only from bids placed in IPO Saathi. One reward per PAN per IPO per offer.</p><a class="abtn" href="#/offers/new" data-testid="new-offer" style="height:42px;padding:0 16px;font-size:14px">${ic("plus", 18, "#fff", 2.4)}New offer</a></div>${body}`);
}

const WIZ0 = () => ({ step: 1, kind: "customer", audience: "direct", brokerIds: [], ipoId: "", trigger: "allotted", amount: 50, budget: "", maxRewards: "", categories: [], minLots: 1, newDays: "", startsOn: today(), endsOn: addDays(today(), 30), title: "", terms: "One reward per PAN. Bid must be placed in IPO Saathi. Credited after the event is confirmed. Not investment advice.", name: "" });
function readWizard(){
  const f = document.querySelector("[data-form=pWizard]"); if (!f) return;
  const W = P.wiz; const v = n => { const el = f.elements.namedItem(n); return el ? el.value : undefined; };
  for (const k of ["ipoId", "amount", "budget", "maxRewards", "minLots", "newDays", "startsOn", "endsOn", "title", "terms", "name"]) { const x = v(k); if (x !== undefined) W[k] = x; }
  if (f.querySelector("[name=brokerIds]")) W.brokerIds = [...f.querySelectorAll("[name=brokerIds]:checked")].map(x => x.value);
  if (f.querySelector("[name=cat]")) W.categories = [...f.querySelectorAll("[name=cat]:checked")].map(x => x.value);
}
function wizardScreen(){
  if (!P.wiz) P.wiz = WIZ0();
  const W = P.wiz, ipos = iposList().filter(i => i.status === "open" || i.status === "upcoming"), brokers = ((ok(PR.brokers()) || {}).brokers || []).filter(b => b.status === "active");
  const steps = ["Who earns", "Audience & IPO", "Amount & limits", "Dates & terms"];
  const stepper = `<ol class="psteps" style="list-style:none">${steps.map((l, n) => `<li class="pstep ${n + 1 < W.step ? "done" : ""}" ${n + 1 === W.step ? 'aria-current="step"' : ""}><i>${n + 1 < W.step ? "✓" : n + 1}</i>${l}</li>`).join("")}</ol>`;
  const choice = (act, cur, opts) => `<div class="pchoice" role="group">${opts.map(([v, l, sub]) => `<button type="button" aria-pressed="${cur === v}" data-act="${act}" data-v="${v}"><b>${l}</b>${sub ? `<span>${sub}</span>` : ""}</button>`).join("")}</div>`;
  const ipoName = W.ipoId ? (iposList().find(i => i.id === W.ipoId) || {}).name || "the IPO" : "any IPO open during the offer";
  const title = W.title || (W.kind === "commission" ? `₹${W.amount} per customer ${W.trigger === "applied" ? "application" : "allotment"}` : `Earn ₹${W.amount} ${W.trigger === "applied" ? "when you apply" : "if allotted"}`);
  let inner = "";
  if (W.step === 1) inner = `<h2 class="asec">Who earns the reward?</h2>${choice("pWiz", W.kind, [["customer", "Customers", "Your reward to investors who bid in the app"], ["commission", "Brokers", "Commission for their customers' bids or allotments"]])}`;
  if (W.step === 2) inner = `<h2 class="asec">${W.kind === "commission" ? "Which brokers?" : "Which customers?"}</h2>
    ${choice("pWizAud", W.audience, W.kind === "commission" ? [["all", "All brokers", ""], ["brokers", "Selected brokers", ""]] : [["direct", "Direct customers", "Default: customers without a broker"], ["all", "All customers", "Including brokers' customers"], ["brokers", "Customers of selected brokers", ""]])}
    ${W.audience === "brokers" ? `<fieldset style="border:0;margin-top:14px"><legend class="alabel">Brokers</legend><div class="pinline">${brokers.map(b => `<label class="achip row" style="gap:6px;display:inline-flex;align-items:center"><input type="checkbox" name="brokerIds" value="${esc(b.id)}" ${W.brokerIds.includes(b.id) ? "checked" : ""}>${esc(b.firm)} (${esc(b.code)})</label>`).join("") || `<span class="muted">No active brokers yet.</span>`}</div>${P.err.brokerIds ? `<p class="aerr">${esc(P.err.brokerIds)}</p>` : ""}</fieldset>` : ""}
    <div class="arow" style="margin-top:16px"><div style="flex:2;min-width:240px"><label class="alabel" for="p-ipoId">IPO</label><select id="p-ipoId" name="ipoId" class="ainp"><option value="">Any IPO open during the offer dates</option>${ipos.map(i => `<option value="${esc(i.id)}" ${W.ipoId === i.id ? "selected" : ""}>${esc(i.name)} · ${esc(i.status)}</option>`).join("")}</select></div></div>
    <h2 class="asec" style="margin-top:16px">Reward when the customer…</h2>${choice("pWizTrig", W.trigger, [["allotted", "Gets allotment", "Safer default"], ["applied", "Applies", "Valid bid with UPI mandate approved"]])}
    ${W.trigger === "applied" ? `<p class="pwarn" style="margin-top:12px">Rewards for applying need your lawyer's OK on wording before launch (SEBI incentive rules). “On allotment” is the safer default.</p>` : ""}`;
  if (W.step === 3) inner = `<div class="arow">${field("amount", "Amount per reward (₹)", W.amount, { type: "number", extra: 'min="1" step="1"' })}${field("budget", "Budget cap (₹, optional)", W.budget, { type: "number", extra: 'min="1" step="1"' })}${field("maxRewards", "Max rewards (optional)", W.maxRewards, { type: "number", extra: 'min="1" step="1"' })}</div>
    <fieldset style="border:0;margin-top:10px"><legend class="alabel">Investor category (none = all)</legend><div class="pinline">${CATS.map(([v, l]) => `<label class="achip row" style="gap:6px;display:inline-flex;align-items:center"><input type="checkbox" name="cat" value="${v}" ${W.categories.includes(v) ? "checked" : ""}>${l}</label>`).join("")}</div></fieldset>
    <div class="arow" style="margin-top:8px">${field("minLots", "Minimum lots", W.minLots, { type: "number", extra: 'min="1" step="1"' })}${field("newDays", "Only customers who joined within (days, optional)", W.newDays, { type: "number", extra: 'min="1" step="1"' })}</div>
    <p class="w6 muted" style="font-size:12px;margin-top:8px">${W.budget && W.amount ? `Up to ${groupIndian(Math.floor(W.budget / W.amount))} rewards · ` : ""}one per PAN per IPO. When the budget runs out the offer stops by itself.</p>`;
  if (W.step === 4) inner = `<div class="arow">${field("startsOn", "Starts", W.startsOn, { type: "date" })}${field("endsOn", "Ends", W.endsOn, { type: "date" })}</div>
    <div class="arow">${field("title", W.kind === "commission" ? "Title brokers see" : "Customer-facing title", W.title, { extra: `maxlength="80" placeholder="${esc(title)}"` })}${field("name", "Internal name (optional)", W.name, { extra: 'maxlength="80"' })}</div>
    <div><label class="alabel" for="p-terms">Terms shown to customers</label><textarea id="p-terms" name="terms" class="ainp" maxlength="600">${esc(W.terms)}</textarea></div>
    <h2 class="asec" style="margin-top:16px">Preview</h2><div class="pprev">${ic("gift", 26, "#fff")}<div><b>${esc(title)}</b><br><span>${esc(ipoName)} · until ${esc(day(W.endsOn))}</span></div></div>`;
  const nav = `<div class="row" style="gap:12px;margin-top:20px">${W.step > 1 ? `<button type="button" class="pbtn2" data-act="pWizBack">Back</button>` : `<a class="pbtn2" href="#/offers">Cancel</a>`}<span style="flex:1"></span>${W.step < 4 ? `<button class="abtn" data-testid="wiz-next">Next</button>` : `<button type="button" class="pbtn2" data-act="pWizDraft" ${P.busy ? "disabled" : ""}>Save as draft</button><button class="abtn" data-testid="wiz-create" ${P.busy ? "disabled" : ""}>${P.busy ? spinner(true) : "Make offer live"}</button>`}</div>`;
  return ashell("/offers", "New offer", `<form data-form="pWizard" novalidate class="acard psec" style="max-width:860px">${formErrBanner()}${stepper}${inner}${nav}</form>`);
}

function offerScreen(id){
  const e = PR.offer(id), s = st(e);
  if (s === "loading") return ashell("/offers", "Offer", aLoading("form"));
  if (s !== "ok") return ashell("/offers", "Offer", s === "notfound" ? `<div class="acard"><p class="aempty">Offer not found.</p></div>` : aError("this offer"));
  const o = e.d.offer, d = P.draft && P.draft._id === id ? P.draft : o;
  const act = (a, l, cls = "pbtn2") => `<button class="${cls}" data-act="pOfferStatus" data-id="${esc(id)}" data-v="${a}">${l}</button>`;
  const actions = { draft: [act("publish", "Make live"), act("end", "Discard", "pbtnd")], pending: [], live: [act("pause", "Pause"), act("end", "End now", "pbtnd")], paused: [act("resume", "Resume"), act("end", "End now", "pbtnd")] }[o.rawStatus] || [];
  const facts = [["Earns", KIND[o.kind]], ["Audience", o.kind === "broker_customer" ? `${o.broker.firm}'s customers` : o.kind === "commission" ? (o.audience === "all" ? "All brokers" : `${o.brokerIds.length} selected broker(s)`) : AUD[o.audience]], ["IPO", o.ipoName || "Any IPO"], ["When", TRIG[o.trigger]], ["Amount", inr(o.amount)], ["Categories", o.categories.length ? o.categories.map(c => (CATS.find(x => x[0] === c) || [c, c])[1]).join(", ") : "All"], ["Min lots", o.minLots], ["Dates", `${day(o.startsOn)} – ${day(o.endsOn)}`], ["Rewards", `${groupIndian(o.rewards)} · ${o.notEligible} not eligible`], ["Committed", `${inr(o.committed)}${o.budget ? ` of ${inr(o.budget)}` : ""}`], ["Paid", inr(o.paid)]];
  const editable = !["ended", "rejected"].includes(o.status);
  const locked = !["draft", "pending"].includes(o.rawStatus);
  const form = editable ? `<form data-form="pOfferEdit" data-id="${esc(id)}" class="acard psec" novalidate>${formErrBanner()}<h2>Edit</h2><p class="psub">${locked ? "Live offers keep their amount, trigger and audience so earned rewards never change. You can change the title, terms, extend the end date or raise the caps." : "Everything can change until the offer goes live."}</p>
    <div class="arow">${field("title", "Title", d.title, { extra: 'maxlength="80"' })}${field("endsOn", "Ends", d.endsOn, { type: "date" })}${field("budget", "Budget cap (₹)", d.budget ?? "", { type: "number" })}${field("maxRewards", "Max rewards", d.maxRewards ?? "", { type: "number" })}</div>
    <div><label class="alabel" for="p-terms">Terms</label><textarea id="p-terms" name="terms" class="ainp" maxlength="600">${esc(d.terms)}</textarea></div>
    <button class="abtn" style="margin-top:14px;height:42px" ${P.busy ? "disabled" : ""}>${P.busy ? spinner(true) : "Save"}</button></form>` : "";
  return ashell("/offers", o.title, `<div class="row" style="gap:10px;margin-bottom:16px;flex-wrap:wrap">${kind(o.kind)}${pill(o.status)}${o.rejectReason ? `<span class="w6 muted" style="font-size:13px">Rejected: ${esc(o.rejectReason)}</span>` : ""}<span style="flex:1"></span>${actions.join("")}<a class="pbtn2" href="#/rewards">Rewards</a></div>
    <div class="acard psec"><dl style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px">${facts.map(([l, v]) => `<div><dt class="alabel" style="margin:0">${l}</dt><dd class="w7" style="font-size:14px;margin-top:4px">${esc(v)}</dd></div>`).join("")}</dl>${o.terms ? `<p class="w5 muted" style="font-size:13px;margin-top:14px">“${esc(o.terms)}”</p>` : ""}</div>${form}`);
}

/* =====================================================================
   Applications (bid API; UAT test entry)
   ===================================================================== */
const APP_ST = [["placed", "Placed"], ["applied", "Applied (mandate OK)"], ["withdrawn", "Withdrawn"], ["failed", "Mandate failed"], ["allotted", "Allotted"], ["not_allotted", "Not allotted"]];
function appsScreen(){
  const e = PR.apps(), s = st(e), d = ok(e) || {}, list = d.applications || [];
  const ipos = iposList();
  const f = P.appForm || { phone: "", ipoId: "", category: "retail", lots: 1, status: "applied", pan: "" };
  const cust = P.appFind;
  const testCard = d.testTools ? `<section class="acard psec"><h2>Record a test application</h2><p class="psub">UAT only. Real applications will arrive from the bid API. Use this to see offers, rewards and payouts work end to end.</p>${formErrBanner()}
    <form data-form="pApp" novalidate><div class="arow">${field("phone", "Customer mobile (must have signed in)", f.phone, { type: "tel", extra: 'data-mobile inputmode="numeric"' })}
      <div style="flex:2;min-width:220px"><label class="alabel" for="p-ipoId">IPO</label><select id="p-ipoId" name="ipoId" class="ainp" ${P.err.ipoId ? 'aria-invalid="true"' : ""}><option value="">Pick an IPO…</option>${ipos.map(i => `<option value="${esc(i.id)}" ${f.ipoId === i.id ? "selected" : ""}>${esc(i.name)} · ${esc(i.status)}</option>`).join("")}</select>${P.err.ipoId ? `<p class="aerr">${esc(P.err.ipoId)}</p>` : ""}</div></div>
      <div class="arow"><div style="flex:1;min-width:150px"><label class="alabel" for="p-category">Category</label><select id="p-category" name="category" class="ainp">${CATS.map(([v, l]) => `<option value="${v}" ${f.category === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      ${field("lots", "Lots", f.lots, { type: "number", extra: 'min="1"' })}${field("pan", "PAN (optional, for duplicate checks)", f.pan, { extra: 'maxlength="10" autocomplete="off"' })}
      <div style="flex:1;min-width:170px"><label class="alabel" for="p-status">Status</label><select id="p-status" name="status" class="ainp">${APP_ST.map(([v, l]) => `<option value="${v}" ${f.status === v ? "selected" : ""}>${l}</option>`).join("")}</select></div></div>
      <button class="abtn" style="height:42px;margin-top:6px" ${P.busy ? "disabled" : ""} data-testid="record-app">${P.busy ? spinner(true) : "Record application"}</button></form>${cust ? "" : ""}</section>` : `<p class="pinfo" style="margin-bottom:16px">Applications arrive from the bid API once it is connected. Recording test applications is switched off on production.</p>`;
  const rows = list.map(a => `<tr><td>${day(a.placedOn)}</td><td>${esc(a.phoneMasked || "Deleted account")}</td><td>${a.broker ? esc(a.broker.code) : '<span class="muted">Direct</span>'}</td><td>${esc(a.ipoName)}</td><td>${esc((CATS.find(c => c[0] === a.category) || ["", a.category])[1])}</td><td class="r">${a.lots}</td><td class="r">${inr(a.amount)}</td><td>${pill(a.status)}${a.source === "admin_test" ? ' <span class="muted" style="font-size:11px">test</span>' : ""}</td><td class="r">${a.rewards}</td>
    <td>${d.testTools || a.source !== "admin_test" ? `<label class="sr" for="as-${esc(a.id)}">Change status</label><select id="as-${esc(a.id)}" class="ainp prow-sel" data-input="pAppStatus" data-id="${esc(a.id)}">${APP_ST.map(([v, l]) => `<option value="${v}" ${a.status === v ? "selected" : ""}>${l}</option>`).join("")}</select>` : ""}</td></tr>`);
  const body = s === "loading" ? aLoading() : s === "error" ? aError("applications") : `${testCard}${table("Applications", ["Placed", "Customer", "Broker", "IPO", "Category", ">Lots", ">Amount", "Status", ">Rewards", "Update"], rows, "No applications yet.", 1100)}`;
  return ashell("/applications", "Applications", body);
}

/* =====================================================================
   Rewards
   ===================================================================== */
function rewardsScreen(){
  const e = PR.rewards(P.rFilter), s = st(e), d = ok(e) || {}, list = d.rewards || [], T = d.totals || {};
  const tot = k => (T[k] || { count: 0, amount: 0 });
  const kpis = s === "ok" ? `<div class="pk">${[["pending", "Pending"], ["confirmed", "Confirmed · to pay"], ["in_payout", "In a payout"], ["paid", "Paid"], ["on_hold", "On hold"]].map(([k, l]) => `<div class="acard"><span>${l}</span><b>${inr(tot(k).amount)}</b><span>${groupIndian(tot(k).count)} rewards</span></div>`).join("")}</div>` : "";
  const chips = [["all", "All"], ["pending", "Pending"], ["confirmed", "Confirmed"], ["on_hold", "On hold"], ["in_payout", "In payout"], ["paid", "Paid"], ["not_eligible", "Not eligible"], ["cancelled", "Cancelled"]];
  const actBtns = r => {
    if (P.rAct && P.rAct.id === r.id) return `<form class="pinline" data-form="pRewardAct" data-id="${esc(r.id)}" data-v="${esc(P.rAct.action)}"><label class="sr" for="ra-${esc(r.id)}">Reason</label><input id="ra-${esc(r.id)}" name="reason" class="ainp" placeholder="Reason (required)" style="width:180px"><button class="pbtn3">${P.rAct.action === "hold" ? "Hold" : P.rAct.action === "release" ? "Release" : "Cancel reward"}</button><button type="button" class="pbtn3" data-act="pRewardActOff">Back</button></form>`;
    const b = [];
    if (["pending", "confirmed"].includes(r.status)) b.push(`<button class="pbtn3" data-act="pRewardAct" data-id="${esc(r.id)}" data-v="hold">Hold</button>`);
    if (r.status === "on_hold") b.push(`<button class="pbtn3" data-act="pRewardAct" data-id="${esc(r.id)}" data-v="release">Release</button>`);
    if (["pending", "confirmed", "on_hold", "not_eligible"].includes(r.status)) b.push(`<button class="pbtn3" data-act="pRewardAct" data-id="${esc(r.id)}" data-v="cancel">Cancel</button>`);
    return `<span class="pinline">${b.join("")}</span>`;
  };
  const rows = list.map(r => `<tr><td>${day(r.createdAt)}</td><td>${r.beneficiary === "broker" ? kind("commission") : kind(r.fundedBy ? "broker_customer" : "customer")} <span class="w7">${esc(r.who)}</span></td><td>${esc(r.ipoName)}</td><td>${esc(r.offerTitle)}${r.fundedBy ? `<div class="w5 muted" style="font-size:11.5px">Paid by ${esc(r.fundedBy.firm)}</div>` : ""}</td><td class="r">${inr(r.amount)}</td><td>${pill(r.status)}</td><td class="w5 muted" style="font-size:12px;white-space:normal;min-width:160px">${esc(r.utr ? `UTR ${r.utr}` : r.reason)}</td><td>${actBtns(r)}</td></tr>`);
  const body = s === "loading" ? aLoading() : s === "error" ? aError("rewards") : `${kpis}<div class="afilter" role="group" aria-label="Reward status" style="margin-bottom:16px;flex-wrap:wrap;display:inline-flex">${chips.map(([k, l]) => `<button aria-pressed="${P.rFilter === k}" data-act="pRFilter" data-v="${k}">${l}</button>`).join("")}</div>${table("Rewards", ["Date", "Paid to", "IPO", "Offer", ">Amount", "Status", "Note", "Action"], rows, "No rewards in this view.", 1100)}`;
  return ashell("/rewards", "Rewards", body);
}

/* =====================================================================
   Payouts
   ===================================================================== */
function payoutsScreen(){
  const e = PR.payouts(), s = st(e), d = ok(e) || {}, list = d.payouts || [], owed = d.owed || { customer: {}, broker: {} }, S = d.settings || {};
  const kpis = s === "ok" ? `<div class="pk"><div class="acard"><span>Owed to customers</span><b>${inr(owed.customer.amount)}</b><span>${groupIndian(owed.customer.people || 0)} customers · confirmed</span></div><div class="acard"><span>Owed to brokers</span><b>${inr(owed.broker.amount)}</b><span>${groupIndian(owed.broker.people || 0)} brokers · before deductions</span></div><div class="acard"><span>Minimum payout</span><b>${inr(S.minPayout)}</b><span>Smaller balances roll over</span></div></div>` : "";
  const create = `<form class="acard psec" data-form="pPayout" novalidate>${formErrBanner()}<h2>New payout batch</h2><p class="psub">Collects every confirmed reward up to the date, nets brokers' own-offer costs, applies TDS and the minimum. Then download the bank sheet, pay from your bank and upload the UTRs.</p>
    <div class="arow" style="align-items:flex-end"><div style="flex:1;min-width:160px"><label class="alabel" for="p-kind">Pay</label><select id="p-kind" name="kind" class="ainp"><option value="customer">Customers</option><option value="broker">Brokers</option></select></div>${field("upTo", "Rewards confirmed up to", today(), { type: "date" })}<div style="flex:1;min-width:160px"><button class="abtn" style="height:44px;width:100%" ${P.busy ? "disabled" : ""} data-testid="create-payout">${P.busy ? spinner(true) : "Create batch"}</button></div></div></form>`;
  const rows = list.map(p => `<tr><td><a href="#/payouts/${esc(p.id)}">${p.kind === "broker" ? "Brokers" : "Customers"} · up to ${day(p.upTo)}</a></td><td>${esc(fmtTs(p.createdAt))}</td><td class="r">${p.items}</td><td class="r">${p.paidItems ?? 0}</td><td class="r">${inr(p.total)}</td><td>${pill(p.status, p.status === "draft" ? "To pay" : null)}</td></tr>`);
  const settings = s === "ok" ? `<form class="acard psec" data-form="pSettings" novalidate><h2>Payout &amp; offer settings</h2><p class="psub">TDS rates: confirm with your accountant (commission is usually under section 194H).</p>
    <div class="arow" style="align-items:flex-end">${field("minPayout", "Minimum payout (₹)", S.minPayout, { type: "number" })}${field("tdsBrokerPct", "TDS on broker commission (%)", S.tdsBrokerPct, { type: "number", extra: 'step="0.1"' })}${field("tdsCustomerPct", "TDS on customer rewards (%)", S.tdsCustomerPct, { type: "number", extra: 'step="0.1"' })}${field("linkWindowDays", "Days a new customer can add a broker", S.linkWindowDays, { type: "number" })}</div>
    <label class="row" style="gap:8px;margin-top:8px;cursor:pointer"><input type="checkbox" name="customerOffersOn" class="acheck" ${S.customerOffersOn ? "checked" : ""}><span class="w6" style="font-size:13px">Customer offers are on (switch off to stop all customer rewards at once)</span></label>
    <button class="pbtn2" style="margin-top:12px">Save settings</button></form>` : "";
  const body = s === "loading" ? aLoading() : s === "error" ? aError("payouts") : `${kpis}${create}<h2 class="asec">Batches</h2>${table("Payout batches", ["Batch", "Created", ">Lines", ">Paid", ">Total", "Status"], rows, "No payouts yet.", 760)}<div style="height:20px"></div>${settings}`;
  return ashell("/payouts", "Payouts", body);
}

function payoutScreen(id){
  const e = PR.payout(id), s = st(e);
  if (s === "loading") return ashell("/payouts", "Payout", aLoading());
  if (s !== "ok") return ashell("/payouts", "Payout", s === "notfound" ? `<div class="acard"><p class="aempty">Payout not found.</p></div>` : aError("this payout"));
  const { payout: p, items } = e.d;
  const rows = items.map(i => `<tr><td class="w7">${esc(i.who)}</td><td>${esc(i.account)}</td><td class="r">${inr(i.gross)}</td><td class="r">${i.deduction ? inr(-i.deduction) : "₹0"}</td><td class="r">${inr(i.tds)}</td><td class="r w8">${inr(i.net)}</td><td>${i.status === "paid" ? `<span class="pmono">${esc(i.utr)}</span>` : p.status === "draft" ? `<form class="pinline" data-form="pPaid" data-id="${esc(id)}" data-item="${esc(i.id)}"><label class="sr" for="u-${esc(i.id)}">UTR</label><input id="u-${esc(i.id)}" name="utr" class="ainp" placeholder="UTR" style="width:150px"><button class="pbtn3">Mark paid</button></form>` : "—"}</td><td>${pill(i.status, i.status === "pending" ? "To pay" : null)}</td></tr>`);
  const tools = p.status === "draft" ? `<div class="row" style="gap:10px;flex-wrap:wrap"><button class="pbtn2" data-act="pSheet" data-id="${esc(id)}" data-testid="download-sheet">${ic("file", 16)} Download bank sheet</button><button class="pbtnd" data-act="pCancelPayout" data-id="${esc(id)}">Cancel batch</button></div>
    <form class="acard psec" data-form="pUtr" data-id="${esc(id)}" novalidate style="margin-top:16px"><h2>Upload UTRs</h2><p class="psub">Paste the Reference and UTR columns from the sheet (one line each: <span class="pmono">reference,UTR</span>), or upload the filled CSV.</p>
      <textarea name="csv" id="p-csv" class="ainp pmono" placeholder="reference,UTR" ${P.err.csv ? 'aria-invalid="true"' : ""}></textarea>${P.err.csv ? `<p class="aerr">${esc(P.err.csv)}</p>` : ""}
      <div class="row" style="gap:10px;margin-top:10px"><label class="pbtn2" style="cursor:pointer">Choose CSV file<input type="file" accept=".csv,text/csv" class="sr" data-input="pUtrFile"></label><button class="abtn" style="height:40px;font-size:13px">Mark these paid</button></div></form>` : "";
  return ashell("/payouts", `${p.kind === "broker" ? "Brokers" : "Customers"} · up to ${day(p.upTo)}`, `<div class="pk"><div class="acard"><span>Total to pay</span><b>${inr(p.total)}</b><span>${p.items} lines · ${p.paidItems} paid</span></div><div class="acard"><span>Status</span><b style="font-size:18px">${pill(p.status, p.status === "draft" ? "To pay" : null)}</b><span>Created ${esc(fmtTs(p.createdAt))}</span></div></div>
    ${tools}<div style="height:16px"></div>${table("Payout lines", ["Beneficiary", "Pay to", ">Earned", ">Deductions", ">TDS", ">Net", "UTR", "Status"], rows, "No lines.", 1000)}`);
}

/* =====================================================================
   Reports
   ===================================================================== */
function reportsScreen(){
  if (!P.repFrom){ P.repTo = today(); P.repFrom = addDays(P.repTo, -30); }
  const e = PR.reports(P.repFrom, P.repTo), s = st(e), d = ok(e);
  const range = `<form class="pinline" data-form="pRange" style="margin-bottom:16px" novalidate><label class="alabel" for="rf" style="margin:0">From</label><input id="rf" name="from" type="date" class="ainp" style="width:170px" value="${esc(P.repFrom)}"><label class="alabel" for="rt" style="margin:0">To</label><input id="rt" name="to" type="date" class="ainp" style="width:170px" value="${esc(P.repTo)}"><button class="pbtn2">Show</button></form>`;
  if (s !== "ok") return ashell("/reports", "Reports", range + (s === "loading" ? aLoading("stats") : aError("reports")));
  const L = {}; (d.liability || []).forEach(x => { L[x.status] = (L[x.status] || 0) + x.amt; });
  const a = d.acquisition || {};
  const kpis = `<div class="pk"><div class="acard"><span>New customers</span><b>${groupIndian(a.new_users || 0)}</b><span>${groupIndian(a.direct || 0)} direct · ${groupIndian((a.via_link || 0) + (a.via_code || 0) + (a.via_admin || 0))} via brokers</span></div><div class="acard"><span>Joined → applied</span><b>${a.new_users ? Math.round(a.applied / a.new_users * 100) : 0}%</b><span>${groupIndian(a.applied || 0)} applied in the app</span></div><div class="acard"><span>Owed now</span><b>${inr((L.confirmed || 0) + (L.in_payout || 0))}</b><span>Confirmed + in a payout</span></div><div class="acard"><span>Pending</span><b>${inr((L.pending || 0) + (L.on_hold || 0))}</b><span>Waiting for close / allotment</span></div></div>`;
  const offRows = d.offers.map(o => `<tr><td class="w7">${esc(o.title)}</td><td>${kind(o.kind)}</td><td>${esc(o.ipo_name || "Any IPO")}</td><td class="r">${groupIndian(o.rewards)}</td><td class="r">${inr(o.earned)}</td><td class="r">${inr(o.pending)}</td><td class="r">${o.budget ? `${Math.round((o.earned + o.pending) / o.budget * 100)}%` : "—"}</td><td class="r">${o.costPerApp !== null ? inr(o.costPerApp) : "—"}</td><td class="r">${o.not_eligible}</td></tr>`);
  const brRows = d.brokers.map((b, n) => `<tr><td>${n + 1}</td><td class="w7">${esc(b.firm)} <span class="pmono muted">${esc(b.code)}</span></td><td class="r">${b.customers}</td><td class="r">${b.new_customers}</td><td class="r">${b.applications}</td><td class="r">${inr(b.amount_applied)}</td><td class="r">${b.allotments}</td><td class="r">${inr(b.commission)}</td><td class="r">${inr(b.own_offers)}</td></tr>`);
  const ipoRows = d.ipos.map(i => `<tr><td class="w7">${esc(i.name)}</td><td class="r">${i.applications}</td><td class="r">${i.direct}</td><td class="r">${i.via_brokers}</td><td class="r">${i.allotted}</td><td class="r">${inr(i.amount)}</td></tr>`);
  const payRows = d.payouts.map(p => `<tr><td>${esc(p.month)}</td><td>${p.kind === "broker" ? "Brokers" : "Customers"}</td><td class="r">${p.lines}</td><td class="r">${inr(p.net)}</td><td class="r">${inr(p.tds)}</td></tr>`);
  const taxRows = d.tax.map(t => `<tr><td class="w7">${esc(t.firm)} <span class="pmono muted">${esc(t.code)}</span></td><td class="pmono">${esc(t.pan_masked || "—")}</td><td class="r">${inr(t.gross)}</td><td class="r">${inr(t.tds)}</td><td class="r">${inr(t.net)}</td></tr>`);
  const sec = (t, sub, csv, inner) => `<section style="margin-bottom:24px"><div class="row" style="justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:10px"><div><h2 class="asec" style="margin:0">${t}</h2>${sub ? `<p class="w5 muted" style="font-size:12.5px;margin-top:2px">${sub}</p>` : ""}</div><button class="pbtn3" data-act="pCsv" data-v="${csv}">${ic("file", 13)} CSV</button></div>${inner}</section>`;
  return ashell("/reports", "Reports", `${range}${kpis}
    ${sec("Offer performance", "Cost per application = rewards earned + pending ÷ applications rewarded.", "offers", table("Offer performance", ["Offer", "Earns", "IPO", ">Rewards", ">Earned", ">Pending", ">Budget used", ">Cost / app", ">Not eligible"], offRows, "No offers in this range.", 1000))}
    ${sec("Broker leaderboard", "", "brokers", table("Broker leaderboard", ["#", "Broker", ">Customers", ">New", ">Applications", ">Amount applied", ">Allotments", ">Commission", ">Own offers"], brRows, "No brokers yet.", 1000))}
    ${sec("Applications by IPO", "Placed through the app.", "ipos", table("Applications by IPO", ["IPO", ">Applications", ">Direct", ">Broker customers", ">Allotted", ">Amount"], ipoRows, "No applications in this range.", 760))}
    ${sec("Payouts by month", "", "payouts", table("Payouts by month", ["Month", "To", ">Lines", ">Paid", ">TDS"], payRows, "No payouts yet.", 600))}
    ${sec("TDS register (this financial year)", "Brokers, per PAN.", "tax", table("TDS register", ["Broker", "PAN", ">Gross", ">TDS", ">Net paid"], taxRows, "No broker payouts this year.", 600))}`);
}
function reportCsv(kindKey){
  const d = ok(cache.peek(`p:rep:${P.repFrom}:${P.repTo}`)); if (!d) return;
  const M = {
    offers: [["Offer", "Kind", "IPO", "Rewards", "Earned", "Pending", "Paid", "Budget", "Cost per application", "Not eligible"], d.offers.map(o => [o.title, KIND[o.kind], o.ipo_name || "Any IPO", o.rewards, o.earned, o.pending, o.paid, o.budget ?? "", o.costPerApp ?? "", o.not_eligible])],
    brokers: [["Broker", "Code", "Customers", "New customers", "Applications", "Amount applied", "Allotments", "Commission", "Own offers"], d.brokers.map(b => [b.firm, b.code, b.customers, b.new_customers, b.applications, b.amount_applied, b.allotments, b.commission, b.own_offers])],
    ipos: [["IPO", "Applications", "Direct", "Broker customers", "Allotted", "Amount"], d.ipos.map(i => [i.name, i.applications, i.direct, i.via_brokers, i.allotted, i.amount])],
    payouts: [["Month", "To", "Lines", "Paid", "TDS"], d.payouts.map(p => [p.month, p.kind, p.lines, p.net, p.tds])],
    tax: [["Broker", "Code", "PAN (masked)", "Gross", "TDS", "Net"], d.tax.map(t => [t.firm, t.code, t.pan_masked, t.gross, t.tds, t.net])],
  }[kindKey];
  if (M) downloadText(`iposaathi-${kindKey}-${P.repFrom}-to-${P.repTo}.csv`, toCsv([M[0], ...M[1]]));
}

/* =====================================================================
   Routing entry
   ===================================================================== */
export function pScreen(sub){
  const seg = sub.split("/").filter(Boolean);
  if (!["brokers", "offers", "applications", "rewards", "payouts", "reports"].includes(seg[0])) return null;
  if (sub !== P.route){ P.route = sub; P.err = {}; P.busy = false; P.draft = null; P.rAct = null; P.moveFor = null; P.reqAct = null; if (sub !== "/offers/new") P.wiz = null; }
  if (sub === "/brokers") return brokersScreen();
  if (sub === "/brokers/requests") return requestsScreen();
  if (seg[0] === "brokers" && seg[1] === "requests") return requestScreen(decodeURIComponent(seg[2]));
  if (seg[0] === "brokers" && seg[1]) return brokerScreen(decodeURIComponent(seg[1]));
  if (sub === "/offers") return offersScreen();
  if (sub === "/offers/new") return wizardScreen();
  if (seg[0] === "offers" && seg[1]) return offerScreen(decodeURIComponent(seg[1]));
  if (sub === "/applications") return appsScreen();
  if (sub === "/rewards") return rewardsScreen();
  if (sub === "/payouts") return payoutsScreen();
  if (seg[0] === "payouts" && seg[1]) return payoutScreen(decodeURIComponent(seg[1]));
  if (sub === "/reports") return reportsScreen();
  return null;
}

/* =====================================================================
   Actions
   ===================================================================== */
export const PACT = {
  async pCopy(el){ try { await navigator.clipboard.writeText(el.dataset.v); toast("Copied.", 96); } catch { toast(el.dataset.v, 96); } },
  pMoveFor(el){ P.moveFor = el.dataset.id; rerender(); focusSoon("#mv-b"); },
  pReqAct(el){ P.reqAct = el.dataset.v || null; P.err = {}; rerender(); focusSoon(P.reqAct ? "#p-note" : "#p-code"); },
  pMoveOff(){ P.moveFor = null; rerender(); },
  pOfferTab(el){ P.offerTab = el.dataset.v; rerender(); },
  pWiz(el){ readWizard(); P.wiz.kind = el.dataset.v; P.wiz.audience = el.dataset.v === "commission" ? "all" : "direct"; P.err = {}; rerender(); },
  pWizAud(el){ readWizard(); P.wiz.audience = el.dataset.v; P.err = {}; rerender(); },
  pWizTrig(el){ readWizard(); P.wiz.trigger = el.dataset.v; rerender(); },
  pWizBack(){ readWizard(); P.wiz.step = Math.max(1, P.wiz.step - 1); P.err = {}; rerender(); },
  pWizDraft(){ readWizard(); submitOffer(false); },
  async pOfferStatus(el){
    const id = el.dataset.id, action = el.dataset.v;
    const run = async () => {
      try { await aapi(`/offers/${encodeURIComponent(id)}/status`, { method: "POST", body: { action } }); }
      catch (e){ toast(errMsg(e), 96); return; }
      clearP("p:offer:" + id, "p:offers"); rerender(); toast({ publish: "Offer is live.", pause: "Offer paused.", resume: "Offer resumed.", end: "Offer ended." }[action] || "Done.", 96);
    };
    if (action === "end") confirmDlg("End this offer?", "No new rewards will be earned. Rewards already earned stay as they are.", "End offer", run); else run();
  },
  pRFilter(el){ P.rFilter = el.dataset.v; P.rAct = null; rerender(); },
  pRewardAct(el){ P.rAct = { id: el.dataset.id, action: el.dataset.v }; rerender(); focusSoon(`#ra-${CSS.escape(el.dataset.id)}`); },
  pRewardActOff(){ P.rAct = null; rerender(); },
  async pSheet(el){
    try { const d = await aapi(`/payouts/${encodeURIComponent(el.dataset.id)}/sheet`); downloadText(d.filename, d.csv); toast("Bank sheet downloaded. It contains full account numbers: keep it safe.", 96); }
    catch (e){ toast(errMsg(e), 96); }
  },
  pCancelPayout(el){
    const id = el.dataset.id;
    confirmDlg("Cancel this batch?", "Its rewards go back to Confirmed and will be picked up by the next batch.", "Cancel batch", async () => {
      try { await aapi(`/payouts/${encodeURIComponent(id)}/cancel`, { method: "POST", body: {} }); }
      catch (e){ toast(errMsg(e), 96); return; }
      clearP("p:payout", "p:rewards"); go("/payouts"); toast("Batch cancelled.", 96);
    });
  },
  pCsv(el){ reportCsv(el.dataset.v); },
};

/* =====================================================================
   Forms
   ===================================================================== */
async function submitOffer(goLive){
  const W = P.wiz; if (P.busy) return;
  const body = { kind: W.kind, title: W.title || document.querySelector("#p-title")?.placeholder || "", name: W.name, ipoId: W.ipoId || null, trigger: W.trigger, amount: Number(W.amount),
    audience: W.audience, brokerIds: W.brokerIds, categories: W.categories, minLots: W.minLots === "" ? 1 : Number(W.minLots), newDays: W.newDays === "" ? null : Number(W.newDays),
    budget: W.budget === "" ? null : Number(W.budget), maxRewards: W.maxRewards === "" ? null : Number(W.maxRewards), startsOn: W.startsOn, endsOn: W.endsOn, terms: W.terms, goLive };
  P.busy = true; P.err = {}; rerender();
  try {
    const r = await aapi("/offers", { method: "POST", body });
    P.busy = false; P.wiz = null; clearP("p:offers"); go(`/offers/${r.offer.id}`); toast(goLive ? "Offer is live." : "Saved as draft.", 96);
  } catch (e){
    const stepOf = { kind: 1, audience: 2, brokerIds: 2, ipoId: 2, trigger: 2, amount: 3, budget: 3, maxRewards: 3, minLots: 3, newDays: 3 };
    if (e.fields){ const k = Object.keys(e.fields)[0]; if (stepOf[k]) W.step = stepOf[k]; }
    fail(e);
  }
}
const num = v => v === "" || v == null ? null : Number(v);
export const PFORMS = {
  async pBroker(f){
    if (P.busy) return;
    const id = f.dataset.id, isNew = id === "new";
    const d = { _id: id }; new FormData(f).forEach((v, k) => { d[k] = String(v).trim(); });
    P.draft = d;
    const body = { ...d }; delete body._id;
    if (!isNew){ for (const k of ["phone", "pan", "bankAcc"]) if (!body[k]) delete body[k]; }   /* blank = keep the stored value */
    P.busy = true; P.err = {}; rerender();
    try {
      const r = isNew ? await aapi("/brokers", { method: "POST", body }) : await aapi(`/brokers/${encodeURIComponent(id)}`, { method: "PUT", body });
      P.busy = false; P.draft = null; clearP("p:broker", "p:brokers");
      go(`/brokers/${r.broker.id}`); toast(isNew ? `Broker created · code ${r.broker.code}` : "Saved.", 96);
    } catch (e){ fail(e, { bankAcc: "bankAcc" }); }
  },
  pReqOk(f){ const id = f.dataset.id, code = f.code.value.trim().toUpperCase(); P.draft = { _id: id, code }; return decide(id, { action: "approve", code }); },
  pReqNote(f){
    const id = f.dataset.id, note = f.note.value.trim(); P.draft = { _id: id, note };
    if (!note){ P.err = { note: "Write a message for the applicant." }; rerender(); focusSoon("#p-note"); return; }
    return decide(id, { action: f.dataset.v, note });
  },
  async pMove(f){
    const body = { brokerId: f.brokerId.value || null, reason: f.reason.value.trim() };
    if (!body.reason){ toast("Enter a reason for the move.", 96); f.reason.focus(); return; }
    try { await aapi(`/customers/${encodeURIComponent(f.dataset.id)}/broker`, { method: "PUT", body }); }
    catch (e){ toast(errMsg(e), 96); return; }
    P.moveFor = null; clearP("p:broker", "p:brokers"); rerender(); toast("Customer moved.", 96);
  },
  async pApprove(f, e){
    const action = (e && e.submitter && e.submitter.value) || "approve", reason = f.reason.value.trim();
    if (action === "reject" && !reason){ toast("Enter a reason the broker will see.", 96); f.reason.focus(); return; }
    try { await aapi(`/offers/${encodeURIComponent(f.dataset.id)}/status`, { method: "POST", body: { action, reason } }); }
    catch (err){ toast(errMsg(err), 96); return; }
    clearP("p:offers", "p:offer:"); rerender(); toast(action === "approve" ? "Approved: the offer is live." : "Rejected. The broker sees your reason.", 96);
  },
  pWizard(){
    readWizard(); const W = P.wiz, E = {};
    if (W.step === 2 && W.audience === "brokers" && !W.brokerIds.length) E.brokerIds = "Pick at least one broker.";
    if (W.step === 3){ if (!(Number(W.amount) >= 1 && Number.isInteger(Number(W.amount)))) E.amount = "Enter whole rupees, 1 or more."; if (W.budget !== "" && !(Number(W.budget) >= Number(W.amount))) E.budget = "Budget must cover at least one reward."; }
    P.err = E;
    if (Object.keys(E).length){ rerender(); focusSoon("[aria-invalid=true]"); return; }
    if (W.step < 4){ W.step++; rerender(); focusSoon("[data-form=pWizard] button, [data-form=pWizard] input"); return; }
    if (!W.endsOn || W.endsOn < W.startsOn){ P.err = { endsOn: "Must be on or after the start date." }; rerender(); return; }
    submitOffer(true);
  },
  async pOfferEdit(f){
    if (P.busy) return;
    const id = f.dataset.id, d = { _id: id, title: f.title.value.trim(), endsOn: f.endsOn.value, budget: num(f.budget.value), maxRewards: num(f.maxRewards.value), terms: f.terms.value };
    P.draft = d; P.busy = true; P.err = {}; rerender();
    try { await aapi(`/offers/${encodeURIComponent(id)}`, { method: "PUT", body: { title: d.title, endsOn: d.endsOn, budget: d.budget, maxRewards: d.maxRewards, terms: d.terms } }); }
    catch (e){ fail(e); return; }
    P.busy = false; P.draft = null; clearP("p:offer:" + id, "p:offers"); rerender(); toast("Saved.", 96);
  },
  async pApp(f){
    if (P.busy) return;
    const d = { phone: f.phone.value.trim(), ipoId: f.ipoId.value, category: f.category.value, lots: f.lots.value, status: f.status.value, pan: f.pan.value.trim().toUpperCase() };
    P.appForm = d; P.busy = true; P.err = {}; rerender();
    try {
      const r = await aapi("/applications", { method: "POST", body: { ...d, lots: Number(d.lots), pan: d.pan || undefined } });
      P.busy = false; P.appForm = { ...d, pan: "" }; clearP("p:apps", "p:rewards", "p:offers", "p:brokers"); rerender();
      toast(`Recorded · ${r.rewards} reward${r.rewards === 1 ? "" : "s"} created`, 96);
    } catch (e){ fail(e); }
  },
  async pRewardAct(f){
    const reason = f.reason.value.trim();
    if (!reason){ toast("Enter a reason.", 96); f.reason.focus(); return; }
    try { await aapi(`/rewards/${encodeURIComponent(f.dataset.id)}/action`, { method: "POST", body: { action: f.dataset.v, reason } }); }
    catch (e){ toast(errMsg(e), 96); return; }
    P.rAct = null; clearP("p:rewards", "p:payouts"); rerender(); toast("Updated.", 96);
  },
  async pPayout(f){
    if (P.busy) return;
    P.busy = true; P.err = {}; rerender();
    try {
      const r = await aapi("/payouts", { method: "POST", body: { kind: f.kind.value, upTo: f.upTo.value } });
      P.busy = false; clearP("p:payouts", "p:rewards"); go(`/payouts/${r.id}`);
      toast(`Batch created · ${r.items} line${r.items === 1 ? "" : "s"} · ₹${groupIndian(r.total)}`, 96);
    } catch (e){ P.busy = false; P.err = { _form: errMsg(e) }; rerender(); toast(errMsg(e), 96); }
  },
  async pPaid(f){
    const utr = f.utr.value.trim();
    if (!utr){ toast("Enter the UTR.", 96); f.utr.focus(); return; }
    try { await aapi(`/payouts/${encodeURIComponent(f.dataset.id)}/items/${encodeURIComponent(f.dataset.item)}/paid`, { method: "POST", body: { utr } }); }
    catch (e){ toast(errMsg(e), 96); return; }
    clearP("p:payout", "p:payouts", "p:rewards"); rerender(); toast("Marked paid.", 96);
  },
  async pUtr(f){
    const csv = f.csv.value;
    try { const r = await aapi(`/payouts/${encodeURIComponent(f.dataset.id)}/utr`, { method: "POST", body: { csv } }); P.err = {}; clearP("p:payout", "p:payouts", "p:rewards"); rerender(); toast(`${r.paid} line${r.paid === 1 ? "" : "s"} marked paid${r.unknown ? ` · ${r.unknown} not in this batch` : ""}`, 96); }
    catch (e){ fail(e); }
  },
  async pSettings(f){
    const body = { minPayout: Number(f.minPayout.value), tdsBrokerPct: Number(f.tdsBrokerPct.value), tdsCustomerPct: Number(f.tdsCustomerPct.value), linkWindowDays: Number(f.linkWindowDays.value), customerOffersOn: f.customerOffersOn.checked };
    try { await aapi("/partner-settings", { method: "PUT", body }); P.err = {}; clearP("p:payouts"); rerender(); toast("Settings saved.", 96); }
    catch (e){ fail(e); }
  },
  pRange(f){ if (f.from.value && f.to.value && f.from.value <= f.to.value){ P.repFrom = f.from.value; P.repTo = f.to.value; rerender(); } else toast("Pick a valid date range.", 96); },
};

/* change events (selects, file inputs) */
export async function pChange(e){
  const k = e.target.dataset.input;
  if (k === "pAppStatus"){
    const id = e.target.dataset.id, status = e.target.value;
    let allottedLots;
    if (status === "allotted") allottedLots = 1;
    try { const r = await aapi(`/applications/${encodeURIComponent(id)}/status`, { method: "POST", body: { status, allottedLots } }); toast(`Updated · ${r.rewardsUpdated} reward${r.rewardsUpdated === 1 ? "" : "s"} changed`, 96); }
    catch (err){ toast(errMsg(err), 96); }
    clearP("p:apps", "p:rewards"); rerender();
    return true;
  }
  if (k === "pUtrFile"){
    const file = e.target.files && e.target.files[0]; if (!file) return true;
    const ta = document.getElementById("p-csv"); if (ta) ta.value = await file.text();
    return true;
  }
  return false;
}
