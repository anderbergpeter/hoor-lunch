import { fetchWithTimeout, htmlToText } from '../lib/web.js';

// Generic "grab the menu-looking part of a page" adapter.
// `staticText` (from sources.json) is a hand-maintained fixed menu that is shown
// together with whatever the page currently says – for places whose menu only
// exists as an image, where the page itself just carries news/opening info.
export async function fetchGenericMenu({ url, staticText }) {
  try {
    const res = await fetchWithTimeout(url);
    if (!res.ok) return { ok: false, error: `page_fetch_failed:${res.status}`, url };
    const html = await res.text();
    const text = htmlToText(html, { dropNavAndFooter: true });

    // Try to find lunch/meny section
    const lower = text.toLowerCase();
    const idx = lower.search(/lunch|meny|dagens|husman|matlista/);
    let block;
    if (idx !== -1) {
      block = text.slice(Math.max(0, idx - 50), Math.min(text.length, idx + 2000)).trim();
    } else {
      // Fallback: take a chunk of the body
      block = text.slice(0, 2000).trim();
    }

    if (staticText) {
      const news = block && block.length >= 20 ? `\n\nFrån hemsidan just nu:\n${block.slice(0, 600)}` : '';
      return { ok: true, url, text: staticText.trim() + news };
    }

    if (!block || block.length < 20) {
      return { ok: false, error: 'no_content_found', url };
    }

    return { ok: true, url, text: block };
  } catch (err) {
    if (staticText) return { ok: true, url, text: staticText.trim() };
    return { ok: false, error: err?.message || String(err), url };
  }
}
