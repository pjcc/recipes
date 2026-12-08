// Extracts recipes from a page's HTML. No DOM, no dependencies: runs in a
// Cloudflare Worker and in Node (tools/scrape-seed.mjs).
// Returns only what the app stores - name, ingredients, steps, yield, time,
// image - so blog stories, ads and comments are discarded by construction.

const MAX = { name: 200, line: 500, step: 2000, lines: 100, steps: 60 };

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-',
  hellip: '...', frac12: '½', frac14: '¼', frac34: '¾', deg: '°', rsquo: "'", lsquo: "'",
  rdquo: '"', ldquo: '"', times: 'x', eacute: 'é', egrave: 'è', ntilde: 'ñ', uuml: 'ü',
};

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n < 0x110000 && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

// Plain text only: drop tags (and script/style bodies), decode entities, squash whitespace.
// Decoding twice handles sites that double-encode (&amp;amp;); a decoded '<' is then
// stripped again so no markup can survive into the stored text.
export function clean(v, max = MAX.line) {
  if (v == null) return '';
  let s = String(v);
  s = s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, ' ');
  s = decodeEntities(decodeEntities(s));
  s = s.replace(/<[^>]*>/g, ' ');
  s = s.replace(/[\u0000-\u001f\u007f​-‍﻿]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s;
}

function asArray(v) {
  return v == null ? [] : Array.isArray(v) ? v : [v];
}

function hasType(node, t) {
  return asArray(node && node['@type']).some((x) => String(x).toLowerCase() === t);
}

// Walk any JSON-LD shape (@graph, arrays, nested mainEntity) collecting Recipe nodes
function findRecipes(node, out, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8 || out.length > 10) return;
  if (Array.isArray(node)) { node.forEach((n) => findRecipes(n, out, depth + 1)); return; }
  if (hasType(node, 'recipe') || (hasType(node, 'howto') && (node.supply || node.step))) { out.push(node); return; }
  for (const v of Object.values(node)) {
    if (v && typeof v === 'object') findRecipes(v, out, depth + 1);
  }
}

function flattenSteps(v, out, depth = 0) {
  if (depth > 5 || out.length >= MAX.steps) return;
  if (typeof v === 'string') {
    // Some sites put every step in one string separated by newlines or <li>/<p>
    const parts = /<(li|p)\b/i.test(v) ? v.split(/<\/(?:li|p)>/i) : v.split(/\n+/);
    parts.map((p) => clean(p, MAX.step)).filter(Boolean).forEach((p) => out.push(p));
    return;
  }
  for (const item of asArray(v)) {
    if (typeof item === 'string' || Array.isArray(item)) { flattenSteps(item, out, depth + 1); continue; }
    if (!item || typeof item !== 'object') continue;
    if (hasType(item, 'howtosection') || item.itemListElement) {
      flattenSteps(item.itemListElement, out, depth + 1);
    } else {
      const t = clean(item.text || item.description || item.name, MAX.step);
      if (t) out.push(t);
    }
  }
}

function duration(iso) {
  // PT1H30M -> '1 hr 30 min'
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?/i.exec(String(iso || '').trim());
  if (!m || !(m[1] || m[2] || m[3])) return '';
  let mins = (+m[1] || 0) * 1440 + (+m[2] || 0) * 60 + (+m[3] || 0);
  if (!mins) return '';
  const h = Math.floor(mins / 60);
  mins %= 60;
  return [h ? `${h} hr` : '', mins ? `${mins} min` : ''].filter(Boolean).join(' ');
}

function imageUrl(v, base) {
  for (const i of asArray(v)) {
    const u = typeof i === 'string' ? i : i && (i.url || i.contentUrl);
    const abs = safeUrl(u, base);
    if (abs && abs.startsWith('https://')) return abs;
  }
  return '';
}

export function safeUrl(u, base) {
  try {
    const url = new URL(String(u || '').trim(), base);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href.slice(0, 1000) : '';
  } catch { return ''; }
}

