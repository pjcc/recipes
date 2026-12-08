// recipes-scrape, for approved users only:
//   POST /scrape {url}  -> {recipes, sourceUrl}; with no recipe, 422 plus the page's title and image
//   POST /photo  {q}    -> {image, credit} from Openverse (openly licensed photos), or 404
//
// Auth: the caller's Firebase ID token is forwarded to Firestore to read
// allowed/<email>. Firestore verifies the token (signature, expiry, project)
// and the rule only allows reading your *own* allowed doc, so a token whose
// payload we decode without verifying cannot claim someone else's email.
// One allowlist (Firestore), no secrets here.

import { parseRecipes, pageMeta } from './parse.js';

const MAX_BYTES = 3 * 1024 * 1024;
const MAX_REDIRECTS = 4;
const TIMEOUT_MS = 10000;
const UA = 'Mozilla/5.0 (compatible; RecipeCard/1.0; personal recipe box)';

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowedOrigins = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const cors = allowedOrigins.includes(origin)
      ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
      : { Vary: 'Origin' };

    if (request.method === 'OPTIONS') {
      if (!cors['Access-Control-Allow-Origin']) return new Response(null, { status: 403, headers: cors });
      return new Response(null, {
        status: 204,
        headers: { ...cors, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '86400' },
      });
    }

    const reply = (status, body) => new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
    });

    const url = new URL(request.url);
    if ((url.pathname !== '/scrape' && url.pathname !== '/photo') || request.method !== 'POST') return reply(404, { error: 'Not found' });
    // Unconditional: a missing Origin (curl, scripts) is refused too. The auth check below is the real gate
    if (!cors['Access-Control-Allow-Origin']) return reply(403, { error: 'Origin not allowed' });

    // Per-IP limit before any outbound work, so the free quota cannot be burnt by one caller
    if (env.LIMITER) {
      const { success } = await env.LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') || 'unknown' });
      if (!success) return reply(429, { error: 'Too many requests. Wait a minute and try again' });
    }

    const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const who = await approvedEmail(token, env.FIREBASE_PROJECT_ID);
    if (!who) return reply(401, { error: 'Sign in with an approved account' });

    let body;
    try { body = await request.json(); } catch { return reply(400, { error: 'Send JSON' }); }

    if (url.pathname === '/photo') {
      const q = typeof (body && body.q) === 'string' ? body.q.replace(/\s+/g, ' ').trim() : '';
      if (q.length < 2 || q.length > 120) return reply(400, { error: 'Send {"q": "recipe name"}' });
      try {
        const found = await findPhoto(q);
        return found ? reply(200, found) : reply(404, { error: 'No matching photo found' });
      } catch (e) {
        return reply(e.status === 429 ? 503 : 502, { error: e.status === 429 ? 'Photo search is busy. Try again later' : 'Photo search did not answer' });
      }
    }

    const target = checkTarget(body && body.url);
    if (!target) return reply(400, { error: 'That is not a public web address' });

    try {
      const { html, finalUrl } = await fetchPage(target);
      const found = parseRecipes(html, finalUrl);
      if (!found.length) return reply(422, { error: 'No recipe found on that page. Add it by hand instead', sourceUrl: finalUrl, ...pageMeta(html, finalUrl) });
      return reply(200, { recipes: found.slice(0, 5), sourceUrl: finalUrl });
    } catch (e) {
      return reply(502, { error: e.expose ? e.message : 'Could not fetch that page' });
    }
  },
};

// Openverse: openly licensed photos (Flickr, Wikimedia and others), no key needed.
// Its search is loose ('artichoke pesto' also returns a photo titled 'tingting at
// google'), so only a result whose title shares most of the name's words is used
const STOPWORDS = new Set(['and', 'with', 'the', 'for', 'from', 'recipe', 'easy', 'best', 'quick', 'simple', 'homemade', 'new', 'old', 'my', 'mum', 'mums', 'style']);
const words = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .split(/[^a-z]+/).filter((w) => w.length > 2 && !STOPWORDS.has(w)).map((w) => w.replace(/(?:es|s)$/, ''));

