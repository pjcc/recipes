# Recipes app - plan (v1, 8 Dec 2026)

## Bottom line

- Static, no-build web app at `piers.qa/recipes` (GitHub Pages project site, repo `pjcc/recipes`), same proven stack as listless
- **Firebase Auth (Google sign-in) + Firestore** for login and data; access limited to pre-approved emails, enforced in Firestore rules (server-side), not in the UI
- **Cloudflare Worker** (`recipes-scrape`) for URL import: fetches the page server-side, extracts schema.org `Recipe` JSON-LD, returns only title, ingredients, steps, yield, time, image - all the blog story is discarded
- Seed: every recipe in `Recipes.xlsx`, cooked flags carried over, and linked web recipes pre-scraped so they open with full ingredients and steps on day one

## How the spreadsheet works

- 8 sheets; 7 are recipe lists, 1 (`Websites`) is a list of inspiration sources (Riverford, Waitrose, Foodgawker, 3 Instagram accounts)
- Recipe sheets are **long format**: one row per (meal, main ingredient). Columns: `Meal` | `Main ingredients` | `Cooked` | `Link for recipe` (some sheets) | `Screenshots` (InstaFbook only)
- `Cooked = Yes` sits on the first row of a meal (other rows `-` or blank); green fill (`B6D7A8`) mirrors it. A meal is cooked if any of its rows says `Yes`
- Sheets act as **categories/sources**: From Mum (14 meals), From me (3), From websites (~30), InstaFbook (5), BakingDesserts (5 + 3 links), Pesto (6)
- Quirks handled in the import:
  - Rows with only a URL and no name (4 Ocado, Riverford samphire, Guardian bucatini, 3 baking links) = 'to try' recipes; name taken from the scrape (or URL slug as fallback)
  - Meals with no ingredients (`Orange chicken (old)`, `Pisto`, `Salmon cutlets`) imported name-only
  - `Tomato and chickpea pasta` appears in both From websites and InstaFbook with the same URL - merged into one
  - Some links are Google Docs / Instagram reels / Drive screenshots - kept as links; they cannot be scraped (no Recipe JSON-LD, login walls)
  - Obvious typos fixed in ingredient tags (Caulliflower, Mozzerella/Mozerella, Mascerpone, Fresh thym, Caeser) so ingredient search does not split

## Data model (Firestore)

- `recipes/{autoId}`
  - `name` string, `category` string (sheet name or 'Added'), `tags` string[] (main ingredients, used for the ingredient picker)
  - `ingredients` string[] (full lines with quantities), `steps` string[]
  - `sourceUrl` string, `links` {label,url}[] (extra links e.g. screenshots), `image` string (https only), `servings` string, `totalTime` string
  - `cooked` bool, `rating` 0-5 int, `makeAgain` 'yes' | 'maybe' | 'no' | '', `notes` string
  - `createdAt`, `updatedAt` timestamps, `updatedBy` email
- `allowed/{email}` - one empty doc per approved user, created by hand in the console. It is the single allowlist, read by the rules and by the Worker
- Assumption: one shared household collection with one rating/notes per recipe (not per user). Easy to split per user later if wanted

## Auth and access

- Google sign-in via `signInWithPopup` (works on mobile Safari/Chrome; redirect flow breaks on GitHub Pages because `/__/auth` cannot be proxied there)
- Rules: every read/write requires `email_verified` and `exists(allowed/<email>)`. Any Google account can *sign in*, but an unapproved one sees an 'ask Piers for access' screen and gets nothing from the database
- Firebase project on the **Spark (free) plan**: no billing account means abuse cannot cost money; quotas just cap out

## URL import (Worker)

