/* IPO Saathi Partner — the broker portal (work item 15). Hash router, /api/partner/* with the
   bsid cookie + X-CSRF-Token. Customers' mobiles and PANs arrive masked from the server and are
   never available here in full. No inline handlers (CSP): data-act / data-form only. */
import { esc, ic, groupIndian, fmtTs, fmtDate, spinner, logoMark, toast, confirmDlg, request, createCache, setHTML, OFFLINE_MSG } from "/js/kit.js";
import { createIpo, IPO_NAV } from "/partner/ipo.js";
import { createMarketing } from "/partner/marketing.js";
import { createSignup } from "/partner/signup.js";

/* ---------------- state + transport ---------------- */
const S = { me: null, app: null /* applicant waiting for approval (signup.js) */, known: false, csrf: null, login: { step: "phone", phone: "", err: "", busy: false, devCode: null },
  q: "", cf: "all", err: {}, busy: false, offer: { trigger: "allotted", amount: 25, ipoId: "", maxRewards: "", title: "", terms: "One reward per PAN. Bid must be placed in IPO Saathi. Credited after the event is confirmed." }, lastRoute: "" };
const cache = createCache(() => schedule());
let queued = false;
function schedule(){ if (queued) return; queued = true; setTimeout(() => { queued = false; render(true); }, 0); }
async function papi(path, opts = {}){
  const method = opts.method || "GET", headers = {};
  if (method !== "GET" && S.csrf) headers["X-CSRF-Token"] = S.csrf;
  try { const { data } = await request("/api/partner" + path, { method, body: opts.body, headers: { ...headers, ...opts.headers }, raw: opts.raw }); if (data && data.csrf) S.csrf = data.csrf; return data; }
  catch (e){
    if (e.status === 401 && !opts.auth){ S.me = null; S.app = null; S.csrf = null; cache.clear(); location.hash = "#/login"; }
    throw e;
  }
}
const R = {
  dash: () => cache.need("dash", () => papi("/dashboard")),
  customers: () => cache.need("customers", () => papi("/customers")),
  customer: id => cache.need("c:" + id, () => papi(`/customers/${encodeURIComponent(id)}`)),
  leads: () => cache.need("leads", () => papi("/leads")),
  offers: () => cache.need("offers", () => papi("/offers")),
  earnings: () => cache.need("earnings", () => papi("/earnings")),
  ipos: () => cache.need("ipos", () => papi("/ipos")),
};
const st = e => !e ? "loading" : e.s === "notfound" ? "notfound" : e.s === "error" ? "error" : e.s === "ok" ? "ok" : "loading";
const ok = e => e && e.s === "ok" ? e.d : null;
const inr = n => (n < 0 ? "−₹" : "₹") + groupIndian(Math.abs(Number(n) || 0));
const day = s => s ? fmtDate(String(s).slice(0, 10) + "T12:00:00Z") : "—";
const ago = ts => { if (!ts) return "—"; const d = Math.floor((Date.now() - new Date(ts).getTime()) / 86400000); return d <= 0 ? "Today" : d === 1 ? "Yesterday" : d < 30 ? `${d} days ago` : day(ts); };
const pill = (s, l) => `<span class="pl s-${esc(s)}">${esc(l || String(s).replace(/_/g, " "))}</span>`;
const errMsg = e => e && e.offline ? OFFLINE_MSG : (e && e.message) || "Something went wrong. Try again.";
const focusSoon = sel => setTimeout(() => { const el = document.querySelector(sel); if (el) el.focus(); }, 0);
const link = () => S.me ? `${location.origin}/b/${S.me.code}` : "";
const CAT = { retail: "Retail", shni: "S-HNI", bhni: "B-HNI", employee: "Employee", shareholder: "Shareholder" };
const TRIG = { applied: "On apply", allotted: "On allotment" };
const SRC = { link: "link", code: "code", admin: "IPO Saathi", client: "your IPO client list" };
const loading = () => `<div role="status" aria-busy="true" class="card2 sec"><span class="sr">Loading…</span>${[0, 1, 2, 3].map(() => `<span class="skel" aria-hidden="true" style="display:block;height:16px;width:${60 + Math.random() * 30}%;margin:10px 0;border-radius:6px"></span>`).join("")}</div>`;
const errorBox = what => `<div class="card2 sec" role="alert" style="text-align:center"><p class="w6" style="color:var(--down)">Couldn't load ${what}.</p><button class="btnq" style="margin-top:12px" data-act="retry">Retry</button></div>`;
const tbl = (label, heads, rows, empty) => `<div class="card2 tw"><table class="tb" aria-label="${esc(label)}"><thead><tr>${heads.map(h => `<th${h.startsWith(">") ? ' class="r"' : ""}>${esc(h.replace(/^>/, ""))}</th>`).join("")}</tr></thead><tbody>${rows.join("") || `<tr><td colspan="${heads.length}"><p class="empty2" role="status">${empty}</p></td></tr>`}</tbody></table></div>`;
const shareText = () => `Track every IPO with IPO Saathi: live GMP, subscription and allotment. Join with my code ${S.me.code}: ${link()}`;
const waHref = t => `https://wa.me/?text=${encodeURIComponent(t)}`;

