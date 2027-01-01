/* IPO leaflet renderer, shared by the partner portal and the back office. Draws one leaflet on a canvas:
 the same code makes the preview, the thumbnail, the JPG and the PDF. Layout is in 720-wide units.
 The IPO Saathi logo, watermark, "Apply Through" row and footer are always drawn: there is no option to
 leave them out (rule from the owner: a partner must not be able to cut the IPO Saathi branding off).
 Leaflet data comes from lib/leaflets.js leafletOf(), the brand from lib/partner-profile.js brandOf(). */
const W = 720, NAVY = '#1F3F7A', BLUE = '#0070C0', RED = '#E30613', SKY = '#93D8F6', DEEP = '#16479D', MAROON = '#7B1416';
const SANS = '"LF Sans", Calibri, "Segoe UI", sans-serif', SERIF = '"LF Serif", "LF Sans", Cambria, serif', HEAD = '"LF Head", "LF Sans", sans-serif', APP = 'PJS, sans-serif';
const imgs = new Map();
const load = src => {
  if (!src) return Promise.resolve(null);
  if (!imgs.has(src)) imgs.set(src, new Promise(r => { const i = new Image(); i.onload = () => r(i); i.onerror = () => r(null); i.src = src; }));
  return imgs.get(src);
};
const nf = n => Number(n).toLocaleString('en-IN');
const cr = n => nf(n >= 100 ? Math.round(n) : Math.round(n * 100) / 100);
const d = s => new Date(s + 'T12:00:00Z');
const longDate = s => d(s).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const numDate = s => s.split('-').reverse().join('-');

function wrap(c, text, max) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const w of para.split(/\s+/)) {
      const t = line ? line + ' ' + w : w;
      if (c.measureText(t).width > max && line) { out.push(line); line = w; } else line = t;
    }
    out.push(line);
  }
  return out;
}
const fit = (img, bw, bh) => { const k = Math.min(bw / img.width, bh / img.height); return [img.width * k, img.height * k]; };

function saathi(c, x, y, s, align = 'left', tag = true) {
  /* IPO Saathi mark + name, s = mark size */
  c.save();
  c.font = `800 ${s * .5}px ${APP}`;
  const nameW = c.measureText('IPO Saathi').width, tot = s + s * .24 + nameW;
  if (align === 'center') x -= tot / 2;
  c.translate(x, y); c.save(); c.scale(s / 100, s / 100);
  const rr = (a, b, w, h, r, f) => { c.fillStyle = f; c.beginPath(); c.roundRect(a, b, w, h, r); c.fill(); };
  rr(0, 0, 100, 100, 24, '#5F259F'); rr(22, 58, 14, 22, 3, '#C9A8F2'); rr(43, 46, 14, 34, 3, '#EFE7F8'); rr(64, 42, 14, 38, 3, '#fff');
  c.fillStyle = '#5BD48A'; c.beginPath(); c.moveTo(58, 44); c.lineTo(71, 24); c.lineTo(84, 44); c.fill(); c.restore();
  c.textAlign = 'left'; c.textBaseline = 'alphabetic';
  const tx = s * 1.24, ny = tag ? s * .52 : s * .68;
  c.fillStyle = '#157A3C'; c.fillText('IPO', tx, ny);
  const iw = c.measureText('IPO ').width; c.fillStyle = '#1A1523'; c.fillText('Saathi', tx + iw, ny);
  if (tag) { c.font = `600 ${s * .215}px ${APP}`; c.fillStyle = '#625B70'; c.fillText('Har IPO mein aapka saathi', tx, s * .88); }
  c.restore();
}

/* Partner and IPO Saathi share one row, so no straight cut can keep one and drop the other */
function brandRow(c, p, o, logo, y) {
  const showLogo = o.logo && logo, lines = [], H = 112, END = 478;
  if (o.phone && p.phone) lines.push(p.phone); if (o.email && p.email) lines.push(p.email);
  const nm = o.name ? p.name : '', hasText = nm || lines.length, bw = hasText ? 138 : 300;
  if (showLogo) { const [w, h] = fit(logo, bw, 92); c.drawImage(logo, 24 + (bw - w) / 2, y + (H - h) / 2, w, h); }
  if (hasText) {
    const x = showLogo ? 178 : 28, max = END - x; c.textAlign = 'left'; c.textBaseline = 'alphabetic';
    let size = 25, N = []; if (nm) do { c.font = `700 ${size}px ${SANS}`; N = wrap(c, nm, max); } while ((N.length > 2 || N.some(l => c.measureText(l).width > max)) && --size > 14);
    const th = N.length * size * 1.1 + lines.length * 23; let yy = y + (H - th) / 2 + (nm ? size * .8 : 17);
    c.fillStyle = MAROON; for (const l of N) { c.fillText(l, x, yy, max); yy += size * 1.1; }
    c.fillStyle = NAVY;
    for (const l of lines) { let z = 19; do { c.font = `700 ${z}px ${SANS}`; } while (c.measureText(l).width > max && --z > 12); c.fillText(l, x, yy, max); yy += 23; }
  }
  c.strokeStyle = '#C9BBDD'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(492, y + 20); c.lineTo(492, y + H - 20); c.stroke();
  saathi(c, 508, y + 32, 48);
  return H;
}

