'use strict';
/* Indexing helpers: Highwire/Google-Scholar meta tags, JSON-LD, sitemap, OAI-PMH, Crossref deposit XML */
const { xesc, hesc } = require('./util');

function parseAuthors(raw) {
  return String(raw || '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const p = l.split('|').map((x) => x.trim());
    return { name: p[0] || '', aff: p[1] || '', orcid: (p[2] || '').replace(/^https?:\/\/orcid\.org\//, '') };
  });
}
function nameParts(n) {
  const parts = String(n).replace(/^(Dr\.?|Prof\.?|Mr\.?|Ms\.?|Mrs\.?)\s+/i, '').trim().split(/\s+/);
  const sur = parts.length > 1 ? parts.pop() : parts[0] || '';
  return { given: parts.join(' '), surname: sur };
}
function refLines(a) {
  return String(a.refs || '').split('\n').map((l) => l.trim().replace(/^\[?\d+[\].)]\s*/, '')).filter(Boolean);
}
function pageRange(a) {
  const m = String(a.pages || '').match(/^(\S+?)\s*[-\u2013]\s*(\S+)$/);
  return m ? { first: m[1], last: m[2] } : { first: a.pages || a.artno || '', last: '' };
}
const ymd = (d) => String(d || '').replace(/-/g, '/');
const abstractText = (a) => String(a.abstract || '').replace(/\*\*|\*|\^|~|__/g, '').replace(/\s+/g, ' ').trim();
const realDoi = (a, S) => !!a.doi && !/^10\.x+\//i.test(a.doi) && !/^10\.x+$/i.test(String(S.doiPrefix || ''));

