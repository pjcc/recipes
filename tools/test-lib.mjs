// Quick checks for lib.js against the real seed. Usage: node tools/test-lib.mjs [data/seed.json]
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { tokMatch, recipeUses, usageCount, suggest, searchRecipes, variantsOf, cleanRecipe, topTags } from '../lib.js';
import { tidyLine, tidyServings, guessTag } from '../worker/src/parse.js';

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
console.log('all assertions passed');
