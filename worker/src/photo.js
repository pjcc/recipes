// Finds an openly licensed photo for a recipe name on Openverse
// (https://api.openverse.org, no key). Shared by the app, which calls Openverse
// from the browser so the anonymous limit is the household's own (Openverse
// throttles Cloudflare's shared outbound addresses), and the Worker's /photo.
// Openverse search is loose, so a result is used only when its title shares
// most of the name's words

const STOPWORDS = new Set(['and', 'with', 'the', 'for', 'from', 'recipe', 'easy', 'best', 'quick', 'simple', 'homemade', 'new', 'old', 'my', 'mum', 'mums', 'style']);
const words = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .split(/[^a-z]+/).filter((w) => w.length > 2 && !STOPWORDS.has(w)).map((w) => w.replace(/(?:es|s)$/, ''));

// The search URL for a name, or '' when the name has no usable words
export function photoSearchUrl(q) {
  const want = [...new Set(words(q))];
  return want.length ? `https://api.openverse.org/v1/images/?q=${encodeURIComponent(want.join(' '))}&page_size=20&mature=false` : '';
}

// The best match in an Openverse answer: { image, credit: { label, url } } or null
export function pickPhoto(data, q) {
  const want = [...new Set(words(q))];
  if (!want.length) return null;
  let best = null, bestScore = 0;
  for (const r of (data && Array.isArray(data.results) ? data.results : [])) {
    const img = typeof r.url === 'string' && r.url.startsWith('https://') && r.url.length <= 1000 ? r.url : '';
    const page = typeof r.foreign_landing_url === 'string' && /^https?:\/\//.test(r.foreign_landing_url) ? r.foreign_landing_url.slice(0, 1000) : '';
    if (!img || !page) continue;
    const have = new Set(words(r.title));
    const score = want.filter((w) => have.has(w)).length / want.length;
    if (score > bestScore) { best = { r, img, page }; bestScore = score; }
  }
  // Most of the name's words, and always at least one
  if (!best || bestScore < (want.length <= 2 ? 0.5 : 0.6)) return null;
  const code = String(best.r.license || '').toLowerCase();
  const lic = code === 'pdm' || code === 'cc0' ? 'public domain' : `CC ${code.toUpperCase()} ${best.r.license_version || ''}`.trim();
  const by = String(best.r.creator || 'unknown').replace(/\s+/g, ' ').slice(0, 40);
  return { image: best.img, credit: { label: `Photo: ${by} (${lic})`.slice(0, 80), url: best.page } };
}