/* ---------------- shell ---------------- */
const NAV = [["/", "Home", "house"], "IPO", ["/leaflets", "IPO leaflets", "megaphone"], ["/customers", "Customers", "users"], ["/leads", "Leads", "bell"], ["/offers", "My offers", "gift"], ["/earnings", "Earnings", "wallet"], ["/profile", "Profile", "user"]];
function shell(route, title, sub, body, actions = ""){
  const leads = ok(cache.peek("leads")); const nLeads = leads ? leads.leads.reduce((a, l) => a + l.customers.length, 0) : 0;
  return `<div class="pshell"><nav class="pside" aria-label="Partner portal"><div class="pbrand">${logoMark(34)}<div class="ptxt"><div class="w8" style="font-size:15px">IPO Saathi</div><span class="ptag">PARTNER</span></div></div>
    ${NAV.map(n => n === "IPO" ? ipoGroup(route) : `<a class="pnav" href="#${n[0]}" ${route === n[0] || (n[0] !== "/" && route.startsWith(n[0])) ? 'aria-current="page"' : ""}>${ic(n[2], 20)}<span>${n[1]}</span>${n[0] === "/leads" && nLeads ? `<span class="pcount" aria-label="${nLeads} leads">${nLeads}</span>` : ""}</a>`).join("")}
    <div class="pfirm"><b>${esc(S.me.firm)}</b>${esc(S.me.name)} · code <span class="mono">${esc(S.me.code)}</span><br><button class="w7" style="color:var(--down);margin-top:6px" data-act="logout">Sign out</button></div></nav>
    <div class="pmain"><header class="ptop"><div style="flex:1;min-width:200px"><h1 tabindex="-1">${esc(title)}</h1>${sub ? `<p>${sub}</p>` : ""}</div>${actions}</header><main id="main" tabindex="-1" class="pbody">${body}</main></div></div>`;
}

function ipoGroup(route){
  const inIpo = route === "/ipo" || route.startsWith("/ipo/"), open = S.navIpo ?? true;
  const cur = r => r === "/ipo" ? route === "/ipo" || route.startsWith("/ipo/i/") : route === r || route.startsWith(r + "/");
  return `<button class="pnav pgrp" data-act="navIpo" aria-expanded="${open}" aria-controls="nav-ipo" ${inIpo && !open ? 'aria-current="page"' : ""}>${ic("briefcase", 20)}<span>IPO</span><span class="pchev">${ic("chevDown", 16)}</span></button>
    <div class="psub" id="nav-ipo" ${open ? "" : "hidden"}>${IPO_NAV.map(([r, l]) => `<a class="pnav psubl" href="#${r}" ${cur(r) ? 'aria-current="page"' : ""}><span>${l}</span></a>`).join("")}</div>`;
}

/* ---------------- screens ---------------- */
/* mobile, then code: the same two steps for signing in and for signing up (L.signup) */
function otpForms(){
  const L = S.login, up = L.signup;
  return L.step === "phone" ? `<form data-form="phone" novalidate><label class="flbl" for="lp">Mobile number</label><div class="telbox"><span aria-hidden="true">+91</span><input id="lp" name="phone" data-mobile class="inp2" type="tel" inputmode="numeric" autocomplete="tel-national" placeholder="98765 43210" value="${esc(L.phone)}" ${L.err ? 'aria-invalid="true" aria-describedby="lerr"' : ""}></div>
      ${L.err ? `<p class="ferr" id="lerr" role="alert">${esc(L.err)}</p>` : ""}${L.unknown ? `<button type="button" class="btnq" style="width:100%;margin-top:12px" data-act="toSignup">Create a partner account with this number</button>` : ""}<button class="btnp" style="width:100%;margin-top:${L.unknown ? 10 : 18}px" ${L.busy ? "disabled" : ""}>${L.busy ? spinner(true) : up ? "Continue" : "Get code"}</button></form>`
    : `<form data-form="otp" novalidate><label class="flbl" for="lc">Code</label><input id="lc" name="code" class="inp2" inputmode="numeric" autocomplete="one-time-code" maxlength="6" style="font-size:20px;letter-spacing:6px;text-align:center;font-weight:800" ${L.err ? 'aria-invalid="true" aria-describedby="lerr"' : ""}>
      ${L.devCode ? `<p class="note" style="margin-top:10px">Test mode: your code is <b>${esc(L.devCode)}</b>.</p>` : ""}
      ${L.err ? `<p class="ferr" id="lerr" role="alert">${esc(L.err)}</p>` : ""}<button class="btnp" style="width:100%;margin-top:18px" ${L.busy ? "disabled" : ""}>${L.busy ? spinner(true) : up ? "Confirm mobile number" : "Sign in"}</button>
      <div style="text-align:center;margin-top:12px"><button type="button" class="w7" style="font-size:13px;color:var(--brandInk)" data-act="changePhone">Use a different number</button></div></form>`;
}
const codeSent = L => `Enter the code sent to +91 ${esc(L.phone.slice(0, 2))}••• ••${esc(L.phone.slice(-3))}.`;
function loginScreen(){
  const L = S.login;
  return `<div class="login"><main id="main" tabindex="-1"><div class="row" style="gap:12px;justify-content:center;margin-bottom:18px">${logoMark(44)}<div><div class="w8" style="font-size:18px">IPO Saathi</div><span class="ptag">PARTNER</span></div></div>
    <h1 class="w8" style="font-size:20px;text-align:center" tabindex="-1">Partner sign in</h1><p class="w5" style="font-size:13px;color:var(--muted);text-align:center;margin:6px 0 18px">${L.step === "phone" ? "Use the mobile number registered with IPO Saathi." : codeSent(L)}</p>
    ${otpForms()}
    ${L.step === "phone" ? `<div class="newp"><div><b>New to IPO Saathi?</b><span>Create your partner profile and send it for approval.</span></div><a class="btnq" href="#/signup">Sign up</a></div>` : ""}</main></div>`;
}
function signupScreen(){
  const L = S.login;
  return SU.startScreen(`<h2>${L.step === "phone" ? "Start with your mobile number" : "Confirm your mobile number"}</h2><p class="sub">${L.step === "phone" ? "You will use this number to sign in." : codeSent(L)}</p>${otpForms()}${L.step === "phone" ? `<p class="su-alt">Already a partner, or already applied? <a href="#/login">Sign in</a></p>` : ""}`);
}

