/* Back office: IPO leaflets (list, one leaflet, settings) and the partner's profile page.
   Same conventions as partners.js. Canvases are drawn after each render by lPaint(). */
import { esc, ic, fmtDate, toast, confirmDlg, OFFLINE_MSG } from "/js/kit.js";
import { aapi, cache, ashell, aLoading, aError, st, rerender } from "./core.js";
import { draw, nf, longDate, SAMPLE, ALL } from "/js/leaflet.js";
import { createProfile, prepareLogo } from "/js/profile-form.js";

const L = { route: "", f: "all", d: {}, err: {}, busy: false, up: false, as: "", set: null };
const errMsg = e => e && e.offline ? OFFLINE_MSG : (e && e.message) || "Something went wrong. Try again.";
const ok = e => e && e.s === "ok" ? e.d : null;
const day = s => s ? fmtDate(String(s).slice(0, 10) + "T12:00:00Z") : "";
const enc = encodeURIComponent;
const PR = {
  list: () => cache.need("lf:list", () => aapi("/leaflets")),
  brokers: () => cache.need("p:brokers", () => aapi("/brokers")),
  profile: id => cache.need("lf:prof:" + id, () => aapi(`/brokers/${enc(id)}/profile`)),
};
const upload = b => aapi("/logo", { method: "POST", body: b, raw: true, headers: { "Content-Type": b.type } });
const PF = createProfile({ adm: true, esc, ic, errMsg, toast: m => toast(m, 96), rerender: () => rerender(), load: PR.profile, upload,
  settings: () => (ok(cache.peek("lf:list")) || {}).settings,
  async save(id, body){ const r = await aapi(`/brokers/${enc(id)}/profile`, { method: "PUT", body }); cache.set("lf:prof:" + id, r); cache.clear("p:broker"); } });

const all = () => (ok(PR.list()) || {}).leaflets || [];
const find = id => all().find(l => l.id === id);
const STATE = { published: ["st-live", "Shared with partners"], ready: ["st-pending", "Ready to publish"], need: ["st-pending", "Needs details"], down: ["st-ended", "Taken down"] };
const stateOf = l => l.state === "published" ? "published" : l.state === "down" ? "down" : l.missing.length ? "need" : "ready";
const pill = l => { const [c, t] = STATE[stateOf(l)]; return `<span class="ps-pill ${c}">${t}</span>`; };
const KEYS = { leadManagers: l => l.leadManagers || "", freshShares: l => l.freshShares ?? "", ofsShares: l => l.ofsShares ?? "", faceValue: l => l.faceValue ?? "",
  qib: l => l.reservation?.qib ?? "", nii: l => l.reservation?.nii ?? "", retail: l => l.reservation?.retail ?? "" };
/* the leaflet as it will print, with unsaved changes (the server works the same numbers out again on save) */
function preview(l){
  const d = L.d, n = k => { const v = String(d[k] ?? KEYS[k](l)).replace(/,/g, ""); return v === "" || isNaN(v) ? null : Number(v); };
  const o = { ...l, leadManagers: d.leadManagers ?? l.leadManagers, faceValue: n("faceValue"), freshShares: n("freshShares"), ofsShares: n("ofsShares"), logoUrl: d.logo === undefined ? l.logoUrl : d.logo ? `/logo/${d.logo}` : null };
  const s = (o.freshShares || 0) + (o.ofsShares || 0);
  if (s && (d.freshShares !== undefined || d.ofsShares !== undefined)){ o.sizeLow = s * l.priceLow / 1e7; o.sizeHigh = s * l.priceHigh / 1e7; }
  const q = [n("qib"), n("nii"), n("retail")]; o.reservation = q.every(x => x !== null) ? { qib: q[0], nii: q[1], retail: q[2] } : null;
  return o;
}
const brokers = () => ((ok(cache.peek("p:brokers")) || {}).brokers || []).filter(b => b.status === "active");
const asBrand = () => { const b = brokers().find(x => x.id === L.as); if (!b) return null; const e = PR.profile(b.id); return e.d ? e.d.profile.brand : null; };