function articleHead(a, S, site) {
  const url = `${site}/article/${encodeURIComponent(a.id)}`;
  const m = [];
  const add = (n, v) => { if (v !== undefined && v !== null && String(v) !== '') m.push(`<meta name="${n}" content="${hesc(v)}">`); };
  add('citation_title', a.title);
  parseAuthors(a.authorsRaw).forEach((x) => { add('citation_author', x.name); if (x.aff) add('citation_author_institution', x.aff); if (x.orcid) add('citation_author_orcid', 'https://orcid.org/' + x.orcid); });
  add('citation_publication_date', ymd(a.published));
  add('citation_online_date', ymd(a.published));
  add('citation_journal_title', S.name);
  add('citation_journal_abbrev', S.abbr);
  add('citation_publisher', S.publisher);
  add('citation_issn', S.issnO || S.issnP);
  add('citation_volume', a.vol);
  add('citation_issue', a.issue);
  const pg = pageRange(a);
  add('citation_firstpage', pg.first); add('citation_lastpage', pg.last);
  if (a.doi) add('citation_doi', a.doi);
  add('citation_language', 'en');
  add('citation_abstract_html_url', url);
  add('citation_pdf_url', url + '/pdf');
  (a.keywords || []).length && add('citation_keywords', (a.keywords || []).join('; '));
  refLines(a).forEach((r) => add('citation_reference', r));
  add('DC.title', a.title); add('DC.type', 'Text.Serial.Journal'); add('DC.identifier', a.doi || url);
  add('DC.language', 'en'); add('DC.rights', a.license || S.license || '');
  const desc = abstractText(a).slice(0, 300);
  m.push(`<meta name="description" content="${hesc(desc)}">`);
  m.push(`<link rel="canonical" href="${hesc(url)}">`);
  m.push(`<meta property="og:title" content="${hesc(a.title)}"><meta property="og:type" content="article"><meta property="og:url" content="${hesc(url)}"><meta property="og:description" content="${hesc(desc)}">`);
  const ld = {
    '@context': 'https://schema.org', '@type': 'ScholarlyArticle', headline: a.title, name: a.title, url,
    datePublished: a.published, inLanguage: 'en', abstract: abstractText(a), keywords: (a.keywords || []).join(', '),
    license: a.license || S.license, isAccessibleForFree: true,
    author: parseAuthors(a.authorsRaw).map((x) => ({ '@type': 'Person', name: x.name, affiliation: x.aff ? { '@type': 'Organization', name: x.aff } : undefined })),
    isPartOf: { '@type': 'PublicationIssue', issueNumber: String(a.issue), datePublished: a.published,
      isPartOf: { '@type': 'PublicationVolume', volumeNumber: String(a.vol), isPartOf: { '@type': 'Periodical', name: S.name, issn: S.issnO || S.issnP || undefined, publisher: { '@type': 'Organization', name: S.publisher } } } },
    ...(a.doi ? { identifier: { '@type': 'PropertyValue', propertyID: 'DOI', value: a.doi }, sameAs: 'https://doi.org/' + a.doi } : {}),
  };
  m.push(`<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`);
  return m.join('\n');
}
/* readable fallback inside <main id="app"> for crawlers without JavaScript */
function articleFallback(a, S) {
  const au = parseAuthors(a.authorsRaw).map((x) => hesc(x.name)).join(', ');
  const refs = refLines(a).map((r) => `<li>${hesc(r)}</li>`).join('');
  return `<article class="seo"><p>${hesc(a.type || '')}</p><h1>${hesc(a.title)}</h1><p>${au}</p><p>${hesc(S.abbr)} ${hesc(a.year)};${hesc(a.vol)}(${hesc(a.issue)})${a.doi ? ' doi:' + hesc(a.doi) : ''}</p><h2>Abstract</h2><p>${hesc(abstractText(a))}</p>${refs ? '<h2>References</h2><ol>' + refs + '</ol>' : ''}<p><a href="/article/${encodeURIComponent(a.id)}/pdf">PDF</a></p></article>`;
}
function injectShell(html, head, fallback, title) {
  let h = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${hesc(title)}</title>`);
  h = h.replace('</head>', head + '\n</head>');
  if (fallback) h = h.replace(/(<main id="app">)(<\/main>)/, `$1${fallback}$2`);
  return h;
}

/* ---------- static pages: canonical, description, crawlable text ----------
   Both journals share the same page shell, so without this Google treats
   ijmls.in/about.html as a copy of ijmms.in/about.html, and thin pages as soft 404s. */
const NOINDEX = new Set(['admin.html', 'login.html', 'register.html', 'dashboard.html', 'progress.html', 'search.html', '404.html']);
const PAGES = {
  'index.html': ['Home', (S) => `${S.name} (${S.short}) is a peer-reviewed, open-access ${String(S.freq || '').toLowerCase()} journal published by ${S.publisher}. ${S.tagline || ''}`],
  'about.html': ['About the journal', (S) => S.about || `${S.name} publishes peer-reviewed, open-access research.`],
  'current-issue.html': ['Current issue', (S) => `The current issue of ${S.name} (${S.short}): the latest peer-reviewed, open-access articles, free to read and download.`],
  'archive.html': ['Archive', (S) => `Archive of all volumes and issues of ${S.name} (${S.short}), with every published article free to read and download.`],
  'subjects.html': ['Subjects', (S) => `Browse ${S.name} (${S.short}) articles by subject area.`],
  'editorial-board.html': ['Editorial board', (S) => `Editor-in-chief, editors and editorial board members of ${S.name} (${S.short}).`],
  'author-guidelines.html': ['Author guidelines', (S) => `How to prepare and submit a manuscript to ${S.name} (${S.short}): article types, word limits, structure, references, figures and the peer-review process.`],
  'submit-manuscript.html': ['Submit a manuscript', (S) => `Submit your manuscript online to ${S.name} (${S.short}). Free submission and double-blind peer review.`],
  'ethics.html': ['Publication ethics', (S) => `Publication ethics and malpractice statement of ${S.name} (${S.short}): authorship, plagiarism, AI use, conflicts of interest, corrections and retractions.`],
  'apc.html': ['APC and waivers', (S) => `Article processing charges (APC) of ${S.name} (${S.short}), payable only after acceptance, with waivers and discounts for eligible authors.`],
  'indexing.html': ['Indexing', (S) => `Indexing, abstracting and DOI information for ${S.name} (${S.short}).`],
  'contact.html': ['Contact', (S) => `Contact the editorial office of ${S.name} (${S.short}): e-mail ${S.email}, ${S.publisher}, ${S.address}.`],
  'join-as-reviewer.html': ['Join as a reviewer', (S) => `Apply to join the reviewer panel of ${S.name} (${S.short}) and receive a reviewer certificate for each completed review.`],
  'copyright-form.html': ['Copyright form', (S) => `Copyright and licence-to-publish form for authors of ${S.name} (${S.short}). Articles are published under the ${S.license} licence.`],
  'announcements.html': ['Announcements', (S) => `News, calls for papers and announcements from ${S.name} (${S.short}).`],
  'special-issues.html': ['Special issues', (S) => `Special issues and calls for papers of ${S.name} (${S.short}).`],
  'faq.html': ['Frequently asked questions', (S) => `Answers to common questions about submitting to and publishing in ${S.name} (${S.short}).`],
  'compliance.html': ['Compliance', (S) => `Policies and compliance information of ${S.name} (${S.short}).`],
};
PAGES['home.html'] = PAGES['index.html'];
const NAV = ['about.html', 'current-issue.html', 'archive.html', 'editorial-board.html', 'author-guidelines.html', 'submit-manuscript.html', 'apc.html', 'ethics.html', 'indexing.html', 'contact.html'];
function staticPage(html, file, S, site) {
  if (NOINDEX.has(file)) return html.replace('</head>', '<meta name="robots" content="noindex">\n</head>');
  const pg = PAGES[file]; if (!pg) return html;
  const canon = `${site}/${file === 'index.html' || file === 'home.html' ? '' : file}`;
  const desc = String(pg[1](S)).replace(/\s+/g, ' ').trim();
  const issn = [S.issnO && 'eISSN ' + S.issnO, S.issnP && 'pISSN ' + S.issnP].filter(Boolean).join(' · ');
  const head = `<link rel="canonical" href="${hesc(canon)}">\n<meta name="description" content="${hesc(desc)}">\n<meta property="og:title" content="${hesc(pg[0] + ' | ' + S.name)}">\n<meta property="og:description" content="${hesc(desc)}">\n<meta property="og:url" content="${hesc(canon)}">\n<meta property="og:site_name" content="${hesc(S.name)}">`;
  let body = `<section class="seo"><h1>${hesc(file === 'index.html' || file === 'home.html' ? S.name : pg[0] + ' – ' + S.name)}</h1><p>${hesc(desc)}</p>`;
  if (file === 'contact.html') body += `<h2>Editorial office</h2><p>${hesc(S.name)} (${hesc(S.short)})<br>${hesc(S.publisher)}<br>${hesc(S.address)}<br>E-mail: <a href="mailto:${hesc(S.email)}">${hesc(S.email)}</a></p><p>Write to the editorial office about submissions, peer review, the status of your manuscript, article processing charges, copyright forms or joining the editorial board or reviewer panel.</p>`;
  else if (file === 'index.html' || file === 'home.html' || file === 'about.html') body += `<p>${hesc(S.about || '')}</p>`;
  if (S.isoOn === '1' && (file === 'about.html' || file === 'indexing.html')) body += `<h2>Quality certifications of the publisher</h2><p>Published by ${hesc(S.publisher)} (Genosync Global Private Limited), whose management systems are certified to ISO 9001:2015 (quality management), ISO 10002:2018 (customer satisfaction), ISO 27001:2022 (information security), ISO 21001:2018 (educational organizations), ISO 13485:2016 (medical devices quality management) and ISO 45001:2018 (occupational health and safety), with compliance certificates for ISO 14155:2020 (good clinical practice) and ISO 31000:2018 (risk management).</p>`;
  body += `<p>${hesc(S.short)} · ${hesc(S.freq || '')} · Open access (${hesc(S.license || '')})${issn ? ' · ' + hesc(issn) : ''} · Published by ${hesc(S.publisher)}, ${hesc(S.address)}.</p>`;
  body += '<ul>' + NAV.filter((f) => f !== file).map((f) => `<li><a href="/${f}">${hesc(PAGES[f][0])}</a></li>`).join('') + '</ul></section>';
  let h = html.replace('</head>', head + '\n</head>');
  h = h.replace(/(<main id="app">)(<\/main>)/, `$1${body}$2`);
  return h;
}

function sitemap(arts, site) {
  const pages = ['', 'current-issue.html', 'archive.html', 'about.html', 'editorial-board.html', 'author-guidelines.html', 'ethics.html', 'apc.html', 'indexing.html', 'contact.html', 'subjects.html', 'join-as-reviewer.html', 'copyright-form.html'];
  const u = (loc, last) => `<url><loc>${xesc(loc)}</loc>${last ? `<lastmod>${xesc(last)}</lastmod>` : ''}</url>`;
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    pages.map((p) => u(`${site}/${p}`)).join('') +
    arts.map((a) => u(`${site}/article/${encodeURIComponent(a.id)}`, a.published)).join('') + '</urlset>';
}

/* ---------- OAI-PMH 2.0 (oai_dc) ---------- */
function oai(req, arts, S, site) {
  const host = new URL(site).host;
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const verb = req.query.verb;
  const idOf = (a) => `oai:${host}:${a.id}`;
  const head = `<?xml version="1.0" encoding="UTF-8"?>\n<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.openarchives.org/OAI/2.0/ http://www.openarchives.org/OAI/2.0/OAI-PMH.xsd"><responseDate>${now}</responseDate><request${verb ? ` verb="${xesc(verb)}"` : ''}>${xesc(site + '/oai')}</request>`;
  const err = (code, msg) => `${head}<error code="${code}">${xesc(msg)}</error></OAI-PMH>`;
  const stamp = (a) => (a.published ? a.published + 'T00:00:00Z' : now);
  const dc = (a) => {
    const au = parseAuthors(a.authorsRaw);
    return '<oai_dc:dc xmlns:oai_dc="http://www.openarchives.org/OAI/2.0/oai_dc/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.openarchives.org/OAI/2.0/oai_dc/ http://www.openarchives.org/OAI/2.0/oai_dc.xsd">' +
      `<dc:title>${xesc(a.title)}</dc:title>` + au.map((x) => `<dc:creator>${xesc(x.name)}</dc:creator>`).join('') +
      (a.keywords || []).map((k) => `<dc:subject>${xesc(k)}</dc:subject>`).join('') +
      `<dc:description>${xesc(abstractText(a))}</dc:description><dc:publisher>${xesc(S.publisher)}</dc:publisher><dc:date>${xesc(a.published)}</dc:date><dc:type>Text</dc:type><dc:type>${xesc(a.type)}</dc:type><dc:format>application/pdf</dc:format>` +
      `<dc:identifier>${xesc(site + '/article/' + a.id)}</dc:identifier>${a.doi ? `<dc:identifier>doi:${xesc(a.doi)}</dc:identifier>` : ''}<dc:source>${xesc(S.name)} ${xesc(a.year)};${xesc(a.vol)}(${xesc(a.issue)})</dc:source><dc:language>en</dc:language><dc:rights>${xesc(a.license || S.license)}</dc:rights></oai_dc:dc>`;
  };
  const rec = (a) => `<record><header><identifier>${xesc(idOf(a))}</identifier><datestamp>${stamp(a)}</datestamp></header><metadata>${dc(a)}</metadata></record>`;
  const hdr = (a) => `<header><identifier>${xesc(idOf(a))}</identifier><datestamp>${stamp(a)}</datestamp></header>`;
  if (verb === 'Identify') {
    const first = arts.reduce((m, a) => (a.published && a.published < m ? a.published : m), '9999');
    return `${head}<Identify><repositoryName>${xesc(S.name)}</repositoryName><baseURL>${xesc(site + '/oai')}</baseURL><protocolVersion>2.0</protocolVersion><adminEmail>${xesc(S.email)}</adminEmail><earliestDatestamp>${first === '9999' ? '2017-01-01' : first}T00:00:00Z</earliestDatestamp><deletedRecord>no</deletedRecord><granularity>YYYY-MM-DDThh:mm:ssZ</granularity></Identify></OAI-PMH>`;
  }
  if (verb === 'ListMetadataFormats') return `${head}<ListMetadataFormats><metadataFormat><metadataPrefix>oai_dc</metadataPrefix><schema>http://www.openarchives.org/OAI/2.0/oai_dc.xsd</schema><metadataNamespace>http://www.openarchives.org/OAI/2.0/oai_dc/</metadataNamespace></metadataFormat></ListMetadataFormats></OAI-PMH>`;
  if (verb === 'ListSets') return err('noSetHierarchy', 'This repository does not support sets.');
  const from = req.query.from, until = req.query.until;
  if (verb === 'GetRecord') {
    if (req.query.metadataPrefix !== 'oai_dc') return err('cannotDisseminateFormat', 'Only oai_dc is supported.');
    const a = arts.find((x) => idOf(x) === req.query.identifier);
    return a ? `${head}<GetRecord>${rec(a)}</GetRecord></OAI-PMH>` : err('idDoesNotExist', 'No such record.');
  }
  if (verb === 'ListRecords' || verb === 'ListIdentifiers') {
    if (req.query.metadataPrefix !== 'oai_dc') return err('badArgument', 'metadataPrefix=oai_dc is required.');
    let l = arts.filter((a) => (!from || stamp(a).slice(0, from.length) >= from) && (!until || stamp(a).slice(0, until.length) <= until));
    if (!l.length) return err('noRecordsMatch', 'No records match.');
    return `${head}<${verb}>${l.map(verb === 'ListRecords' ? rec : hdr).join('')}</${verb}></OAI-PMH>`;
  }
  return err('badVerb', 'Illegal OAI verb.');
}

