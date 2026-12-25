import { fetchWithTimeout, htmlToLines, stockholmToday } from '../lib/web.js';

// Stiftsgården Åkersberg publishes the lunch on https://akersberg.se/mat-dryck/ as
// one block per week ("LUNCHMENY V. 47", "LUNCHMENY V. 48", ...), each with
// "Måndag 23/11 / Lunch: ... / Vegetarisk: ..." entries. Several weeks are usually
// online at once (last week is often left in place above the current one), so we
// parse every week and return the one that contains today's date – never a fixed
// character window from the first match.

const DAY = '(måndag|tisdag|onsdag|torsdag|fredag|lördag|söndag)';
// "Måndag 23/11", "Måndag 23.11", "Måndag den 23/11", "MÅNDAG 23/11:"
const DAY_DATE_RE = new RegExp(`^${DAY}\\s*(?:den\\s*)?(\\d{1,2})\\s*[/.]\\s*(\\d{1,2})\\b[\\s:.\\-–]*(.*)$`, 'i');
// "LUNCHMENY V. 47", "Lunchmeny vecka 47", "Lunch v47", "Veckans lunch v. 47"
const WEEK_HEADING_RE = /^(?:veckans\s+)?lunch(?:\s*meny|buff[ée])?\s*,?\s*(?:v(?:ecka)?\.?)\s*(\d{1,2})\b/i;
const DISH_LINE_RE = /^(lunch|dagens|vegetarisk\w*|veg\w*|fisk|kött|soppa|dessert|husman)\s*[:\-–]/i;

const cap = s => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

// Split the page's text lines into week sections. Exported for tests.
export function parseWeeks(lines) {
  const sections = [];
  let cur = null;

  const startSection = (week, heading) => {
    cur = { week, heading, info: [], days: [] };
    sections.push(cur);
  };

  for (const line of lines) {
    const wh = line.match(WEEK_HEADING_RE);
    if (wh && line.length < 60) {
      startSection(Number(wh[1]), line.replace(/\s+/g, ' '));
      continue;
    }

    const dm = line.match(DAY_DATE_RE);
    if (dm) {
      if (!cur) startSection(null, null); // dated days without a week heading
      const day = { name: cap(dm[1]), d: Number(dm[2]), m: Number(dm[3]), dishes: [] };
      if (dm[4] && dm[4].trim()) day.dishes.push(dm[4].trim());
      cur.days.push(day);
      continue;
    }

    if (!cur) continue;
    const last = cur.days[cur.days.length - 1];
    if (!last) {
      // Price/time info between the heading and the first day.
      if (cur.info.length < 6 && line.length < 200) cur.info.push(line);
      continue;
    }
    // Dish lines belong to the latest day. Accept labelled lines ("Lunch: ...") always;
    // unlabelled ones only as the first line(s) of a day, so page text after the
    // menu (next section of the site) is not swallowed into Sunday.
    const labelled = DISH_LINE_RE.test(line);
    if (labelled && last.dishes.length < 6) {
      last.dishes.push(line.replace(/\s+/g, ' '));
    } else if (!labelled && last.dishes.length === 0 && line.length < 220) {
      last.dishes.push(line);
    } else if (!labelled) {
      cur = null; // menu block ended
    }
  }

  return sections.filter(s => s.days.some(d => d.dishes.length));
}

// Pick the week to show. Exported for tests.
export function pickWeek(sections, today) {
  if (!sections.length) return null;
  const hasToday = sections.find(s => s.days.some(d => d.d === today.day && d.m === today.month));
  if (hasToday) return hasToday;
  const byWeek = sections.find(s => s.week === today.week);
  if (byWeek) return byWeek;
  return null;
}

function formatSection(s) {
  const out = [];
  if (s.heading) out.push(s.heading);
  out.push(...s.info);
  for (const d of s.days) {
    out.push(`${d.name} ${d.d}/${d.m}`);
    out.push(...d.dishes);
  }
  return out.join('\n');
}

export async function fetchAkersbergMenu({ url = 'https://akersberg.se/mat-dryck/' } = {}) {
  // The lunch has lived on a couple of URLs over time – try them in order.
  const candidates = [...new Set([url, 'https://akersberg.se/mat-dryck/', 'https://akersberg.se/lunch/', 'https://akersberg.se/'])];
  const today = stockholmToday();
  const errors = [];
  let fallback = null;

  for (const pageUrl of candidates) {
    let html;
    try {
      const res = await fetchWithTimeout(pageUrl);
      if (!res.ok) { errors.push(`${pageUrl}: http ${res.status}`); continue; }
      html = await res.text();
    } catch (err) {
      errors.push(`${pageUrl}: ${err?.message || err}`);
      continue;
    }

    const sections = parseWeeks(htmlToLines(html));
    if (!sections.length) { errors.push(`${pageUrl}: no_dated_lunch_days_found`); continue; }

    const current = pickWeek(sections, today);
    if (current) {
      return { ok: true, url: pageUrl, week: current.week, text: formatSection(current) };
    }
    // Menu found, but not for today (e.g. new week not published yet): keep everything
    // so the site can still show what is there.
    if (!fallback) fallback = { ok: true, url: pageUrl, week: null, text: sections.map(formatSection).join('\n\n') };
  }

  if (fallback) return fallback;
  return { ok: false, error: 'lunch_menu_not_found: ' + errors.join(' | '), url };
}
