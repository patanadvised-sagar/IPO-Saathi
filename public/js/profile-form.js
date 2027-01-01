/* The partner profile form, used by the partner portal and by the back office (same record, same rules:
   lib/partner-profile.js). Only what was changed is sent, so the two sides don't overwrite each other.
   X: { adm, esc, ic, rerender, toast, errMsg, load(id) → cache entry, save(id, body), upload(blob), saved(id) } */
import { draw, SAMPLE, ALL } from "/js/leaflet.js";

const MAX = 700, TYPES = ["Individual", "HUF", "Proprietorship", "Partnership", "LLP", "Company"];

/* A logo is checked, then scaled down to keep it small. → PNG Blob. Throws a message for the user. */
export async function prepareLogo(file){
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error("Use a PNG, JPG or WebP image.");
  if (file.size > 5 * 1024 * 1024) throw new Error("This image is over 5 MB. Choose a smaller file.");
  let im; try { im = await createImageBitmap(file); } catch { throw new Error("This image could not be opened. Try another file."); }
  const k = Math.min(1, MAX / Math.max(im.width, im.height)), c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(im.width * k)); c.height = Math.max(1, Math.round(im.height * k));
  c.getContext("2d").drawImage(im, 0, 0, c.width, c.height);
  const b = await new Promise(r => c.toBlob(r, "image/png"));
  if (b && b.size <= 1024 * 1024) return b;
  c.getContext("2d").globalCompositeOperation = "destination-over"; c.getContext("2d").fillStyle = "#fff"; c.getContext("2d").fillRect(0, 0, c.width, c.height);
  return new Promise(r => c.toBlob(r, "image/jpeg", .9));
}

