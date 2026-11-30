'use strict';
/* Manuscript import for the article editor.
   POST /api/import/extract   raw file (.docx/.pdf/.txt/.md) -> { kind:'html'|'text', content }
   POST /api/import/ai        { paras:[...], types:[...], journal } -> { job }   (Claude arranges paragraphs into the template)
   GET  /api/import/ai/:job   -> { status:'running'|'done'|'error', result?, error? }
   Claude only returns paragraph NUMBERS for each part of the article (plus small extracted values such as author
   names and dates), so the article text itself is never rewritten: it is taken word for word from the manuscript. */
const https = require('https');
const crypto = require('crypto');
const express = require('express');

const JOBS = new Map();
const KEY = () => process.env.ANTHROPIC_API_KEY || '';
const MODEL = () => process.env.CLAUDE_MODEL || 'claude-sonnet-5-5';

async function extract(buf, name) {
  const ext = (String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '';
  if (ext === 'docx') {
    const mammoth = require('mammoth');
    const r = await mammoth.convertToHtml({ buffer: buf }, { styleMap: ['u => u', 'strike => s'] });
    return { kind: 'html', content: r.value };
  }
  if (ext === 'pdf') {
    if (typeof globalThis.DOMMatrix === 'undefined') globalThis.DOMMatrix = class {};
    const lib = require('pdfjs-dist/legacy/build/pdf.js');
    const doc = await lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, verbosity: 0 }).promise;
    const out = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const pg = await doc.getPage(p); const tc = await pg.getTextContent(); let lastY = null, lastH = 10, line = '';
      const flush = (gap) => { if (line.trim()) out.push(line.trim()); line = ''; if (gap) out.push(''); };
      tc.items.forEach((it) => {
        const y = it.transform[5], h = Math.hypot(it.transform[0], it.transform[1]) || 10;
        if (lastY !== null && Math.abs(y - lastY) > h * 0.4) flush(Math.abs(y - lastY) > lastH * 1.75);
        line += it.str + (it.hasEOL ? ' ' : ''); lastY = y; lastH = h;
      });
      flush(true); pg.cleanup();
    }
    await doc.destroy();
    return { kind: 'text', content: out.join('\n').replace(/\n{3,}/g, '\n\n') };
  }
  if (ext === 'doc') throw new Error('Old .doc files cannot be read. Save the file as .docx (Word: File > Save As) and upload again.');
  return { kind: 'text', content: buf.toString('utf8').replace(/^﻿/, '').replace(/\r\n?/g, '\n') };
}

const IDX = { type: 'array', items: { type: 'integer' } };
const SCHEMA = {
  type: 'object',
  properties: {
    article_type: { type: 'string', description: 'One of the journal article types listed in the instructions.' },
    title: { type: 'string', description: 'Article title in title case, without author names. Keep italics codes (*...*) for species names.' },
    study_design: { type: 'string', description: 'Short study-design subtitle if the manuscript states one (e.g. "A Prospective Cohort Study"), else empty.' },
    authors: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, affiliation: { type: 'string', description: 'Full affiliation text for this author (first one if several).' }, orcid: { type: 'string' }, corresponding: { type: 'boolean' }, email: { type: 'string' } }, required: ['name'] } },
    keywords: { type: 'array', items: { type: 'string' } },
    dates: { type: 'object', properties: { received: { type: 'string' }, revised: { type: 'string' }, accepted: { type: 'string' }, published: { type: 'string' } }, description: 'Dates as YYYY-MM-DD when present in the manuscript, else empty strings.' },
    abstract: { type: 'array', items: { type: 'object', properties: { label: { type: 'string', description: 'Background, Methods, Results, Conclusion... or empty for an unstructured abstract.' }, paras: IDX }, required: ['paras'] }, description: 'Abstract parts in order. Do not include the paragraph that is only the word "Abstract".' },
    sections: { type: 'array', items: { type: 'object', properties: { heading: { type: 'string', description: 'Main section heading, e.g. Introduction, Materials and Methods, Results, Discussion, Conclusion, Case Presentation.' }, paras: IDX, subheading_paras: { ...IDX, description: 'Which of these paras are sub-headings inside the section.' } }, required: ['heading', 'paras'] }, description: 'Main text sections in order, excluding the heading paragraph itself. Include tables, lists and figure placeholders ([[IMG n]]) and figure captions in the section where they appear.' },
    references: IDX,
    ethics: IDX, consent: IDX, funding: IDX, conflict_of_interest: IDX, author_contributions: IDX, data_availability: IDX, ai_use: IDX,
    acknowledgements: IDX, abbreviations: IDX, trial_registration: IDX, reporting_guideline: IDX, supplementary: IDX, highlights: IDX,
    what_is_known: IDX, what_this_adds: IDX, implications: IDX, key_question: IDX, key_findings: IDX, key_meaning: IDX, accession_numbers: IDX,
  },
  required: ['title', 'authors', 'abstract', 'sections', 'references'],
};

