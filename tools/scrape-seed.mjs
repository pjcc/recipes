// Enrich data/seed-base.json with ingredients and steps from each recipe's URL.
// Usage: node tools/scrape-seed.mjs data/seed-base.json data/seed.json
import { readFile, writeFile } from 'node:fs/promises';
import { parseRecipes, guessTag } from '../worker/src/parse.js';

const [src, dst] = process.argv.slice(2);
const seed = JSON.parse(await readFile(src, 'utf8'));
// Sites block intermittently: keep anything an earlier run already fetched
let previous = new Map();
try { previous = new Map(JSON.parse(await readFile(dst, 'utf8')).recipes.map((r) => [r.id, r])); } catch { /* first run */ }
const keepPrevious = (r) => {
  const p = previous.get(r.id);
  if (!p || !(p.ingredients || []).length) return false;
  for (const k of ['name', 'ingredients', 'steps', 'servings', 'totalTime', 'image', 'tags']) r[k] = p[k];
  return true;
};
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const SKIP = /instagram\.com|facebook\.com|docs\.google\.com|drive\.google\.com/i;

const words = (s) => new Set(s.toLowerCase().match(/[a-z]{3,}/g) || []);
function pick(list, name) {
  if (list.length === 1) return list[0];
  const want = words(name);
  let best = list[0], score = -1;
  for (const r of list) {
    const got = words(r.name);
    const s = [...want].filter((w) => got.has(w)).length;
    if (s > score) { best = r; score = s; }
  }
  return best;
}

const report = [];
for (const r of seed.recipes) {
  if (!r.sourceUrl || SKIP.test(r.sourceUrl)) { if (r.sourceUrl) report.push(`SKIP  ${r.name}`); continue; }
  try {
    const res = await fetch(r.sourceUrl, { headers: { 'user-agent': UA, accept: 'text/html' }, redirect: 'follow', signal: AbortSignal.timeout(15000) });
    if (!res.ok) { report.push(`HTTP ${res.status} ${r.name}${keepPrevious(r) ? ' (kept earlier copy)' : ''}`); continue; }
    const found = parseRecipes(await res.text(), res.url);
    if (!found.length) { report.push(`NONE  ${r.name}${keepPrevious(r) ? ' (kept earlier copy)' : ''}`); continue; }
    const p = pick(found, r.name);
    if (r.nameFromUrl && p.name) r.name = p.name;
    Object.assign(r, { ingredients: p.ingredients, steps: p.steps, servings: p.servings, totalTime: p.totalTime, image: p.image });
    if (!r.tags.length) r.tags = [...new Set(p.ingredients.map(guessTag).filter(Boolean))].slice(0, 6);
    report.push(`OK    ${r.name} (${p.ingredients.length} ing, ${p.steps.length} steps)`);
  } catch (e) {
    report.push(`ERR   ${r.name}: ${e.message}${keepPrevious(r) ? ' (kept earlier copy)' : ''}`);
  }
  await new Promise((ok) => setTimeout(ok, 800));
}
for (const r of seed.recipes) delete r.nameFromUrl;
await writeFile(dst, JSON.stringify(seed, null, 1));
console.log(report.join('\n'));