/* ---------------- screens ---------------- */
function listScreen(){
  const e = PR.list(), s = st(e);
  if (s !== "ok") return ashell("/leaflets", "IPO leaflets", s === "loading" ? aLoading() : aError("leaflets"));
  const rows = all().filter(l => L.f === "all" || stateOf(l) === L.f), legal = e.d.settings.legal;
  return ashell("/leaflets", "IPO leaflets", `<div class="row" style="justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:16px"><p class="w5 muted" style="font-size:13px;max-width:620px">Every IPO gets a leaflet from the IPO data. Add what the exchange does not send, check it, then publish it to all partners.</p><a class="pbtn2" href="#/leaflets/settings">Leaflet settings</a></div>
    ${legal ? "" : `<div class="acard psec" role="status"><h2>Add the legal line first</h2><p class="psub" style="margin:0">Leaflets can be prepared now, but not published until the legal line (company, CIN, SEBI registration, contact) is filled in <a href="#/leaflets/settings">Leaflet settings</a>.</p></div>`}
    <div class="ptabs lf-tools">${[["all", "All"], ["need", "Needs details"], ["ready", "Ready to publish"], ["published", "Shared"], ["down", "Taken down"]].map(([k, t]) => `<button class="pbtn3" data-act="lfF" data-v="${k}" aria-pressed="${L.f === k}">${t} (${k === "all" ? all().length : all().filter(l => stateOf(l) === k).length})</button>`).join("")}</div>
    <div class="acard ptw"><table class="pt" aria-label="IPO leaflets" style="min-width:760px"><thead><tr><th>IPO</th><th>Bidding dates</th><th>Leaflet</th><th class="r">Shared by</th><th></th></tr></thead><tbody>${rows.map(l => `<tr><td><a href="#/leaflets/i/${esc(enc(l.id))}">${esc(l.name)}</a><div class="w5 muted" style="font-size:12px">${esc(l.type)}, ${esc(l.status)}</div></td><td>${day(l.open)} to ${day(l.close)}</td><td>${pill(l)}${l.missing.length ? `<div class="w5 muted" style="font-size:12px;margin-top:3px">Missing: ${esc(l.missing.join(", "))}</div>` : ""}</td><td class="r">${l.partners ? `${l.partners} partner${l.partners === 1 ? "" : "s"}` : "None yet"}</td><td><a class="pbtn3 lf-open" href="#/leaflets/i/${esc(enc(l.id))}">Open</a></td></tr>`).join("") || `<tr><td colspan="5"><p class="aempty" role="status">No leaflets here.</p></td></tr>`}</tbody></table></div>`);
}
const fld = (l, k, label, x = "", wide = false) => `<div class="${wide ? "pf-w" : ""}"><label class="alabel12" for="lf-${k}">${label}</label><input class="ainp" id="lf-${k}" data-input="lf" data-k="${k}" value="${esc(L.d[k] ?? KEYS[k](l))}" ${x} ${L.err[k] ? `aria-invalid="true" aria-describedby="lfe-${k}"` : ""}>${L.err[k] ? `<p class="aerr" id="lfe-${k}">${esc(L.err[k])}</p>` : ""}</div>`;
function oneScreen(id){
  const e = PR.list(), s = st(e); if (s !== "ok") return ashell("/leaflets", "IPO leaflet", s === "loading" ? aLoading("form") : aError("this leaflet"));
  const l = find(id); if (!l) return ashell("/leaflets", "IPO leaflet", `<div class="acard"><p class="aempty">Leaflet not found. Leaflets are kept for 60 days after the IPO closes.</p></div>`);
  if (!cache.peek("p:brokers")) PR.brokers();
  const pub = l.state === "published", legal = e.d.settings.legal, dirty = Object.keys(L.d).length > 0, url = preview(l).logoUrl;
  const block = dirty ? "Save your changes first." : l.missing.length ? `Add the ${l.missing.join(" and ")} first.` : !legal ? "Add the legal line in Leaflet settings first." : "";
  const num = 'inputmode="numeric" autocomplete="off"';
  return ashell("/leaflets", l.name, `<div style="margin-bottom:16px"><a class="pbtn2" href="#/leaflets">${ic("back", 15)} All leaflets</a></div><div class="lf-ed"><div class="lf-paper"><div class="lf-as"><label class="alabel12" for="lf-as">Preview as</label><select class="ainp" id="lf-as" data-input="lfAs"><option value="">IPO Saathi only</option>${brokers().map(b => `<option value="${esc(b.id)}" ${L.as === b.id ? "selected" : ""}>${esc(b.firm)} (${esc(b.code)})</option>`).join("")}</select></div><canvas data-lf="admin" role="img" aria-label="Leaflet for ${esc(l.name)}"></canvas></div>
    <div class="lf-side"><section class="acard psec"><h2>Publish</h2><p style="margin:8px 0">${pill(l)}</p><p class="psub" id="lf-why">${pub ? `All active partners can see and share it. Shared by ${l.partners || 0} so far.` : block || "Every active partner will see it in their IPO leaflets."}</p>${pub ? `<button class="pbtnd lf-full" data-act="lfPub" data-id="${esc(id)}" data-v="0">Take down</button>` : `<button class="abtn lf-full" data-act="lfPub" data-id="${esc(id)}" data-v="1" ${block || L.busy ? "disabled" : ""}>Publish to partners</button>`}</section>
      <section class="acard psec"><h2>Details the exchange does not send</h2><label class="alabel12">IPO logo</label><div class="pf-logos" style="margin:0">${PF.logoBox(url, "IPO logo")}<label class="pbtn2 pf-up">${L.up ? "Uploading" : url ? "Change logo" : "Upload logo"}<input type="file" id="lf-logo" data-input="lfLogo" accept="image/png,image/jpeg,image/webp" ${L.up ? "disabled" : ""}></label></div>${L.err.logo ? `<p class="aerr" role="alert">${esc(L.err.logo)}</p>` : ""}
        <div class="pf-g">${fld(l, "leadManagers", "Lead managers", 'maxlength="500"', true)}${fld(l, "freshShares", "Fresh issue (shares)", num)}${fld(l, "ofsShares", "Offer for sale (shares)", num)}${fld(l, "faceValue", "Face value (₹)", 'inputmode="decimal"')}</div>
        <div class="pf-g lf-3">${fld(l, "qib", "QIB %", 'inputmode="decimal"')}${fld(l, "nii", "HNI %", 'inputmode="decimal"')}${fld(l, "retail", "Retail %", 'inputmode="decimal"')}</div>
        <div class="row" style="gap:10px;margin-top:16px"><button class="abtn" data-act="lfSave" data-id="${esc(id)}" id="lf-save" ${dirty && !L.busy ? "" : "disabled"}>${L.busy ? "Saving" : "Save"}</button></div></section>
      <section class="acard psec"><h2>From the IPO data</h2><dl class="pf-kv">${[["Dates", `${longDate(l.open)} to ${longDate(l.close)}`], ["Price band", `₹${nf(l.priceLow)} to ₹${nf(l.priceHigh)}`], ["Lot size", `${nf(l.lot)} shares`], ["Registrar", l.registrar || "Not received"], ["Listing on", l.exch]].map(([a, b]) => `<div><dt>${a}</dt><dd>${esc(b)}</dd></div>`).join("")}</dl><p class="pf-hint">Wrong value? Change it on the <a href="#/ipos/${esc(enc(id))}">IPO page</a>.</p></section></div></div>`);
}
const SET = [["headline", "Headline", 60], ["subSyndicate", "Sub-syndicate member (leave blank to hide the row)", 160], ["contact", "Contact line", 240], ["note", "Note", 500], ["legal", "Legal line (company, CIN, SEBI registration, contact)", 1200]];
function settingsScreen(){
  const e = PR.list(), s = st(e); if (s !== "ok") return ashell("/leaflets", "Leaflet settings", s === "loading" ? aLoading("form") : aError("settings"));
  const v = { ...e.d.settings, ...L.set };
  return ashell("/leaflets", "Leaflet settings", `<div style="margin-bottom:16px"><a class="pbtn2" href="#/leaflets">${ic("back", 15)} All leaflets</a></div><div class="lf-ed"><div class="lf-side"><section class="acard psec lf-set"><h2>Used on every leaflet</h2>${SET.map(([k, t, m]) => `<label class="alabel12" for="ls-${k}">${t}</label>${m > 200 ? `<textarea class="ainp" id="ls-${k}" data-input="lfSet" data-k="${k}" maxlength="${m}">${esc(v[k])}</textarea>` : `<input class="ainp" id="ls-${k}" data-input="lfSet" data-k="${k}" maxlength="${m}" value="${esc(v[k])}">`}${L.err[k] ? `<p class="aerr">${esc(L.err[k])}</p>` : ""}`).join("")}
      <label class="pf-ck"><input type="checkbox" id="ls-auto" data-input="lfAuto" ${v.autoPublish ? "checked" : ""}> Publish a leaflet by itself once all its details are in</label>
      <button class="abtn" style="margin-top:12px" data-act="lfSetSave" ${L.busy ? "disabled" : ""}>${L.busy ? "Saving" : "Save settings"}</button></section></div><div class="lf-paper"><canvas data-lf="settings" role="img" aria-label="Sample leaflet with these settings"></canvas></div></div>`);
}
function profileScreen(id){
  const e = PR.profile(id), s = st(e); if (!cache.peek("lf:list")) PR.list();
  PF.open(id);
  return ashell("/brokers", s === "ok" ? e.d.profile.firm : "Partner profile", `<div style="margin-bottom:16px"><a class="pbtn2" href="#/brokers/${esc(enc(id))}">${ic("back", 15)} Partner account</a></div>${s === "ok" ? PF.html(id) : s === "loading" ? aLoading("form") : aError("this profile")}`);
}
export function lScreen(sub){
  const seg = sub.split("/").filter(Boolean), prof = seg[0] === "brokers" && seg[2] === "profile";
  if (sub !== L.route){ L.route = sub; L.d = {}; L.err = {}; L.busy = false; L.set = null; }
  if (prof) return profileScreen(decodeURIComponent(seg[1]));
  if (seg[0] !== "leaflets") return null;
  if (!seg[1]) return listScreen();
  return seg[1] === "settings" ? settingsScreen() : seg[1] === "i" && seg[2] ? oneScreen(decodeURIComponent(seg[2])) : null;
}
export function lPaint(){
  PF.paint();
  const c = document.querySelector('canvas[data-lf="admin"],canvas[data-lf="settings"]'), d = ok(cache.peek("lf:list")); if (!c || !d) return;
  if (c.dataset.lf === "settings") return draw(c, SAMPLE, null, ALL, { ...d.settings, ...L.set }, 2);
  const l = find(decodeURIComponent(L.route.split("/")[3] || "")); if (l) draw(c, preview(l), asBrand(), ALL, d.settings, 2);
}

