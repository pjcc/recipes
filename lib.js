// Pure logic shared by the app: ingredient matching, regional synonyms,
// suggestions, search and record clean-up. No DOM, no Firebase - tested in Node.
import { COMMON_INGREDIENTS } from './ingredients.js';
import { SYNONYMS } from './synonyms.js';
import { MAIN_WEIGHTS } from './mains.js';
import { tidyLine, tidyServings } from './worker/src/parse.js';

export const LIMITS = { name: 200, category: 60, tag: 60, tags: 30, line: 500, lines: 100, step: 2000, steps: 60, short: 60, url: 1000, notes: 5000, links: 5 };
const STOP = new Set(['of', 'and', 'the', 'a', 'an', 'fresh', 'or', 'to', 'with']);

export const tokens = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);

// Same word, or a regular plural of it (tomato ~ tomatoes, chilli ~ chillies, berry ~ berries).
// Deliberately not a prefix match, so 'pea' never hits 'pear' or 'peanut'.
export function tokMatch(a, b) {
  if (a === b) return true;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  return l === s + 's' || l === s + 'es' || (s.endsWith('y') && l === s.slice(0, -1) + 'ies');
}

// --- Synonyms ---
const SYN_INDEX = new Map(); // normalised name -> group index
SYNONYMS.forEach((g, i) => g.forEach((n) => SYN_INDEX.set(tokens(n).join(' '), i)));

function groupOf(term) {
  const key = tokens(term).join(' ');
  if (SYN_INDEX.has(key)) return SYN_INDEX.get(key);
  // tolerate plural/singular of the whole term ('zucchinis', 'scallion')
  for (const [k, i] of SYN_INDEX) {
    const a = k.split(' '), b = key.split(' ');
    if (a.length === b.length && a.every((w, j) => tokMatch(w, b[j]))) return i;
  }
  return -1;
}

export function variantsOf(term) {
  const g = groupOf(term);
  return g < 0 ? [term] : SYNONYMS[g];
}

export function canonicalOf(term) {
  const g = groupOf(term);
  return g < 0 ? null : SYNONYMS[g][0];
}

// --- Matching ---
function termInLine(termToks, lineToks) {
  return termToks.length > 0 && termToks.every((t) => lineToks.some((w) => tokMatch(t, w)));
}

const termToks = (t) => tokens(t).filter((w) => !STOP.has(w));

// Does this recipe use the ingredient? Checks tags and full ingredient lines,
// under every regional name for it.
export function recipeUses(recipe, term) {
  const lines = recipeLineTokens(recipe);
  return variantsOf(term).some((v) => {
    const tt = termToks(v);
    return lines.some((lt) => termInLine(tt, lt));
  });
}

const lineCache = new WeakMap();
function recipeLineTokens(r) {
  let c = lineCache.get(r);
  if (!c) {
    c = [...(r.tags || []), ...(r.ingredients || [])].map(tokens);
    lineCache.set(r, c);
  }
  return c;
}

// Recipes with this as a tag (the short ingredient names), not just a word in a line
export const tagCount = (recipes, term) => recipes.reduce((n, r) => n + ((r.tags || []).some((t) => canonKey(t) === canonKey(term)) ? 1 : 0), 0);

export const usageCount = (recipes, term) => recipes.reduce((n, r) => n + (recipeUses(r, term) ? 1 : 0), 0);

// --- Search box (name, tags, ingredients; prefix per word, plus synonyms) ---
export function searchRecipes(recipes, q) {
  const qt = tokens(q);
  if (!qt.length) return recipes;
  const syn = groupOf(q) >= 0;
  return recipes.filter((r) => {
    const hay = tokens([r.name, r.category, ...(r.tags || []), ...(r.ingredients || [])].join(' '));
    if (qt.every((t) => hay.some((w) => w.startsWith(t) || tokMatch(t, w)))) return true;
    return syn && recipeUses(r, q);
  });
}

// --- Suggestions for the ingredient combobox ---
// Household tags come first with how many recipes use them; then common
// ingredients; regional names map to the household or UK name.
export function allTags(recipes) {
  const m = new Map();
  for (const r of recipes) for (const t of r.tags || []) {
    const k = tokens(t).join(' ');
    if (k && !m.has(k)) m.set(k, t);
  }
  return [...m.values()];
}

