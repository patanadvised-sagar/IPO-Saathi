/* Work item 15 — customer app additions (additive): offer badge + offers card, broker invite link
   (/b/CODE → /?ref=CODE), Profile → My rewards / Payout details / Your broker. Existing screens only
   call into this module at a few marked points; nothing else in them changes. */
import { esc, ic, groupIndian, spinner, toast, fmtDate } from "./kit.js";
import { api } from "./api.js";
import { UI, cache, member, LS } from "./store.js";
import { tabsLayout, backHeader, emptyCard, errorCard, bp, lbl, chip } from "./ui.js";

const REF_KEY = "ipo.ref";
const inr = n => "₹" + groupIndian(Number(n) || 0);
const day = s => s ? fmtDate(String(s).slice(0, 10) + "T12:00:00Z") : "";
const wrap = () => bp() !== "mobile" ? "max-width:720px;margin:0 auto;width:100%;" : "";
UI.pu = UI.pu || { err: {}, busy: false, method: null, rf: "all", code: "" };

/* ---------------- resources ---------------- */
export const PR = {
  offers: () => cache.need("offers", async () => (await api("/api/offers")).offers || []),
  broker: () => cache.need("pbroker", () => api("/api/me/broker")),
  rewards: () => cache.need("rewards", () => api("/api/me/rewards")),
  payout: () => cache.need("payacc", () => api("/api/me/payout-account")),
  refBroker: code => cache.need("ref:" + code, async () => (await api(`/api/brokers/${encodeURIComponent(code)}`)).broker),
};
export function clearPartnerData(){ ["offers", "pbroker", "rewards", "payacc"].forEach(k => cache.clear(k)); }

/* Offers that apply to an IPO: its own offers, plus "any IPO" offers while it is open or upcoming. */
export function offersFor(i){
  const e = cache.peek("offers"); const list = (e && e.d) || [];
  return list.filter(o => o.ipoId ? o.ipoId === i.id : (i.status === "open" || i.status === "upcoming")).sort((a, b) => b.amount - a.amount);
}
/* Green "Earn ₹20" pill on IPO cards (ui.js ipoCard). */
export function offerPill(i){
  if (!cache.peek("offers")) PR.offers();
  const o = offersFor(i);
  if (!o.length) return "";
  return `<span class="pill" data-testid="offer-pill" style="background:var(--upSoft);color:var(--up);gap:4px">${ic("gift", 12, "var(--up)", 2.4)}Earn ${inr(o[0].amount)}</span>`;
}
/* "Offers on this IPO" card at the top of the IPO page's Overview (screens.js overviewPanel). */
export function offerCard(i){
  if (!cache.peek("offers")) PR.offers();
  const o = offersFor(i);
  if (!o.length) return "";
  const how = x => x.trigger === "applied"
    ? `Place your bid in IPO Saathi${i.status === "open" || i.status === "upcoming" ? ` by ${esc(i.closeLabel || day(i.close))}, 5 PM` : ""}. Credited after bidding closes if your bid stays valid.`
    : "Place your bid in IPO Saathi. Credited on allotment day if you get shares.";
  return `<section class="card sf" style="margin-top:14px" data-testid="offers-card">${lbl("OFFERS ON THIS IPO", "var(--up)")}
    ${o.map((x, n) => `<div style="${n ? "border-top:1px solid var(--line);margin-top:12px;padding-top:12px" : "margin-top:10px"}"><div class="row" style="gap:10px;align-items:flex-start"><span class="center" style="width:36px;height:36px;border-radius:12px;background:var(--upSoft);flex:none" aria-hidden="true">${ic("gift", 18, "var(--up)")}</span>
      <div class="f1">${x.from ? `<div class="w7" style="font-size:11px;color:var(--brandInk);letter-spacing:.04em">FROM ${esc(x.from.toUpperCase())}</div>` : ""}<div class="w8" style="font-size:15px">${esc(x.title)}</div><p class="w5 muted" style="font-size:12.5px;line-height:18px;margin-top:3px">${how(x)}${x.endsOn ? ` Offer ends ${esc(day(x.endsOn))}.` : ""}</p>
      ${x.terms ? `<details style="margin-top:6px"><summary class="w7" style="font-size:12.5px;color:var(--brandInk);cursor:pointer">Terms</summary><p class="w5 muted" style="font-size:12.5px;line-height:18px;margin-top:6px">${esc(x.terms)}</p></details>` : ""}</div>
      <span class="w8 tn" style="font-size:16px;color:var(--up)">${inr(x.amount)}</span></div></div>`).join("")}
    ${member() ? "" : `<p class="w6" style="font-size:12.5px;margin-top:12px"><a href="/login?next=${encodeURIComponent(location.pathname)}" style="color:var(--brandInk);text-decoration:underline">Sign in</a> to earn rewards.</p>`}</section>`;
}