export async function findPhoto(q) {
  const want = [...new Set(words(q))];
  if (!want.length) return null;
  const api = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(want.join(' '))}&page_size=20&mature=false`;
  const res = await fetch(api, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cf: { cacheTtl: 86400, cacheEverything: true },
  });
  if (!res.ok) { const e = new Error('openverse'); e.status = res.status; throw e; }
  const data = await res.json();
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
  const lic = `CC ${String(best.r.license || '').toUpperCase()} ${best.r.license_version || ''}`.replace(/CC PDM|CC CC0/, 'public domain').trim();
  const by = String(best.r.creator || 'unknown').replace(/\s+/g, ' ').slice(0, 40);
  return { image: best.img, credit: { label: `Photo: ${by} (${lic})`.slice(0, 80), url: best.page } };
}

function fail(message) {
  const e = new Error(message);
  e.expose = true;
  return e;
}

async function approvedEmail(token, projectId) {
  if (!token || token.length > 4096 || !projectId) return null;
  let email;
  try {
    const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)));
    email = String(payload.email || '').toLowerCase();
    // Cheap pre-filter so junk tokens never reach Firestore. Not a security check:
    // these claims are unverified here; Firestore does the real verification below
    const now = Date.now() / 1000;
    if (payload.aud !== projectId || payload.iss !== `https://securetoken.google.com/${projectId}`) return null;
    if (!(payload.exp > now) || payload.email_verified !== true) return null;
  } catch { return null; }
  if (!email || email.length > 254) return null;
  const doc = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/allowed/${encodeURIComponent(email)}`;
  const res = await fetch(doc, { headers: { Authorization: `Bearer ${token}` } });
  return res.ok ? email : null;
}

// SSRF guard: public http(s) hostnames on standard ports only
function checkTarget(raw) {
  if (typeof raw !== 'string' || raw.length > 2000) return null;
  let u;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  if (u.port && u.port !== '80' && u.port !== '443') return null;
  const h = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!h.includes('.')) return null; // localhost, intranet names, bare integer IPs
  if (h.startsWith('[') || h.includes(':')) return null; // any IPv6 literal
  if (/^[\d.]+$/.test(h) || /^0x/i.test(h) || /^(\d+|0x[0-9a-f]+)(\.(\d+|0x[0-9a-f]+)){0,3}$/i.test(h)) return null; // IPv4 in any notation
  if (/(^|\.)(localhost|local|internal|intranet|lan|home|corp|arpa)$/.test(h)) return null;
  u.hash = '';
  return u;
}

async function fetchPage(start) {
  let current = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(current.href, {
      redirect: 'manual',
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-GB,en;q=0.8' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cf: { cacheTtl: 3600, cacheEverything: true },
    });
    if (res.status >= 300 && res.status < 400) {
      const next = checkTarget(new URL(res.headers.get('Location') || '', current).href);
      if (!next) throw fail('That page redirects somewhere it cannot be fetched from');
      current = next;
      continue;
    }
    if (res.status === 403 || res.status === 429) throw fail('That site blocks automatic fetching. Add it by hand instead');
    if (!res.ok) throw fail(`That page returned an error (${res.status})`);
    const type = res.headers.get('Content-Type') || '';
    if (!/text\/html|application\/xhtml/i.test(type)) throw fail('That link is not a web page');
    const len = Number(res.headers.get('Content-Length') || 0);
    if (len > MAX_BYTES) throw fail('That page is too large');
    return { html: await readCapped(res), finalUrl: current.href };
  }
  throw fail('Too many redirects');
}

async function readCapped(res) {
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) { await reader.cancel(); throw fail('That page is too large'); }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { all.set(c, off); off += c.byteLength; }
  return new TextDecoder('utf-8', { fatal: false }).decode(all);
}
