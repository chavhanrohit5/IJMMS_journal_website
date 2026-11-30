'use strict';
/* Finishing of an uploaded layout PDF:
   1. placeholders typed in the layout ({{doi}}, {{pages}}, {{qr}} ...) are replaced with the article's real details;
   2. where the layout has no placeholder for it, a footer with the citation and page number, and a QR code on page 1,
      are added automatically (can be switched off per article or in Settings).
   Uses pdf-lib (drawing) + pdfjs-dist (finding the placeholders' positions). */
const fs = require('fs');
const path = require('path');
if (typeof globalThis.DOMMatrix === 'undefined') globalThis.DOMMatrix = class {}; // text extraction only; silences the canvas warning
if (typeof globalThis.Path2D === 'undefined') globalThis.Path2D = class {};
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
let pdfjs = null;
function getPdfjs() { if (!pdfjs) pdfjs = require('pdfjs-dist/legacy/build/pdf.js'); return pdfjs; }

// QR: the same MIT qrcode-generator the website uses
const QR_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'ms', 'js', 'qrcode.js'), 'utf8');
const qrcode = new Function(QR_SRC + '\n;return qrcode;')();

const TOKENS = ['journal', 'short', 'abbr', 'title', 'authors', 'vol', 'issue', 'year', 'pages', 'page', 'firstpage', 'lastpage', 'artno', 'doi', 'doilink', 'url',
  'received', 'accepted', 'published', 'citation', 'license', 'copyright', 'corr', 'qr'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const fmtD = (s) => { const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}` : String(s || ''); };
// Helvetica (WinAnsi) cannot draw every character: map common ones, drop the rest
const WIN = (s) => String(s == null ? '' : s).replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/−/g, '-').replace(/[   ]/g, ' ')
  .replace(/\*\*|__|[*^~]/g, '').replace(/[^\x20-\x7e -ÿ–—•…€™]/g, '');

function pageRange(a) { const m = String((a && typeof a === 'object' ? a.pages : a) || '').match(/^\s*(\d+)\s*(?:[-–—]\s*(\d+))?\s*$/); return m ? { first: +m[1], last: m[2] ? +m[2] : +m[1] } : null; }

function values(a, S, site, n) {
  const pr = pageRange(a);
  const au = String(a.authorsRaw || '').split('\n').map((l) => l.split('|')[0].trim()).filter(Boolean);
  const vanc = (nm) => { const p = nm.replace(/^(Dr|Prof|Mr|Mrs|Ms)\.?\s+/i, '').split(/\s+/); const last = p.pop() || ''; return last + ' ' + p.map((x) => x[0] || '').join('').toUpperCase(); };
  const auCite = au.length > 6 ? au.slice(0, 6).map(vanc).join(', ') + ', et al' : au.map(vanc).join(', ');
  const doi = a.doi || '';
  const pages = pr ? (pr.first === pr.last ? String(pr.first) : `${pr.first}–${pr.last}`) : '';
  const year = a.year || String(a.published || '').slice(0, 4);
  const short = `${S.abbr || S.short}. ${year};${a.vol || ''}(${a.issue || ''})${pages ? ':' + pages : a.artno ? ':' + a.artno : ''}`;
  return {
    journal: S.name || S.title || '', short: S.short || '', abbr: S.abbr || S.short || '', title: a.title || '', authors: au.join(', '),
    vol: String(a.vol || ''), issue: String(a.issue || ''), year: String(year || ''), pages, firstpage: pr ? String(pr.first) : '', lastpage: pr ? String(pr.last) : '',
    artno: a.artno || '', doi, doilink: doi ? 'https://doi.org/' + doi : '', url: `${site}/article/${a.id}`,
    received: fmtD(a.received), accepted: fmtD(a.accepted), published: fmtD(a.published),
    citation: `${auCite}. ${String(a.title || '').replace(/\.$/, '')}. ${short}.${doi ? ' doi:' + doi : ''}`,
    license: `© ${year} The Author(s). Published under ${a.license || S.license || 'CC BY 4.0'}.`, copyright: `© ${year} The Author(s)`,
    corr: a.corr || '', _short: short, _pr: pr, _n: n,
  };
}

/* find {{tokens}} with their positions (PDF user space). Tokens on the same line are grouped into one "span"
   that runs from the first token to the end of the last one; the span is redrawn as a whole so that values longer or
   shorter than their placeholder neither overlap nor leave gaps. */
async function findTokens(buf, measure) {
  const lib = getPdfjs();
  const doc = await lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 }).promise;
  const spans = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p); const tc = await page.getTextContent();
    const lines = []; let maxR = 0;
    tc.items.forEach((it) => {
      if (!it.str) return; if (it.str.trim()) maxR = Math.max(maxR, it.transform[4] + it.width); const [a, b, , d, e, f] = it.transform; const size = Math.hypot(a, b) || Math.abs(d) || it.height || 10;
      const fam = ((tc.styles[it.fontName] || {}).fontFamily || '') + ' ' + it.fontName;
      let L = lines.find((l) => Math.abs(l.y - f) < size * 0.35); if (!L) { L = { y: f, size, items: [] }; lines.push(L); }
      L.items.push({ x: e, w: it.width, s: it.str, size, serif: /serif/i.test(fam) && !/sans/i.test(fam) || /times|roman|georgia|garamond|cambria|minion/i.test(fam) });
    });
    lines.forEach((L) => {
      L.items.sort((u, v) => u.x - v.x); let txt = ''; const xs = [];
      L.items.forEach((it) => { // distribute the item's width over its characters using real glyph proportions
        const ws = Array.from(it.s).map(measure); const tot = ws.reduce((m, v) => m + v, 0) || 1; let x = it.x;
        Array.from(it.s).forEach((ch, k) => { const cw = it.w * ws[k] / tot; xs.push({ x, w: cw, serif: it.serif }); txt += ch; x += cw; });
      });
      const re = /\{\{\s*([a-zA-Z_]+)\s*\}\}/g; let m; const hits = [];
      while ((m = re.exec(txt))) if (TOKENS.includes(m[1].toLowerCase())) hits.push({ i: m.index, j: m.index + m[0].length, key: m[1].toLowerCase() });
      if (!hits.length) return;
      // group: a QR placeholder is always on its own; other tokens on the line form one span
      const qr = hits.filter((h) => h.key === 'qr'); const rest = hits.filter((h) => h.key !== 'qr');
      qr.forEach((h) => spans.push({ page: p - 1, qr: true, x: xs[h.i].x, y: L.y, w: xs[h.j - 1].x + xs[h.j - 1].w - xs[h.i].x, size: L.size, keys: ['qr'] }));
      // split into groups where the line has a big horizontal jump (e.g. left- and right-aligned footer parts)
      const groups = []; rest.forEach((h) => {
        const g = groups[groups.length - 1];
        if (g) { let jump = false; for (let k = g.j; k < h.i; k++) if ((k > 0 && xs[k].x - (xs[k - 1].x + xs[k - 1].w) > L.size * 1.6) || (/\s/.test(txt[k]) && xs[k].w > L.size * 1.2)) jump = true; if (!jump) { g.j = h.j; g.keys.push(h.key); return; } }
        groups.push({ i: h.i, j: h.j, keys: [h.key] });
      });
      groups.forEach((g) => {
        let j1 = g.j;
        // take a short closing literal such as ")" or "." with the span so no gap is left before it
        const tail = txt.slice(j1).match(/^[)\].,;:]{1,3}/); if (tail) j1 += tail[0].length;
        let k = j1; let wideSp = false; while (k < txt.length && /\s/.test(txt[k])) { if (xs[k].w > L.size * 1.2) wideSp = true; k++; }
        let nextX = null; if (k < txt.length) { const gapJump = wideSp || xs[k].x - (xs[j1 - 1].x + xs[j1 - 1].w) > L.size * 1.6; nextX = xs[k].x - (gapJump ? L.size * 0.6 : 0); }
        spans.push({ page: p - 1, x: xs[g.i].x, y: L.y, w: xs[j1 - 1].x + xs[j1 - 1].w - xs[g.i].x, size: L.size, limit: nextX, right: maxR, tpl: txt.slice(g.i, j1), serif: xs[g.i].serif, keys: g.keys });
      });
    });
    page.cleanup();
  }
  await doc.destroy();
  return spans;
}

function drawQr(pg, text, x, y, size) { // x,y = bottom-left
  const q = qrcode(0, 'M'); q.addData(text); q.make(); const n = q.getModuleCount(); const m = size / (n + 2);
  pg.drawRectangle({ x, y, width: size, height: size, color: rgb(1, 1, 1) });
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) pg.drawRectangle({ x: x + m * (c + 1), y: y + size - m * (r + 2), width: m * 1.02, height: m * 1.02, color: rgb(0.05, 0.17, 0.31) });
}

/* main: returns { bytes, pages, tokens } */
async function stampPdf(buf, a, S, site, opt = {}) {
  const doc = await PDFDocument.load(buf, { ignoreEncryption: true, updateMetadata: false });
  const pages = doc.getPages(); const n = pages.length;
  const V = values(a, S, site, n);
  const font = await doc.embedFont(StandardFonts.Helvetica); const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const fonts = { sans: font, serif: await doc.embedFont(StandardFonts.TimesRoman) };
  const meas = (ch) => { try { return font.widthOfTextAtSize(ch, 1000) || 500; } catch (e) { return 500; } };
  let toks = [];
  try { toks = await findTokens(buf, meas); } catch (e) { console.warn('[stamp] placeholder search failed:', e.message); }
  const has = (k) => toks.some((t) => t.keys.includes(k));
  const ink = rgb(0.1, 0.12, 0.16);
  const pageNo = (i) => (V._pr ? V._pr.first + i : i + 1);
  // 1. placeholders
  toks.forEach((t) => {
    const pg = pages[t.page]; if (!pg) return; const sz = Math.max(5, Math.min(t.size, 16));
    if (t.qr) { pg.drawRectangle({ x: t.x - 0.6, y: t.y - sz * 0.28, width: t.w + 1.2, height: sz * 1.18, color: rgb(1, 1, 1) }); const qs = opt.qrSize || 56; drawQr(pg, V.url, t.x, t.y + sz - qs, qs); return; }
    const f = t.serif ? fonts.serif : fonts.sans;
    const val = WIN(t.tpl.replace(/\{\{\s*([a-zA-Z_]+)\s*\}\}/g, (m0, k) => { k = k.toLowerCase(); return k === 'page' ? String(pageNo(t.page)) : (V[k] != null ? V[k] : ''); }).replace(/\s{2,}/g, ' '));
    const pw = pg.getWidth(); const rightEdge = t.limit != null ? t.limit - 2 : Math.min(pw - 36, t.right > t.x + t.w ? t.right : pw - 36);
    const avail = Math.max(t.w, rightEdge - t.x);
    // white out the placeholders (and the literal text between them)
    pg.drawRectangle({ x: t.x - 0.8, y: t.y - sz * 0.3, width: Math.max(t.w, Math.min(avail, f.widthOfTextAtSize(val, sz))) + 1.6, height: sz * 1.2, color: rgb(1, 1, 1) });
    if (!val.trim()) return;
    let s = sz; const minS = t.limit != null ? sz * 0.72 : sz * 0.88; while (f.widthOfTextAtSize(val, s) > avail && s > minS) s -= 0.2;
    if (f.widthOfTextAtSize(val, s) <= avail || t.limit != null) { pg.drawText(val, { x: t.x, y: t.y, size: s, font: f, color: ink }); return; }
    // nothing after it on the line (e.g. a citation): wrap onto following lines
    const words = val.split(' '); const out = []; let cur = '';
    words.forEach((w) => { const tr = cur ? cur + ' ' + w : w; if (f.widthOfTextAtSize(tr, sz) > avail && cur) { out.push(cur); cur = w; } else cur = tr; });
    if (cur) out.push(cur);
    out.forEach((ln, k) => { if (k) pg.drawRectangle({ x: t.x - 0.8, y: t.y - k * sz * 1.22 - sz * 0.3, width: f.widthOfTextAtSize(ln, sz) + 1.6, height: sz * 1.2, color: rgb(1, 1, 1) }); pg.drawText(ln, { x: t.x, y: t.y - k * sz * 1.22, size: sz, font: f, color: ink }); });
  });
  // 2. automatic additions where the layout has no placeholder
  if (opt.auto !== false) {
    const grey = rgb(0.33, 0.38, 0.45);
    if (!has('page') && !has('pages')) {
      pages.forEach((pg, i) => {
        const w = pg.getWidth(); const left = WIN(i === 0 && V.doi && !has('doi') && !has('doilink') ? `${V._short}  |  https://doi.org/${V.doi}` : V._short);
        const num = String(pageNo(i)); const fs7 = 7.2;
        const lw = font.widthOfTextAtSize(left, fs7); const nw = bold.widthOfTextAtSize(num, 8);
        pg.drawRectangle({ x: 34, y: 13, width: lw + 4, height: 10, color: rgb(1, 1, 1) });
        pg.drawText(left, { x: 36, y: 16, size: fs7, font, color: grey });
        pg.drawRectangle({ x: w - 38 - nw, y: 13, width: nw + 4, height: 11, color: rgb(1, 1, 1) });
        pg.drawText(num, { x: w - 36 - nw, y: 16, size: 8, font: bold, color: ink });
      });
    }
    if (!has('qr') && pages[0]) {
      const pg = pages[0]; const w = pg.getWidth(); const qs = opt.qrSize || 48;
      const x = w - 36 - qs; const y = 30;
      pg.drawRectangle({ x: x - 3, y: y - 9, width: qs + 6, height: qs + 12, color: rgb(1, 1, 1) });
      drawQr(pg, V.url, x, y, qs);
      const lab = 'Scan to read online'; pg.drawText(lab, { x: x + (qs - font.widthOfTextAtSize(lab, 5.2)) / 2, y: y - 6.5, size: 5.2, font, color: grey });
    }
  }
  doc.setTitle(WIN(a.title || '')); doc.setAuthor(WIN(V.authors)); doc.setSubject(WIN(V.citation)); doc.setProducer(WIN(S.name || 'Journal')); doc.setKeywords([WIN((a.keywords || []).join(', '))]);
  return { bytes: await doc.save(), pages: n, tokens: [].concat(...toks.map((t) => t.keys)) };
}

async function countPages(buf) { const d = await PDFDocument.load(buf, { ignoreEncryption: true, updateMetadata: false }); return d.getPageCount(); }

module.exports = { stampPdf, countPages, pageRange, TOKENS };
