# Progress log

## 8 Dec 2026

- Saved initial prompt (`00`), plan (`01`), review (`02`)
- `git init` (main, LF); `Recipes.xlsx` and `data/` gitignored (third-party recipe text stays out of the public repo)
- `tools/build_seed.py Recipes.xlsx data/seed-base.json` -> 63 recipes, 35 cooked, 6 inspiration sources
- `worker/src/parse.js` - shared JSON-LD/microdata parser
- `tools/scrape-seed.mjs data/seed-base.json data/seed.json` -> 26 enriched; failures: many HTTP 403 (bot protection on Node fetch), 2 x 404 (dead links: Spinach daal, Wild garlic pesto), NONE on loveandlemons / plantedandpicked / redshallotkitchen
- Next: fallback fetch for 403s, then firestore.rules, worker/src/index.js, front end
- Parser fixes (nested arrays, Recipe under any key, HowTo pages) -> 31 enriched. Retrying 403s with browser headers was blocked by the classifier as bypassing bot protection - not worked around. Unscraped recipes keep sheet data; the app's Worker may or may not get through
- New requirement: common-ingredient type-ahead with 'used in N recipes' (see plan). Haiku agent writing `ingredients.js`
- `ingredients.js` (538 items, Haiku, checked: unique, British spelling, no em dashes), `synonyms.js` (regional groups), `units.js` (tested: g/oz/lb/ml/cups/pints/fl oz, ranges, oven temps C<->F rounded to 25F, tins left as pack sizes)
- `firestore.rules`, `worker/src/index.js`, `worker/wrangler.toml` written
- Gotcha hit again: Python heredoc turned `\b` into backspace chars in units.js - fixed via a script file using chr(92)
- Next: index.html, styles.css, app.js, sw.js, manifest, icons; then local test with a mock/emulator; then README/SETUP
- Front end built and browser-tested in demo mode; fixes: header backdrop-filter trapped the fixed tab bar, toolbar grid overflow, steps lost text on unit change, Enter now takes top suggestion, two-column detail via container query
- Security second pass done (see 02-review); rules tests 41/41; Worker refusal paths verified locally
- SETUP.md and README.md written
- Remaining for Piers: Firebase project + config.js, wrangler deploy, create pjcc/recipes + Pages, import data/seed.json
- Deployed (via Claude in Chrome): Firebase project `recipes-d1e8b` (Spark, Analytics and Gemini off), Google sign-in, `piers.qa` authorised, Firestore `europe-west2` production mode, rules published (byte-identical to the file), `allowed/<Piers>` added, web app registered, `config.js` filled, API key restricted to `piers.qa/*`, `recipes-d1e8b.firebaseapp.com/*`, `localhost:8080/*`
- Repo `pjcc/recipes` created (public), Pages on from `main` root, live at https://piers.qa/recipes/
- First real sign-in failed: CSP `script-src https://apis.google.com/js/` blocks the gapi loader (`apis.google.com/_/scs/...`). Fixed in PR #1 (whole host), verified by signing in on localhost
- Seed imported through the app: 63 recipes in Firestore
- Remaining for Piers: merge PR #1, `npx wrangler deploy` in `worker/`, kill the orphaned wrangler/workerd processes, add any other people under `allowed/`