function dashScreen(){
  const e = R.dash(), s = st(e); R.leads();
  const actions = `<button class="btnq" data-act="copy" data-v="${esc(link())}">${ic("link", 16)} Copy invite link</button>`;
  if (s !== "ok") return shell("/", "Dashboard", "", s === "loading" ? loading() : errorBox("the dashboard"), actions);
  const d = e.d, c = d.counts, f = d.funnel, E = d.earnings;
  const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
  const kpis = `<div class="kpis">${[["Customers", groupIndian(c.customers), `+${c.newThisMonth} this month`], ["Active in 30 days", groupIndian(c.active30), `${pct(c.active30, c.customers)}% of customers`], ["Applications this month", groupIndian(c.applicationsThisMonth), `${inr(c.amountThisMonth)} applied`], ["Allotments this month", groupIndian(c.allotmentsThisMonth), "Through IPO Saathi"], ["Earnings confirmed", inr(E.confirmed), `${inr(E.pending)} pending · ${inr(E.paid)} paid`]].map(([l, v, sub]) => `<div class="card2 kpi"><span>${l}</span><b>${v}</b><span>${sub}</span></div>`).join("")}</div>`;
  const funnel = `<section class="card2 sec"><div class="row" style="justify-content:space-between"><h2>Customer funnel</h2><span class="lbl2">All time</span></div>
    ${[["Joined with your code", f.joined], ["Applied in IPO Saathi", f.applied], ["Got allotment", f.allotted]].map(([l, v]) => `<div style="margin-top:14px"><div class="row" style="justify-content:space-between;font-size:13px" ><span class="w7">${l}</span><span class="w7">${groupIndian(v)} · ${pct(v, f.joined)}%</span></div><div class="fun" style="margin-top:6px" role="img" aria-label="${l}: ${pct(v, f.joined)}%"><i style="width:${pct(v, f.joined)}%"></i></div></div>`).join("")}</section>`;
  const invite = `<section class="card2 sec"><h2>Invite customers</h2><p class="sub">Customers who open your link (or enter your code in Profile) within their first week are linked to you.</p>
    <div class="codebox" style="margin-top:14px"><div><div class="lbl2">Your code</div><div class="codebig">${esc(S.me.code)}</div></div><div class="mono" style="flex:1;min-width:200px;word-break:break-all">${esc(link())}</div></div>
    <div class="row" style="gap:10px;margin-top:14px;flex-wrap:wrap"><button class="btnq" data-act="copy" data-v="${esc(link())}">${ic("copy", 16)} Copy link</button><a class="btnq" href="${esc(waHref(shareText()))}" target="_blank" rel="noopener">${ic("share", 16)} Share on WhatsApp</a></div></section>`;
  const live = d.liveIpos.map(i => `<tr><td class="w7">${esc(i.name)}</td><td>Closes ${day(i.closeDate)}</td><td class="r">${i.watching}</td><td class="r">${i.applied}</td><td><a href="#/leads">See leads</a></td></tr>`);
  return shell("/", "Dashboard", `${esc(S.me.firm)} · updated ${esc(fmtTs(new Date()))}`, `${kpis}<div class="g2">${funnel}${invite}</div><h2 class="w8" style="font-size:16px;margin:6px 0 10px">IPOs open right now <span class="w6" style="font-size:12px;color:var(--muted)">· your customers only</span></h2>${tbl("Open IPOs", ["IPO", "Bidding", ">Watching", ">Applied", "Leads"], live, "No IPO is open for bidding today.")}`, actions);
}