function dedupe(list) {
  const seen = new Set();
  return list.filter((x) => { const k = x.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

function fromJsonLd(node, base) {
  const ingredients = dedupe(asArray(node.recipeIngredient || node.ingredients || node.supply).flat(3)
    .map((x) => clean(typeof x === 'object' && x ? x.text || x.name : x)).filter(Boolean)).slice(0, MAX.lines);
  const steps = [];
  flattenSteps(node.recipeInstructions || node.step, steps);
  const y = asArray(node.recipeYield).map((x) => clean(x, 60)).filter(Boolean);
  return {
    name: clean(node.name || node.headline, MAX.name),
    ingredients,
    steps: dedupe(steps).slice(0, MAX.steps),
    servings: y.sort((a, b) => b.length - a.length)[0] || '',
    totalTime: duration(node.totalTime) || duration(node.cookTime) || '',
    image: imageUrl(node.image, base),
  };
}

// Fallback for pages with microdata but no JSON-LD
function fromMicrodata(html, base) {
  const grab = (prop, max) => {
    const re = new RegExp(`<([a-z0-9]+)[^>]*itemprop=["'](?:${prop})["'][^>]*>([\\s\\S]*?)</\\1>`, 'gi');
    const out = [];
    let m;
    while ((m = re.exec(html)) && out.length < 100) { const t = clean(m[2], max); if (t) out.push(t); }
    return out;
  };
  const ingredients = dedupe(grab('recipeIngredient|ingredients', MAX.line)).slice(0, MAX.lines);
  if (!ingredients.length) return null;
  const steps = [];
  grab('recipeInstructions', 20000).forEach((s) => flattenSteps(s, steps));
  const name = grab('name', MAX.name)[0] || pageTitle(html);
  return { name, ingredients, steps: dedupe(steps).slice(0, MAX.steps), servings: grab('recipeYield', 60)[0] || '', totalTime: '', image: ogImage(html, base) };
}

function pageTitle(html) {
  const og = /<meta[^>]+property=["']og:title["'][^>]*content=["']([^"']*)["']/i.exec(html);
  const t = og ? og[1] : (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1];
  return clean(t || '', MAX.name);
}

function ogImage(html, base) {
  const m = /<meta[^>]+property=["']og:image["'][^>]*content=["']([^"']*)["']/i.exec(html);
  const u = m ? safeUrl(decodeEntities(m[1]), base) : '';
  return u.startsWith('https://') ? u : '';
}

// Returns an array of recipes found on the page (a page can hold several,
// e.g. a newspaper column with a main and a pudding)
export function parseRecipes(html, base) {
  const found = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    let data;
    try { data = JSON.parse(m[1].trim()); } catch {
      try { data = JSON.parse(m[1].trim().replace(/[\u0000-\u001f]+/g, ' ')); } catch { continue; }
    }
    const nodes = [];
    findRecipes(data, nodes);
    nodes.forEach((n) => found.push(fromJsonLd(n, base)));
  }
  const usable = found.filter((r) => r.ingredients.length || r.steps.length);
  if (usable.length) {
    const fallbackImg = ogImage(html, base);
    usable.forEach((r) => { if (!r.image) r.image = fallbackImg; if (!r.name) r.name = pageTitle(html); });
    return usable;
  }
  const md = fromMicrodata(html, base);
  return md ? [md] : [];
}

// Suggest short ingredient names ('2 tbsp olive oil, divided' -> 'Olive oil')
const UNITS = 'cups?|c|tbsps?|tablespoons?|tsps?|teaspoons?|g|grams?|kg|kilos?|ml|millilit(?:er|re)s?|l|lit(?:er|re)s?|oz|ounces?|lbs?|pounds?|pinch(?:es)?|handfuls?|cloves?|tins?|cans?|packs?|packets?|bunch(?:es)?|sprigs?|slices?|pieces?|sticks?|heaped|level|large|medium|small|x';
export function guessTag(line) {
  let s = clean(line).toLowerCase();
  s = s.replace(/\([^)]*\)/g, ' ').split(/[,;]| - | or /)[0];
  s = s.replace(/[\d¼½¾⅓⅔⅛\/.\-–]+/g, ' ');
  s = s.replace(new RegExp(`\\b(?:${UNITS})\\b\\.?`, 'g'), ' ');
  s = s.replace(/\b(?:of|a|an|about|approx|fresh(?:ly)?|finely|roughly|thinly|chopped|diced|sliced|minced|grated|crushed|peeled|to taste|optional|plus extra|for serving|drained|rinsed)\b/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  if (!s || s.length > 40) return '';
  return s[0].toUpperCase() + s.slice(1);
}