/* ---------------- invite link (/b/CODE → /?ref=CODE) ---------------- */
export const refCode = () => { const v = LS.get(REF_KEY); return v && /^[A-Z0-9]{4,10}$/.test(v) ? v : null; };
export function captureRef(params){
  const c = String(params.get("ref") || "").toUpperCase();
  if (/^[A-Z0-9]{4,10}$/.test(c)){ LS.set(REF_KEY, c); return c; }
  return null;
}
export const dropRef = () => LS.set(REF_KEY, null);
/* Card above the sign-in form when the customer arrived through a broker link (screens.js login). */
export function inviteCard(){
  const c = refCode(); if (!c || member()) return "";
  const e = PR.refBroker(c);
  if (e.s === "notfound" || e.s === "error"){ return ""; }
  const b = e.d; if (!b) return `<div class="card sf" style="margin-bottom:18px" aria-busy="true">${spinner()}</div>`;
  const ini = b.firm.split(/\s+/).map(w => w[0]).join("").slice(0, 2).toUpperCase();
  return `<section class="card sf" style="margin-bottom:18px" data-testid="invite-card">${lbl("YOU WERE INVITED BY")}<div class="row" style="gap:12px;margin-top:10px"><span class="center w8" style="width:44px;height:44px;border-radius:14px;background:var(--brandSoft);color:var(--brandInk);flex:none" aria-hidden="true">${esc(ini)}</span><div><div class="w8" style="font-size:16px">${esc(b.firm)}</div><div class="w6 muted" style="font-size:12.5px">Broker code ${esc(b.code)}</div></div></div>
    <p class="w5 muted" style="font-size:12.5px;line-height:18px;margin-top:10px">Sign in to link your account. Your broker sees your app activity (with your mobile and PAN masked) and can offer you rewards on IPOs.</p>
    <button type="button" class="w7" style="font-size:13px;color:var(--brandInk);margin-top:8px" data-act="noBroker" data-testid="invite-skip">Continue without a broker</button></section>`;
}
/* After sign-in: link the invite (only inside the joining window and before the first bid). */
export async function linkRefAfterSignIn(){
  const c = refCode(); if (!c || !member()) return;
  try {
    const r = await api("/api/me/broker", { method: "PUT", body: { code: c, source: "link" } });
    dropRef(); clearPartnerData();
    if (r && r.changed) toast(`You joined with ${r.broker.firm} (${r.broker.code})`, 120);
  } catch (e){
    dropRef();
    if (e.status === 409) toast("Your broker can't be changed from a link any more. Contact support to change it.", 120);
  }
}

/* ---------------- Profile rows (screens.js profile) ---------------- */
export function profileRows(link){
  if (!member()) return "";
  const b = PR.broker(), rw = PR.rewards(), pa = PR.payout();
  const bd = b.d, rd = rw.d, pd = pa.d;
  const rSub = rd ? (rd.totals.confirmed || rd.totals.paid || rd.totals.pending ? `${inr(rd.totals.confirmed)} to be paid · ${inr(rd.totals.paid)} paid` : "None yet") : "…";
  const pSub = pd ? (pd.account ? (pd.account.method === "upi" ? `UPI ${pd.account.upiMasked}` : `Bank ${pd.account.accMasked}`) : "Add UPI or bank") : "…";
  const bSub = bd ? (bd.broker ? `${bd.broker.firm} · ${bd.broker.code}` : bd.canChange ? "Add a broker code" : "None (Direct)") : "…";
  const fit = t => `<span class="ell" style="display:inline-block;max-width:${bp() === "mobile" ? 150 : 260}px;vertical-align:bottom">${esc(t)}</span>`;
  return `<div class="sf" style="border-radius:20px;margin-top:14px;overflow:hidden" data-testid="profile-partner-rows">${link("My rewards", fit(rSub), "/rewards", null, false, null, "rewards")}<div class="sepm"></div>${link("Payout details", fit(pSub), "/payout-details", null, false, null, "payout")}<div class="sepm"></div>${link("Your broker", fit(bSub), "/broker", null, false, null, "broker")}</div>`;
}