function customersScreen(){
  const e = R.customers(), s = st(e), all = (ok(e) || {}).customers || [];
  const t = S.q.trim().toLowerCase();
  let rows = all.filter(c => !t || c.phoneMasked.toLowerCase().includes(t) || c.phoneMasked.replace(/\D/g, "").includes(t.replace(/\D/g, "")));
  if (S.cf === "active") rows = rows.filter(c => c.lastSeen && Date.now() - new Date(c.lastSeen) < 30 * 864e5);
  if (S.cf === "applied") rows = rows.filter(c => c.applications > 0);
  if (S.cf === "never") rows = rows.filter(c => !c.applications);
  if (S.cf === "client") rows = rows.filter(c => c.ipoClient);
  if (S.cf === "noclient") rows = rows.filter(c => !c.ipoClient);
  const chips = [["all", "All"], ["active", "Active 30 days"], ["applied", "Applied"], ["never", "Never applied"], ["client", "IPO clients"], ["noclient", "Not IPO clients"]];
  const tr = rows.map(c => `<tr><td><a href="#/customers/${esc(c.id)}">${esc(c.phoneMasked)}</a>${c.ipoClient ? `<div class="tsub">${esc(c.ipoClient.name)}</div>` : ""}</td>
    <td>${c.ipoClient ? `<a class="tag cli" href="#/ipo/clients/${esc(c.ipoClient.id)}" title="Open IPO client">${ic("briefcase", 12)} IPO client</a>` : `<a class="tag add" href="#/ipo/clients?customer=${esc(c.id)}" title="Add this customer as an IPO client">${ic("plus", 12)} Add as client</a>`}</td><td>${day(c.linkedAt)} · via ${esc(SRC[c.source] || c.source)}</td><td>${esc(ago(c.lastSeen))}</td><td class="r">${c.watching}</td><td class="r">${c.applications}</td><td class="r">${c.allotments}</td></tr>`);
  const body = s === "loading" ? loading() : s === "error" ? errorBox("customers") : `<div class="row" style="gap:12px;margin-bottom:14px;flex-wrap:wrap"><label class="sr" for="cq">Search customers</label><input id="cq" class="inp2" style="max-width:260px" placeholder="Search by last digits…" value="${esc(S.q)}" data-input="q" autocomplete="off"><div class="chips" role="group" aria-label="Filter">${chips.map(([k, l]) => `<button class="chipp" aria-pressed="${S.cf === k}" data-act="cf" data-v="${k}">${l}</button>`).join("")}</div></div>
    ${tbl("Customers", ["Customer", "IPO client", "Joined", "Last active", ">Watching", ">Applied", ">Allotted"], tr, all.length ? "No customers match." : "No customers yet. Share your link from the dashboard.")}
    <p class="w5" style="font-size:12px;color:var(--muted);margin-top:10px">Mobile numbers and PANs are masked. Customers' full details are never shown to partners.</p>`;
  return shell("/customers", "Customers", `${all.length} linked to you`, body);
}

function customerScreen(id){
  const e = R.customer(id), s = st(e);
  if (s !== "ok") return shell("/customers", "Customer", "", s === "loading" ? loading() : s === "notfound" ? `<div class="card2"><p class="empty2">Customer not found.</p></div>` : errorBox("this customer"));
  const { customer: c, applications, watching, rewards } = e.d, ipoClients = e.d.ipoClients || [];
  const clientCard = `<section class="card2 sec linkcard" style="margin-bottom:16px"><div class="row" style="justify-content:space-between;gap:12px;flex-wrap:wrap"><div class="row" style="gap:12px">
      <span class="av2">${ic("briefcase", 18)}</span><div><h2 style="font-size:15px">${ipoClients.length ? "IPO client" : "Not an IPO client yet"}</h2>
      <p class="sub">${ipoClients.length ? "This customer is also in your IPO client list, so you can apply for IPOs for them." : "Add them to your IPO client list with their PAN, demat and bank details to apply for IPOs for them."}</p></div></div>
      ${ipoClients.length ? "" : `<a class="btnp" href="#/ipo/clients?customer=${esc(c.id)}">${ic("plus", 16)} Add as IPO client</a>`}</div>
    ${ipoClients.length ? `<div style="margin-top:12px">${tbl("IPO client", ["Name", "PAN", "Status", ">IPO applications", ""], ipoClients.map(x => `<tr><td class="w7">${esc(x.name)}</td><td class="mono">${esc(x.panMasked)}</td><td>${x.active ? '<span class="tag ok">Active</span>' : '<span class="tag off">Inactive</span>'}</td><td class="r">${x.bids}</td><td><a class="btns" href="#/ipo/clients/${esc(x.id)}">Open</a></td></tr>`), "")}</div>` : ""}</section>`;
  const apps = applications.map(a => `<tr><td class="w7">${esc(a.ipoName)}</td><td>${day(a.placedOn)}</td><td>${esc(CAT[a.category] || a.category)}</td><td class="r">${a.lots}</td><td class="r">${inr(a.amount)}</td><td>${pill(a.status)}</td></tr>`);
  const rw = rewards.map(r => `<tr><td>${esc(r.title)}</td><td>${esc(r.ipoName)}</td><td>${r.to === "you" ? "You" : "Customer"}</td><td class="r">${inr(r.amount)}</td><td>${pill(r.status)}</td></tr>`);
  return shell("/customers", c.phoneMasked, `Joined ${day(c.linkedAt)} via ${esc(SRC[c.source] || c.source)} · last active ${esc(ago(c.lastSeen))}`, `
    ${clientCard}<div class="kpis">${[["Applications", applications.filter(a => ["applied", "allotted", "not_allotted"].includes(a.status)).length], ["Allotted", applications.filter(a => a.status === "allotted").length], ["Watching", watching.length], ["Saved PANs", c.pans.length]].map(([l, v]) => `<div class="card2 kpi"><span>${l}</span><b>${v}</b></div>`).join("")}</div>
    ${c.pans.length ? `<p class="w6" style="font-size:13px;margin-bottom:14px">PANs: ${c.pans.map(p => `<span class="mono">${esc(p.masked)}</span>`).join(", ")}</p>` : ""}
    <h2 class="w8" style="font-size:16px;margin-bottom:10px">Applications in IPO Saathi</h2>${tbl("Applications", ["IPO", "Placed", "Category", ">Lots", ">Amount", "Status"], apps, "No applications yet. They show in Leads when they watch an open IPO.")}
    <h2 class="w8" style="font-size:16px;margin:20px 0 10px">Watching</h2><div class="chips">${watching.map(w => `<span class="chipp" style="display:inline-flex;align-items:center">${esc(w.name)}</span>`).join("") || `<span class="w6" style="color:var(--muted);font-size:13px">Not watching any IPO.</span>`}</div>
    <h2 class="w8" style="font-size:16px;margin:20px 0 10px">Rewards</h2>${tbl("Rewards", ["Offer", "IPO", "To", ">Amount", "Status"], rw, "No rewards yet.")}
    <p class="w5" style="font-size:12px;color:var(--muted);margin-top:12px">Mobile and PAN are masked. Customers' full details are never shown to partners.</p>`, `<a class="btnq" href="#/customers">${ic("back", 16)} All customers</a>`);
}