/* ---------- Crossref deposit XML (schema 5.3.1) ---------- */
function crossrefXml(arts, S, site, depositor) {
  const ts = new Date().toISOString().replace(/\D/g, '').slice(0, 17);
  const groups = new Map();
  arts.forEach((a) => { const k = `${a.vol}|${a.issue}|${a.year}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(a); });
  const j = `<journal_metadata><full_title>${xesc(S.name)}</full_title><abbrev_title>${xesc(S.abbr)}</abbrev_title>${S.issnP ? `<issn media_type="print">${xesc(S.issnP)}</issn>` : ''}${S.issnO ? `<issn media_type="electronic">${xesc(S.issnO)}</issn>` : ''}</journal_metadata>`;
  const date = (d) => { const p = String(d || '').split('-'); return `<publication_date media_type="online">${p[1] ? `<month>${p[1]}</month>` : ''}${p[2] ? `<day>${p[2]}</day>` : ''}<year>${p[0]}</year></publication_date>`; };
  let body = '';
  for (const [k, list] of groups) {
    const [vol, issue] = k.split('|');
    const first = list[0];
    body += `<journal>${j}<journal_issue>${date(first.published)}<journal_volume><volume>${xesc(vol)}</volume></journal_volume><issue>${xesc(issue)}</issue></journal_issue>`;
    list.forEach((a) => {
      const au = parseAuthors(a.authorsRaw);
      const refs = refLines(a);
      const pg = pageRange(a);
      body += `<journal_article publication_type="full_text"><titles><title>${xesc(a.title)}</title></titles><contributors>${au.map((x, i) => {
        const p = nameParts(x.name);
        return `<person_name sequence="${i === 0 ? 'first' : 'additional'}" contributor_role="author">${p.given ? `<given_name>${xesc(p.given)}</given_name>` : ''}<surname>${xesc(p.surname)}</surname>${x.aff ? `<affiliations><institution><institution_name>${xesc(x.aff)}</institution_name></institution></affiliations>` : ''}${x.orcid ? `<ORCID>https://orcid.org/${xesc(x.orcid)}</ORCID>` : ''}</person_name>`;
      }).join('')}</contributors>${date(a.published)}${pg.first ? `<pages><first_page>${xesc(pg.first)}</first_page>${pg.last ? `<last_page>${xesc(pg.last)}</last_page>` : ''}</pages>` : ''}<doi_data><doi>${xesc(a.doi)}</doi><resource>${xesc(site + '/article/' + a.id)}</resource></doi_data>${refs.length ? `<citation_list>${refs.map((r, i) => `<citation key="ref${i + 1}"><unstructured_citation>${xesc(r)}</unstructured_citation></citation>`).join('')}</citation_list>` : ''}</journal_article>`;
    });
    body += '</journal>';
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<doi_batch xmlns="http://www.crossref.org/schema/5.3.1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="5.3.1" xsi:schemaLocation="http://www.crossref.org/schema/5.3.1 https://www.crossref.org/schemas/crossref5.3.1.xsd"><head><doi_batch_id>${xesc(S.short)}-${ts}</doi_batch_id><timestamp>${ts}</timestamp><depositor><depositor_name>${xesc(depositor.name)}</depositor_name><email_address>${xesc(depositor.email)}</email_address></depositor><registrant>${xesc(S.publisher)}</registrant></head><body>${body}</body></doi_batch>`;
}

module.exports = { staticPage, parseAuthors, articleHead, articleFallback, injectShell, sitemap, oai, crossrefXml, realDoi, refLines };