/* ---------------- screens ---------------- */
const needSignIn = (key, title, path) => tabsLayout("profile", `<div class="fade" style="padding:12px 0 24px;${wrap()}">${backHeader(title)}<div style="padding:16px">${emptyCard("Sign in first", "Sign in with your mobile number to see this.", { icon: "login", action: `<a class="retry ps" href="/login?next=${encodeURIComponent(path)}" style="display:inline-flex;align-items:center">Sign in</a>` })}</div></div>`);
const page = (title, inner) => tabsLayout("profile", `<div class="fade" style="padding:12px 0 24px;${wrap()}">${backHeader(title)}<div style="padding:16px">${inner}</div></div>`);
const ST = { pending: ["warnSoft", "warn"], on_hold: ["warnSoft", "warn"], confirmed: ["blueSoft", "blue"], in_payout: ["blueSoft", "blue"], paid: ["upSoft", "up"], not_eligible: ["line", "muted"], cancelled: ["line", "muted"] };

export function rewardsScreen(){
  if (!member()) return needSignIn("rewards", "My rewards", "/rewards");
  const e = PR.rewards();
  if (e.s === "error") return page("My rewards", errorCard("your rewards"));
  if (!e.d) return page("My rewards", `<div role="status" aria-busy="true">${spinner()}<span class="sr">Loading…</span></div>`);
  const { totals: T, rewards } = e.d, f = UI.pu.rf;
  const list = rewards.filter(r => f === "all" || (f === "pending" ? ["pending", "on_hold"].includes(r.status) : f === "confirmed" ? ["confirmed", "in_payout"].includes(r.status) : r.status === f));
  const pa = PR.payout().d;
  const tiles = `<div class="row" style="gap:10px">${[["Pending", T.pending, "warn"], ["Confirmed", T.confirmed, "blue"], ["Paid", T.paid, "up"]].map(([l, v, c]) => `<div class="card sf f1" style="padding:14px">${lbl(l)}<div class="tn w8" style="font-size:20px;margin-top:4px;color:var(--${c})">${inr(v)}</div></div>`).join("")}</div>
    <p class="w5 muted" style="font-size:12.5px;line-height:18px;margin:12px 2px">Confirmed rewards are paid to your UPI / bank in the next payout.</p>
    ${pa && !pa.account ? `<a class="card sf row ps" href="/payout-details" style="gap:10px;margin-bottom:12px">${ic("wallet", 20, "var(--brandInk)")}<span class="f1 w7" style="font-size:14px">Add payout details so we can pay you</span>${ic("chev", 18, "var(--muted)")}</a>` : ""}`;
  const chips = `<div class="row" role="group" aria-label="Filter rewards" style="gap:8px;overflow-x:auto;margin-bottom:12px">${[["all", "All"], ["pending", "Pending"], ["confirmed", "Confirmed"], ["paid", "Paid"], ["not_eligible", "Not eligible"]].map(([k, l]) => chip(l, f === k, "rf", `data-v="${k}"`)).join("")}</div>`;
  const rows = list.map(r => { const c = ST[r.status] || ST.pending; return `<div class="row" style="gap:12px;padding:14px 16px;align-items:flex-start"><span class="center" style="width:40px;height:40px;border-radius:12px;background:var(--brandSoft);flex:none" aria-hidden="true">${ic("gift", 18, "var(--brandInk)")}</span>
    <div class="f1" style="min-width:0"><div class="w7 ell" style="font-size:14px">${esc(r.ipoName)}</div><div class="w6 muted ell" style="font-size:12px;margin-top:2px">${esc(r.title)}${r.from ? ` · ${esc(r.from)}` : ""}</div><div class="w5 muted" style="font-size:12px;margin-top:2px">${esc(r.utr ? `UTR ${r.utr}` : r.reason || day(r.createdAt))}</div></div>
    <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;flex:none"><span class="tn w8" style="font-size:15px">${inr(r.amount)}</span><span class="pill" style="background:var(--${c[0]});color:var(--${c[1]})">${esc(r.statusLabel)}</span></div></div>`; });
  const body = rows.length ? `<div class="sf" style="border-radius:20px;overflow:hidden">${rows.join('<div class="sepm"></div>')}</div>` : emptyCard(rewards.length ? "Nothing in this view" : "Nothing here yet", "Apply for IPOs with an “Earn” badge to collect rewards.", { icon: "gift" });
  return page("My rewards", `${tiles}${chips}${body}`);
}