function leadsScreen(){
  const e = R.leads(), s = st(e), leads = (ok(e) || {}).leads || [];
  const msg = l => `${l.name} IPO closes on ${day(l.closeDate)}. Check GMP and apply in IPO Saathi: ${location.origin}/ipo/${l.slug}`;
  const body = s === "loading" ? loading() : s === "error" ? errorBox("leads") : leads.length ? leads.map(l => `<section class="card2 sec" style="margin-bottom:16px"><div class="row" style="justify-content:space-between;gap:12px;flex-wrap:wrap"><div><h2>${esc(l.name)}</h2><p class="sub">Closes ${day(l.closeDate)} · ${l.customers.length} customer${l.customers.length === 1 ? "" : "s"} watching but not applied yet</p></div>
      <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btnq" data-act="copy" data-v="${esc(msg(l))}">${ic("copy", 16)} Copy reminder</button><a class="btnq" href="${esc(waHref(msg(l)))}" target="_blank" rel="noopener">${ic("share", 16)} WhatsApp</a></div></div>
      <div style="margin-top:12px">${tbl(`Leads for ${l.name}`, ["Customer", "Last active"], l.customers.map(c => `<tr><td><a href="#/customers/${esc(c.id)}">${esc(c.phoneMasked)}</a></td><td>${esc(ago(c.lastSeen))}</td></tr>`), "")}</div></section>`).join("")
    : `<div class="card2"><p class="empty2">No leads right now. Leads are your customers who watch an IPO that is open for bidding and have not applied yet.</p></div>`;
  return shell("/leads", "Leads", "Customers watching an open IPO who have not applied yet", `${body}<p class="note" style="margin-top:6px">Reminders go out from your own WhatsApp to your group or contacts. IPO Saathi never shares customers' full numbers.</p>`);
}