/* ---------------- actions ---------------- */
const put = l => { const d = ok(cache.peek("lf:list")); cache.set("lf:list", { ...d, leaflets: d.leaflets.map(x => x.id === l.id ? l : x) }); };
function failed(e){ L.busy = false; L.err = (e && e.fields) || {}; rerender(); toast(e && e.fields ? Object.values(e.fields)[0] : errMsg(e), 96); setTimeout(() => document.querySelector("[aria-invalid=true]")?.focus(), 0); }
export const LACT = { ...PF.ACT,
  lfF(el){ L.f = el.dataset.v; rerender(); },
  async lfSave(el){
    const sent = { ...L.d }; for (const g of [["qib", "nii", "retail"]]) if (g.some(k => k in sent)) for (const k of g) sent[k] ??= KEYS[k](find(el.dataset.id));
    L.busy = true; L.err = {}; rerender();
    try { const r = await aapi(`/leaflets/${enc(el.dataset.id)}`, { method: "PUT", body: sent }); put(r.leaflet); cache.clear("ipo"); L.d = {}; L.busy = false; rerender(); toast("Leaflet saved.", 96); } catch (e){ failed(e); }
  },
  lfPub(el){
    const on = el.dataset.v === "1", l = find(el.dataset.id);
    confirmDlg(on ? "Publish this leaflet?" : "Take this leaflet down?", on ? `All active partners will see the ${l.name} leaflet and can share it with clients.` : "Partners will no longer see it. Copies they already shared stay with their clients.", on ? "Publish" : "Take down", async () => {
      L.busy = true;
      try { const r = await aapi(`/leaflets/${enc(l.id)}/publish`, { method: "POST", body: { published: on } }); put(r.leaflet); L.busy = false; rerender(); toast(on ? "Shared with all partners." : "Leaflet taken down.", 96); } catch (e){ failed(e); }
    });
  },
  async lfSetSave(){
    L.busy = true; L.err = {}; rerender();
    try { const r = await aapi("/leaflet-settings", { method: "PUT", body: L.set || {} }); cache.set("lf:list", { ...ok(cache.peek("lf:list")), settings: r.settings }); L.set = null; L.busy = false; rerender(); toast("Settings saved.", 96); } catch (e){ failed(e); }
  } };
