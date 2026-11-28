/* ---------- Paste from Word with formatting ----------
   When rich text (Word, Google Docs, web pages) is pasted into an article/submission text box, its formatting
   is converted into the journal's text codes, which the article page and the PDF render:
   **bold**  *italic*  ***bold italic***  __underline__  x^2^ (superscript)  H~2~O (subscript)
   ### heading   - bullet list   1. numbered list   | table | rows |   blank line = new paragraph */
var WP = (function () {
  var BLOCK = /^(P|DIV|H[1-6]|LI|UL|OL|TABLE|TR|BLOCKQUOTE|SECTION|ARTICLE|HEADER|FOOTER|PRE)$/;
  function sty(el, prop) { return ((el.getAttribute && el.getAttribute('style')) || '').toLowerCase().replace(/\s+/g, '').match(new RegExp('(?:^|;)' + prop + ':([^;]+)')) ; }
  function flagsOf(el, f) {
    var t = el.tagName, n = { b: f.b, i: f.i, u: f.u, sup: f.sup, sub: f.sub };
    if (t === 'B' || t === 'STRONG') n.b = true;
    if (t === 'I' || t === 'EM' || t === 'CITE' || t === 'VAR') n.i = true;
    if (t === 'U' || t === 'INS') n.u = true;
    if (t === 'SUP') { n.sup = true; n.sub = false; }
    if (t === 'SUB') { n.sub = true; n.sup = false; }
    var w = sty(el, 'font-weight'); if (w) n.b = /bold|[6-9]00/.test(w[1]);
    var s = sty(el, 'font-style'); if (s) n.i = /italic|oblique/.test(s[1]);
    var d = sty(el, 'text-decoration(?:-line)?'); if (d) n.u = /underline/.test(d[1]);
    var v = sty(el, 'vertical-align'); if (v) { if (/super/.test(v[1])) { n.sup = true; n.sub = false; } else if (/sub/.test(v[1])) { n.sub = true; n.sup = false; } else if (/baseline/.test(v[1])) { n.sup = n.sub = false; } }
    var r = sty(el, 'mso-text-raise'); if (r) { var x = parseFloat(r[1]); if (x > 0) n.sup = true; else if (x < 0) n.sub = true; }
    return n;
  }
  /* collect inline runs [{t, f}] of one block */
  function runs(node, f, out) {
    node.childNodes.forEach(function (c) {
      if (c.nodeType === 3) { var tx = c.nodeValue.replace(/[\r\n\t]+/g, ' ').replace(/ /g, ' '); if (tx) out.push({ t: tx, f: f }); return; }
      if (c.nodeType !== 1) return;
      var tg = c.tagName;
      if (/^(STYLE|SCRIPT|META|LINK|TITLE|XML|O:P)$/.test(tg) || tg.indexOf(':') > -1 && tg !== 'O:P') return;
      if (/mso-list:\s*ignore/i.test(c.getAttribute('style') || '')) return; /* Word's own bullet/number glyph */
      if (tg === 'BR') { out.push({ t: '\n', f: f }); return; }
      runs(c, flagsOf(c, f), out);
    });
    return out;
  }
  function same(a, b) { return a.b === b.b && a.i === b.i && a.u === b.u && a.sup === b.sup && a.sub === b.sub; }
  function wrap(text, f) {
    if (f.sup || f.sub) { var m = f.sup ? '^' : '~'; return text.split(/(\s+)/).map(function (w) { return /^\s*$/.test(w) ? w : m + w.replace(/[\^~]/g, '') + m; }).join(''); }
    var o = f.b && f.i ? '***' : f.b ? '**' : f.i ? '*' : '';
    var s = o + text + o; if (f.u) s = '__' + s + '__'; return s;
  }
  function emit(rs) {
    var m = []; rs.forEach(function (r) { var l = m[m.length - 1]; if (l && same(l.f, r.f) && r.t !== '\n' && l.t !== '\n') l.t += r.t; else m.push({ t: r.t, f: r.f }); });
    return m.map(function (r) {
      if (r.t === '\n') return '\n';
      var f = r.f; if (!(f.b || f.i || f.u || f.sup || f.sub)) return r.t;
      var a = r.t.match(/^(\s*)([\s\S]*?)(\s*)$/); if (!a[2]) return r.t; /* keep spaces outside the codes */
      return a[1] + wrap(a[2], f) + a[3];
    }).join('').replace(/[ ]{2,}/g, ' ').trim();
  }
  var Z = { b: false, i: false, u: false, sup: false, sub: false };
  function listMark(el) {
    var ig = el.querySelector && el.querySelector('[style*="mso-list:Ignore"],[style*="mso-list: Ignore"],[style*="mso-list:ignore"]');
    if (ig) { var g = ig.textContent.replace(/ /g, ' ').trim(); var n = g.match(/^(\d{1,3})[.)]/); return n ? n[1] + '. ' : '- '; }
    var st = (el.getAttribute && el.getAttribute('style')) || ''; if (/mso-list:/i.test(st)) return '- ';
    return '';
  }
  function cellText(td) { return emit(runs(td, flagsOf(td, Z), [])).replace(/\n+/g, ' ').replace(/\|/g, '/'); }
  function table(tb) {
    var rows = [].slice.call(tb.querySelectorAll('tr')).map(function (tr) { return [].slice.call(tr.children).filter(function (c) { return /^T[DH]$/.test(c.tagName); }).map(cellText); }).filter(function (r) { return r.some(function (c) { return c; }); });
    if (!rows.length) return '';
    var n = Math.max.apply(null, rows.map(function (r) { return r.length; })); rows = rows.map(function (r) { while (r.length < n) r.push(''); return r; });
    var out = ['| ' + rows[0].join(' | ') + ' |', '|' + rows[0].map(function () { return '---'; }).join('|') + '|'];
    rows.slice(1).forEach(function (r) { out.push('| ' + r.join(' | ') + ' |'); });
    return out.join('\n');
  }
  /* walk blocks in document order */
  function blocks(root, out, ctx) {
    var inline = [];
    function flush() { if (!inline.length) return; var t = emit(inline); inline = []; if (t) out.push({ t: t, k: 'p' }); }
    root.childNodes.forEach(function (c) {
      if (c.nodeType === 3) { if (c.nodeValue.trim()) inline.push({ t: c.nodeValue.replace(/[\r\n\t]+/g, ' ').replace(/ /g, ' '), f: Z }); return; }
      if (c.nodeType !== 1) return; var tg = c.tagName;
      if (/^(STYLE|SCRIPT|META|LINK|TITLE|XML)$/.test(tg) || (tg.indexOf(':') > -1 && tg !== 'O:P')) return;
      if (tg === 'TABLE') { flush(); var tt = table(c); if (tt) out.push({ t: tt, k: 'table' }); return; }
      if (tg === 'UL' || tg === 'OL') { flush(); var k = 0, start = parseInt(c.getAttribute('start') || '1', 10) || 1;
        [].slice.call(c.children).forEach(function (li) { if (li.tagName !== 'LI') return; var t = emit(runs(li, flagsOf(li, Z), [])).replace(/\n+/g, ' '); if (t) out.push({ t: (tg === 'OL' ? (start + k++) + '. ' : '- ') + t, k: 'li' }); }); return; }
      if (BLOCK.test(tg)) {
        flush();
        if (tg === 'DIV' || tg === 'SECTION' || tg === 'ARTICLE' || tg === 'BLOCKQUOTE') { if (c.querySelector('p,div,table,ul,ol,h1,h2,h3,h4,h5,h6,li')) { blocks(c, out, ctx); return; } }
        var mk = listMark(c), body = emit(runs(c, flagsOf(c, Z), [])); if (!body) return;
        var cls = (c.className || '') + '';
        if (/^H[1-6]$/.test(tg) || /MsoHeading|MsoTitle|MsoSubtitle/i.test(cls)) out.push({ t: '### ' + body.replace(/\*\*\*?|__/g, '').replace(/\n+/g, ' '), k: 'h' });
        else if (mk) out.push({ t: mk + body.replace(/\n+/g, ' '), k: 'li' });
        else out.push({ t: body, k: 'p' });
        return;
      }
      inline = inline.concat(runs(c, flagsOf(c, Z), []));
    });
    flush(); return out;
  }
  function convert(html) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var bs = blocks(doc.body, [], {}); var s = '';
    var lk = function (b) { return b.k === 'li' ? (/^\d/.test(b.t) ? 'ol' : 'ul') : ''; };
    bs.forEach(function (b, i) { if (i) s += (lk(b) && lk(b) === lk(bs[i - 1])) ? '\n' : '\n\n'; s += b.t; });
    return s.replace(/\n{3,}/g, '\n\n').trim();
  }
  function hasFormatting(html) { return /<(b|strong|i|em|u|sup|sub|table|ol|ul|h[1-6])[\s>]|font-weight|font-style|text-decoration|vertical-align|mso-/i.test(html); }
  return { convert: convert, hasFormatting: hasFormatting };
})();