function offersScreen(){
  const e = R.offers(), s = st(e), d = ok(e) || { offers: [], commission: [] }; R.ipos();
  const ipos = ((ok(cache.peek("ipos")) || {}).ipos || []).filter(i => i.status === "open" || i.status === "upcoming");
  const O = S.offer, E = S.err;
  const mine = d.offers.map(o => `<tr><td class="w7">${esc(o.title)}${o.rejectReason ? `<div class="w5" style="font-size:12px;color:var(--down)">Rejected: ${esc(o.rejectReason)}</div>` : ""}</td><td>${esc(o.ipoName || "Any IPO")}</td><td>${TRIG[o.trigger]}</td><td class="r">${inr(o.amount)}</td><td>${pill(o.status, o.status === "pending" ? "Waiting for approval" : null)}</td><td class="r">${o.rewards}</td><td class="r">${inr(o.committed)}${o.budget ? ` / ${inr(o.budget)}` : ""}</td><td>${["pending", "live", "paused"].includes(o.status) ? `<button class="btns" data-act="endOffer" data-id="${esc(o.id)}">End</button>` : ""}</td></tr>`);
  const comm = d.commission.map(c => `<tr><td class="w7">${esc(c.title)}</td><td>${esc(c.ipoName || "Any IPO")}</td><td>${TRIG[c.trigger]}</td><td class="r">${inr(c.amount)}</td><td>until ${day(c.endsOn)}</td></tr>`);
  const ipoName = O.ipoId ? (ipos.find(i => i.id === O.ipoId) || {}).name || "this IPO" : "any IPO";
  const title = O.title || `Earn ₹${O.amount || 0} ${O.trigger === "applied" ? "when you apply" : "if allotted"}`;
  const maxCost = O.maxRewards && O.amount ? inr(Number(O.maxRewards) * Number(O.amount)) : "no cap set";
  const fe = k => E[k] ? `aria-invalid="true" aria-describedby="fe-${k}"` : "";
  const fm = k => E[k] ? `<p class="ferr" id="fe-${k}">${esc(E[k])}</p>` : "";
  const form = `<form class="card2 sec" data-form="offer" novalidate><h2>Create an offer</h2><p class="sub">An extra reward for your customers, paid by you: the cost is taken from your commission at payout. IPO Saathi approves it first (usually the same day).</p>
    ${E._form ? `<p class="ferr" role="alert">${esc(E._form)}</p>` : ""}
    <label class="flbl" for="o-ipo">IPO</label><select id="o-ipo" name="ipoId" class="inp2" data-input="offer">${[["", "Any IPO open during the offer"], ...ipos.map(i => [i.id, `${i.name} · ${i.status === "open" ? `open till ${day(i.close)}` : `opens ${day(i.open)}`}`])].map(([v, l]) => `<option value="${esc(v)}" ${O.ipoId === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>
    <span class="flbl">Customer earns when</span><div class="chips" role="group">${[["allotted", "They get allotment"], ["applied", "They apply"]].map(([v, l]) => `<button type="button" class="chipp" aria-pressed="${O.trigger === v}" data-act="trig" data-v="${v}">${l}</button>`).join("")}</div>
    ${O.trigger === "applied" ? `<p class="warnb" style="margin-top:10px">Rewards for applying are reviewed carefully (SEBI rules on incentives). “On allotment” is approved faster.</p>` : ""}
    <div class="frow"><div><label class="flbl" for="o-amt">Amount (₹)</label><input id="o-amt" name="amount" type="number" min="1" step="1" class="inp2" value="${esc(O.amount)}" data-input="offer" ${fe("amount")}>${fm("amount")}</div>
      <div><label class="flbl" for="o-max">Max rewards</label><input id="o-max" name="maxRewards" type="number" min="1" step="1" class="inp2" value="${esc(O.maxRewards)}" data-input="offer" ${fe("maxRewards")}>${fm("maxRewards")}</div>
      <div><label class="flbl" for="o-end">Ends</label><input id="o-end" name="endsOn" type="date" class="inp2" value="${esc(O.endsOn || "")}" data-input="offer" ${fe("endsOn")}>${fm("endsOn")}</div></div>
    <label class="flbl" for="o-title">Title customers see</label><input id="o-title" name="title" class="inp2" maxlength="80" placeholder="${esc(title)}" value="${esc(O.title)}" data-input="offer" ${fe("title")}>${fm("title")}
    <label class="flbl" for="o-terms">Terms</label><textarea id="o-terms" name="terms" class="inp2" maxlength="600" data-input="offer">${esc(O.terms)}</textarea>
    <span class="flbl">Preview for your customers</span><div class="prev"><small>FROM ${esc(S.me.firm.toUpperCase())}</small><b>${esc(title)}</b><span>${esc(ipoName)}${O.endsOn ? ` · until ${day(O.endsOn)}` : ""}</span></div>
    <p class="w6" style="font-size:12.5px;color:var(--muted);margin-top:10px">Your maximum cost: ${maxCost}</p>
    <button class="btnp" style="margin-top:14px" ${S.busy ? "disabled" : ""}>${S.busy ? spinner(true) : "Send for approval"}</button></form>`;
  const body = s === "loading" ? loading() : s === "error" ? errorBox("offers") : `<h2 class="w8" style="font-size:16px;margin-bottom:4px">My offers to my customers</h2><p class="sub" style="margin-bottom:10px">You pay for these. The cost is deducted from your earnings at payout.</p>
    ${tbl("My offers", ["Offer", "IPO", "When", ">Amount", "Status", ">Rewards", ">Cost / cap", ""], mine, "No offers yet.")}
    <div class="g2" style="margin-top:18px">${form}<section class="card2 sec"><h2>Commission you earn now</h2><p class="sub">Set by IPO Saathi for your customers' bids.</p><div style="margin-top:12px">${tbl("Commission offers", ["Offer", "IPO", "When", ">Amount", "Ends"], comm, "No commission offers live right now.")}</div></section></div>`;
  return shell("/offers", "My offers", "", body);
}

function earningsScreen(){
  const e = R.earnings(), s = st(e);
  if (s !== "ok") return shell("/earnings", "Earnings", "", s === "loading" ? loading() : errorBox("earnings"));
  const d = e.d, T = d.totals, N = d.nextPayout;
  const kpis = `<div class="kpis">${[["Pending", inr(T.pending), "Waiting for close / allotment"], ["Confirmed", inr(T.confirmed), "Goes into the next payout"], ["Next payout (estimate)", inr(N.net), N.belowMinimum ? `Below the ${inr(N.minimum)} minimum: rolls over` : `After ${inr(N.deduction)} offer costs${N.tds ? ` and ${inr(N.tds)} TDS` : ""}`], ["Paid to you", inr(T.paid), `${inr(T.inPayout)} being paid`]].map(([l, v, sub]) => `<div class="card2 kpi"><span>${l}</span><b>${v}</b><span>${sub}</span></div>`).join("")}</div>`;
  const ledger = d.ledger.map(l => `<tr><td>${day(l.createdAt)}</td><td>${esc(l.customer)}</td><td>${esc(l.ipoName)}</td><td>${esc(l.title)}${l.type === "own_offer" ? ' <span class="w5" style="font-size:11px;color:var(--muted)">· your offer</span>' : ""}</td><td class="r ${l.amount < 0 ? "neg" : "pos"}">${l.amount < 0 ? "−" : "+"}${inr(Math.abs(l.amount))}</td><td>${pill(l.status)}</td></tr>`);
  const pays = d.payouts.map(p => `<tr><td>Up to ${day(p.upTo)}</td><td class="r">${inr(p.gross)}</td><td class="r neg">${p.deduction ? `−${inr(p.deduction)}` : "₹0"}</td><td class="r">${inr(p.tds)}</td><td class="r w8">${inr(p.net)}</td><td class="mono">${esc(p.utr || "—")}</td><td>${pill(p.status === "paid" ? "paid" : "pending", p.status === "paid" ? "Paid" : "Being paid")}</td></tr>`);
  return shell("/earnings", "Earnings", `Payouts to ${esc(S.me.bank || "your bank on file")}`, `${kpis}<div class="row" style="justify-content:space-between;margin-bottom:10px"><h2 class="w8" style="font-size:16px">Ledger</h2><button class="btns" data-act="statement">${ic("file", 14)} Download statement</button></div>${tbl("Earnings ledger", ["Date", "Customer", "IPO", "From", ">Amount", "Status"], ledger, "Nothing yet. Commission appears when your customers bid in IPO Saathi.")}
    <h2 class="w8" style="font-size:16px;margin:20px 0 10px">Payouts</h2>${tbl("Payouts", ["Period", ">Commission", ">My offer costs", ">TDS", ">Paid", "UTR", "Status"], pays, "No payouts yet.")}`);
}

/* ---------------- render ---------------- */
const route = () => (location.hash.slice(1) || "/").split("?")[0].replace(/\/+$/, "") || "/";
function screen(r){
  if (r === "/application") return SU.screen();
  if (r === "/signup") return signupScreen();
  if (r === "/login") return loginScreen();
  const seg = r.split("/").filter(Boolean);
  if (r === "/") return dashScreen();
  if (r === "/customers") return customersScreen();
  if (seg[0] === "customers" && seg[1]) return customerScreen(decodeURIComponent(seg[1]));
  if (r === "/leads") return leadsScreen();
  if (r === "/offers") return offersScreen();
  if (r === "/earnings") return earningsScreen();
  const mk = MK.screen(r); if (mk) return mk;
  const ip = IPO.screen(r); if (ip) return ip;
  return shell(r, "Not found", "", `<div class="card2"><p class="empty2">This page doesn't exist.</p></div>`);
}
function render(soft){
  const app = document.getElementById("app"), r = route();
  if (!S.known){ setHTML(app, `<main id="main" class="center" style="min-height:100vh" aria-busy="true">${spinner()}</main>`); return; }
  if (S.app && r !== "/application"){ location.replace("#/application"); return; }
  if (!S.me && !S.app && r !== "/login" && r !== "/signup"){ location.replace("#/login"); return; }
  if (!S.me && !S.app && S.login.step === "phone" && S.login.signup !== (r === "/signup")) S.login = { ...S.login, signup: r === "/signup", err: "", unknown: false };
  if (S.me && ["/login", "/signup", "/application"].includes(r)){ location.replace("#/"); return; }
  const nav = r !== S.lastRoute;
  if (nav){ S.lastRoute = r; S.err = {}; scrollTo(0, 0); }
  const a = document.activeElement, keep = soft && a && a.id ? { id: a.id, s: a.selectionStart, e: a.selectionEnd } : null;
  setHTML(app, screen(r));
  MK.paint();
  if (keep){ const el = document.getElementById(keep.id); if (el){ el.focus({ preventScroll: true }); try { if (keep.s != null) el.setSelectionRange(keep.s, keep.e); } catch {} } }
  if (nav && !soft){ const h = app.querySelector("h1[tabindex]"); if (h) h.focus({ preventScroll: true }); document.title = `${h ? h.textContent + " · " : ""}IPO Saathi Partner`; }
}

/* ---------------- actions ---------------- */
const ACT = {
  navIpo(){ S.navIpo = !(S.navIpo ?? true); render(true); },
  retry(){ cache.retryFailed(); render(); },
  changePhone(){ S.login = { step: "phone", phone: S.login.phone, err: "", busy: false, signup: S.login.signup }; render(); focusSoon("#lp"); },
  toSignup(){ location.hash = "#/signup"; },
  async copy(el){ try { await navigator.clipboard.writeText(el.dataset.v); toast("Copied.", 24); } catch { toast(el.dataset.v, 24); } },
  cf(el){ S.cf = el.dataset.v; render(); },
  trig(el){ readOffer(); S.offer.trigger = el.dataset.v; render(); },
  logout(){
    confirmDlg("Sign out?", "You can sign back in with your mobile number.", "Sign out", async () => {
      try { await papi("/logout", { method: "POST", body: {}, auth: true }); } catch {}
      S.me = null; S.csrf = null; cache.clear(); location.hash = "#/login"; render();
    });
  },
  endOffer(el){
    confirmDlg("End this offer?", "No new rewards will be earned from it. Rewards already earned stay as they are.", "End offer", async () => {
      try { await papi(`/offers/${encodeURIComponent(el.dataset.id)}/end`, { method: "POST", body: {} }); } catch (e){ toast(errMsg(e), 24); return; }
      cache.clear("offers"); render(); toast("Offer ended.", 24);
    });
  },
  statement(){
    const d = ok(cache.peek("earnings")); if (!d) return;
    const rows = [["Date", "Customer", "IPO", "From", "Amount (INR)", "Status"], ...d.ledger.map(l => [String(l.createdAt).slice(0, 10), l.customer, l.ipoName, l.title, l.amount, l.status])];
    const csv = rows.map(r => r.map(v => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(",")).join("\r\n") + "\r\n";
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = `iposaathi-earnings-${S.me.code}.csv`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
  },
};
function readOffer(){
  const f = document.querySelector("[data-form=offer]"); if (!f) return;
  for (const k of ["ipoId", "amount", "maxRewards", "endsOn", "title", "terms"]) S.offer[k] = f.elements[k].value;
}
const FORMS = {
  async phone(f){
    const L = S.login, d = f.phone.value.replace(/[\s-]/g, "").replace(/^\+?91(?=\d{10}$)/, "").replace(/^0(?=\d{10}$)/, "");
    L.phone = d;
    if (!/^[6-9]\d{9}$/.test(d)){ L.err = "Enter a valid 10-digit mobile number"; render(); focusSoon("#lp"); return; }
    L.busy = true; L.err = ""; L.unknown = false; render();
    try { const r = await papi("/request-otp", { method: "POST", body: { phone: d, signup: !!L.signup }, auth: true }); S.login = { step: "otp", phone: d, signup: L.signup, err: "", busy: false, devCode: r && r.devCode ? String(r.devCode) : null }; render(); focusSoon("#lc"); }
    catch (e){ L.busy = false; L.err = (e.fields && e.fields.phone) || errMsg(e); L.unknown = e.status === 404 && !L.signup; render(); focusSoon("#lp"); }
  },
  async otp(f){
    const L = S.login, c = f.code.value.trim();
    if (!c){ L.err = "Enter the code"; render(); focusSoon("#lc"); return; }
    L.busy = true; L.err = ""; render();
    try {
      await papi("/verify-otp", { method: "POST", body: { phone: L.phone, code: c }, auth: true });
      await loadMe(); S.login = { step: "phone", phone: "", err: "", busy: false }; location.hash = S.app ? "#/application" : "#/"; render(); if (S.me) toast(`Welcome, ${S.me.name}`, 24);
    } catch (e){ L.busy = false; L.err = (e.fields && e.fields.code) || errMsg(e); render(); focusSoon("#lc"); }
  },
  async offer(f){
    if (S.busy) return;
    readOffer(); const O = S.offer, E = {};
    if (!(Number(O.amount) >= 1 && Number.isInteger(Number(O.amount)))) E.amount = "Enter whole rupees, 1 or more.";
    if (!O.endsOn) E.endsOn = "Pick an end date.";
    S.err = E;
    if (Object.keys(E).length){ render(); focusSoon("[aria-invalid=true]"); return; }
    const title = O.title || f.title.placeholder;
    S.busy = true; render();
    try {
      await papi("/offers", { method: "POST", body: { title, ipoId: O.ipoId || null, trigger: O.trigger, amount: Number(O.amount), maxRewards: O.maxRewards ? Number(O.maxRewards) : null, budget: O.maxRewards ? Number(O.maxRewards) * Number(O.amount) : null, endsOn: O.endsOn, terms: O.terms } });
      S.busy = false; S.offer = { ...S.offer, title: "", maxRewards: "" }; cache.clear("offers"); render(); toast("Sent for approval.", 24);
    } catch (e){
      S.busy = false; S.err = e.fields ? Object.fromEntries(Object.entries(e.fields).map(([k, v]) => [k === "budget" ? "maxRewards" : k, v])) : { _form: errMsg(e) }; render(); focusSoon("[aria-invalid=true]");
    }
  },
};
document.addEventListener("click", e => {
  if (e.target.closest("#skip")){ e.preventDefault(); const m = document.getElementById("main"); if (m) m.focus(); return; }
  const el = e.target.closest("[data-act]");
  const act = el && (ACT[el.dataset.act] || IPO.ACT[el.dataset.act] || SU.ACT[el.dataset.act] || MK.ACT[el.dataset.act]);
  if (act){ e.preventDefault(); act(el); }
});
document.addEventListener("submit", e => { const f = e.target.closest("[data-form]"); if (f && (FORMS[f.dataset.form] || SU.FORMS[f.dataset.form])){ e.preventDefault(); (FORMS[f.dataset.form] || SU.FORMS[f.dataset.form])(f); } });
document.addEventListener("input", e => {
  const k = e.target.dataset.input;
  if (k === "q"){ S.q = e.target.value; render(true); }
  if (k === "offer"){ readOffer(); render(true); }
  if (k && (SU.onInput(e.target) || MK.onInput(e.target) || IPO.onInput(e.target))) return;
});
document.addEventListener("change", e => { const el = e.target.closest("[data-change]"); if (el) IPO.onChange(el); if (e.target.dataset.input) MK.onChange(e.target); });
addEventListener("hashchange", () => render());

const IPO = createIpo({ S, papi, cache, shell, loading, errorBox, tbl, inr, day, pill, errMsg, focusSoon, st, ok, render: soft => render(soft) });
const MK = createMarketing({ S, papi, cache, shell, loading, errorBox, day, errMsg, st, ok, waHref, render: soft => render(soft) });
const SU = createSignup({ S, papi, render: soft => render(soft), errMsg, focusSoon,
  setApplicant(a, csrf){ S.app = a; if (csrf) S.csrf = csrf; },
  /* quiet: no question asked; phone: fill it in on the sign-in screen */
  signOut(quiet, phone = ""){
    const go = async () => {
      try { await papi("/logout", { method: "POST", body: {}, auth: true }); } catch {}
      SU.reset(); S.app = null; S.csrf = null; S.login = { step: "phone", phone, err: "", busy: false, signup: false }; location.hash = "#/login"; render();
    };
    if (quiet) go(); else confirmDlg("Sign out?", S.app.status === "new" ? "Your details are not sent yet and will be cleared." : "Sign in again with this mobile number to see your request.", "Sign out", go);
  } });

/* ---------------- boot ---------------- */
async function loadMe(){
  try { const d = await papi("/me", { auth: true }); S.me = d.broker || null; S.app = d.applicant || null; S.csrf = d.csrf || S.csrf; }
  catch (e){ if (e.status === 401){ S.me = null; S.app = null; } else throw e; }
}
(async () => {
  try { await loadMe(); } catch { /* offline: show sign in */ }
  S.known = true; render();
})();