export function lInput(el){
  const k = el.dataset.input;
  if (PF.onInput(el)) return true;
  if (k === "lf"){ L.d[el.dataset.k] = el.value; const b = document.getElementById("lf-save"), p = document.querySelector("[data-act=lfPub][data-v='1']"); if (b) b.disabled = false; if (p){ p.disabled = true; document.getElementById("lf-why").textContent = "Save your changes first."; } lPaint(); return true; }
  if (k === "lfSet"){ L.set = { ...L.set, [el.dataset.k]: el.value }; lPaint(); return true; }
  return false;
}
const MINE = new Set(["lf", "lfSet", "lfAs", "lfAuto", "lfLogo", "pf", "pfSame", "pfLogo"]);
export function lChange(el){
  const k = el.dataset.input; if (!MINE.has(k)) return false;
  if (k === "lfAs"){ L.as = el.value; rerender(); }
  else if (k === "lfAuto") L.set = { ...L.set, autoPublish: el.checked };
  else if (k === "lfLogo") logo(el);
  else if (k.startsWith("pf")) PF.onChange(el);
  return true;
}
async function logo(el){
  const f = el.files && el.files[0], r0 = L.route; if (!f) return;
  L.up = true; delete L.err.logo; rerender();
  try { const r = await upload(await prepareLogo(f)); if (L.route === r0) L.d.logo = r.file; } catch (e){ L.err.logo = errMsg(e); }
  L.up = false; rerender();
}