function systemPrompt(journal, types) {
  return `You arrange manuscripts for ${journal}. The user sends a manuscript split into numbered paragraphs ([n] text). ` +
    `Classify every paragraph into the journal template by returning paragraph NUMBERS (never rewrite the article text). ` +
    `Rules: (1) Leave out paragraphs that are only headings or labels (e.g. "Introduction", "Abstract", "Keywords:", "References", "Funding"), journal mastheads, running headers/footers, page numbers, template instructions and placeholder logos. ` +
    `(2) Body text goes in "sections" under its main heading; mark inner sub-headings in subheading_paras. (3) Declarations (ethics approval, consent, funding, conflicts of interest, contributions, data availability, AI use, acknowledgements, abbreviations, registration, reporting guideline) go in their own fields, never in sections. ` +
    `(4) Each reference is usually one paragraph; list them all in order. (5) Extract authors as separate people with their own affiliation (resolve superscript numbers to affiliation text), mark the corresponding author and copy his or her e-mail. ` +
    `(6) Keywords as a list of terms. (7) Dates as YYYY-MM-DD only if they appear. (8) article_type must be one of: ${types.join(', ')}. ` +
    `Text codes in the paragraphs: **bold**, *italic*, __underline__, ^superscript^, ~subscript~, "### " sub-heading, "| ... |" table rows, "- " bullets, "[[IMG n]]" an image.`;
}

function callClaude(paras, journal, types) {
  const content = paras.map((p, i) => `[${i}] ${p.length > 700 ? p.slice(0, 700) + ' …' : p}`).join('\n\n').slice(0, 450000);
  const body = JSON.stringify({
    model: MODEL(), max_tokens: 8000, system: systemPrompt(journal, types),
    tools: [{ name: 'arrange_manuscript', description: 'Return where each part of the manuscript is, by paragraph number.', input_schema: SCHEMA }],
    tool_choice: { type: 'tool', name: 'arrange_manuscript' },
    messages: [{ role: 'user', content: 'Manuscript paragraphs:\n\n' + content }],
  });
  return new Promise((resolve, reject) => {
    const base = new URL(process.env.ANTHROPIC_API_URL || 'https://api.anthropic.com'); // override only for local testing
    const req = (base.protocol === 'http:' ? require('http') : https).request({ host: base.hostname, port: base.port || undefined, path: '/v1/messages', method: 'POST', timeout: 300000,
      headers: { 'content-type': 'application/json', 'x-api-key': KEY(), 'anthropic-version': '2023-06-01', 'content-length': Buffer.byteLength(body) } }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; });
      res.on('end', () => {
        let j = {}; try { j = JSON.parse(b || '{}'); } catch (e) { /* ignore */ }
        if (res.statusCode >= 300) return reject(new Error((j.error && j.error.message) || ('Claude API error ' + res.statusCode)));
        const tu = (j.content || []).find((c) => c.type === 'tool_use');
        if (!tu) return reject(new Error('Claude did not return a result.'));
        resolve(tu.input);
      });
    });
    req.on('timeout', () => req.destroy(new Error('Claude took too long. Try again.')));
    req.on('error', reject); req.write(body); req.end();
  });
}

function mount(app, auth, wrap) {
  app.post('/api/import/extract', auth.requireStaff, express.raw({ type: () => true, limit: '40mb' }), wrap(async (req, res) => {
    const name = decodeURIComponent(String(req.headers['x-file-name'] || 'file.txt'));
    try { res.json(await extract(req.body, name)); } catch (e) { res.status(400).json({ error: e.message }); }
  }));
  app.post('/api/import/ai', auth.requireStaff, wrap(async (req, res) => {
    if (!KEY()) return res.status(400).json({ error: 'Claude is not connected yet. The server administrator adds the Anthropic API key with deploy/set-claude.sh.' });
    const paras = Array.isArray(req.body.paras) ? req.body.paras.map(String).slice(0, 3000) : [];
    if (!paras.length) return res.status(400).json({ error: 'The file is empty.' });
    const id = crypto.randomBytes(8).toString('hex'); JOBS.set(id, { status: 'running', at: Date.now() });
    callClaude(paras, String(req.body.journal || 'the journal'), (req.body.types || []).map(String))
      .then((r) => JOBS.set(id, { status: 'done', result: r, at: Date.now() }))
      .catch((e) => JOBS.set(id, { status: 'error', error: e.message, at: Date.now() }));
    for (const [k, v] of JOBS) if (Date.now() - v.at > 3600000) JOBS.delete(k);
    res.json({ job: id });
  }));
  app.get('/api/import/ai/:id', auth.requireStaff, (req, res) => { const j = JOBS.get(req.params.id); if (!j) return res.status(404).json({ error: 'Job not found (the server may have restarted). Please run it again.' }); res.json(j); });
}

module.exports = { mount, extract, configured: () => !!KEY() };
