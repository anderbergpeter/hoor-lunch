import { fetchWithTimeout, stockholmToday } from '../lib/web.js';

// Elisefarm publishes the weekly lunch as a PDF ("Lunch_48_SE.pdf") in WordPress.
// The page that links to it has moved before (/restaurang/ -> /boka-bord/), so we
// look for lunch PDFs on several pages and, if no link is found at all, guess the
// upload URL from the week number.

const PAGES = ['https://elisefarm.se/boka-bord/', 'https://elisefarm.se/restaurang/', 'https://elisefarm.se/'];
const WEEKDAY_RE = /(måndag|tisdag|onsdag|torsdag|fredag)/i;

async function extractPdfText(buffer) {
  const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(buffer);
  const doc = await pdfjsLib.getDocument({ data }).promise;
  let fullText = '';
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    const pageText = content.items.map(item => item.str).join(' ');
    fullText += pageText + '\n';
  }
  return fullText.trim();
}

// All lunch PDF links in a page, best candidate first. Exported for tests.
export function findLunchPdfs(html, baseUrl, week) {
  const urls = new Set();
  const re = /(?:href|src|data-[\w-]+)=["']([^"']+\.pdf)(?:\?[^"']*)?["']/gi;
  let m;
  while ((m = re.exec(html))) {
    try { urls.add(new URL(m[1].replace(/&amp;/g, '&'), baseUrl).toString()); } catch { /* skip */ }
  }
  const weekRe = new RegExp(`(?:^|[^0-9])0?${week}(?:[^0-9]|$)`);
  const score = (u) => {
    const name = decodeURIComponent(u.split('/').pop() || '');
    if (!/lunch|dagens|veckans/i.test(name)) return -1;
    let s = 10;
    if (weekRe.test(name.replace(/\.pdf$/i, ''))) s += 5;
    if (/(^|[_\-. ])SE([_\-. ]|$)/i.test(name)) s += 2;
    if (/(^|[_\-. ])EN(G)?([_\-. ]|$)/i.test(name)) s -= 3;
    const folder = (u.match(/\/(\d{4})\/(\d{2})\//) || []).slice(1).join('');
    return s + (folder ? Number(folder) / 1e6 : 0); // newer upload folder wins ties
  };
  return [...urls].map(u => ({ u, s: score(u) })).filter(x => x.s >= 0).sort((a, b) => b.s - a.s).map(x => x.u);
}

// WordPress upload URLs for the current week when no page links to the PDF.
function guessPdfUrls({ year, month, week }) {
  const folders = [[year, month]];
  folders.push(month === 1 ? [year - 1, 12] : [year, month - 1]);
  const out = [];
  for (const [y, mo] of folders) {
    const base = `https://elisefarm.se/wp-content/uploads/${y}/${String(mo).padStart(2, '0')}`;
    out.push(`${base}/Lunch_${week}_SE.pdf`, `${base}/Lunch_${String(week).padStart(2, '0')}_SE.pdf`);
  }
  return [...new Set(out)];
}

const DAYS = ['måndag', 'tisdag', 'onsdag', 'torsdag', 'fredag', 'lördag', 'söndag'];
const STOP_RE = /^(e|l|i|s|f|a|r|m|y|\d)$|est\.\s*\d{4}|^helg på|^kaffe|^alla dagar|^vecka\s*\d|^yngre|^dagens lunch|^serveras|^ost- och|^vänligen|^säsong/i;

// The PDF text comes out as fragments separated by runs of spaces. Rebuild it as
// "Måndag: <dish>" lines so the site can pick today's dish. Exported for tests.
export function structureMenu(raw) {
  const firstPage = raw.split('\n')[0];
  const tokens = firstPage.split(/\s{2,}/).map(t => t.trim()).filter(Boolean);
  const order = [];
  const dishes = {};
  let cur = null;
  for (const tok of tokens) {
    const low = tok.toLowerCase();
    if (DAYS.includes(low)) { cur = low; if (!dishes[cur]) { dishes[cur] = []; order.push(cur); } continue; }
    if (/^veckans vegetariska$/i.test(tok)) { cur = 'veckans vegetariska'; if (!dishes[cur]) { dishes[cur] = []; order.push(cur); } continue; }
    if (STOP_RE.test(tok)) { cur = null; continue; }
    if (cur) dishes[cur].push(tok);
  }
  const lines = order
    .map(k => [k, dishes[k].join(' ').replace(/\s+/g, ' ').replace(/\s+,/g, ',').replace(/\s[a-zåäö]$/i, '').trim()])
    .filter(([, v]) => v.length > 3)
    .map(([k, v]) => `${k.charAt(0).toUpperCase()}${k.slice(1)}: ${v}`);
  if (lines.length < 3) return null;
  const week = (raw.match(/vecka\s*(\d{1,2})/i) || [])[1];
  const info = (raw.match(/Serveras\s+måndag-fredag\s+kl\.\s*[\d:.–-]+,\s*\d+\s*kr/i) || [])[0];
  const head = ['Dagens lunch' + (week ? ' vecka ' + week : ''), info ? info.replace(/\s+/g, ' ') : null].filter(Boolean).join(' – ');
  return [head, ...lines].join('\n');
}

async function tryPdf(pdfUrl) {
  const res = await fetchWithTimeout(pdfUrl, { headers: { accept: 'application/pdf,*/*' }, timeoutMs: 40000 });
  if (!res.ok) return { error: `http ${res.status}` };
  const type = (res.headers.get('content-type') || '').toLowerCase();
  if (type && !/pdf|octet-stream/.test(type)) return { error: `not a pdf (${type})` };
  const text = await extractPdfText(await res.arrayBuffer());
  if (text.length > 30 && WEEKDAY_RE.test(text)) return { text: structureMenu(text) || text };
  return { error: `no weekday text (${text.length} chars)` };
}

export async function fetchElisefarmMenu({ url = PAGES[0] } = {}) {
  const today = stockholmToday();
  const pages = [...new Set([url, ...PAGES])];
  const attempts = [];
  const tried = new Set();
  let menuPageLoaded = false;
  let lunchLinkFound = false;

  const attempt = async (pdfUrl, pageUrl) => {
    if (tried.has(pdfUrl)) return null;
    tried.add(pdfUrl);
    try {
      const r = await tryPdf(pdfUrl);
      if (r.text) return { ok: true, url: pdfUrl, pdfUrl, pageUrl, text: r.text };
      attempts.push(`${pdfUrl}: ${r.error}`);
    } catch (err) {
      attempts.push(`${pdfUrl}: ${err?.message || err}`);
    }
    return null;
  };

  for (const pageUrl of pages) {
    let html;
    try {
      const res = await fetchWithTimeout(pageUrl);
      if (!res.ok) { attempts.push(`${pageUrl}: http ${res.status}`); continue; }
      html = await res.text();
      if (pageUrl === pages[0]) menuPageLoaded = true;
    } catch (err) {
      attempts.push(`${pageUrl}: ${err?.message || err}`);
      continue;
    }
    const pdfs = findLunchPdfs(html, pageUrl, today.week);
    if (!pdfs.length) { attempts.push(`${pageUrl}: no lunch pdf link`); continue; }
    lunchLinkFound = true;
    for (const pdfUrl of pdfs.slice(0, 3)) {
      const hit = await attempt(pdfUrl, pageUrl);
      if (hit) return hit;
    }
  }

  for (const pdfUrl of guessPdfUrls(today)) {
    const hit = await attempt(pdfUrl, pages[0]);
    if (hit) return hit;
  }

  // The menu page works but links to no lunch PDF: nothing is published, rather than a fetch problem.
  const note = menuPageLoaded && !lunchLinkFound ? 'Ingen lunchmeny publicerad på hemsidan just nu' : null;
  return { ok: false, error: 'lunch_pdf_not_found: ' + attempts.slice(0, 6).join(' | '), note, url };
}