export function payoutScreen(){
  if (!member()) return needSignIn("payacc", "Payout details", "/payout-details");
  const e = PR.payout();
  if (e.s === "error") return page("Payout details", errorCard("your payout details"));
  if (!e.d) return page("Payout details", `<div role="status" aria-busy="true">${spinner()}</div>`);
  const a = e.d.account, P = UI.pu, m = P.method || (a && a.method) || "upi", E = P.err;
  const fld = (name, label, extra = "") => `<label class="w7 muted" style="display:block;font-size:12px;margin:14px 0 6px" for="pa-${name}">${label}</label><input id="pa-${name}" name="${name}" class="w7" style="width:100%;height:50px;border-radius:14px;border:1.5px solid ${E[name] ? "var(--down)" : "var(--line)"};background:var(--card);padding:0 14px;font-size:15px;color:var(--ink)" ${E[name] ? `aria-invalid="true" aria-describedby="pae-${name}"` : ""} ${extra}>${E[name] ? `<p class="err" id="pae-${name}" style="margin-top:6px">${esc(E[name])}</p>` : ""}`;
  const saved = a ? `<div class="card sf row" style="gap:10px;margin-bottom:14px">${ic("shieldCheck", 20, "var(--up)")}<div class="f1"><div class="w7" style="font-size:14px">${a.method === "upi" ? `UPI ${esc(a.upiMasked)}` : `Bank ${esc(a.accMasked)} · ${esc(a.ifsc)}`}</div><div class="w5 muted" style="font-size:12px">${esc(a.name)} · saved</div></div></div>` : "";
  return page("Payout details", `${saved}<p class="w5 muted" style="font-size:13px;line-height:19px">Where we send your rewards. The name must match your PAN.</p>
    <form data-form="payacc" novalidate class="card sf" style="margin-top:12px"><div class="row" role="group" aria-label="Payout method" style="gap:8px">${chip("UPI ID", m === "upi", "paMethod", 'data-v="upi" type="button"')}${chip("Bank account", m === "bank", "paMethod", 'data-v="bank" type="button"')}</div>
      ${fld("name", "Name as per bank", `autocomplete="name" value="${esc(a ? a.name : "")}"`)}
      ${m === "upi" ? fld("upi", "UPI ID", 'placeholder="name@bank" autocomplete="off" inputmode="email"') : `${fld("acc", "Account number", 'inputmode="numeric" autocomplete="off"')}${fld("ifsc", "IFSC", 'maxlength="11" autocomplete="off" style="text-transform:uppercase"')}`}
      <button class="ps center" style="width:100%;height:52px;border-radius:14px;margin-top:18px;background:var(--brand);color:#fff;font-weight:700;font-size:15px" ${P.busy ? "disabled" : ""} data-testid="save-payout">${P.busy ? spinner(true) : a ? "Update payout details" : "Save payout details"}</button>
      <p class="w5 muted" style="font-size:12px;text-align:center;margin-top:10px">Stored encrypted. Only the last digits are shown.</p></form>`);
}