// `added` is the shared list of ingredients people typed in by hand (meta/ingredients).
// Order: ingredients the recipes use, then hand-added ones even when no recipe
// uses them, then the common list
export function suggest(query, recipes, exclude = [], max = 8, added = []) {
  const q = tokens(query).join(' ');
  const excluded = new Set(exclude.map((e) => canonKey(e)));
  const cands = new Map(); // canonKey -> {name, also, own, added}
  const add = (name, also, own, hand = false) => {
    const k = canonKey(name);
    if (excluded.has(k)) return;
    const cur = cands.get(k);
    if (!cur || (own && !cur.own)) cands.set(k, { name, also: also || (cur && cur.also) || '', own, added: hand || !!(cur && cur.added) });
    else if (hand) cur.added = true;
  };
  const hit = (name) => {
    if (!q) return 3;
    const n = tokens(name).join(' ');
    if (n.startsWith(q)) return 3;
    if (n.split(' ').some((w) => w.startsWith(q))) return 2;
    return q.length >= 3 && n.includes(q) ? 1 : 0;
  };
  for (const t of allTags(recipes)) if (hit(t)) add(t, '', true);
  for (const t of added) if (hit(t)) add(t, '', true, true);
  for (const t of COMMON_INGREDIENTS) if (hit(t)) add(t, '', false);
  if (q) {
    for (const g of SYNONYMS) {
      const alias = g.find((n) => hit(n));
      if (alias) add(g[0], tokens(alias).join(' ') === tokens(g[0]).join(' ') ? '' : alias, false);
    }
  }
  const list = [...cands.values()].map((c) => ({ ...c, score: Math.max(hit(c.name), c.also ? 2 : 0) }));
  // Usage is the slow part: only count for plausible candidates
  list.sort((a, b) => b.score - a.score || a.name.length - b.name.length);
  // Hand-added ones always make the shortlist, so a long common list cannot crowd them out
  const short = [...list.filter((c) => c.added), ...list.filter((c) => !c.added)].slice(0, 40);
  const top = short.map((c) => ({ ...c, used: usageCount(recipes, c.name) }));
  const tier = (c) => (c.used > 0 ? 2 : c.added ? 1 : 0);
  top.sort((a, b) => tier(b) - tier(a) || b.score - a.score || b.used - a.used || a.name.localeCompare(b.name));
  return top.slice(0, max).map(({ name, also, used, added: hand }) => ({ name, also, used, added: hand }));
}

// Worth keeping in the shared hand-added list: not a common ingredient (or a
// regional name for one) and not already a tag on some recipe
const COMMON_KEYS = new Set(COMMON_INGREDIENTS.map((t) => canonKey(t)));
export function isNewIngredient(name, recipes, added = []) {
  const k = canonKey(name);
  // '5' or '1111' would match quantities in ingredient lines, so need a letter
  if (!k || !/[a-z]/.test(k) || COMMON_KEYS.has(k) || groupOf(name) >= 0) return false;
  return !allTags(recipes).some((t) => canonKey(t) === k) && !added.some((t) => canonKey(t) === k);
}

// Household names win over the canonical UK name, so 'Quorn chicken' and
// 'Quorn pieces' do not both appear
function canonKey(name) {
  const g = groupOf(name);
  return g >= 0 ? `syn:${g}` : tokens(name).join(' ');
}

export function topTags(recipes, n = 12) {
  const counts = new Map();
  for (const r of recipes) for (const t of new Set((r.tags || []).map((x) => canonKey(x)))) counts.set(t, (counts.get(t) || 0) + 1);
  const names = new Map();
  for (const r of recipes) for (const t of r.tags || []) if (!names.has(canonKey(t))) names.set(canonKey(t), t);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([k, c]) => ({ name: names.get(k), used: c }));
}

// --- Main ingredients: which tags best sum up a recipe (weights in mains.js) ---
const MAIN_RULES = MAIN_WEIGHTS.flatMap(([w, phrases]) => phrases.map((p) => ({ w, t: tokens(p) })));
const NAME_BONUS = 200;
const UNKNOWN_WEIGHT = 40;
// Words that say nothing about which ingredient it is, so never count as a name match
const NAME_FILLER = new Set(['red', 'green', 'white', 'black', 'yellow', 'brown', 'dark', 'light', 'fresh', 'dried', 'ground', 'chopped', 'tinned',
  'frozen', 'raw', 'smoked', 'large', 'small', 'baby', 'new', 'fine', 'plain', 'sweet', 'natural', 'greek', 'vegan', 'veggie', 'fake', 'mixed',
  'wild', 'pure', 'extra', 'virgin', 'sprinkle', 'unsweetened', 'sifted', 'cooking', 'and', 'of', 'the', 'with']);