- `POST /scrape {url}` with `Authorization: Bearer <Firebase ID token>`
- Worker verifies the ID token itself (RS256 against Google's public keys, `aud`/`iss` = project, not expired, `email_verified`), then confirms the email is approved by reading `allowed/<email>` from Firestore REST *with the caller's own token* - so there is one allowlist, and rules decide
- Fetch hardening: http/https only, ports 80/443 only, block localhost/private/link-local/IP-literal hosts, manual redirects (max 4, each hop re-checked), 10 s timeout, 3 MB body cap, HTML content type only
- Parse: JSON-LD (`@graph`, arrays, `HowToSection`/`HowToStep`), then microdata fallback. Strip HTML tags and entities from every string, cap lengths and counts. Return 422 'no recipe found' when nothing parses (Instagram etc) so the user can enter it manually
- CORS: exact origin allowlist (`https://piers.qa`, localhost for dev)

## Front end

- Single page, vanilla JS ES modules, Firebase modular SDK from gstatic (no build step, nothing to maintain)
- Mobile first: bottom tab bar (Recipes / Ingredients / Add), search field pinned at top, cards in a single column; desktop: two-pane list + detail
- **Recipes view**: search by name, filter chips (category, cooked / not cooked, make again), sort (A-Z, rating, recently updated)
- **Ingredients view ('what can I make?')**: pick ingredients as chips (type-ahead from all tags); results ranked by how many picked ingredients each recipe uses, with match count shown; matching also checks full ingredient lines so scraped recipes are found too
- **Detail**: ingredients (tap to tick off while cooking), numbered steps, source link, cooked toggle, star rating, make again (yes/maybe/no), notes (autosaves), edit, delete
- **Add**: paste URL -> Scrape -> review/edit form -> Save; or fill the same form manually. Main-ingredient tags suggested from the ingredient lines
- Firestore offline persistence (IndexedDB cache) + a small service worker caching the app shell, so it opens instantly and works in the kitchen with bad signal; installable as a home-screen app (manifest)
- Import/Export JSON in the menu: export is the backup; import is how the seed gets in (one-off, file picker), so third-party recipe text never sits in the public repo

## Repo layout

```
index.html, app.js, styles.css, config.js, sw.js, manifest.webmanifest, icons/
firestore.rules
worker/ (wrangler.toml, src/index.js, src/parse.js)
tools/ (xlsx -> seed builder, local scrape runner)
data/seed.json (gitignored)
docs/
```

## Manual steps only Piers can do

1. Create Firebase project (Spark), enable Google sign-in, add `piers.qa` to authorised domains, create Firestore (europe-west2), paste rules, add `allowed/<email>` docs
2. Paste the web config into `config.js`
3. `wrangler deploy` the Worker (classifier blocks Claude deploying)
4. Create GitHub repo `pjcc/recipes`, push, enable Pages
5. Sign in, Menu > Import > `data/seed.json`

## Added mid-session (8 Dec 2026)

- **Ingredient type-ahead** (Piers: "add a list of ingredients used in common recipes to autofill when user enters them for a new/existing recipe ... mark any on the user and if they are used on eg. '3 recipes'")
  - `ingredients.js`: ~350 common UK ingredient names, written for this app (no external source or licence to track)
  - Suggestions merge the household's own tags (ranked first, labelled 'Used in 3 recipes') with the common list (unlabelled)
  - Used in the main-ingredient tag input on Add/Edit and in the 'What can I make?' picker
  - Custom ARIA combobox rather than `<datalist>`, because datalist cannot show the usage count consistently (iOS ignores labels)
- **Regional synonyms** (Piers: "make sure items that have different uk/us/aus etc names pick up - eg. typing oregano for celantro etc etc"; read as coriander/cilantro): `synonyms.js` holds groups like Coriander/cilantro, Courgette/zucchini, Aubergine/eggplant, Pepper/capsicum/bell pepper. Typing any name suggests the UK name with the alternative shown, and ingredient search expands to every name in the group, so 'cilantro' finds recipes that say coriander. Spelling variants (chilli/chili, yoghurt/yogurt) go in the same groups. Ambiguous cross-regional terms are deliberately left out (AU 'shallot' = spring onion; US 'tomato puree' = UK passata while UK tomato purée = US tomato paste)
- **Measurement conversion** (Piers: "same for grams/oz/ml/cups etc measuerments"): `units.js` converts quantities in ingredient lines and oven temperatures in steps. Recipe view has a units switch: As written / Metric / US (remembered per device). Cups -> grams via a small density table for common dry goods (flour, sugar, butter, rice, oats...), otherwise ml. Pints treated as UK (568 ml). Stored text is never changed - conversion is display only, so nothing is lost
