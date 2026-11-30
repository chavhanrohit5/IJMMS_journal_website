/* ---------- Import a manuscript into the article editor ----------
   "Import manuscript" (under Ready-made PDF): .docx / .txt / .md / .pdf -> every editor field is filled
   (title, design, authors, corresponding author, abstract, keywords, sections, figures, references, declarations,
   research in context, dates). Two ways:
     - Fill automatically: built-in reader that recognises the journal's headings (works offline, no AI);
     - Arrange with Claude: Claude decides which paragraph belongs where (any heading style); the text itself is
       always copied word for word from the manuscript, with its bold/italic/underline/sub/superscript, tables and images.
   Admin > Claude AI formatter: upload a raw file -> new article draft is filled, saved and its PDF prepared. */
var IMP = { paras: [], imgs: [], file: null };

function impPrep(html) { /* unwrap layout tables, mark images, then convert to the editor's text codes */
  var doc = new DOMParser().parseFromString(html, 'text/html'); var imgs = [];
  [].slice.call(doc.querySelectorAll('img')).forEach(function (im) { var k = imgs.length; imgs.push(im.getAttribute('src') || ''); var p = doc.createElement('p'); p.textContent = '[[IMG ' + k + ']]'; im.parentNode.replaceChild(p, im); });
  for (var guard = 0; guard < 20; guard++) {
    var lay = [].slice.call(doc.querySelectorAll('table')).filter(function (tb) {
      return [].slice.call(tb.querySelectorAll('td,th')).some(function (c) { return c.querySelectorAll('p,li,h1,h2,h3,h4,table').length > 2 || c.textContent.length > 220 || /\[\[IMG/.test(c.textContent); });
    });
    if (!lay.length) break;
    lay.forEach(function (tb) { var frag = doc.createDocumentFragment(); [].slice.call(tb.querySelectorAll('td,th')).forEach(function (c) { if (c.closest('table') !== tb) return; while (c.firstChild) frag.appendChild(c.firstChild); }); tb.parentNode.replaceChild(frag, tb); });
  }
  var txt = WP.convert(doc.body.innerHTML.replace(/<p>\s*<\/p>/g, ''));
  return { text: txt, imgs: imgs };
}
function impParas(text) {
  var t = String(text || '').replace(/\r/g, '');
  if (!/\n\s*\n/.test(t)) t = t.split('\n').join('\n\n'); /* one paragraph per line */
  return t.split(/\n\s*\n/).map(function (p) { return p.trim(); }).filter(Boolean);
}
async function impLoad(file) {
  var r = await fetch('/api/import/extract', { method: 'POST', credentials: 'same-origin', headers: { 'x-requested-with': 'ijmms', 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name) }, body: file });
  var j = await r.json().catch(function () { return {}; }); if (!r.ok) throw new Error(j.error || ('Could not read the file (' + r.status + ')'));
  var o = j.kind === 'html' ? impPrep(j.content) : { text: j.content, imgs: [] };
  IMP.paras = impParas(o.text); IMP.imgs = o.imgs; IMP.file = file.name;
  return IMP.paras;
}

/* ---- headings ---- */
var IMP_H = [
  ['abstract', /^(structured\s+)?abstract$|^summary$/],
  ['keywords', /^key\s*words?$/],
  ['refs', /^(references?|bibliography|literature cited|works cited)$/],
  ['ack', /^acknowledge?ments?$/],
  ['fund', /^(funding|funding sources?|financial support|source of funding|grant support)$/],
  ['coi', /^(conflicts? of interests?|competing interests?|declaration of (competing )?interests?|disclosures?)$/],
  ['eth', /^(ethics( approval)?( and consent( to participate)?)?|ethical (approval|considerations?|statement)|ethics statement)$/],
  ['consent', /^((patient|informed) consent( for publication)?|consent( for publication)?)$/],
  ['contrib', /^(authors?'? contributions?|contributors?|credit (author|authorship) statement)$/],
  ['data', /^(data (availability|sharing)( statement)?|availability of data( and materials?)?)$/],
  ['ai', /^((declaration of )?(use of )?(generative )?ai[- ]?(assisted )?(technolog(y|ies)|tools?)?.*|ai declaration)$/],
  ['abv', /^(abbreviations?|list of abbreviations)$/],
  ['reg', /^(trial|study|review) registration$|^registration$/],
  ['guide', /^reporting guidelines?$/],
  ['supp', /^supplementary (material|data|information|files?)$/],
  ['hl', /^(highlights?|key points?|key messages?)$/],
  ['known', /^what is already known( on this topic)?$/],
  ['adds', /^what this study adds$/],
  ['impl', /^how this study might affect research, practice,? (or|and) policy$/],
  ['kq', /^question$/], ['kf', /^findings$/], ['km', /^meaning$/],
  ['accn', /^(materials, strains and )?accession numbers?$/],
  ['ric', /^research in context$/],
];
var IMP_MAIN = /^(introduction|background|materials and methods|methods( and materials)?|patients and methods|methodology|results( and discussion)?|discussion|conclusions?|case (presentation|report|description|history)|limitations?|strengths and limitations|recommendations?|review|literature review|search strategy|eligibility criteria|main text|discussion and conclusions?)$/;
function impClean(p) { return p.replace(/^#+\s*/, '').replace(/\*\*\*?|__/g, '').replace(/^\*(.*)\*$/, '$1').replace(/^\d+(\.\d+)*[.)]?\s+/, '').replace(/[:.]\s*$/, '').trim(); }
function impHead(p) {
  if (p.length > 110 || /\n/.test(p)) return null; var c = impClean(p).toLowerCase().replace(/\s+/g, ' ');
  for (var i = 0; i < IMP_H.length; i++) if (IMP_H[i][1].test(c)) return IMP_H[i][0];
  if (IMP_MAIN.test(c)) return 'main';
  return null;
}
function impIsSub(p) { /* bold-only or ### short line inside a section */ return p.length < 90 && !/\n/.test(p) && (/^###\s/.test(p) || /^\*\*[^*]+\*\*[:.]?$/.test(p) || /^\*[^*]+\*$/.test(p)) && !/[.;]\s*\S/.test(impClean(p)); }
function impLabel(p) { /* "Funding: text" inline label */ var m = p.match(/^(?:\*\*|__)?([A-Za-z][A-Za-z '’,\-]{2,70}?)(?:\*\*|__)?\s*[:–—-]\s*(?:\*\*|__)?\s*([\s\S]+)$/); if (!m) return null; var k = impHead(m[1]); return k && k !== 'main' ? { k: k, rest: m[2].replace(/^\*\*\s*|^__\s*/, '') } : null; }
function impDate(s) {
  s = String(s || '').replace(/\*|_/g, '').trim(); var M = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 }, m;
  var p2 = function (n) { return ('0' + n).slice(-2); };
  if ((m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/))) return m[1] + '-' + p2(m[2]) + '-' + p2(m[3]);
  if ((m = s.match(/(\d{1,2})(?:st|nd|rd|th)?[\s\-\/.]+([A-Za-z]{3,9})\.?[\s\-\/.,]+(\d{4})/)) && M[m[2].slice(0, 4).toLowerCase()] || (m && M[m[2].slice(0, 3).toLowerCase()])) return m[3] + '-' + p2(M[m[2].slice(0, 4).toLowerCase()] || M[m[2].slice(0, 3).toLowerCase()]) + '-' + p2(m[1]);
  if ((m = s.match(/([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/)) && M[m[1].slice(0, 3).toLowerCase()]) return m[3] + '-' + p2(M[m[1].slice(0, 3).toLowerCase()]) + '-' + p2(m[2]);
  if ((m = s.match(/(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})/))) return m[3] + '-' + p2(m[2]) + '-' + p2(m[1]);
  return '';
}

/* ---- built-in reader: paragraphs -> article fields ---- */
function impRules(P) {
  var o = { authors: [], keywords: [], abstract: '', sections: [], refs: [], f: {}, dates: {}, figs: [] };
  var add = function (k, t) { o.f[k] = (o.f[k] ? o.f[k] + '\n\n' : '') + t; };
  var i = 0, n = P.length, junk = /^(original research|review article|case report|short communication|letter to the editor|systematic review.*|research article|int j mod .*\d|doi:?\s*10\.|doi partner|web\s|frequency\s|issn|vol\.?\s*\d|page \d+|\[\[img \d+\]\]$)/i;
  /* type from masthead */
  P.slice(0, 12).forEach(function (p) { var c = impClean(p).toLowerCase(); ['Original Research', 'Review Article', 'Case Report', 'Short Communication', 'Letter to the Editor', 'Systematic Review'].forEach(function (t) { if (!o.type && c === t.toLowerCase()) o.type = t; }); if (!o.type && /^systematic review/.test(c)) o.type = 'Systematic Review'; });
  while (i < n && (junk.test(impClean(P[i])) || /^\[\[IMG/.test(P[i]))) i++;
  if (i < n && !impHead(P[i])) { o.title = impClean(P[i]).replace(/\*/g, ''); i++; }
  /* design subtitle: italic line right after the title */
  if (i < n && /^\*[^*].*\*$/.test(P[i]) && P[i].length < 160) { o.design = P[i].replace(/^\*|\*$/g, ''); i++; }
  /* authors, affiliations, corresponding author: until the abstract or first heading */
  var front = [];
  while (i < n && !impHead(P[i]) && !impLabel(P[i]) && !/^\*\*?abstract/i.test(P[i]) && front.length < 25) { front.push(P[i]); i++; }
  var affs = {}, names = [], corr = '';
  front.forEach(function (p) {
    var c = p.replace(/\*\*/g, '');
    if (/corresponding/i.test(c) || /[\w.+-]+@[\w-]+\.[\w.]+/.test(c) && !names.length) { corr = c.replace(/^\*?\s*corresponding author[s]?:?\s*/i, '').trim(); return; }
    var am = c.match(/^\^?(\d{1,2}|[a-z]|[*†‡§])\^?\s+(.{8,})$/); if (am && names.length) { affs[am[1]] = am[2].trim(); return; }
    if (/^(received|revised|accepted|published|keywords?)\b/i.test(c)) return;
    if (!names.length && (c.split(',').length >= 2 || /\^/.test(c) || / and /.test(c)) && c.length < 600 && !/[.]\s+[A-Z]/.test(c.replace(/\b[A-Z]\./g, ''))) {
      var sups = []; c.replace(/\s+and\s+/g, ', ').replace(/\^[^\^]*\^/g, function (m0) { sups.push(m0); return '\u0001' + (sups.length - 1) + '\u0002'; }).split(',').map(function (x) { return x.replace(/\u0001(\d+)\u0002/g, function (m0, k) { return sups[+k]; }); }).forEach(function (x) {
        var nm = x.trim(); if (!nm) return; var mk = (nm.match(/\^([^\^]+)\^/) || [, ''])[1] || (nm.match(/[\d,*†‡]+$/) || [''])[0];
        nm = nm.replace(/\^[^\^]*\^/g, '').replace(/[\d,*†‡]+$/, '').trim(); if (nm) names.push({ name: nm, marks: mk, corr: /\*/.test(mk) });
      }); return;
    }
    if (names.length && !Object.keys(affs).length && c.length > 8) affs['1'] = c;
  });
  o.authors = names.map(function (a) { var key = (a.marks.match(/\d+|[a-z]/) || ['1'])[0]; return { name: a.name, affiliation: affs[key] || affs['1'] || '', corresponding: a.corr }; });
  var em = (corr.match(/[\w.+-]+@[\w-]+\.[\w.]+/) || [''])[0];
  if (corr) { var cn = (o.authors.find(function (a) { return a.corresponding; }) || o.authors[0] || {}).name || corr.split(',')[0]; o.corr = cn + (em ? ', ' + em : ''); }
  /* rest of document */
  var cur = null, secs = [], absParts = [], absMode = false;
  for (; i < n; i++) {
    var p = P[i], raw = p.replace(/\*\*/g, '');
    if (/^\|/.test(p) && /received|accepted|published/i.test(p)) { p.split('\n').forEach(function (row) { var c = row.replace(/\*\*/g, '').split('|').map(function (x) { return x.trim(); }).filter(Boolean); if (c.length >= 2) { var dk = c[0].toLowerCase(); dk = /^publ/.test(dk) ? 'published' : dk; if (/^(received|revised|accepted|published)$/.test(dk)) o.dates[dk] = impDate(c[1]); } }); continue; }
    if (/^how to cite( this article)?$/i.test(impClean(p))) { if (P[i + 1] && !impHead(P[i + 1])) i++; continue; }
    if (/^(\*\*)?open access\b|^\u00a9|^scan to read online$|^\[\[IMG \d+\]\]$/i.test(raw) && !(cur && cur.k === 'sec' && /^\[\[IMG/.test(raw))) { if (!/^\[\[IMG/.test(raw)) continue; }
    var h = impHead(p), lb = !h && impLabel(p);
    var dm = raw.match(/^(received|revised|accepted|published( online)?)\s*[:\-–]?\s*(.+)$/i);
    if (dm && dm[3].length < 40) { var dk = dm[1].toLowerCase().slice(0, 4) === 'publ' ? 'published' : dm[1].toLowerCase(); o.dates[dk] = impDate(dm[3]); continue; }
    if (/^\*?\*?key\s*words?\b/i.test(p)) { var kw = p.replace(/^\*?\*?key\s*words?\*?\*?\s*[:\-–]?\s*\*?\*?/i, ''); if (kw) { o.keywords = kw.split(/[;,]/).map(function (x) { return x.replace(/\*|\.$/g, '').trim(); }).filter(Boolean); absMode = false; continue; } h = 'keywords'; }
    if (h === 'abstract') { absMode = true; cur = null; continue; }
    if (h === 'keywords') { var nx = P[i + 1]; if (nx && !impHead(nx)) { o.keywords = nx.split(/[;,]/).map(function (x) { return x.replace(/\*|\.$/g, '').trim(); }).filter(Boolean); i++; } absMode = false; continue; }
    if (h === 'ric') continue;
    if (absMode && !h && !lb) { absParts.push(p); continue; }
    if (absMode && lb && /^(background|objectives?|aims?|methods?|results?|conclusions?|introduction|case|design|setting|participants|interpretation|findings)/i.test(impClean(p.split(':')[0]))) { absParts.push(p); continue; }
    if (absMode && h === 'main' && P[i + 1] && !impHead(P[i + 1]) && absParts.length < 8 && !secs.length && /^(background|methods|results|conclusions?)$/i.test(impClean(p))) { absParts.push('**' + impClean(p) + ':** ' + P[i + 1]); i++; continue; }
    if (h || lb) absMode = false;
    if (lb) { if (lb.k === 'refs') cur = { k: 'refs' }; else add(lb.k, lb.rest); continue; }
    if (h === 'main') { cur = { k: 'sec', s: { heading: impClean(p).replace(/\b\w/g, function (c) { return c.toUpperCase(); }).replace(/\b(And|Of|The|In|For|To|With|On)\b/g, function (w) { return w.toLowerCase(); }), text: [] } }; secs.push(cur.s); continue; }
    if (h) { cur = { k: h }; continue; }
    if (!cur) { if (impIsSub(p) && secs.length === 0) { cur = { k: 'sec', s: { heading: impClean(p), text: [] } }; secs.push(cur.s); continue; } if (!secs.length) { cur = { k: 'sec', s: { heading: '', text: [] } }; secs.push(cur.s); } else cur = { k: 'sec', s: secs[secs.length - 1] }; }
    if (cur.k === 'sec') { cur.s.text.push(impIsSub(p) ? '### ' + impClean(p) : p); continue; }
    if (cur.k === 'refs') { p.split('\n').forEach(function (l) { l = l.replace(/^\s*(\[\d+\]|\d+[.)]|-)\s*/, '').trim(); if (l) o.refs.push(l); }); continue; }
    add(cur.k, p);
  }
  o.abstract = absParts.join('\n\n');
  o.sections = secs.filter(function (s) { return s.heading || s.text.length; }).map(function (s) { return { heading: s.heading, text: s.text.join('\n\n') }; });
  return o;
}

/* ---- Claude result (paragraph numbers) -> same structure ---- */
function impFromAI(r, P) {
  var g = function (a) { return (a || []).filter(function (k) { return P[k] != null; }).map(function (k) { return P[k]; }).join('\n\n'); };
  var o = { title: r.title || '', design: r.study_design || '', type: r.article_type || '', keywords: r.keywords || [], dates: r.dates || {}, f: {}, refs: [] };
  o.authors = (r.authors || []).map(function (a) { return { name: a.name, affiliation: a.affiliation || '', orcid: a.orcid || '', corresponding: !!a.corresponding, email: a.email || '' }; });
  var ca = o.authors.find(function (a) { return a.corresponding; }); if (ca) o.corr = ca.name + (ca.email ? ', ' + ca.email : '');
  o.abstract = (r.abstract || []).map(function (x) { var t = g(x.paras); if (x.label && !new RegExp('^\\**' + x.label.replace(/[^\w ]/g, ''), 'i').test(t)) t = '**' + x.label.replace(/:$/, '') + ':** ' + t; return t; }).filter(Boolean).join('\n\n');
  o.sections = (r.sections || []).map(function (s) { var sub = s.subheading_paras || []; return { heading: s.heading || '', text: (s.paras || []).filter(function (k) { return P[k] != null; }).map(function (k) { return sub.indexOf(k) > -1 ? '### ' + impClean(P[k]) : P[k]; }).join('\n\n') }; });
  (r.references || []).forEach(function (k) { (P[k] || '').split('\n').forEach(function (l) { l = l.replace(/^\s*(\[\d+\]|\d+[.)]|-)\s*/, '').trim(); if (l) o.refs.push(l); }); });
  var map = { ethics: 'eth', consent: 'consent', funding: 'fund', conflict_of_interest: 'coi', author_contributions: 'contrib', data_availability: 'data', ai_use: 'ai', acknowledgements: 'ack', abbreviations: 'abv', trial_registration: 'reg', reporting_guideline: 'guide', supplementary: 'supp', highlights: 'hl', what_is_known: 'known', what_this_adds: 'adds', implications: 'impl', key_question: 'kq', key_findings: 'kf', key_meaning: 'km', accession_numbers: 'accn' };
  Object.keys(map).forEach(function (k) { var t = g(r[k]); if (t) o.f[map[k]] = t.replace(/^(\*\*|__)?[A-Za-z][A-Za-z '’,\-]{2,60}(\*\*|__)?\s*:\s*(\*\*|__)?\s*/, function (m0) { return impHead(m0.replace(/[:*_]/g, '').trim()) ? '' : m0; }); });
  return o;
}

/* ---- figures: [[IMG n]] + following "Figure n." caption -> editor figure + {{fig n}} marker ---- */
function impFigures(o) {
  var figs = []; var cap = /^(\*\*)?(figure|fig\.?|chart|graph|image|photograph|plate)\s*\d+/i;
  o.sections.forEach(function (s) {
    var parts = s.text.split(/\n\n/), out = [];
    for (var k = 0; k < parts.length; k++) {
      var m = parts[k].match(/^\[\[IMG (\d+)\]\]$/);
      if (!m) { out.push(parts[k]); continue; }
      var c = '';
      if (parts[k + 1] && cap.test(parts[k + 1])) { c = parts[k + 1]; k++; } else if (out.length && cap.test(out[out.length - 1])) c = out.pop();
      if (!c) continue; /* logos, QR codes and other decoration are left out */
      var src = IMP.imgs[+m[1]]; if (!src || !/^data:image/.test(src)) continue;
      figs.push({ data: src, caption: c.replace(/^(\*\*)?(figure|fig\.?)\s*\d+[.:]?(\*\*)?\s*/i, '') });
      out.push('{{fig ' + (EDIT.figs.length + figs.length) + '}}');
    }
    s.text = out.join('\n\n');
  });
  o.figs = figs; return o;
}

/* ---- fill the editor ---- */
function impSet(id, v) { var e = $(id); if (!e || v == null || v === '') return false; e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); return true; }
function impFill(o) {
  var n = 0, f = o.f || {};
  if (o.type && $('f-type')) { var t = [].slice.call($('f-type').options).find(function (x) { return x.value.toLowerCase() === o.type.toLowerCase() || x.value.toLowerCase().indexOf(o.type.toLowerCase().split(' ')[0]) === 0; }); if (t) { $('f-type').value = t.value; $('f-type').dispatchEvent(new Event('change', { bubbles: true })); n++; } }
  n += impSet('f-title', o.title) + impSet('f-design', o.design);
  if (o.authors && o.authors.length) n += impSet('f-authors', o.authors.map(function (a) { return a.name + (a.affiliation || a.orcid ? ' | ' + (a.affiliation || '') : '') + (a.orcid ? ' | ' + a.orcid : ''); }).join('\n'));
  n += impSet('f-corr', o.corr) + impSet('f-kw', (o.keywords || []).join(', ')) + impSet('f-abs', o.abstract);
  if (o.sections && o.sections.length && $('secs')) { $('secs').innerHTML = o.sections.map(function (s) { return secRow(s.heading, s.text); }).join(''); n++; }
  if (o.figs && o.figs.length) { if (typeof syncCaps === 'function') syncCaps(); o.figs.forEach(function (x) { EDIT.figs.push(x); }); if ($('figlist')) $('figlist').innerHTML = figList(); n++; }
  if (o.refs && o.refs.length) n += impSet('f-refs', o.refs.join('\n'));
  var map = { ack: 'f-ack', fund: 'f-fund', coi: 'f-coi', eth: 'f-eth', data: 'f-data', consent: 'f-consent', contrib: 'f-contrib', ai: 'f-ai', abv: 'f-abv', reg: 'f-reg', supp: 'f-supp', hl: 'f-hl', known: 'f-known', adds: 'f-adds', impl: 'f-impl', kq: 'f-kq', kf: 'f-kf', km: 'f-km', guide: 'f-guide', accn: 'f-accn' };
  Object.keys(map).forEach(function (k) { if (f[k]) { var v = f[k]; if (/^(hl|known|adds|impl)$/.test(k)) v = v.replace(/^- /gm, ''); n += impSet(map[k], v); } });
  var d = o.dates || {}; n += impSet('f-rec', d.received) + impSet('f-revd', d.revised) + impSet('f-acc', d.accepted) + impSet('f-pub', d.published);
  return n;
}
function impStat(msg, kind) { var e = $('imp-stat'); if (e) { e.innerHTML = msg; e.className = 'impstat' + (kind ? ' ' + kind : ''); } }
function impSummary(o) {
  var bits = []; if (o.title) bits.push('title'); if (o.authors && o.authors.length) bits.push(o.authors.length + ' author' + (o.authors.length > 1 ? 's' : '')); if (o.abstract) bits.push('abstract');
  if (o.sections && o.sections.length) bits.push(o.sections.length + ' sections'); if (o.figs && o.figs.length) bits.push(o.figs.length + ' figure' + (o.figs.length > 1 ? 's' : '')); if (o.refs && o.refs.length) bits.push(o.refs.length + ' references');
  var dc = Object.keys(o.f || {}).length; if (dc) bits.push(dc + ' declaration/extra fields'); return bits.join(', ');
}
async function impRun(mode, file) {
  file = file || ($('f-msfile') && $('f-msfile').files[0]); if (!file) { toast('Choose the manuscript file first.'); return false; }
  try {
    impStat('Reading ' + esc(file.name) + '…', 'ing'); var P = await impLoad(file);
    var o;
    if (mode === 'ai') {
      impStat('Claude is arranging ' + P.length + ' paragraphs into the template… (usually under a minute)', 'ing');
      var r = await api('POST', '/api/import/ai', { paras: P, journal: S.name || S.title || '', types: [].slice.call(($('f-type') || { options: [] }).options).map(function (x) { return x.value; }) });
      var res = null; for (var k = 0; k < 150 && !res; k++) { await new Promise(function (ok) { setTimeout(ok, 2000); }); var j = await api('GET', '/api/import/ai/' + r.job); if (j.status === 'done') res = j.result; else if (j.status === 'error') throw new Error(j.error); }
      if (!res) throw new Error('Claude did not finish in time. Try again.');
      o = impFromAI(res, P);
    } else o = impRules(P);
    impFigures(o); var n = impFill(o);
    impStat('&#10003; Filled from <b>' + esc(file.name) + '</b>' + (mode === 'ai' ? ' with Claude' : '') + ': ' + esc(impSummary(o)) + '. Check each field, then save. Text was copied word for word from the manuscript.', 'ok');
    return n > 0;
  } catch (e) { impStat('Could not import: ' + esc(e.message), 'err'); return false; }
}

/* ---- editor: section under "Ready-made PDF" ---- */
function impBox() {
  var ai = typeof SRV !== 'undefined' && SRV.flags && SRV.flags.claude;
  return '<div class="fg impbox"><label>Import manuscript (fills all the fields above and below automatically)</label>'
    + '<input type="file" id="f-msfile" accept=".docx,.txt,.md,.pdf,text/plain,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document">'
    + '<div class="impbtns"><button class="btn sm teal" type="button" data-act="impauto">Fill fields automatically</button> '
    + (ai ? '<button class="btn sm gold" type="button" data-act="impai">&#10024; Arrange with Claude</button>' : '<span class="hint">Arrange with Claude: not connected yet (server: <code>deploy/set-claude.sh</code>).</span>')
    + '</div><div class="hint">Word (.docx) keeps bold, italic, underline, superscript/subscript, tables and figures with their captions. Use <b>Fill fields automatically</b> for manuscripts written on the journal template, and <b>Arrange with Claude</b> for any other layout. Fields that already have text are replaced.</div><div id="imp-stat" class="impstat"></div></div>';
}
if (typeof vEditor === 'function') { var _impVE = vEditor; vEditor = function () { var h = _impVE.apply(this, arguments); var i = h.indexOf('<div class="pdfstamp">'); if (i < 0) return h; var j = h.indexOf('</div></div></div>', i); if (j < 0) return h; j += '</div></div></div>'.length; return h.slice(0, j) + impBox() + h.slice(j); }; }

Object.assign(ACT, {
  impauto: function () { impRun('rules'); },
  impai: function () { impRun('ai'); },
  aifmtgo: async function () {
    var f = $('ai-file') && $('ai-file').files[0]; if (!f) { toast('Choose the raw manuscript file.'); return; }
    window.__aiPending = { file: f, mode: (SRV.flags && SRV.flags.claude) ? 'ai' : 'rules' }; location.hash = '#/admin/new';
  }
});

/* after the editor renders: run a pending formatter job, save it as a draft and prepare the PDF */
var _impRoute = route; route = function () {
  var r = _impRoute.apply(this, arguments);
  var job = window.__aiPending;
  if (job && /^#\/admin\/new/.test(location.hash) && $('secs')) {
    window.__aiPending = null;
    setTimeout(async function () {
      var ok = await impRun(job.mode, job.file); if (!ok) return;
      if (!$('f-title').value.trim()) { impStat('Filled, but no title was found. Add the title and save.', 'warn'); return; }
      try {
        var a = collect('draft'); if (!a.pub && !a.published) a.published = today(); EDIT.id = a.id; await saveArt(a);
        history.replaceState(null, '', '#/admin/edit/' + a.id);
        impStat($('imp-stat').innerHTML + '<br><b>Saved as a draft.</b> <a class="btn sm teal" href="/article/' + a.id + '/pdf" target="_blank" rel="noopener">Open prepared PDF</a> Review the fields, adjust anything, then <b>Publish now</b>.', 'ok');
      } catch (e) { impStat('Filled, but saving failed: ' + esc(e.message), 'err'); }
    }, 60);
  }
  return r;
};

/* ---- Admin > Claude AI formatter ---- */
function vAiFormatter() {
  var ai = SRV.flags && SRV.flags.claude;
  return '<div class="card"><h3>&#10024; Claude AI formatter</h3>'
    + '<p>Upload a raw manuscript in any layout. ' + (ai ? 'Claude' : 'The built-in reader') + ' places every part of it into this journal\'s template – title, authors and affiliations, abstract, keywords, sections, tables, figures, references, declarations, research in context and dates. A new article draft is created and its PDF is prepared in the journal layout with the masthead, citation, QR code and page numbers.</p>'
    + (ai ? '' : '<div class="note">Claude is not connected yet, so the built-in reader will be used (best for manuscripts written on the journal template). To connect Claude, run <code>sudo bash /root/IJMMS_journal_website/deploy/set-claude.sh</code> on the server and enter an Anthropic API key.</div>')
    + '<div class="fg"><label>Manuscript file (.docx recommended; .txt, .md or .pdf also work)</label><input type="file" id="ai-file" accept=".docx,.txt,.md,.pdf"></div>'
    + '<button class="btn gold" data-act="aifmtgo">' + (ai ? '&#10024; Format with Claude' : 'Format automatically') + '</button>'
    + '<ol class="hint" style="margin-top:14px"><li>The text is copied word for word – nothing is rewritten.</li><li>Check the filled fields, choose the issue, then press Publish now.</li><li>The article page and PDF are produced from the journal template automatically.</li></ol></div>';
}
if (typeof adminMenu === 'function') { var _impAM = adminMenu; adminMenu = function (sub) { var h = _impAM(sub); if (!isAdmin()) return h; var i = h.lastIndexOf('</div>'); return h.slice(0, i) + '<a href="#/admin/aifmt" class="' + (sub === 'aifmt' ? 'on' : '') + '">&#10024; Claude AI formatter</a>' + h.slice(i); }; }
if (typeof vAdmin === 'function') { var _impVA = vAdmin; vAdmin = function (p) { if (p[1] === 'aifmt' && isAdmin()) return hd('Admin panel', 'Claude AI formatter') + pg('<div class="adm">' + adminMenu('aifmt') + '<div>' + vAiFormatter() + '</div></div>'); return _impVA(p); }; }
