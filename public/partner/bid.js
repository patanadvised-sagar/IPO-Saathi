/* IPO Saathi — public IPO bidding link (/bid/<BROKERCODE>). A broker's client picks an open IPO and
   applies with their PAN + the mobile number the broker saved for them. No inline handlers (CSP). */
import { esc, ic, groupIndian, spinner, request, setHTML, logoLockup } from "/js/kit.js";

const CAT = { retail: "Individual", hni: "HNI", employee: "Employee" };
const CUTOFF_OK = new Set(["retail", "employee"]);
const code = (location.pathname.match(/^\/bid\/([A-Za-z0-9]{4,10})/) || [])[1] || "";
const api = (p, o) => request(`/api/partner/public/${encodeURIComponent(code)}${p}`, o).then(r => r.data);
const S = { info: null, err: "", ipoId: "", f: { pan: "", mobile: "", category: "retail", qty: "", price: "", cutoff: true, upi: "" }, E: {}, busy: false, done: null };
const app = document.getElementById("app");
const inr = n => "₹" + groupIndian(n);
const MONS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = s => { const d = new Date(String(s).slice(0, 10) + "T00:00:00Z"); return `${d.getUTCDate()} ${MONS[d.getUTCMonth()]}`; };
const fe = k => S.E[k] ? `<p class="ferr" id="fe-${k}">${esc(S.E[k])}</p>` : "";
const inv = k => S.E[k] ? `aria-invalid="true" aria-describedby="fe-${k}"` : "";
const ipo = () => (S.info && S.info.ipos.find(i => i.id === S.ipoId)) || null;
const minQty = (i, cat) => { const L = i.limits; if (!L) return i.lot; return ((cat === "hni" ? L.hni : L.retail).minLots || 1) * i.lot; };

function amountOf(i){ const q = Number(S.f.qty), p = S.f.cutoff ? i.priceHigh : Number(S.f.price); return q > 0 && p > 0 ? q * p : 0; }