export function createProfile(X){
  const { adm, esc, ic } = X, S = { id: null, d: {}, err: {}, busy: false, up: false };
  const C = adm ? { inp: "ainp", lbl: "alabel12", err: "aerr", card: "acard psec", btn: "abtn", soft: "pbtn2", hint: "pf-hint" } : { inp: "inp2", lbl: "flbl", err: "ferr", card: "card2 sec", btn: "btnp", soft: "btnq", hint: "hint" };
  const open = id => { if (S.id !== id) Object.assign(S, { id, d: {}, err: {}, busy: false }); };
  const prof = () => { if (!S.id) return null; const e = X.load(S.id); return e && e.d ? e.d.profile : null; };
  const val = (p, k) => S.d[k] ?? p[k] ?? "";
  const dirty = () => Object.keys(S.d).length > 0;
  /* the brand as it will print, with unsaved changes */
  function brand(p = prof()){
    if (!p) return null;
    const b = { ...p.brand }, d = S.d;
    if (d.logo !== undefined) b.logoUrl = d.logo ? `/logo/${d.logo}` : null;
    if (d.brandName?.trim()) b.name = d.brandName.trim(); if (d.brandPhone?.trim()) b.phone = d.brandPhone.trim(); if (d.brandEmail?.trim()) b.email = d.brandEmail.trim();
    return b;
  }
  const field = (p, k, l, o = {}) => { const e = S.err[k], own = { brandName: "name", brandPhone: "phone", brandEmail: "email" }[k];
    return `<div class="${o.w ? "pf-w" : ""}"><label class="${C.lbl}" for="pf-${k}">${l}</label><input class="${C.inp}" id="pf-${k}" data-input="pf" data-k="${k}" type="${o.t || "text"}" value="${esc(S.d[k] ?? p[k] ?? (own && !adm ? p.brand[own] : "") ?? "")}" ${own && adm ? `placeholder="${esc(p.brand[own])}"` : ""} maxlength="${o.m || 80}" ${o.x || ""} ${e ? `aria-invalid="true" aria-describedby="pfe-${k}"` : ""}>${e ? `<p class="${C.err}" id="pfe-${k}">${esc(e)}</p>` : ""}</div>`; };
  const logoBox = (url, alt = "Logo") => `<span class="pf-logo">${url ? `<img src="${esc(url)}" alt="${esc(alt)}">` : "No logo"}</span>`;
  const logoLine = p => { const b = brand(p); return `<div class="pf-logos">${logoBox(b.logoUrl)}<label class="${C.soft} pf-up">${ic(S.up ? "refresh" : "upload", 16)} ${S.up ? "Uploading" : b.logoUrl ? "Change logo" : "Upload logo"}<input type="file" id="pf-file" data-input="pfLogo" data-change="pfLogo" accept="image/png,image/jpeg,image/webp" ${S.up ? "disabled" : ""}></label>${b.logoUrl ? `<button type="button" class="${C.soft}" data-act="pfNoLogo">Remove</button>` : ""}</div>${S.err.logo ? `<p class="${C.err}" role="alert">${esc(S.err.logo)}</p>` : ""}`; };
  const brandFields = p => `<div class="pf-g">${field(p, "brandName", "Name on leaflet", { m: 40, w: 1 })}${field(p, "brandPhone", "Phone on leaflet", { t: "tel", m: 16, x: 'data-mobile inputmode="numeric"' })}${field(p, "brandEmail", "Email on leaflet", { t: "email", m: 120 })}</div>`;
  const saveRow = (label = "Save profile") => `<div class="pf-save" id="pf-save" ${dirty() ? "" : "hidden"}><span>You have unsaved changes</span><button type="button" class="${C.btn}" data-act="pfSave" ${S.busy ? "disabled" : ""}>${S.busy ? "Saving" : label}</button><button type="button" class="${C.soft}" data-act="pfUndo">Undo</button></div>`;
  function html(id){
    open(id); const p = prof(); if (!p) return "";
    const sec = (t, b, x = "") => `<section class="${C.card} pf-sec"><h2>${t}</h2>${x}${b}</section>`, L = p.locked;
    const kv = rows => `<dl class="pf-kv">${rows.map(([a, b]) => `<div><dt>${a}</dt><dd>${esc(b || "Not added")}</dd></div>`).join("")}</dl>`;
    const diff = S.d.addrDiffers ?? p.addrDiffers ?? false;
    const by = p.savedAt ? `Last saved by ${p.savedBy === "partner" ? (adm ? "the partner" : "you") : "IPO Saathi"} on ${esc(new Date(p.savedAt).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" }))}` : "Not saved yet";
    return `<div class="pf"><div class="pf-main">
      ${sec("Branding for leaflets", `<p class="${C.hint}">This is what clients see at the top of every leaflet, beside the IPO Saathi logo.</p>${logoLine(p)}<p class="${C.hint}">PNG, JPG or WebP. A logo on a white or clear background looks best.</p>${brandFields(p)}<div class="pf-g">${field(p, "website", "Website", { w: 1 })}</div>`)}
      ${sec("Basic details", `<div class="pf-g">${field(p, "firm", "Full name or firm name", { m: 120 })}${field(p, "name", "Contact person")}<div><label class="${C.lbl}" for="pf-bizType">Type</label><select class="${C.inp}" id="pf-bizType" data-input="pf" data-k="bizType"><option value="">Choose</option>${TYPES.map(t => `<option ${val(p, "bizType") === t ? "selected" : ""}>${t}</option>`).join("")}</select></div>${field(p, "birthDate", "Date of birth or formation", { t: "date" })}</div>`)}
      ${adm ? "" : sec("Registration, login and bank", kv([["Login mobile", L.mobile], ["PAN", L.pan], ["SEBI or AP registration no.", L.regNo], ["GSTIN", L.gstin], ["Bank", [L.bankName, L.bankAcc].filter(Boolean).join(" ")], ["IFSC", L.ifsc]]), `<p class="${C.hint}">${ic("lock", 13)} Only IPO Saathi can change these. Contact us if something is wrong.</p>`)}
      ${sec("Address", `<div class="pf-g">${field(p, "addr", "Communication address", { m: 160, w: 1 })}${field(p, "landmark", "Landmark")}${field(p, "pincode", "PIN code", { m: 6, x: 'inputmode="numeric"' })}${field(p, "city", "City", { m: 60 })}${field(p, "state", "State", { m: 60 })}</div>
        <label class="pf-ck"><input type="checkbox" id="pf-same" data-input="pfSame" data-change="pfSame" ${diff ? "" : "checked"}> Permanent address is the same</label>${diff ? `<div class="pf-g">${field(p, "addr2", "Permanent address", { m: 160, w: 1 })}${field(p, "landmark2", "Landmark")}${field(p, "pincode2", "PIN code", { m: 6, x: 'inputmode="numeric"' })}${field(p, "city2", "City", { m: 60 })}${field(p, "state2", "State", { m: 60 })}</div>` : ""}`)}
      ${sec("Nominee", `<div class="pf-g">${field(p, "nomName", "Nominee name")}${field(p, "nomRel", "Relationship", { m: 40 })}${field(p, "nomDob", "Date of birth", { t: "date" })}</div>`)}
      ${saveRow()}</div>
      <aside class="pf-side"><section class="${C.card} pf-sec"><h2>Profile ${p.pct}% complete</h2><div class="pf-bar"><i style="width:${p.pct}%"></i></div><p class="${C.hint}">${by}</p></section>
      <section class="${C.card} pf-sec"><h2>${adm ? "On the partner's leaflets" : "On your leaflets"}</h2><div class="pf-prev"><canvas data-lf="profile" role="img" aria-label="Preview of a leaflet with this branding"></canvas></div></section></aside></div>`;
  }
  const settings = () => (X.settings && X.settings()) || { headline: "Now Invest in Initial Public Offering", contact: "", note: "", legal: "", subSyndicate: "" };
  function paint(){ const c = document.querySelector('canvas[data-lf="profile"]'), b = c && brand(); if (b) draw(c, SAMPLE, b, ALL, settings(), 1); }
  function touched(){ const r = document.getElementById("pf-save"); if (r) r.hidden = !dirty(); paint(); X.painted && X.painted(); }
  async function save(){
    if (S.busy || !dirty()) return;
    const sent = { ...S.d }; S.busy = true; S.err = {}; X.rerender();
    try {
      await X.save(S.id, sent);
      for (const k of Object.keys(sent)) if (S.d[k] === sent[k]) delete S.d[k];
      S.busy = false; X.rerender(); X.toast("Profile saved.");
    } catch (e){
      S.busy = false; S.err = e.fields || {}; X.rerender(); X.toast(e.fields ? Object.values(e.fields)[0] : X.errMsg(e));
      setTimeout(() => document.querySelector("[data-input=pf][aria-invalid=true]")?.focus(), 0);
    }
  }
  return { open, prof, brand, html, paint, field, brandFields, logoLine, logoBox, saveRow, dirty,
    onInput(el){ if (el.dataset.input !== "pf") return false; S.d[el.dataset.k] = el.value; touched(); return true; },
    async onChange(el){
      const k = el.dataset.input;
      if (k === "pf"){ S.d[el.dataset.k] = el.value; touched(); return true; }
      if (k === "pfSame"){ S.d.addrDiffers = !el.checked; X.rerender(); return true; }
      if (k !== "pfLogo") return false;
      const file = el.files && el.files[0], id = S.id; if (!file) return true;
      S.up = true; delete S.err.logo; X.rerender();
      try { const r = await X.upload(await prepareLogo(file)); if (S.id === id) S.d.logo = r.file; }
      catch (e){ S.err.logo = X.errMsg(e); }
      S.up = false; X.rerender(); return true;
    },
    ACT: { pfSave: save, pfUndo(){ S.d = {}; S.err = {}; X.rerender(); }, pfNoLogo(){ S.d.logo = ""; X.rerender(); } } };
}