// Find the phrase at the end of the tag (its head noun) first, then the longest
export function mainWeight(tag) {
  const t = tokens(tag);
  if (!t.length) return 0;
  let best = null;
  for (const r of MAIN_RULES) {
    const n = r.t.length;
    for (let i = 0; i + n <= t.length; i++) {
      if (!r.t.every((w, j) => tokMatch(w, t[i + j]))) continue;
      const atHead = i + n === t.length;
      if (!best || atHead > best.atHead || (atHead === best.atHead && n > best.n)) best = { w: r.w, n, atHead };
    }
  }
  return best ? best.w : UNKNOWN_WEIGHT;
}

// The recipe's tags, most likely main ingredient first. Ties keep list order
export function mainIngredients(r) {
  const name = tokens(r && r.name);
  return ((r && r.tags) || []).map((tag, i) => {
    const t = tokens(tag);
    const w = mainWeight(tag);
    // A seasoning only counts by its own word: 'Chicken stock' is not the
    // point of 'Chicken soup', but 'Artichoke hearts' is of 'Artichoke pesto'
    const words = w <= 10 ? t.slice(-1) : t.filter((x) => !NAME_FILLER.has(x));
    const inName = words.some((x) => name.some((n) => tokMatch(n, x)));
    return { tag, i, score: w + (inName ? NAME_BONUS : 0) };
  }).sort((a, b) => b.score - a.score || a.i - b.i).map((x) => x.tag);
}

// --- Cleaning records (form input, imports) to the shape the rules accept ---
const str = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
export function safeUrl(v, httpsOnly = false) {
  const s = str(v, LIMITS.url);
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' || (!httpsOnly && u.protocol === 'http:')) return /[\s<>"]/.test(u.href) ? '' : u.href.slice(0, LIMITS.url);
  } catch { /* not a URL */ }
  return '';
}
const list = (v, max, each) => (Array.isArray(v) ? v : String(v || '').split('\n')).map((x) => str(x, each)).filter(Boolean).slice(0, max);

export function cleanRecipe(r) {
  const tags = [];
  // Older imports left a stray bracket on some tags ('Bicarbonate soda )')
  const tidyTag = (t) => ((t.match(/\(/g) || []).length === (t.match(/\)/g) || []).length ? t : t.replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim());
  for (const t of list(r.tags, LIMITS.tags * 2, LIMITS.tag).map(tidyTag).filter(Boolean)) if (!tags.some((x) => x.toLowerCase() === t.toLowerCase())) tags.push(t);
  const links = (Array.isArray(r.links) ? r.links : [])
    .map((l) => ({ label: str(l && l.label, 80) || 'Link', url: safeUrl(l && l.url) }))
    .filter((l) => l.url).slice(0, LIMITS.links);
  const rating = Math.round(Number(r.rating) || 0);
  return {
    name: str(r.name, LIMITS.name),
    // 'Added' was the old name of the default tag
    category: ((c) => (!c || c === 'Added' ? 'Other' : c))(str(r.category, LIMITS.category)),
    tags: tags.slice(0, LIMITS.tags),
    // Recipe-plugin note clutter from older imports; saved clean on the next edit
    ingredients: list(r.ingredients, LIMITS.lines, LIMITS.line).map(tidyLine).filter(Boolean),
    steps: list(r.steps, LIMITS.steps, LIMITS.step),
    sourceUrl: safeUrl(r.sourceUrl),
    links,
    image: safeUrl(r.image, true),
    servings: tidyServings(str(r.servings, LIMITS.short)),
    totalTime: str(r.totalTime, LIMITS.short),
    cooked: r.cooked === true,
    rating: Math.min(5, Math.max(0, rating)),
    makeAgain: ['yes', 'maybe', 'no'].includes(r.makeAgain) ? r.makeAgain : '',
    notes: str(r.notes, LIMITS.notes),
  };
}

