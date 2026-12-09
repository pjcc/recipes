// Quick checks for lib.js against the real seed. Usage: node tools/test-lib.mjs [data/seed.json]
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { tokMatch, recipeUses, usageCount, suggest, searchRecipes, variantsOf, cleanRecipe, topTags, dishEmoji, mainIngredients, mainWeight, isNewIngredient } from '../lib.js';
import { tidyLine, tidyServings, guessTag, parseRecipes } from '../worker/src/parse.js';
import { photoSearchUrl, pickPhoto } from '../worker/src/photo.js';
import { scaleText, baseServings } from '../units.js';

const seed = JSON.parse(await readFile(process.argv[2] || 'data/seed.json', 'utf8'));
const R = seed.recipes;
const byName = (n) => R.find((r) => r.name === n);

assert.ok(tokMatch('tomato', 'tomatoes'));
assert.ok(tokMatch('chilli', 'chillies'));
assert.ok(tokMatch('berry', 'berries'));
assert.ok(!tokMatch('pea', 'pear'));
assert.ok(!tokMatch('pea', 'peanut'));
assert.deepEqual(variantsOf('cilantro')[0], 'Coriander');
assert.deepEqual(variantsOf('zucchinis')[0], 'Courgette');

assert.ok(recipeUses(byName('Halloumi with pickled slaw'), 'cilantro'), 'cilantro finds coriander');
assert.ok(recipeUses(byName('Leek and potato bake'), 'leek'));
assert.ok(recipeUses(byName('Orange chicken (new)'), 'bok choy'), 'bok choy finds pak choi');
assert.ok(!recipeUses(byName('Leek and potato bake'), 'pear'));

const s1 = suggest('cil', R);
assert.equal(s1[0].name, 'Coriander');
assert.equal(s1[0].also, 'cilantro');
assert.ok(s1[0].used >= 1);
const s2 = suggest('quorn', R);
console.log('suggest quorn ->', s2.map((s) => `${s.name}${s.also ? ` (${s.also})` : ''} [${s.used}]`).join(', '));
console.log('suggest tom   ->', suggest('tom', R).map((s) => `${s.name} [${s.used}]`).join(', '));
console.log('suggest egg   ->', suggest('eggpl', R).map((s) => `${s.name}${s.also ? ` (${s.also})` : ''} [${s.used}]`).join(', '));
console.log('suggest garl  ->', suggest('garl', R).map((s) => `${s.name} [${s.used}]`).join(', '));
console.log('top tags      ->', topTags(R, 10).map((t) => `${t.name} ${t.used}`).join(', '));
console.log('usage feta', usageCount(R, 'Feta'), '| search "zucchini":', searchRecipes(R, 'zucchini').map((r) => r.name).join(', '));
console.log('search "pasta":', searchRecipes(R, 'pasta').length, 'recipes');

// Hand-added ingredients: below used ones, above the common list, even when unused
const added = ['Gochujang mayo', 'Feta'];
const sg = suggest('', R, [], 200, added);
const iHand = sg.findIndex((s) => s.name === 'Gochujang mayo');
assert.ok(iHand > 0 && sg[iHand].added && !sg[iHand].used, 'hand-added shows, unused');
assert.ok(sg.slice(0, iHand).every((s) => s.used > 0), 'used ones come first');
assert.ok(sg.slice(iHand + 1).every((s) => !s.added), 'common list comes after');
const sq = suggest('goch', R, [], 8, added).map((s) => s.name);
assert.ok(sq.indexOf('Gochujang') < sq.indexOf('Gochujang mayo') && sq.indexOf('Gochujang') >= 0, `used before hand-added: ${sq}`);
assert.ok(isNewIngredient('Gochujang mayo', R, []));
assert.ok(!isNewIngredient('gochujang mayo', R, added), 'already saved');
assert.ok(!isNewIngredient('Feta', R, []), 'already a recipe tag');
assert.ok(!isNewIngredient('Allspice', R, []), 'common ingredient');
assert.ok(!isNewIngredient('zucchini', R, []), 'regional name');
assert.ok(!isNewIngredient('5', R, []) && !isNewIngredient('1111', R, []), 'needs a letter');

