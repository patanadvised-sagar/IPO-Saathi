/* Partner portal: profile and IPO leaflets. Leaflets are published by the back office; the partner adds their
   own branding and downloads (JPG / PDF) or shares them. Same conventions as ipo.js. */
import { esc, ic, toast } from "/js/kit.js";
import { draw, jpgOf, pdfOf, nf, longDate } from "/js/leaflet.js";
import { createProfile } from "/js/profile-form.js";

const SHOW = [["logo", "Logo"], ["name", "Name"], ["phone", "Phone"], ["email", "Email"]];
export function createMarketing(X){
  const { S, papi, cache, shell, loading, errorBox, day, errMsg, st, ok, waHref, render } = X;
  const M = { f: "all", q: "", show: { logo: true, name: true, phone: true, email: true }, files: null, busy: "" };
  const R = { leaf: () => cache.need("mk:leaflets", () => papi("/leaflets")), prof: () => cache.need("mk:profile", () => papi("/profile")) };
  const PF = createProfile({ adm: false, esc, ic, errMsg, toast: m => toast(m, 24), rerender: () => render(true), load: R.prof,
    settings: () => (ok(cache.peek("mk:leaflets")) || {}).settings, painted: () => paint(),
    upload: blob => papi("/profile/logo", { method: "POST", body: blob, raw: true, headers: { "Content-Type": blob.type } }),
    async save(id, body){ const r = await papi("/profile", { method: "PUT", body }); cache.set("mk:profile", r); S.me = { ...S.me, firm: r.profile.firm, name: r.profile.name, city: r.profile.city }; } });
  const stName = { open: "Open", upcoming: "Upcoming", closed: "Closed", listed: "Listed" };
  const ended = l => l.status === "closed" || l.status === "listed";
  const pill = l => `<span class="pl i-${esc(l.status)}">${stName[l.status] || esc(l.status)}</span>`;
  const sub = l => `${day(l.open)} to ${day(l.close)}, ₹${nf(l.priceLow)} to ₹${nf(l.priceHigh)}`;

  function state(){ const a = R.leaf(), b = R.prof(), s = [st(a), st(b)]; PF.open("me"); return s.includes("error") || s.includes("notfound") ? "error" : s.includes("loading") ? "loading" : "ok"; }
  function listScreen(){
    const s = state(); if (s !== "ok") return shell("/leaflets", "IPO leaflets", "", s === "loading" ? loading() : errorBox("leaflets"));
    const b = PF.brand(), all = R.leaf().d.leaflets, q = M.q.trim().toLowerCase();
    const list = all.filter(l => (M.f === "all" || (M.f === "closed" ? ended(l) : l.status === M.f)) && l.name.toLowerCase().includes(q));
    return shell("/leaflets", "IPO leaflets", "Ready with your branding. Open one to check it, then share.", `
      <section class="card2 lf-bar">${PF.logoBox(b.logoUrl, "Your logo")}<div><b>${esc(b.name)}</b><p class="sub">${esc([b.phone, b.email].filter(Boolean).join(", "))}</p></div><a class="btnq" href="#/profile">Edit my branding</a></section>
      <div class="lf-tools"><div class="chips">${[["all", "All"], ["open", "Open"], ["upcoming", "Upcoming"], ["closed", "Closed"]].map(([k, l]) => `<button class="chipp" data-act="mkF" data-v="${k}" aria-pressed="${M.f === k}">${l}</button>`).join("")}</div><input class="inp2" id="mk-q" data-input="mkQ" placeholder="Search IPO" aria-label="Search IPO" value="${esc(M.q)}"></div>
      ${list.length ? `<div class="lf-gal">${list.map(l => `<article class="card2 lf-card"><a class="lf-thumb" href="#/leaflets/${esc(l.id)}" aria-label="Open the leaflet for ${esc(l.name)}"><canvas data-lf="${esc(l.id)}" data-s="1" role="img" aria-label=""></canvas></a><div class="lf-in">${pill(l)}<h2>${esc(l.name)}</h2><p class="sub">${sub(l)}</p><a class="btnp" href="#/leaflets/${esc(l.id)}">${ic(ended(l) ? "file" : "share", 17)}${ended(l) ? "View leaflet" : "View and share"}</a></div></article>`).join("")}</div>`
        : `<div class="card2"><p class="empty2" role="status">${all.length ? "No leaflet matches." : "No leaflets yet. They appear here as soon as IPO Saathi publishes one."}</p></div>`}`);
  }
  function oneScreen(id){
    const s = state(); if (s !== "ok") return shell("/leaflets", "IPO leaflet", "", s === "loading" ? loading() : errorBox("this leaflet"));
    const l = R.leaf().d.leaflets.find(x => x.id === id), p = PF.prof();
    const back = `<a class="btnq" href="#/leaflets">${ic("back", 16)} All leaflets</a>`;
    if (!l) return shell("/leaflets", "IPO leaflet", "", `${back}<div class="card2" style="margin-top:16px"><p class="empty2">This leaflet is no longer available.</p></div>`);
    return shell("/leaflets", l.name, sub(l), `<div style="margin-bottom:16px">${back}</div><div class="lf-ed"><div class="lf-side pt" style="order:2">
      <section class="card2 sec"><h2>Share this leaflet</h2>${ended(l) ? `<p class="warnb" style="margin:10px 0">This IPO has closed, so sharing is off. You can still download the leaflet.</p>` : `<fieldset style="border:0"><legend class="flbl">Send as</legend><div class="lf-two">${[["jpg", "JPG picture"], ["pdf", "PDF file"]].map(([k, t]) => `<label class="pf-ck" style="margin:0"><input type="radio" name="mk-kind" id="mk-${k}" data-input="mkKind" data-v="${k}" ${(M.kind || "jpg") === k ? "checked" : ""}> ${t}</label>`).join("")}</div></fieldset><button class="btnp lf-wa lf-full" style="margin:8px 0 10px" data-act="mkShare" data-id="${esc(id)}">${ic("share", 18)} Share on WhatsApp</button>`}
        <div class="lf-two"><button class="btnq" data-act="mkDl" data-id="${esc(id)}" data-v="jpg">${ic("download", 17)} JPG</button><button class="btnq" data-act="mkDl" data-id="${esc(id)}" data-v="pdf">${ic("download", 17)} PDF</button></div></section>
      <section class="card2 sec"><h2>My branding on it</h2><div class="lf-two" style="gap:0 12px;margin-top:6px">${SHOW.map(([k, t]) => `<label class="pf-ck" style="margin:0"><input type="checkbox" id="mk-show-${k}" data-input="mkShow" data-v="${k}" ${M.show[k] ? "checked" : ""}> ${t}</label>`).join("")}</div>${PF.logoLine(p)}${PF.brandFields(p)}<div style="margin-top:12px">${PF.saveRow("Save")}</div><p class="hint">Saved branding is used on all your leaflets. The IPO Saathi logo is always included.</p></section></div>
      <div class="lf-paper"><canvas data-lf="${esc(id)}" data-s="2" role="img" aria-label="Leaflet for ${esc(l.name)}"></canvas></div></div>`);
  }
  function profileScreen(){
    const s = state(), logout = `<button class="btnq dang" data-act="logout">${ic("logout", 16)} Sign out</button>`;
    return shell("/profile", "Profile", `Partner code ${esc(S.me.code)}`, s === "ok" ? `${PF.html("me")}<div style="margin-top:8px">${logout}</div>` : s === "loading" ? loading() : `${errorBox("your profile")}<div style="margin-top:12px">${logout}</div>`);
  }

  /* ---------- drawing and files ---------- */
  const find = id => ((ok(cache.peek("mk:leaflets")) || {}).leaflets || []).find(l => l.id === id);
  const args = l => [l, PF.brand(), M.show, cache.peek("mk:leaflets").d.settings];
  let seq = 0;
  async function paint(){
    PF.paint(); const n = ++seq; M.files = null;
    for (const c of document.querySelectorAll("canvas[data-lf]")){
      const l = find(c.dataset.lf); if (!l) continue;
      const done = await draw(c, ...args(l), Number(c.dataset.s)); if (n !== seq) return;
      if (done && c.dataset.s === "2") M.files = { id: l.id, p: make(l, c) };   /* ready before the click: phones only open the share menu straight after a tap */
    }
  }
  async function make(l, c){
    const name = l.name.replace(/\b(limited|ltd)\b\.?/i, "").trim().replace(/[^A-Za-z0-9]+/g, "-"), w = c.width, h = c.height, jpg = await jpgOf(c);
    return { jpg: new File([jpg], `${name}-IPO.jpg`, { type: "image/jpeg" }), pdf: new File([await pdfOf(jpg, w, h)], `${name}-IPO.pdf`, { type: "application/pdf" }) };
  }
  async function file(id, kind){
    if (!M.files || M.files.id !== id){ const l = find(id), c = document.createElement("canvas"); await draw(c, ...args(l), 2); return (await make(l, c))[kind]; }
    return (await M.files.p)[kind];
  }
  function save(f){ const u = URL.createObjectURL(f), a = document.createElement("a"); a.href = u; a.download = f.name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000); }
  const track = (id, kind) => papi(`/leaflets/${encodeURIComponent(id)}/shared`, { method: "POST", body: { kind } }).catch(() => {});
  const caption = l => { const b = PF.brand(); return [`*${l.name} IPO*`, `Opens ${longDate(l.open)}, closes ${longDate(l.close)}`, `Price band ₹${nf(l.priceLow)} to ₹${nf(l.priceHigh)}`, ...(l.categories[0] ? [`Minimum ${nf(l.categories[0].shares)} shares, ₹${nf(l.categories[0].amount)}`] : []), "", `Apply here: ${location.origin}/bid/${S.me.code}`, [M.show.name && b.name, M.show.phone && b.phone].filter(Boolean).join(", ")].join("\n").trim(); };

  return {
    paint,
    screen(r){
      const seg = r.split("/").filter(Boolean);
      if (r === "/profile") return profileScreen();
      if (r === "/leaflets") return listScreen();
      if (seg[0] === "leaflets" && seg.length === 2) return oneScreen(decodeURIComponent(seg[1]));
      return null;
    },
    onInput(el){
      if (PF.onInput(el)) return true;
      if (el.dataset.input === "mkQ"){ M.q = el.value; render(true); return true; }
      return false;
    },
    onChange(el){
      const k = el.dataset.input;
      if (k === "mkShow"){ M.show[el.dataset.v] = el.checked; paint(); return; }
      if (k === "mkKind"){ M.kind = el.dataset.v; return; }
      PF.onChange(el);
    },
    ACT: { ...PF.ACT,
      mkF(el){ M.f = el.dataset.v; render(true); },
      async mkDl(el){ const { id, v } = el.dataset; try { save(await file(id, v)); track(id, v); } catch (e){ toast(errMsg(e), 24); } },
      async mkShare(el){
        const l = find(el.dataset.id), kind = M.kind || "jpg", text = caption(l), phone = matchMedia("(pointer:coarse)").matches && navigator.canShare;
        if (!phone){   /* computer: WhatsApp Web can't be handed a file, so save it and open the message */
          window.open(waHref(text), "_blank", "noopener"); save(await file(l.id, kind)); track(l.id, "whatsapp"); toast("The leaflet is downloaded. Attach it to the WhatsApp message.", 24); return;
        }
        try {
          const f = await file(l.id, kind);
          if (!navigator.canShare({ files: [f] })){ save(f); location.href = waHref(text); track(l.id, "whatsapp"); return; }
          await navigator.share({ files: [f], text }); track(l.id, "whatsapp");
        } catch (e){ if (e && e.name !== "AbortError") toast("Sharing didn't open. Download the leaflet and send it from WhatsApp.", 24); }
      } },
  };
}
