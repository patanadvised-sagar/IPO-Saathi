/* Partner sign-up: confirm the mobile, fill a short profile in four steps, then wait for approval.
   S.app is the applicant's own request from /api/partner/me (lib/partner-requests.js applicantView):
   status new | pending | changes | rejected | approved. Draft answers survive a reload in this tab;
   PAN and account number are never written to browser storage. */
import { esc, ic, fmtTs, spinner, logoMark, toast } from "/js/kit.js";

const TYPES = ["Individual", "HUF", "Proprietorship", "Partnership", "LLP", "Company"];
const STATES = ["Andaman and Nicobar Islands", "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chandigarh", "Chhattisgarh", "Dadra and Nagar Haveli and Daman and Diu", "Delhi", "Goa", "Gujarat", "Haryana", "Himachal Pradesh", "Jammu and Kashmir", "Jharkhand", "Karnataka", "Kerala", "Ladakh", "Lakshadweep", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram", "Nagaland", "Odisha", "Puducherry", "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal"];
const STEPS = [
  { t: "Business", h: "About your business", p: "This is how your clients and our team will know you.", k: ["bizType", "firm", "name", "email"] },
  { t: "Registration", h: "Registration and tax", p: "We check these before approving your account.", k: ["regNo", "pan", "gstin"] },
  { t: "Address and bank", h: "Address and bank", p: "Your commission is paid to this account. You can leave the bank for later.", k: ["addr", "landmark", "pincode", "city", "state", "bankName", "bankAcc", "ifsc"] },
  { t: "Review", h: "Check and send", p: "Please read through once. You can't edit while we are reviewing.", k: ["agree"] },
];
const SECRET = new Set(["pan", "bankAcc"]), DRAFT = "partner-signup";
const RE = { email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/, pan: /^[A-Z]{5}[0-9]{4}[A-Z]$/, gstin: /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, pincode: /^[1-9]\d{5}$/, bankAcc: /^\d{6,18}$/, ifsc: /^[A-Z]{4}0[A-Z0-9]{6}$/ };

export function createSignup({ S, papi, render, errMsg, focusSoon, setApplicant, signOut }){
  const W = { step: 0, d: null, E: {}, busy: false, editing: false, checking: false };
  const A = () => S.app;
  const saved = () => (A().status === "changes" && A().details) || {};
  function draft(){
    if (W.d) return W.d;
    const s = saved(), d = {};
    for (const st of STEPS) for (const k of st.k) d[k] = s[k] || "";
    d.agree = false;
    try { const x = JSON.parse(sessionStorage.getItem(DRAFT) || "null"); if (x && x.phone === A().phone && x.ref === A().ref) Object.assign(d, x.d); } catch {}
    return (W.d = d);
  }
  function keep(){
    try { sessionStorage.setItem(DRAFT, JSON.stringify({ phone: A().phone, ref: A().ref, d: Object.fromEntries(Object.entries(W.d).filter(([k]) => !SECRET.has(k) && k !== "agree")) })); } catch {}
  }
  function reset(){ Object.assign(W, { step: 0, d: null, E: {}, busy: false, editing: false }); try { sessionStorage.removeItem(DRAFT); } catch {} }

  /* ---------------- checks, one step at a time (the server checks everything again) ---------------- */
  function check(i){
    const d = draft(), s = saved(), E = {}, need = (k, m) => { if (!String(d[k] || "").trim()) E[k] = m; };
    if (i === 0){ need("bizType", "Choose the type of business."); need("firm", "Enter your full name or firm name."); need("name", "Enter the contact person."); need("email", "Enter your email."); if (!E.email && !RE.email.test(d.email.trim())) E.email = "Enter a full email address, like name@firm.in."; }
    if (i === 1){
      need("regNo", "Enter your SEBI or AP registration number.");
      if (!d.pan){ if (!s.panMasked) E.pan = "Enter your PAN."; } else if (!RE.pan.test(d.pan)) E.pan = "PAN looks like ABCDE1234F.";
      if (d.gstin){ if (!RE.gstin.test(d.gstin)) E.gstin = "GSTIN has 15 characters, like 27ABCDE1234F1Z5."; else if (d.pan && !E.pan && d.gstin.slice(2, 12) !== d.pan) E.gstin = "This GSTIN belongs to a different PAN."; }
    }
    if (i === 2){
      need("addr", "Enter your address."); need("pincode", "Enter the PIN code."); need("city", "Enter your city."); need("state", "Choose your state.");
      if (d.pincode && !RE.pincode.test(d.pincode)) E.pincode = "PIN code has 6 digits.";
      if (d.bankAcc && !RE.bankAcc.test(d.bankAcc)) E.bankAcc = "Account number has 6 to 18 digits.";
      if (d.bankAcc && !d.bankName.trim()) E.bankName = "Enter the bank name.";
      if (d.bankAcc && !d.ifsc) E.ifsc = "Enter the IFSC for this account."; else if (d.ifsc && !RE.ifsc.test(d.ifsc)) E.ifsc = "IFSC looks like HDFC0001234.";
      if (!d.bankAcc && !s.bankAccMasked && (d.bankName.trim() || d.ifsc)) E.bankAcc = "Enter the account number, or clear the bank fields.";
    }
    if (i === 3 && !d.agree) E.agree = "Please confirm this to continue.";
    return E;
  }

  /* ---------------- pieces ---------------- */
  const err = k => W.E[k] ? `<p class="ferr" id="se-${k}">${esc(W.E[k])}</p>` : "";
  const inv = k => W.E[k] ? `aria-invalid="true" aria-describedby="se-${k}"` : "";
  const inp = (k, label, { x = "", hint = "", opt = false, cls = "", wide = false } = {}) => `<div class="${wide ? "su-w" : ""}"><label class="flbl" for="su-${k}">${label}${opt ? ' <span class="su-opt">optional</span>' : ""}</label><input id="su-${k}" class="inp2 ${cls}" value="${esc(draft()[k])}" data-input="su" data-k="${k}" ${x} ${inv(k)}>${err(k) || (hint ? `<p class="hint">${hint}</p>` : "")}</div>`;
  const brandBar = () => `<header class="su-top"><div class="row" style="gap:10px">${logoMark(36)}<div><b>IPO Saathi</b><span class="ptag">PARTNER</span></div></div>${A() ? `<div class="su-who"><span>+91 ${esc(A().phone)}</span><button class="btns" data-act="suOut">Sign out</button></div>` : `<a class="btns" href="#/login">Sign in</a>`}</header>`;
  const page = (body, cls = "") => `<div class="su">${brandBar()}<main id="main" tabindex="-1" class="su-body ${cls}">${body}</main></div>`;
  const PERKS = [["briefcase", "Apply for clients", "Single or bulk IPO applications from one place."], ["users", "Your own client list", "Customers who join with your code stay linked to you."], ["megaphone", "Leaflets with your logo", "Share every IPO with your name and number on it."], ["wallet", "Track commission", "See what you earned and every payout."]];
  const perks = title => `<section class="su-perks" aria-label="${title}"><h2>${title}</h2><ul>${PERKS.map(([i, t, p]) => `<li><span class="av2">${ic(i, 18)}</span><div><b>${t}</b><span>${p}</span></div></li>`).join("")}</ul></section>`;

  /* ---------------- mobile + code (before there is a request) ---------------- */
  function startScreen(otpCard){
    return page(`<div class="su-split"><div class="su-intro"><h1 tabindex="-1">Become an IPO Saathi partner</h1><p>Create your partner profile in a few minutes. Our team reviews it, and your partner account opens once it is approved.</p>${perks("What you get")}</div><section class="card2 su-card">${otpCard}</section></div>`);
  }

  /* ---------------- the profile form ---------------- */
  function formScreen(){
    const i = W.step, st = STEPS[i], d = draft(), s = saved(), changes = A().status === "changes";
    const steps = `<ol class="wsteps su-steps" aria-label="Steps">${STEPS.map((x, n) => `<li class="${n < i ? "done" : n === i ? "cur" : ""}" ${n === i ? 'aria-current="step"' : ""}><button type="button" class="dotbtn" data-act="suGo" data-v="${n}" ${n < i ? "" : "disabled"}><span class="dot">${n < i ? "✓" : n + 1}</span><span>${x.t}</span></button></li>`).join("")}</ol><p class="su-stepn">Step ${i + 1} of ${STEPS.length}: ${st.t}</p>`;
    let body = "";
    if (i === 0) body = `<fieldset class="su-types"><legend class="flbl">Type of business</legend><div class="chips">${TYPES.map(t => `<button type="button" class="chipp" id="su-t-${t}" aria-pressed="${d.bizType === t}" data-act="suType" data-v="${t}">${t}</button>`).join("")}</div>${err("bizType")}</fieldset>
      <div class="su-g">${inp("firm", "Full name or firm name", { x: 'maxlength="120" autocomplete="organization"', wide: true })}${inp("name", "Contact person", { x: 'maxlength="80" autocomplete="name"' })}${inp("email", "Email", { x: 'type="email" maxlength="120" autocomplete="email"' })}</div>`;
    if (i === 1) body = `<div class="su-g">${inp("regNo", "SEBI or AP registration number", { x: 'maxlength="40" autocomplete="off"', wide: true, hint: "Your own SEBI number, or your authorised person (AP) number with a broker." })}
      ${inp("pan", "PAN", { x: `maxlength="10" autocomplete="off" placeholder="${s.panMasked ? esc(s.panMasked) : "ABCDE1234F"}"`, cls: "up", hint: s.panMasked ? "Saved. Leave blank to keep it." : "Of the firm, or your own if you are an individual." })}${inp("gstin", "GSTIN", { opt: true, x: 'maxlength="15" autocomplete="off" placeholder="27ABCDE1234F1Z5"', cls: "up" })}</div>
      <p class="su-safe">${ic("lock", 15)} Your PAN is stored encrypted and is always shown with the middle hidden.</p>`;
    if (i === 2) body = `<div class="su-g">${inp("addr", "Address", { x: 'maxlength="160" autocomplete="street-address"', wide: true })}${inp("landmark", "Landmark", { opt: true, x: 'maxlength="80"' })}${inp("pincode", "PIN code", { x: 'inputmode="numeric" maxlength="6" autocomplete="postal-code"' })}${inp("city", "City", { x: 'maxlength="60" autocomplete="address-level2"' })}
      <div><label class="flbl" for="su-state">State</label><select id="su-state" class="inp2" data-input="su" data-k="state" ${inv("state")}><option value="">Choose</option>${STATES.map(x => `<option ${d.state === x ? "selected" : ""}>${x}</option>`).join("")}</select>${err("state")}</div></div>
      <h3 class="su-h3">Bank for commission <span class="su-opt">optional</span></h3><div class="su-g">${inp("bankName", "Bank name", { x: 'maxlength="80"' })}${inp("bankAcc", "Account number", { x: `inputmode="numeric" maxlength="18" autocomplete="off" ${s.bankAccMasked ? `placeholder="${esc(s.bankAccMasked)}"` : ""}`, hint: s.bankAccMasked ? "Saved. Leave blank to keep it." : "" })}${inp("ifsc", "IFSC", { x: 'maxlength="11" autocomplete="off" placeholder="HDFC0001234"', cls: "up" })}</div>`;
    if (i === 3) body = `${[0, 1, 2].map(n => `<section class="su-rev"><div class="row" style="justify-content:space-between"><h3>${STEPS[n].t}</h3><button type="button" class="btns" data-act="suGo" data-v="${n}" aria-label="Edit ${STEPS[n].t}">Edit</button></div>${facts(n, d, s)}</section>`).join("")}
      <label class="ck su-agree"><input type="checkbox" id="su-agree" data-input="su" data-k="agree" ${d.agree ? "checked" : ""} ${inv("agree")}><span>These details are correct, and I agree to the <a href="/terms" target="_blank" rel="noopener">Terms</a> and <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a>.</span></label>${err("agree")}`;
    return page(`<section class="card2 su-card su-form">${changes ? noteCard("Please correct this and send it again", "warn") : ""}${steps}<h1 tabindex="-1">${st.h}</h1><p class="sub">${st.p}</p>
      <form data-form="suStep" novalidate>${W.E._form ? `<p class="ferr" role="alert">${esc(W.E._form)}</p>` : ""}${body}<div class="btnrow">${i ? `<button type="button" class="btnq" data-act="suBack">Back</button>` : changes ? `<button type="button" class="btnq" data-act="suStop">Cancel</button>` : "<span></span>"}<button class="btnp" id="su-next" ${W.busy ? "disabled" : ""}>${W.busy ? spinner(true) : i < 3 ? "Continue" : "Send for approval"}</button></div></form></section>`);
  }
  const maskTail = v => v ? `••••${String(v).slice(-4)}` : "";
  const facts = (n, d, s) => {
    const rows = [[["Type", d.bizType], ["Name", d.firm], ["Contact person", d.name], ["Email", d.email]],
      [["Registration no.", d.regNo], ["PAN", d.pan || s.panMasked], ["GSTIN", d.gstin || "Not added"]],
      [["Address", [d.addr, d.landmark, d.city, d.state, d.pincode].filter(Boolean).join(", ")], ["Bank", d.bankAcc || s.bankAccMasked ? [d.bankName, d.bankAcc ? maskTail(d.bankAcc) : s.bankAccMasked, d.ifsc].filter(Boolean).join(" · ") : "Add later"]]][n];
    return `<dl class="dgrid">${rows.map(([a, b]) => `<div><dt>${a}</dt><dd>${esc(b)}</dd></div>`).join("")}</dl>`;
  };
  const noteCard = (title, kind) => `<div class="su-note ${kind}" role="note"><b>${title}</b><p>${esc(A().note)}</p></div>`;

  /* ---------------- after sending ---------------- */
  function track(cur){
    const a = A(), rows = [["Mobile number confirmed", `+91 ${a.phone}`], ["Details sent", a.submittedAt ? fmtTs(a.submittedAt) : ""], ["Review by IPO Saathi", "We check your registration and may call you."], ["Partner account opens", "You sign in with this mobile number."]];
    return `<ol class="su-track">${rows.map(([t, p], n) => `<li class="${n < cur ? "done" : n === cur ? "cur" : ""}" ${n === cur ? 'aria-current="step"' : ""}><i>${n < cur ? ic("checkS", 15, "#fff", 3) : n === cur ? ic("clock", 15) : ""}</i><div><b>${t}</b><span>${esc(p)}</span></div></li>`).join("")}</ol>`;
  }
  const sent = () => { const x = A().details; return x ? `<details class="card2 su-sent"><summary>See the details you sent</summary>${[0, 1, 2].map(n => facts(n, { ...x, pan: "", bankAcc: "" }, x)).join("")}</details>` : ""; };
  const hero = (kind, icon, title, text, extra = "") => `<section class="card2 su-card su-state ${kind}"><span class="su-ico">${ic(icon, 30)}</span><h1 tabindex="-1">${title}</h1><p>${text}</p>${extra}</section>`;
  function stateScreen(){
    const a = A(), first = esc((a.details?.name || "").split(" ")[0]);
    if (a.status === "approved") return page(hero("good", "check", `You're approved${first ? `, ${first}` : ""}`, "Your partner account is open. Sign in once more with your mobile number to start.", `<div class="codebox su-code"><div><div class="lbl2">Your partner code</div><div class="codebig">${esc(a.code || "")}</div></div></div><button class="btnp su-wide" data-act="suSignIn">Sign in to my partner account</button>`), "su-narrow");
    if (a.status === "rejected") return page(hero("bad", "alert", "We couldn't approve this request", "The reason from our team is below. Contact the IPO Saathi team if you think this is a mistake.", noteCard("Reason", "bad")) + sent(), "su-narrow");
    if (a.status === "changes") return page(hero("warn", "file", "A small correction is needed", "Update your details and send them again. Everything you filled in is still here.", `${noteCard("Message from IPO Saathi", "warn")}<button class="btnp su-wide" data-act="suEdit">Update my details</button>`) + sent(), "su-narrow");
    return page(`<div class="su-cols"><div>${hero("wait", "clock", `Thank you${first ? `, ${first}` : ""}. Your request is being reviewed`, "You don't need to keep this page open. Sign in with the same mobile number at any time to see where it stands.", `<div class="su-ref"><div><span>Request number</span><b>${esc(a.ref)}</b></div><div><span>Status</span><b><span class="pl s-pending">Waiting for approval</span></b></div></div>${track(2)}<button class="btnq su-wide" id="su-check" data-act="suCheck" ${W.checking ? "disabled" : ""}>${ic("refresh", 16)} ${W.checking ? "Checking" : "Check status"}</button>`)}${sent()}</div>${perks("What opens after approval")}</div>`);
  }

  /* ---------------- actions ---------------- */
  async function refresh(say){
    if (!A() || A().status === "new" || W.editing || W.checking) return;
    const was = A().status; if (say){ W.checking = true; render(true); }
    try { const d = await papi("/me", { auth: true }); if (d.applicant) setApplicant(d.applicant, d.csrf); }
    catch (e){ if (e.status === 401){ W.checking = false; signOut(true); return; } if (say) toast(errMsg(e), 24); }
    W.checking = false;
    if (A().status !== was){ reset(); render(); } else if (say){ render(true); toast("Still being reviewed.", 24); }
  }
  setInterval(() => { if (A() && ["pending", "changes", "rejected"].includes(A().status) && !document.hidden) refresh(false); }, 30000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(false); });
  const show = i => { W.step = i; render(); scrollTo(0, 0); focusSoon("h1[tabindex]"); };
  const fail = E => { W.E = E; render(); focusSoon("[aria-invalid=true]"); };

  return {
    startScreen, reset,
    screen: () => A().status === "new" || W.editing ? formScreen() : stateScreen(),
    onInput(el){
      if (el.dataset.input !== "su") return false;
      const k = el.dataset.k, d = draft();
      if (k === "agree") d.agree = el.checked;
      else {
        if (["pan", "gstin", "ifsc"].includes(k) || ["pincode", "bankAcc"].includes(k)){
          const v = k === "pincode" || k === "bankAcc" ? el.value.replace(/\D/g, "") : el.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
          if (v !== el.value){ const p = el.selectionStart; el.value = v; el.setSelectionRange(p, p); }
        }
        d[k] = el.value;
      }
      if (W.E[k]){ delete W.E[k]; el.removeAttribute("aria-invalid"); document.getElementById(`se-${k}`)?.remove(); }
      keep(); return true;
    },
    ACT: {
      suOut: () => signOut(false),
      suType(el){ draft().bizType = el.dataset.v; delete W.E.bizType; keep(); render(true); },
      suGo(el){ W.E = {}; show(Number(el.dataset.v)); },
      suBack(){ W.E = {}; show(W.step - 1); },
      suStop(){ W.editing = false; W.E = {}; render(); },
      suEdit(){ W.editing = true; W.d = null; show(0); },
      suCheck: () => refresh(true),
      suSignIn(){ const phone = A().phone; signOut(true, phone); },
    },
    FORMS: {
      async suStep(){
        if (W.busy) return;
        const E = check(W.step); if (Object.keys(E).length) return fail(E);
        W.E = {}; if (W.step < 3) return show(W.step + 1);
        for (let n = 0; n < 3; n++){ const e = check(n); if (Object.keys(e).length){ W.step = n; return fail(e); } }   /* PAN is not kept across a reload */
        W.busy = true; render(true);
        try { const r = await papi("/application", { method: "POST", body: { ...draft() }, auth: true }); setApplicant(r.applicant); reset(); render(); scrollTo(0, 0); focusSoon("h1[tabindex]"); }
        catch (e){
          W.busy = false;
          if (e.status === 401){ signOut(true); toast(errMsg(e), 24); return; }
          if (e.status === 409){ try { const d = await papi("/me", { auth: true }); if (d.applicant) setApplicant(d.applicant, d.csrf); } catch {} if (A().status !== "changes" && A().status !== "new") W.editing = false; render(); toast(errMsg(e), 24); return; }
          if (e.fields){ const n = STEPS.findIndex(s => s.k.some(k => e.fields[k])); if (n >= 0) W.step = n; return fail(e.fields); }
          fail({ _form: errMsg(e) });
        }
      },
    },
  };
}