// Main ingredients: the head noun decides, the recipe name lifts a tag to the top
assert.ok(mainWeight('Chilli bean sauce') < mainWeight('Chillies'));
assert.ok(mainWeight('Fine green beans') < mainWeight('Kidney beans'));
assert.ok(mainWeight('Black pepper') < mainWeight('Red pepper'));
assert.deepEqual(mainIngredients({ name: 'Salt and pepper tofu', tags: ['Garlic', 'Salt', 'Black pepper', 'Tofu', 'Cornflour'] }), ['Tofu', 'Salt', 'Black pepper', 'Garlic', 'Cornflour']);
assert.equal(mainIngredients({ name: 'Weeknight curry', tags: ['Onions', 'Garam masala', 'Paneer', 'Salt'] })[0], 'Paneer');
assert.equal(mainIngredients({ name: 'Chicken soup', tags: ['Chicken stock', 'Carrots'] })[0], 'Carrots');
assert.equal(mainIngredients(byName('Artichoke & lemon pesto'))[0], 'Artichoke hearts');

const dirty = cleanRecipe({ name: '  x  ', sourceUrl: 'javascript:alert(1)', image: 'http://insecure/img.png', rating: 9, makeAgain: 'sure', links: [{ label: 'a', url: 'data:text/html,hi' }, { url: 'https://ok.example/' }], tags: ['Leek', 'leek', 'Egg'] });
assert.equal(dirty.sourceUrl, '');
assert.equal(dirty.image, '');
assert.equal(dirty.rating, 5);
assert.equal(dirty.makeAgain, '');
assert.equal(dirty.links.length, 1);
assert.deepEqual(dirty.tags, ['Leek', 'Egg']);
// Recipe-plugin note brackets (WP Recipe Maker style)
assert.equal(tidyLine('200g /6 oz chicken breast (, thinly sliced (Note 1 tenderise option))'), '200g /6 oz chicken breast (thinly sliced)');
assert.equal(tidyLine('200g /6 oz chow mein noodles ((Note 2))'), '200g /6 oz chow mein noodles');
assert.equal(tidyLine('1 1/2 tbsp peanut oil ((or other cooking oil))'), '1 1/2 tbsp peanut oil (or other cooking oil)');
assert.equal(tidyLine('1/4 cup (65 ml) water'), '1/4 cup (65 ml) water');
assert.equal(tidyLine('Bake for 20 minutes (see note 3).'), 'Bake for 20 minutes.');
assert.equal(tidyServings('2 -3'), '2-3');
assert.deepEqual(cleanRecipe({ name: 'x', tags: ['Bicarbonate soda )', 'Aubergine (eggplant)'] }).tags, ['Bicarbonate soda', 'Aubergine (eggplant)']);
assert.equal(cleanRecipe(byName('Easy Ginger Cake (Vegan)')).ingredients.some((l) => l.includes('((')), false);
assert.equal(guessTag('4 cups green cabbage (, finely shredded (Note 3))'), 'Green cabbage');
// Emoji fallback: dish type in the name first, then the first main ingredient
assert.equal(dishEmoji({ name: 'Mushroom and leek pie', tags: ['Mushrooms', 'Leek'] }), '🥧');
assert.equal(dishEmoji({ name: 'Asian coleslaw', tags: ['Red cabbage'] }), '🥗');
assert.equal(dishEmoji({ name: 'Chicken and apricots', tags: ['Quorn chicken'] }), '🍗');
assert.equal(dishEmoji({ name: 'Mystery', tags: [] }), '🍽️');
const noEmoji = R.filter((r) => dishEmoji(r) === '🍽️').map((r) => r.name);
console.log('no emoji     ->', noEmoji.length ? noEmoji.join(', ') : 'none');
// Text fallback for blog posts with no recipe markup ('Ingredients:' ... 'Directions:')
const blog = `<html><head><title>Happy new year | A blog</title></head><body><div class="post-body">
<p>Lots happened this year.</p><img src="https://img.example/pesto.jpg" width="400"><b>Artichoke Lemon Pesto</b><br>
Ingredients:<br>1 can artichoke hearts<br>1/2 cup olive oil<br>6 cloves garlic, peeled<br>Directions:<br>
Put everything in a food processor and pulse.<br>Note: great as a dip.<br>Posted by Someone</div></body></html>`;
const [fromBlog] = parseRecipes(blog, 'https://blog.example/post');
assert.equal(fromBlog.name, 'Artichoke Lemon Pesto');
assert.deepEqual(fromBlog.ingredients, ['1 can artichoke hearts', '1/2 cup olive oil', '6 cloves garlic, peeled']);
assert.deepEqual(fromBlog.steps, ['Put everything in a food processor and pulse.']);
assert.equal(fromBlog.image, 'https://img.example/pesto.jpg');
assert.equal(parseRecipes('<p>Ingredients</p><p>just one line</p><p>Method</p><p>x</p>', 'https://x.example/').length, 0, 'one line is not a list');
for (const bomb of ['<p'.repeat(1500000), '<!--'.repeat(700000), 'Ingredients\n'.repeat(250000)]) {
  const t0 = Date.now(); parseRecipes(bomb, 'https://x.example/');
  assert.ok(Date.now() - t0 < 2000, `hostile page took ${Date.now() - t0} ms`);
}
// Photo matcher: a loose search result is used only when its title fits the name
assert.equal(photoSearchUrl('The best easy recipe'), '', 'no usable words, no search');
assert.match(photoSearchUrl('Basil pesto'), /q=basil%20pesto&/);
const ov = { results: [
  { title: 'Sunset over a lake', url: 'https://img.example/lake.jpg', foreign_landing_url: 'https://flickr.example/1', creator: 'A', license: 'by', license_version: '2.0' },
  { title: 'Homemade basil pesto', url: 'https://img.example/pesto.jpg', foreign_landing_url: 'https://flickr.example/2', creator: 'Jo  Cook', license: 'by-sa', license_version: '2.0' },
  { title: 'Basil pesto', url: 'http://img.example/insecure.jpg', foreign_landing_url: 'https://flickr.example/3', creator: 'B', license: 'cc0', license_version: '1.0' },
] };
assert.deepEqual(pickPhoto(ov, 'Basil pesto'), { image: 'https://img.example/pesto.jpg', credit: { label: 'Photo: Jo Cook (CC BY-SA 2.0)', url: 'https://flickr.example/2' } });
assert.equal(pickPhoto(ov, 'Chicken and apricots'), null, 'no title overlap, no photo');
assert.equal(pickPhoto({ results: [{ ...ov.results[2], url: 'https://img.example/pd.jpg' }] }, 'Basil pesto').credit.label, 'Photo: B (public domain)');
// Serves slider: scaling ingredient lines
const half = (x) => scaleText(x, 0.5), dbl = (x) => scaleText(x, 2);
assert.equal(dbl('2 eggs'), '4 eggs');
assert.equal(half('3 eggs'), '1½ eggs');
assert.equal(dbl('1 1/2 tbsp olive oil'), '3 tbsp olive oil');
assert.equal(dbl('½ tsp salt'), '1 tsp salt');
assert.equal(dbl('2-3 cloves garlic'), '4-6 cloves garlic');
assert.equal(dbl('200g/7oz plain flour'), '400g/14oz plain flour');
assert.equal(scaleText('250g butter', 4 / 6), '165g butter');
assert.equal(dbl('2 x 400g tins chopped tomatoes'), '4 x 400g tins chopped tomatoes', 'per-item size kept');
assert.equal(dbl('1 can (14 oz) chickpeas'), '2 can (14 oz) chickpeas');
assert.equal(dbl('Flour, 100g'), 'Flour, 200g');
assert.equal(dbl('Salt and pepper'), 'Salt and pepper');
assert.equal(dbl('Juice of 1 lemon'), 'Juice of 1 lemon', 'mid-line counts are left alone');
assert.equal(scaleText('1 tsp chilli flakes', 1 / 6), '⅛ tsp chilli flakes');
assert.equal(scaleText('2 eggs', 1), '2 eggs');
assert.equal(baseServings('Serves 4-6'), 4);
assert.equal(tidyServings('2.0-4.0'), '2-4');
assert.equal(tidyServings('Serves 1.5'), 'Serves 1.5');
assert.equal(baseServings('Makes 12'), 12);
assert.equal(baseServings('6'), 6);
assert.equal(baseServings(''), 0);
assert.equal(baseServings('a crowd'), 0);
console.log('all assertions passed');
