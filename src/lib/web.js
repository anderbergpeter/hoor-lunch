import fetch from 'node-fetch';

// A regular browser UA – several restaurant sites (and their hosts' bot filters)
// answer differently, or not at all, to unknown clients.
export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

const DEFAULT_HEADERS = {
  'user-agent': BROWSER_UA,
  'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-language': 'sv-SE,sv;q=0.9,en;q=0.5'
};

// fetch() with a hard timeout so one hanging site can't stall the whole run.
export async function fetchWithTimeout(url, { timeoutMs = 25000, headers = {}, ...opts } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      redirect: 'follow',
      ...opts,
      headers: { ...DEFAULT_HEADERS, ...headers },
      signal: ctrl.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

const NAMED_ENTITIES = {
  nbsp: ' ', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>',
  aring: 'å', auml: 'ä', ouml: 'ö', Aring: 'Å', Auml: 'Ä', Ouml: 'Ö',
  eacute: 'é', Eacute: 'É', egrave: 'è', agrave: 'à', aacute: 'á', uuml: 'ü', Uuml: 'Ü',
  ccedil: 'ç', ntilde: 'ñ', oslash: 'ø', Oslash: 'Ø', aelig: 'æ', AElig: 'Æ',
  ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“',
  deg: '°', frac12: '½', shy: ''
};

export function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeCodePoint(Number(d)))
    .replace(/&([a-z][a-z0-9]+);/gi, (m, name) => (name in NAMED_ENTITIES ? NAMED_ENTITIES[name] : m));
}

function safeCodePoint(n) {
  try { return n === 160 ? ' ' : String.fromCodePoint(n); } catch { return ' '; }
}

// HTML -> plain text with one line per block element (p, br, li, headings, table rows, divs).
export function htmlToLines(html, { dropNavAndFooter = false } = {}) {
  let h = String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
  if (dropNavAndFooter) {
    h = h.replace(/<nav[\s\S]*?<\/nav>/gi, ' ').replace(/<footer[\s\S]*?<\/footer>/gi, ' ');
  }
  const text = h
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|ul|ol|table|blockquote)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(text)
    .replace(/\r/g, '')
    .split('\n')
    .map(l => l.replace(/[ \t ​]+/g, ' ').trim())
    .filter(Boolean);
}

export function htmlToText(html, opts) {
  return htmlToLines(html, opts).join('\n');
}

// Today in Europe/Stockholm, independent of the machine's timezone (CI runs in UTC).
export function stockholmToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now);
  const get = t => Number(parts.find(p => p.type === t)?.value);
  const year = get('year'), month = get('month'), day = get('day');
  return { year, month, day, week: isoWeek(new Date(Date.UTC(year, month - 1, day))) };
}

export function isoWeek(utcDate) {
  const d = new Date(Date.UTC(utcDate.getUTCFullYear(), utcDate.getUTCMonth(), utcDate.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
}