function wpTarget(el) {
  if (!el || el.tagName !== 'TEXTAREA' || el.readOnly || el.disabled || el.dataset.plain === '1') return false;
  if (el.closest('.fmtform')) return true;                               /* author submission form */
  if (/^#\/admin\/(edit|new)/.test(location.hash) || el.closest('.edform, .secrow, #f-secs')) return true; /* article editor */
  return /^f-/.test(el.id || '');
}
document.addEventListener('paste', function (e) {
  var el = e.target; if (!wpTarget(el)) return;
  var cd = e.clipboardData; if (!cd) return;
  var html = cd.getData('text/html'); if (!html || !WP.hasFormatting(html)) return;
  var txt; try { txt = WP.convert(html); } catch (x) { return; }
  if (!txt) return;
  e.preventDefault();
  var a = el.selectionStart, b = el.selectionEnd, v = el.value;
  var before = v.slice(0, a), after = v.slice(b);
  if (/\n\n/.test(txt) || /^(###|\d+\.|-|\|)/.test(txt)) { if (before && !/\n\n$/.test(before)) before = before.replace(/\n?$/, '\n\n'); if (after && !/^\n/.test(after)) after = '\n\n' + after; }
  el.value = before + txt + after; var pos = before.length + txt.length; el.setSelectionRange(pos, pos);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  if (typeof toast === 'function') toast('Pasted with formatting (bold, italic, underline, superscript/subscript, lists, tables).');
});
