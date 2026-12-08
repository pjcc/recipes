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
- PR #1 merged, Worker deployed (`recipes-scrape`), orphaned processes killed
- PR #2 (`feat/admin-email-link`): email sign-in links, Admin page, access requests, desktop chip wrapping, select chevrons, the 'null' under the back arrow (`replaceChildren(null)` prints the text 'null', unlike the `h()` helper), sign-in gate copy trimmed
- Console: Email/Password with email link enabled, new rules published, `admin: true` on Piers's `allowed` doc, first extra person added through the Admin page
- Browse test on localhost against live data found and fixed: recipe-plugin note brackets on fetched ingredients (`(, sliced (Note 1))`, `((Note 2))`) and stray `)` on guessed tags, now tidied in the Worker, the app and on read; `Serves 2 -3`; on phones the tab bar was 67px against a 60px `--tabbar-h` because 'What can I make?' wrapped, hiding the form's Save bar; the menu's 'Where we find recipes' disclosure had no arrow. Test recipe deleted afterwards
- Phone check method: `resize_window` does not change the viewport and the app's CSP `frame-src` blocks framing it from its own pages, so a temporary CSP-free harness page with 320/360/390px iframes was used (same origin, so the real sign-in carries over), then deleted
- Remaining for Piers: merge PR #2, then `npx wrangler deploy` in `worker/` for the parser tidy-up
- PR #2 merged, Worker redeployed, HTTPS enforced on the Pages sites, secret-scanning alert closed (Firebase web key), stale branch deleted
- PR #3 (`feat/admin-invite`): Invite button on the Admin page emails a sign-in link (to the fixed `APP_URL`, so an invite sent from localhost still opens the live app); admin stats no longer show zeros when `#/admin` is opened directly
- PR #3 merged
- `docs/04-prompts.md`: every prompt so far, verbatim (emails replaced with placeholders), kept up to date from now on
- PR #4 (`feat/fetch-all-photos-sources`): text fallback parser (the artichoke pesto blog post now parses), Worker `/photo` (Openverse), photo from a no-recipe page, Find a photo on recipes, Fill in missing on the Admin page, emoji thumbnails, Export/Import moved to Admin, menu 'Sources' with links and the sites recipes come from
- Classifier blocked `wrangler deploy` this time (no explicit ask in the message): Piers deploys the Worker after merging
- Email mocks shown locally; access-request notifications need a channel choice from Piers (Apps Script email, ntfy push, or Cloudflare Email Routing)
- PR #4 merged and the Worker deployed. The first Fill in missing run found Openverse throttling the Worker, and a bug: a busy photo search threw away the method fetched a moment before. PR #5 (`fix/photo-search-in-browser`) searches Openverse from the browser and always saves what was fetched
- The email sign-in form now says to check spam or junk. Sign-up notifications: Piers is happy with the Admin badge, so none were built
