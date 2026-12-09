# Recipes

The household recipe box, at <https://piers.qa/recipes/>. Mobile first, works offline, installable to the home screen.

- **Recipes** (the home screen): every recipe in one list. Type to search by name or ingredient, or pick what is in the fridge: recipes using all of it come first, then those using some, with what else they need. Filter by tag, whether it has been cooked, and 'make again'. Ingredients anyone types in are shared, and the pencil beside the field adds to that list, deletes unused ones and lists every ingredient the recipes use. Pasting a list into the field adds each one
- **Tags** (where a recipe came from, or any grouping you like): add one with +, rename or recolour with the pencil (20 colours, or any hex code). Renaming moves every recipe with it
- **Add a recipe** from a link (keeps the ingredients and steps, drops the life story) or by hand. Blog posts with no recipe markup still work when they use an 'Ingredients' list and a 'Method' or 'Directions' heading
- **Photos**: a recipe's photo comes from its page; failing that, an openly licensed photo is found by name (Openverse, searched from the browser) and credited under the title; failing that, the card shows an emoji for the dish or its main ingredient
- **Fill in missing** (Admin): one pass that fetches every missing method and photo it can, without replacing anything already filled in
- **Your notes** on every recipe: cooked, 1-5 stars, a make again tick, free-text notes
- **Ingredient type-ahead** from ~540 common UK ingredients, showing how many of your recipes already use each one. Regional names match each other (coriander/cilantro, courgette/zucchini, aubergine/eggplant, pepper/capsicum, prawns/shrimp...)
- **Units switch** on each recipe: as written, metric, or US cups, including oven temperatures
- **Serves slider**: scale the ingredients from 1 to 10 people (or more if the recipe makes more); the method is never changed
- **Tick off** ingredients and method steps as you go (not saved)
- Ingredient checklist while cooking, and a 'keep screen on' button

Sign-in is Google or an emailed sign-in link (for non-Google addresses), limited to approved emails. People without access can ask for it from the sign-in screen. Anyone signed in can press **Suggest** in the header; suggestions are saved for admins (no email), who see a badge on their avatar and clear them from the Admin page. Admins manage who gets in from the **Admin** page in the account menu, which also shows recipe stats, a recipe fetcher check and links to the consoles. Setup: [SETUP.md](SETUP.md).

## How it fits together

| Part | What | Deploys |
|---|---|---|
| `index.html`, `app.js`, `lib.js`, `units.js`, `ingredients.js`, `synonyms.js`, `mains.js`, `quotes.js`, `styles.css`, `sw.js` | Static app, no build step | GitHub Pages on push to `main` |
| `firestore.rules` | **The access control.** Approved emails only, validates every field, admin-only people management | Paste into Firebase console |
| `worker/` | Cloudflare Worker that fetches and parses recipe pages, and finds openly licensed photos | `npx wrangler deploy` |
| `tools/` | Spreadsheet -> seed JSON, seed scraper, icon generator, logic tests | Local only |
| `tests/rules.test.mjs` | 79 emulator tests of the rules (how to run: see its header) | Local only |
| `docs/` | Original brief, plan, security review, progress log | - |

## Local development

```
python -m http.server 8080 --bind 127.0.0.1
```

Open <http://127.0.0.1:8080/>. While `config.js` still holds `REPLACE_ME`, the app runs in **demo mode** on localhost only: no sign-in, data from `data/seed.json` kept in localStorage.

Rebuild the seed from the spreadsheet:

```
python tools/build_seed.py Recipes.xlsx data/seed-base.json
node tools/scrape-seed.mjs data/seed-base.json data/seed.json
node tools/test-lib.mjs
```

The scraper keeps earlier results when a site blocks it. Some sites block automated fetching outright, which affects the Worker too; those recipes keep their main ingredients and can be filled in by hand.