/* IPO Saathi mark woven through the table, over the text, so it stays in any part that is cut out */
function watermark(c, y0, y1, pad = 8) {
  c.save(); c.beginPath(); c.rect(pad, y0, W - pad * 2, y1 - y0); c.clip(); c.globalAlpha = .11;
  for (let y = y0 + 70, n = 0; y < y1 + 80; y += 150, n++) for (let x = n % 2 ? -60 : 90; x < W; x += 330) {
    c.save(); c.translate(x, y); c.rotate(-.3); saathi(c, 0, 0, 58, 'left', false); c.restore();
  }
  c.restore();
}

function paint(c, H, ipo, p, o, st, im) {
  const brand = !!p && ((o.logo && im.logo) || (o.name && p.name) || (o.phone && p.phone) || (o.email && p.email));
  c.fillStyle = '#fff'; c.fillRect(0, 0, W, H);
  let y = 14;
  /* branding at the top */
  if (brand) y += brandRow(c, p, o, im.logo, y); else { saathi(c, W / 2, y + 4, 62, 'center'); y += 78; }
  c.strokeStyle = '#D7E3F2'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(28, y + 6); c.lineTo(W - 28, y + 6); c.stroke();
  y += 14;
  c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.fillStyle = BLUE; c.font = `600 24px ${HEAD}`;
  c.fillText(st.headline, W / 2, y + 30, W - 60); y += 48;

  /* IPO logo + company name */
  const box = 118; watermark(c, y - 10, y + 128, 0);
  if (im.ipo) { const [w, h] = fit(im.ipo, 270, 96); c.drawImage(im.ipo, 180 - w / 2, y + (box - h) / 2, w, h); }
  else {
    c.strokeStyle = '#9FB4D4'; c.setLineDash([6, 5]); c.strokeRect(60, y + 16, 240, 84); c.setLineDash([]);
    c.fillStyle = '#5F7396'; c.font = `400 18px ${SANS}`; c.fillText('IPO logo', 180, y + 64);
  }
  let z = 33, nl; do { c.font = `700 ${z}px ${SERIF}`; nl = wrap(c, ipo.name.toUpperCase(), 320); } while ((nl.length > 3 || nl.some(l => c.measureText(l).width > 325)) && --z > 20);
  c.fillStyle = RED; nl.forEach((l, n) => c.fillText(l, 538, y + box / 2 + z * .35 + (n - (nl.length - 1) / 2) * z * 1.18));
  y += box + 6;
  const pair = (x, yy, a, b) => { c.textAlign = 'left'; c.font = `700 20px ${SERIF}`; c.fillStyle = BLUE; c.fillText(a, x, yy); const w = c.measureText(a + ' ').width; c.fillStyle = RED; c.fillText(b, x + w, yy); };
  pair(28, y + 20, 'Offer Opens:', longDate(ipo.open)); pair(28, y + 46, 'Offer Closes:', longDate(ipo.close));
  pair(402, y + 20, 'Price Band:', `₹${nf(ipo.priceLow)} - ₹${nf(ipo.priceHigh)}`); pair(402, y + 46, 'Bid Lot:', `${nf(ipo.lot)} Equity Shares`);
  y += 66;

  /* ribbon, then the sky panel that holds the table */
  const r0 = y, end = H - im.legalH;
  c.fillStyle = SKY; c.fillRect(0, r0 + 24, W, end - r0 - 24);
  c.fillStyle = DEEP; c.beginPath(); c.moveTo(0, r0 + 10); c.bezierCurveTo(200, r0 - 4, 470, r0 + 8, W, r0 + 24); c.lineTo(W, r0 + 50); c.bezierCurveTo(520, r0 + 16, 260, r0 + 14, 0, r0 + 44); c.fill();
  c.fillStyle = '#fff'; c.beginPath(); c.moveTo(0, r0 + 2); c.bezierCurveTo(220, r0 - 6, 470, r0 + 2, W, r0 + 12); c.lineTo(W, r0); c.lineTo(0, r0); c.fill();
  c.fillStyle = RED; c.beginPath(); c.moveTo(0, r0 + 4); c.bezierCurveTo(220, r0 - 4, 470, r0 + 4, W, r0 + 12); c.lineTo(W, r0 + 28); c.bezierCurveTo(470, r0 + 10, 220, r0 + 6, 0, r0 + 18); c.fill();
  c.strokeStyle = DEEP; c.lineWidth = 5; c.beginPath(); c.moveTo(640, r0 + 8); c.quadraticCurveTo(706, r0 - 8, W + 2, r0 - 62); c.stroke();
  y += 46;

  /* table */
  const X0 = 8, X1 = W - 8, XL = 216, PAD = 11, LH = 20, rows = [];
  const row = (label, val, opt = {}) => rows.push({ label, val, ...opt });
  const f2 = n => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const part = pc => `₹${f2(ipo.sizeLow * pc / 100)} – ${f2(ipo.sizeHigh * pc / 100)} Cr`, band = ipo.sizeLow > 0;
  const range = ipo.sizeLow === ipo.sizeHigh ? `₹${cr(ipo.sizeHigh)} Cr` : `₹${cr(ipo.sizeLow)} – ${cr(ipo.sizeHigh)} Cr`;
  row('Transaction', ipo.issueType);
  const legs = [ipo.freshShares ? `a Fresh Issue of up to ${nf(ipo.freshShares)} equity shares aggregating up to ₹[●] Cr` : '', ipo.ofsShares ? `an Offer for Sale of up to ${nf(ipo.ofsShares)} equity shares aggregating up to ₹[●] Cr` : ''].filter(Boolean).join(' and ');
  row('Issue Size', `Initial Public Offering of [●] Equity Shares${ipo.faceValue ? ` of Face Value of ₹${ipo.faceValue} each` : ''} of ${ipo.name} for cash at a price of ₹[●] per Equity Share including a share premium of ₹[●] per Equity Share, aggregating up to ₹[●] Cr${legs ? ` comprising ${legs}` : ''}`);
  row('Total Issue Size', band ? range : '[To be added]');
  row('Book Running Lead Managers', ipo.leadManagers || '[To be added]');
  if (st.subSyndicate) row('Sub-Syndicate Member', st.subSyndicate);
  if (ipo.registrar) row('Registrar', ipo.registrar);
  row('Apply Through', `IPO Saathi app${p ? ', partner code ' + p.code : ''}`);
  if (ipo.categories.length) {
    const at = nf(ipo.priceHigh);
    row('Investor Category', [`RII Bid @ ₹${at}`, `NII – Bid Between ₹2 – 10 Lakhs @ ₹${at}`, `NII – Bid Above ₹10 Lakhs @ ₹${at}`]);
    row('Minimum Bid Lot', ipo.categories.map(x => `${nf(x.shares)} Shares`));
    row('Minimum Bid Lot Amount', ipo.categories.map(x => `₹${nf(x.amount)}`));
  }
  const q = ipo.reservation;
  if (q && band) {
    row('Offer Ratio', `QIB: ${q.qib}% Approx ${part(q.qib)}\nHNI: ${q.nii}% Approx ${part(q.nii)}\nRetail: ${q.retail}% Approx ${part(q.retail)}`);
    if (q.nii > 0) { row('NIB Bid above ₹10 Lakhs', `Approx ${part(q.nii * 2 / 3)}`); row('NIB Bid between ₹2 to ₹10 Lakhs', `Approx ${part(q.nii / 3)}`); }
  }
  row('Listing', ipo.exch || 'BSE & NSE');
  row('UPI Mechanism', 'Applications up to ₹5 Lakhs are Compulsorily in UPI Mode');
  row('Indicative Post Issue Timeline', null, { rich: [['Finalisation of Allotment : On or about ', ipo.allot], ['Initiation of refunds/Unblocking of Fund : On or about ', ipo.refund], ['Credit of Equity Shares to the Allottees Demat A/c : On or about ', ipo.demat], ['Listing of Equity Shares on the Stock Exchange : On or about ', ipo.list]] });
  c.textAlign = 'left'; const LINE = '#1F3F7A';
  const t0 = y;
  for (const r of rows) {
    c.font = `700 17px ${SANS}`; const L = wrap(c, r.label, XL - X0 - 20);
    c.font = `400 17px ${SANS}`;
    const cols = Array.isArray(r.val) ? [[XL, 354], [354, 558], [558, X1]].map(([a, b], n) => ({ a, lines: wrap(c, r.val[n], b - a - 20) })) : null;
    const V = cols ? null : r.rich ? r.rich : wrap(c, r.val, X1 - XL - 2 * PAD);
    const lh = r.rich ? 18 : LH, nV = cols ? Math.max(...cols.map(q => q.lines.length)) : V.length;
    const h = Math.max(L.length * LH, nV * lh) + (Math.max(L.length, nV) > 1 ? 12 : 6);
    c.fillStyle = '#FCFEFF'; c.fillRect(X0, y, X1 - X0, h);
    c.fillStyle = NAVY; c.textBaseline = 'middle';
    c.font = `700 17px ${SANS}`; L.forEach((l, n) => c.fillText(l, X0 + 15, y + h / 2 + (n - (L.length - 1) / 2) * LH + 1));
    c.font = `400 17px ${SANS}`;
    if (cols) cols.forEach(q => q.lines.forEach((l, n) => c.fillText(l, q.a + PAD, y + h / 2 + (n - (q.lines.length - 1) / 2) * LH + 1)));
    else V.forEach((l, n) => {
      const yy = y + h / 2 + (n - (V.length - 1) / 2) * lh + 1;
      if (r.rich) { c.font = `400 15px ${SANS}`; c.fillText(l[0], XL + PAD, yy); const w = c.measureText(l[0]).width; c.font = `700 15px ${SANS}`; c.fillText(numDate(l[1]), XL + PAD + w, yy); }
      else c.fillText(l, XL + PAD, yy);
    });
    c.strokeStyle = LINE; c.lineWidth = 1.2; c.beginPath(); c.moveTo(X0, y + h); c.lineTo(X1, y + h); c.moveTo(XL, y); c.lineTo(XL, y + h);
    if (cols) { c.moveTo(354, y); c.lineTo(354, y + h); c.moveTo(558, y); c.lineTo(558, y + h); } c.stroke();
    y += h;
  }
  watermark(c, t0, y); c.textAlign = 'left'; c.textBaseline = 'middle';
  c.font = `700 17px ${SANS}`;
  const mand = wrap(c, `The UPI Mandate acceptance time for Retail and NII Bidders (Bids up to ₹5 Lakhs) shall expire at 5.00 PM on the closing day of the IPO, i.e. ${longDate(ipo.close)}`, X1 - X0 - 20);
  c.fillStyle = '#FCFEFF'; c.fillRect(X0, y, X1 - X0, mand.length * LH + 10); c.fillStyle = NAVY;
  mand.forEach((l, n) => c.fillText(l, X0 + 9, y + 16 + n * LH)); y += mand.length * LH + 10;
  c.strokeStyle = LINE; c.lineWidth = 2; c.strokeRect(X0, t0, X1 - X0, y - t0);

  c.font = `400 19px ${SANS}`; y += 20;
  for (const l of wrap(c, st.contact, W - 44)) { c.fillText(l, 22, y); y += 23; }
  y += 1; c.font = `400 14px ${SANS}`;
  for (const l of wrap(c, 'Note: ' + st.note, W - 44)) { c.fillText(l, 22, y); y += 17; }
  y += 6;
  /* closing ribbon */
  const e = y;
  c.fillStyle = '#fff'; c.beginPath(); c.moveTo(0, e + 18); c.bezierCurveTo(240, e + 2, 480, e + 6, W, e + 34); c.lineTo(W, H); c.lineTo(0, H); c.fill();
  c.fillStyle = DEEP; c.beginPath(); c.moveTo(0, e + 12); c.bezierCurveTo(240, e - 2, 480, e, W, e + 18); c.lineTo(W, e + 28); c.bezierCurveTo(480, e + 6, 240, e + 4, 0, e + 16); c.fill();
  c.fillStyle = RED; c.beginPath(); c.moveTo(0, e + 14); c.bezierCurveTo(240, e + 2, 480, e + 5, W, e + 22); c.lineTo(W, e + 38); c.bezierCurveTo(480, e + 12, 240, e + 10, 0, e + 22); c.fill();
  y += 44; const ly = y;
  c.fillStyle = '#1A1A1A'; c.font = `400 12.5px ${SANS}`;
  for (const l of wrap(c, st.legal, W - 44)) { c.fillText(l, 22, y); y += 15; }
  y += 6;
  /* footer: the call to apply, on every leaflet */
  c.fillStyle = '#5F259F'; c.fillRect(0, y, W, 54); c.textBaseline = 'middle'; c.fillStyle = '#fff';
  c.font = `800 20px ${APP}`; c.textAlign = p ? 'left' : 'center'; c.fillText('Apply for this IPO on IPO Saathi', p ? 24 : W / 2, y + 28);
  if (p) { c.textAlign = 'right'; c.font = `700 16px ${APP}`; c.fillText('Partner code ' + p.code, W - 24, y + 28); }
  y += 54;
  c.textAlign = 'left';
  return { H: y, legalH: y - ly + 20 };
}