export function brokerScreen(){
  if (!member()) return needSignIn("pbroker", "Your broker", "/broker");
  const e = PR.broker();
  if (e.s === "error") return page("Your broker", errorCard("your broker"));
  if (!e.d) return page("Your broker", `<div role="status" aria-busy="true">${spinner()}</div>`);
  const { broker: b, canChange, windowDays } = e.d, E = UI.pu.err;
  const card = b ? `<div class="card sf"><div class="row" style="gap:12px"><span class="center w8" style="width:48px;height:48px;border-radius:16px;background:var(--brandSoft);color:var(--brandInk);flex:none" aria-hidden="true">${esc(b.firm.split(/\s+/).map(w => w[0]).join("").slice(0, 2).toUpperCase())}</span><div><div class="w8" style="font-size:16px">${esc(b.firm)}</div><div class="w6 muted" style="font-size:12.5px">Code ${esc(b.code)} · linked via ${b.source === "link" ? "invite link" : b.source === "admin" ? "IPO Saathi" : b.source === "client" ? "your broker (you are their client)" : "code"}</div></div></div>
      <p class="w5 muted" style="font-size:12.5px;line-height:18px;margin-top:12px">Your broker sees your app activity with your mobile and PAN masked. ${canChange ? "" : "To change broker now, contact support."}</p></div>` : "";
  const form = canChange ? `<form data-form="brokerCode" novalidate class="card sf" style="margin-top:14px"><div class="w7" style="font-size:15px">${b ? "Change broker" : "Have a broker code?"}</div><p class="w5 muted" style="font-size:12.5px;line-height:18px;margin-top:4px">Add it within ${windowDays} days of joining and before your first bid.</p>
      <label class="w7 muted" style="display:block;font-size:12px;margin:14px 0 6px" for="bc">Broker code</label><input id="bc" name="code" class="w8" style="width:100%;height:50px;border-radius:14px;border:1.5px solid ${E.code ? "var(--down)" : "var(--line)"};background:var(--card);padding:0 14px;font-size:16px;letter-spacing:2px;text-transform:uppercase;color:var(--ink)" maxlength="10" autocomplete="off" placeholder="SHRM24" ${E.code ? 'aria-invalid="true" aria-describedby="bce"' : ""}>${E.code ? `<p class="err" id="bce" style="margin-top:6px">${esc(E.code)}</p>` : ""}
      <button class="ps center" style="width:100%;height:52px;border-radius:14px;margin-top:16px;background:var(--brand);color:#fff;font-weight:700;font-size:15px" ${UI.pu.busy ? "disabled" : ""} data-testid="link-broker">${UI.pu.busy ? spinner(true) : "Link broker"}</button></form>`
    : b ? "" : emptyCard("No broker", "You're a direct IPO Saathi customer. Broker codes can only be added in your first days and before your first bid.", { icon: "user" });
  return page("Your broker", `${card}${form}`);
}

/* ---------------- actions + forms (merged into app.js) ---------------- */
export function makeActions(render, go){
  return {
    ACT: {
      noBroker(){ dropRef(); render(); toast("Okay, no broker linked.", 120); },
      rf(el){ UI.pu.rf = el.dataset.v; render(); },
      paMethod(el){ UI.pu.method = el.dataset.v; UI.pu.err = {}; render(); },
    },
    FORMS: {
      async payacc(f){
        const P = UI.pu; if (P.busy) return;
        const e = cache.peek("payacc"); const a = e && e.d && e.d.account;
        const m = P.method || (a && a.method) || "upi";
        const body = { method: m, name: f.name.value.trim() };
        if (m === "upi") body.upi = f.upi.value.trim(); else { body.acc = f.acc.value.replace(/\s/g, ""); body.ifsc = f.ifsc.value.trim().toUpperCase(); }
        P.busy = true; P.err = {}; render();
        try { const r = await api("/api/me/payout-account", { method: "PUT", body }); cache.set("payacc", r); P.busy = false; P.method = null; render(); toast("Payout details saved.", 120); }
        catch (err){ P.busy = false; P.err = err.fields || {}; render(); toast(err.message, 120); }
      },
      async brokerCode(f){
        const P = UI.pu; if (P.busy) return;
        const code = f.code.value.trim().toUpperCase();
        if (!/^[A-Z0-9]{4,10}$/.test(code)){ P.err = { code: "Enter a valid broker code." }; render(); return; }
        P.busy = true; P.err = {}; render();
        try { const r = await api("/api/me/broker", { method: "PUT", body: { code, source: "code" } }); P.busy = false; clearPartnerData(); render(); toast(`Linked to ${r.broker.firm}.`, 120); }
        catch (err){ P.busy = false; P.err = { code: (err.fields && err.fields.code) || err.message }; render(); }
      },
    },
  };
}