// A picture for recipes with no photo. The dish type in the name wins (a leek
// pie is a pie), then the likeliest main ingredient that has an emoji
const DISH_EMOJI = [
  [/\b(?:cake|brownies?|traybake|cheesecake)\b/, '🍰'], [/\b(?:cookies?|biscuits?)\b/, '🍪'], [/\b(?:muffins?|cupcakes?)\b/, '🧁'],
  [/\b(?:danish|croissants?|pastr(?:y|ies)|puffs?)\b/, '🥐'], [/\bpies?\b|\btarts?\b|\bquiche\b/, '🥧'], [/\bpizzas?\b/, '🍕'],
  [/\b(?:soup|chowder|broth)\b/, '🍲'], [/\b(?:curry|daal|dal|dhal|korma|masala|tikka)\b/, '🍛'], [/\b(?:stew|chilli con|casserole|tagine|pisto|ratatouille)\b/, '🥘'],
  [/\b(?:salad|slaw|coleslaw)\b/, '🥗'], [/\b(?:pasta|spaghetti|penne|linguine|bucatini|lasagne|macaroni|gnocchi|shells|orzo)\b/, '🍝'],
  [/\b(?:noodles?|ramen|chow mein|pad thai|udon)\b/, '🍜'], [/\b(?:risotto|rice|paella|biryani|pilaf)\b/, '🍚'], [/\b(?:burgers?)\b/, '🍔'],
  [/\b(?:wraps?|burritos?|fajitas?)\b/, '🌯'], [/\b(?:tacos?)\b/, '🌮'], [/\b(?:bread|loaf|focaccia|toast)\b/, '🍞'], [/\b(?:pancakes?|crepes?)\b/, '🥞'],
  [/\b(?:pesto)\b/, '🌿'], [/\b(?:smoothie|shake)\b/, '🥤'], [/\b(?:dumplings?|gyoza)\b/, '🥟'], [/\b(?:sandwich|toastie)\b/, '🥪'],
];
const INGREDIENT_EMOJI = [
  [/\b(?:avocado)/, '🥑'], [/\blemon/, '🍋'], [/\blime/, '🍋'], [/\bgarlic/, '🧄'], [/\b(?:cherry )?tomato/, '🍅'], [/\bcarrot/, '🥕'],
  [/\bbroccoli|romanesco|cauliflower/, '🥦'], [/\bmushroom/, '🍄'], [/\bsweet potato/, '🍠'], [/\bpotato/, '🥔'], [/\bchill?i/, '🌶️'],
  [/\b(?:pepper|capsicum)/, '🫑'], [/\bcucumber/, '🥒'], [/\b(?:onion|shallot|leek|spring onion)/, '🧅'], [/\b(?:aubergine|eggplant)/, '🍆'],
  [/\b(?:corn|sweetcorn)/, '🌽'], [/\b(?:cabbage|kale|spinach|pak choi|bok choy|lettuce|chard|greens)/, '🥬'],
  [/\b(?:beans?|chickpea|lentil|borlotti)/, '🫘'], [/\bpeas?\b/, '🫛'], [/\b(?:basil|parsley|coriander|mint|herb|artichoke)/, '🌿'],
  [/\b(?:blueberr)/, '🫐'], [/\bstrawberr/, '🍓'], [/\bcherr/, '🍒'], [/\bapple/, '🍎'], [/\bbanana/, '🍌'], [/\b(?:orange|clementine|satsuma)/, '🍊'],
  [/\bpeach|apricot/, '🍑'], [/\bcoconut/, '🥥'], [/\bchocolate|cocoa/, '🍫'], [/\b(?:ginger)/, '🫚'],
  [/\b(?:cheese|feta|halloumi|mozzarella|parmesan|cheddar|ricotta|mascarpone|paneer)/, '🧀'], [/\beggs?\b/, '🥚'],
  [/\b(?:chicken|quorn chicken|turkey)/, '🍗'], [/\b(?:tuna|salmon|cod|fish|mackerel)/, '🐟'], [/\b(?:prawn|shrimp)/, '🦐'],
  [/\b(?:tofu|tempeh)/, '🍱'], [/\b(?:mince|beef|steak|lamb|pork|sausage)/, '🥩'], [/\b(?:nuts?|peanut|cashew|walnut|almond|pecan)/, '🥜'],
  [/\b(?:rice)/, '🍚'], [/\b(?:pasta|spaghetti|noodle)/, '🍝'], [/\bhoney/, '🍯'], [/\bpuff pastry|pastry/, '🥐'],
];
export function dishEmoji(r) {
  const name = String((r && r.name) || '').toLowerCase();
  for (const [re, e] of DISH_EMOJI) if (re.test(name)) return e;
  for (const t of [...mainIngredients(r), name]) {
    const s = String(t).toLowerCase();
    for (const [re, e] of INGREDIENT_EMOJI) if (re.test(s)) return e;
  }
  return '🍽️';
}

export const slug = (s) => tokens(s).join('-').slice(0, 60) || 'recipe';
export const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id);