let scratch;
/* ipo: leafletOf(); p: brandOf() or null; o: which partner details to show; st: leaflet settings */
async function draw(cv, ipo, p, o, st, scale = 2) {
  const token = cv._t = (cv._t || 0) + 1;
  const [logo, il] = await Promise.all([load(p && p.logoUrl), load(ipo.logoUrl)]);
  await ready();
  if (cv._t !== token) return false;
  const im = { logo, ipo: il, legalH: 60 };
  scratch ||= document.createElement('canvas'); scratch.width = W; scratch.height = 10;
  const m = paint(scratch.getContext('2d'), 3000, ipo, p, o, st, im); im.legalH = m.legalH;
  cv.width = W * scale; cv.height = Math.ceil(m.H * scale);
  const c = cv.getContext('2d'); c.scale(scale, scale); paint(c, m.H, ipo, p, o, st, im); return true;
}
/* One-page PDF that holds the leaflet picture. No library needed. */
async function pdfOf(jpgBlob, width, height) {
  const jpg = new Uint8Array(await jpgBlob.arrayBuffer());
  const w = 595, h = Math.round(595 * height / width * 100) / 100, enc = new TextEncoder(), parts = [], at = []; let n = 0;
  const put = x => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); n += b.length; }, obj = (i, x) => { at[i] = n; put(`${i} 0 obj\n${x}`); };
  const draw = `q ${w} 0 0 ${h} 0 0 cm /L Do Q`;
  put('%PDF-1.4\n'); obj(1, '<</Type/Catalog/Pages 2 0 R>>\nendobj\n'); obj(2, '<</Type/Pages/Kids[3 0 R]/Count 1>>\nendobj\n');
  obj(3, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${w} ${h}]/Resources<</XObject<</L 5 0 R>>>>/Contents 4 0 R>>\nendobj\n`);
  obj(4, `<</Length ${draw.length}>>\nstream\n${draw}\nendstream\nendobj\n`);
  obj(5, `<</Type/XObject/Subtype/Image/Width ${width}/Height ${height}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${jpg.length}>>\nstream\n`); put(jpg); put('\nendstream\nendobj\n');
  const x = n; put(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map(i => String(at[i]).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n${x}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}
let fonts;
function ready() {
  return fonts ||= Promise.all([['LF Sans', 400, 'carlito-400'], ['LF Sans', 700, 'carlito-700'], ['LF Serif', 700, 'caladea-700'], ['LF Head', 600, 'montserrat-600']]
    .map(([n, w, f]) => { const x = new FontFace(n, `url(/fonts/leaflet/${f}.woff2)`, { weight: String(w) }); document.fonts.add(x); return x.load(); })
    .concat([600, 700, 800].map(w => document.fonts.load(`${w} 16px PJS`)))).catch(() => { fonts = null; });
}
const jpgOf = cv => new Promise((ok, no) => cv.toBlob(b => b ? ok(b) : no(new Error('The leaflet could not be made.')), 'image/jpeg', .92));

/* Shown in the profile preview, where no real IPO is needed. */
const SAMPLE = { id: 'sample', name: 'Sample Company Limited', issueType: '100% Book Building', open: '2027-01-04', close: '2027-01-06', allot: '2027-01-07', refund: '2027-01-08', demat: '2027-01-08', list: '2027-01-11',
priceLow: 95, priceHigh: 100, lot: 150, faceValue: 10, exch: 'NSE & BSE', leadManagers: 'Sample Capital Limited', registrar: 'Sample Registrar Limited', logoUrl: null, freshShares: 10000000, ofsShares: null, sizeLow: 95, sizeHigh: 100,
reservation: { qib: 50, nii: 15, retail: 35 }, categories: [{ shares: 150, amount: 15000 }, { shares: 2100, amount: 210000 }, { shares: 10050, amount: 1005000 }] };
const ALL = { logo: true, name: true, phone: true, email: true };

export { draw, jpgOf, pdfOf, nf, cr, longDate, SAMPLE, ALL };