function view(){
  const brand = `<header class="bidhead">${logoLockup("sm")}<span class="bidfirm">${S.info ? `via <b>${esc(S.info.broker.firm)}</b>` : ""}</span></header>`;
  if (S.err && !S.info) return `${brand}<section class="card2 sec"><h1 class="bidh1">Link not available</h1><p class="sub">${esc(S.err)}</p></section>`;
  if (!S.info) return `${brand}<div class="center">${spinner()}</div>`;
  if (S.done){ const d = S.done;
    return `${brand}<section class="card2 sec bidok" role="status"><div class="okmark">${ic("check", 28)}</div><h1 class="bidh1">Application placed</h1>
      <p class="sub">${esc(d.name)} · ${esc(d.ipoName)} · ${groupIndian(d.qty)} shares · ${inr(d.amount)}</p>
      <div class="codebox bidcode"><div><div class="lbl2">Application number</div><div class="codebig">${esc(d.appNo)}</div></div></div>
      <p class="sub">${d.payMode === "upi" ? `You'll get a UPI mandate request on <b>${esc(d.upi)}</b> once the bid reaches the exchange. Approve it in your UPI app before the issue closes.` : `The amount will be blocked in your bank account (ASBA) by ${esc(d.firm)}.`}</p>
      <div class="btnrow bidcenter"><button class="btnq" data-act="again">Apply for another IPO</button></div></section>`; }
  const list = S.info.ipos;
  if (!list.length) return `${brand}<section class="card2 sec"><h1 class="bidh1">No IPO open right now</h1><p class="sub">There's no IPO open for bidding today. Please check again when the next one opens.</p></section>`;
  const i = ipo(), f = S.f;
  const cards = `<div class="bidipos" role="radiogroup" aria-label="Open IPOs">${list.map(x => `<button class="bidipo${x.id === S.ipoId ? " on" : ""}" role="radio" aria-checked="${x.id === S.ipoId}" data-act="ipo" data-v="${esc(x.id)}"><b>${esc(x.name)}</b><span>${esc(x.type)} · ₹${groupIndian(x.priceLow)}–${groupIndian(x.priceHigh)} · lot ${groupIndian(x.lot)}</span><span>Closes ${day(x.close)}</span></button>`).join("")}</div>`;
  let form = "";
  if (i){
    const amt = amountOf(i), lots = Number(f.qty) / i.lot;
    form = `<form class="card2 sec bidform" data-form="apply" novalidate>
      <h2>Your details</h2>
      <div class="frow"><div><label class="flbl" for="b-pan">PAN</label><input id="b-pan" class="inp2 up" maxlength="10" autocomplete="off" value="${esc(f.pan)}" data-k="pan" ${inv("pan")}>${fe("pan")}</div>
        <div><label class="flbl" for="b-mob">Mobile number</label><input id="b-mob" class="inp2" data-mobile inputmode="numeric" autocomplete="tel" value="${esc(f.mobile)}" data-k="mobile" ${inv("mobile")}><p class="hint">The number your broker has on file.</p>${fe("mobile")}</div></div>
      <h2 class="bidh2">Your bid</h2>
      <span class="flbl">Category</span><div class="chips" role="group" aria-label="Category">${Object.entries(CAT).map(([k, l]) => `<button type="button" class="chipp" aria-pressed="${f.category === k}" data-act="cat" data-v="${k}">${l}</button>`).join("")}</div>
      <div class="frow"><div><label class="flbl" for="b-q">Quantity (shares)</label><div class="stepbox"><button type="button" class="btns" data-act="lot" data-v="-1" aria-label="One lot less">−</button><input id="b-q" class="inp2" inputmode="numeric" value="${esc(f.qty)}" data-k="qty" ${inv("qty")}><button type="button" class="btns" data-act="lot" data-v="1" aria-label="One lot more">+</button></div><p class="hint">${Number.isInteger(lots) && lots > 0 ? `${lots} lot${lots === 1 ? "" : "s"} · ` : ""}lot of ${groupIndian(i.lot)}</p>${fe("qty")}</div>
        <div><label class="flbl" for="b-p">Price (₹)</label><input id="b-p" class="inp2" inputmode="numeric" value="${esc(f.cutoff ? String(i.priceHigh) : f.price)}" ${f.cutoff ? "disabled" : ""} data-k="price" ${inv("price")}>
          <label class="ck"><input type="checkbox" data-k="cutoff" ${f.cutoff ? "checked" : ""} ${CUTOFF_OK.has(f.category) ? "" : "disabled"}> Cut-off price</label>${fe("price")}${fe("cutoff")}</div></div>
      <div><label class="flbl" for="b-upi">UPI ID <span class="w5">(optional, uses your saved UPI if blank)</span></label><input id="b-upi" class="inp2" placeholder="9876543210@ybl" autocomplete="off" value="${esc(f.upi)}" data-k="upi" ${inv("upi")}>${fe("upi")}</div>
      <div class="sumbox"><div><span class="lbl2">Amount</span><b>${amt ? inr(amt) : "—"}</b></div><div><span class="lbl2">Closes</span><b>${day(i.close)}</b></div></div>
      ${S.E._form ? `<p class="ferr" role="alert">${esc(S.E._form)}</p>` : ""}${S.E.payment ? `<p class="ferr">${esc(S.E.payment)}</p>` : ""}
      <div class="btnrow"><button class="btnp" type="submit" ${S.busy ? "disabled" : ""}>${S.busy ? spinner(true) : "Apply"}</button></div>
      <p class="hint">By applying you confirm you have read the offer document. ${esc(S.info.broker.firm)} places this application for you.</p></form>`;
  }
  return `${brand}<section class="card2 sec"><h1 class="bidh1">Apply for an IPO</h1><p class="sub">Pick an IPO that's open today.</p>${cards}</section>${form}`;
}
function render(){ setHTML(app, view()); app.setAttribute("aria-busy", "false"); }
function pickIpo(id){ const i = S.info.ipos.find(x => x.id === id); if (!i) return; S.ipoId = id; S.f.qty = String(minQty(i, S.f.category)); S.f.price = String(i.priceHigh); S.E = {}; render(); }

app.addEventListener("click", ev => {
  const b = ev.target.closest("[data-act]"); if (!b) return;
  const a = b.dataset.act, i = ipo();
  if (a === "ipo") pickIpo(b.dataset.v);
  if (a === "cat" && i){ S.f.category = b.dataset.v; if (!CUTOFF_OK.has(S.f.category)) S.f.cutoff = false; S.f.qty = String(minQty(i, S.f.category)); S.E = {}; render(); }
  if (a === "lot" && i){ S.f.qty = String(Math.max(i.lot, (Math.round((Number(S.f.qty) || 0) / i.lot) + Number(b.dataset.v)) * i.lot)); render(); }
  if (a === "again"){ S.done = null; S.ipoId = ""; render(); }
});
app.addEventListener("input", ev => {
  const el = ev.target, k = el.dataset.k; if (!k || k === "cutoff") return;
  S.f[k] = k === "qty" || k === "price" ? el.value.replace(/[^\d]/g, "") : el.value;
  if (S.E[k]) delete S.E[k];
  if (k === "qty" || k === "price"){ const i = ipo(); const box = app.querySelector(".sumbox b"); if (i && box) box.textContent = amountOf(i) ? inr(amountOf(i)) : "—"; }
});
app.addEventListener("change", ev => {
  const el = ev.target; if (el.dataset.k !== "cutoff") return; const i = ipo();
  S.f.cutoff = el.checked; if (el.checked && i) S.f.price = String(i.priceHigh); render();
});
app.addEventListener("submit", async ev => {
  ev.preventDefault(); const i = ipo(); if (!i || S.busy) return;
  const f = S.f, E = {};
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(f.pan.trim().toUpperCase())) E.pan = "PAN should be 5 letters, 4 digits, 1 letter.";
  if (!/^(\+?91|0)?[6-9]\d{9}$/.test(f.mobile.replace(/[\s-]/g, ""))) E.mobile = "Enter your 10-digit mobile number.";
  if (!(Number(f.qty) > 0)) E.qty = "Enter the number of shares.";
  if (Object.keys(E).length){ S.E = E; render(); const x = app.querySelector("[aria-invalid=true]"); if (x) x.focus(); return; }
  S.busy = true; S.E = {}; render();
  try {
    S.done = await api("/apply", { method: "POST", body: { ipoId: i.id, pan: f.pan.trim().toUpperCase(), mobile: f.mobile, category: f.category, qty: Number(f.qty), price: Number(f.cutoff ? i.priceHigh : f.price), cutoff: f.cutoff, upi: f.upi.trim() } });
    S.busy = false; render(); scrollTo(0, 0);
  } catch (e){ S.busy = false; S.E = { ...(e.fields || {}), _form: e.message }; render(); }
});

(async () => {
  try { S.info = await api(""); if (S.info.ipos.length === 1) pickIpo(S.info.ipos[0].id); }
  catch (e){ S.err = e.status === 404 ? "This bidding link isn't valid. Please check the link with your broker." : e.message; }
  render();
})();
