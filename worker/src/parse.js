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
  let s = String(v).slice(0, 50000);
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
  // Each match is looked for inside a bounded window, so unclosed tags on a
  // hostile page cost O(n) rather than O(n^2)
  const grab = (prop, max) => {
    const attr = new RegExp(`itemprop=["'](?:${prop})["']`, 'gi');
    const one = new RegExp(`^<([a-z0-9]+)[^>]*>([\\s\\S]*?)</\\1>`, 'i');
    const out = [];
    let m, tries = 0;
    while ((m = attr.exec(html)) && out.length < 100 && tries++ < 300) {
      const start = html.lastIndexOf('<', m.index);
      if (start < 0 || m.index - start > 500) continue;
      const hit = one.exec(html.slice(start, start + 20000));
      if (hit) { const t = max ? clean(hit[2], max) : hit[2].slice(0, 20000); if (t) out.push(t); }
    }
    return out;
  };
  const ingredients = dedupe(grab('recipeIngredient|ingredients', MAX.line)).slice(0, MAX.lines);
  if (!ingredients.length) return null;
  const steps = [];
  grab('recipeInstructions', 0).forEach((s) => flattenSteps(s, steps)); // raw, so <p>/<li> still split steps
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
// Linear scan for JSON-LD blocks (a regex with a lazy body can go quadratic on
// a hostile page full of unclosed script tags)
function jsonLdBlocks(html) {
  const out = [];
  const lower = html.toLowerCase();
  let i = 0;
  while (out.length < 30) {
    const start = lower.indexOf('<script', i);
    if (start < 0) break;
    const tagEnd = lower.indexOf('>', start);
    if (tagEnd < 0) break;
    const close = lower.indexOf('</script', tagEnd);
    if (close < 0) break;
    if (/type\s*=\s*["']?application\/ld\+json/.test(lower.slice(start, tagEnd))) out.push(html.slice(tagEnd + 1, close));
    i = close + 8;
  }
  return out;
}

// Recipe plugins (WP Recipe Maker and friends) wrap each ingredient's note in
// brackets that start with a comma, nest them, and point at the site's own
// numbered notes, which are not kept: '(, thinly sliced (Note 1))', '((sub Hoisin))'
export function tidyLine(line) {
  let s = String(line || '');
  let prev;
  do { prev = s; s = s.replace(/\s*\(\s*(?:see\s+)?notes?\s*\d+[^()]*\)/gi, ''); } while (s !== prev);
  do { prev = s; s = s.replace(/\(\s*\(([^()]*)\)\s*\)/g, '($1)'); } while (s !== prev);
  s = s.replace(/\(\s*[,;]\s*/g, '(').replace(/\(\s*\)/g, '').replace(/\s+([,.)])/g, '$1');
  return s.replace(/\s{2,}/g, ' ').trim();
}
export const tidyServings = (v) => String(v || '').replace(/(\d)\.0+(?!\d)/g, '$1').replace(/(\d)\s*([-–])\s*(\d)/g, '$1$2$3').trim();

export function parseRecipes(html, base) {
  return parseRaw(html, base).map((r) => ({
    ...r,
    ingredients: r.ingredients.map(tidyLine).filter(Boolean),
    steps: r.steps.map(tidyLine).filter(Boolean),
    servings: tidyServings(r.servings),
  }));
}

function parseRaw(html, base) {
  const found = [];
  for (const block of jsonLdBlocks(html)) {
    let data;
    try { data = JSON.parse(block.trim()); } catch {
      try { data = JSON.parse(block.trim().replace(/[\u0000-\u001f]+/g, ' ')); } catch { continue; }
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
  // Microdata fallback uses regexes, so only on pages of a sane size
  const md = html.length <= 1500000 ? fromMicrodata(html, base) : null;
  if (md) return [md];
  const tx = fromText(html, base);
  return tx ? [tx] : [];
}

// Title and share image for any page, recipe or not (used when no recipe is found)
export function pageMeta(html, base) {
  return { title: pageTitle(html), image: ogImage(html, base) };
}

// Cut out every <tag ...>...</tag> body with indexOf, so an unclosed tag costs
// one scan rather than a regex retry from every position
function dropBlocks(html, tag) {
  const lower = html.toLowerCase();
  const out = [];
  let i = 0;
  for (;;) {
    const start = lower.indexOf(`<${tag}`, i);
    if (start < 0) break;
    const end = lower.indexOf(`</${tag}`, start);
    out.push(html.slice(i, start));
    if (end < 0) { i = html.length; break; }
    const close = lower.indexOf('>', end);
    i = close < 0 ? html.length : close + 1;
  }
  out.push(html.slice(i));
  return out.join(' ');
}

// Visible text, one block element per line. [^<>] keeps every regex here linear:
// a match attempt stops at the next bracket, so no character is rescanned
export function textLines(html) {
  let s = String(html || '').slice(0, 3 * 1024 * 1024);
  for (const t of ['script', 'style', 'noscript', 'template', 'svg']) s = dropBlocks(s, t);
  const lower = s.toLowerCase();
  const parts = [];
  let i = 0;
  for (;;) { // HTML comments
    const a = lower.indexOf('<!--', i);
    if (a < 0) break;
    const b = lower.indexOf('-->', a + 4);
    parts.push(s.slice(i, a));
    i = b < 0 ? s.length : b + 3;
  }
  parts.push(s.slice(i));
  s = parts.join(' ');
  s = s.replace(/<\/?(?:br|p|li|div|h[1-6]|tr|ul|ol|section|article|header|footer|blockquote|table|dt|dd)\b[^<>]*>/gi, '\n');
  s = s.replace(/<[^<>]*>/g, ' ');
  s = decodeEntities(decodeEntities(s)).replace(/<[^<>]*>/g, ' ');
  return s.split('\n')
    .map((l) => l.replace(/[\u0000-\u001f\u007f\u00a0\u2000-\u200d\u202f\ufeff]/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 20000);
}

// Last resort for blogs with no recipe markup at all: an 'Ingredients' heading,
// a list, then a 'Directions'/'Method' heading and the steps
const ING_HEAD = /^(?:the\s+)?ingredients?\b(?:\s+(?:for|you'?ll need)\b[^:]{0,30})?\s*:?$/i;
const METHOD_HEAD = /^(?:directions?|method|instructions?|preparation|steps|how to make(?: it)?|to make)\b[^:]{0,25}:?$/i;
const STOP = /^(?:notes?|tips?|posted by|labels?|share|comments?|print\b|enjoy|related|newer post|older post|subscribe|source|adapted|nutrition|leave a (?:comment|reply)|you might also|pin it|jump to)\b/i;

function fromText(html, base) {
  const lines = textLines(html);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].length > 60 || !ING_HEAD.test(lines[i])) continue;
    const ingredients = [];
    let j = i + 1, method = -1;
    for (; j < lines.length && j <= i + 80; j++) {
      const l = lines[j];
      if (l.length <= 40 && METHOD_HEAD.test(l)) { method = j; break; }
      if (l.length > 200) break; // prose, not a list
      ingredients.push(l);
    }
    if (method < 0 || ingredients.length < 2 || ingredients.length > 60) continue;
    const steps = [];
    for (let k = method + 1; k < lines.length && steps.length < 30; k++) {
      const l = lines[k];
      if (STOP.test(l) || ING_HEAD.test(l)) break;
      steps.push(l);
    }
    if (!steps.length) continue;
    // The recipe's own name is usually the short line just above 'Ingredients'
    let name = '';
    for (let k = i - 1; k >= Math.max(0, i - 3); k--) {
      const l = lines[k];
      if (l.length >= 3 && l.length <= 80 && !/[:.!?]$/.test(l) && !STOP.test(l)) { name = l; break; }
    }
    return {
      name: clean(name || pageTitle(html), MAX.name),
      ingredients: dedupe(ingredients.map((l) => clean(l, MAX.line)).filter(Boolean)).slice(0, MAX.lines),
      steps: dedupe(steps.map((l) => clean(l, MAX.step)).filter(Boolean)).slice(0, MAX.steps),
      servings: '', totalTime: '', image: ogImage(html, base) || nearbyImage(html, base),
    };
  }
  return null;
}

// Blogs often have no share image but put the dish photo just above the recipe:
// take the last plausible <img> before the word 'Ingredients' (or the first after)
function nearbyImage(html, base) {
  const lower = html.toLowerCase();
  const at = lower.indexOf('ingredients', lower.indexOf('<body'));
  if (at < 0) return '';
  const from = Math.max(0, at - 40000);
  const re = /<img\b[^<>]{0,2000}>/gi;
  re.lastIndex = from;
  let before = '', after = '', m, n = 0;
  while ((m = re.exec(html)) && m.index < at + 8000 && n++ < 200) {
    const tag = m[0];
    if (/logo|header|icon|avatar|emoji|sprite|badge|pixel|spacer|gravatar|button/i.test(tag)) continue;
    const w = /\bwidth=["']?(\d+)/i.exec(tag);
    if (w && +w[1] < 150) continue;
    const src = /\bsrc=["']([^"']+)["']/i.exec(tag);
    // Old posts often link images over http; the app only shows https, so ask for that
    const u = src ? safeUrl(decodeEntities(src[1]), base).replace(/^http:\/\//, 'https://') : '';
    if (!u.startsWith('https://')) continue;
    if (m.index < at) before = u; else { after = u; break; }
  }
  return before || after;
}

// Suggest short ingredient names ('2 tbsp olive oil, divided' -> 'Olive oil')
const UNITS = 'cups?|c|tbsps?|tablespoons?|tsps?|teaspoons?|g|grams?|kg|kilos?|ml|millilit(?:er|re)s?|l|lit(?:er|re)s?|oz|ounces?|lbs?|pounds?|pinch(?:es)?|handfuls?|cloves?|tins?|cans?|packs?|packets?|bunch(?:es)?|sprigs?|slices?|pieces?|sticks?|heaped|level|large|medium|small|x';
export function guessTag(line) {
  let s = clean(line).toLowerCase();
  // Drop bracketed notes, innermost first, so nested ones leave no stray ')'
  let prev;
  do { prev = s; s = s.replace(/\([^()]*\)/g, ' '); } while (s !== prev);
  s = s.replace(/[()]/g, ' ').split(/[,;]| - | or /)[0];
  s = s.replace(/[\d¼½¾⅓⅔⅛\/.\-–]+/g, ' ');
  s = s.replace(new RegExp(`\\b(?:${UNITS})\\b\\.?`, 'g'), ' ');
  s = s.replace(/\b(?:of|a|an|about|approx|fresh(?:ly)?|finely|roughly|thinly|chopped|diced|sliced|minced|grated|crushed|peeled|to taste|optional|plus extra|for serving|drained|rinsed)\b/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  if (!s || s.length > 40) return '';
  return s[0].toUpperCase() + s.slice(1);
}
