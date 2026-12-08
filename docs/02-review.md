# Plan review - security, functionality, efficiency (8 Dec 2026)

Each item: finding -> change made to the plan. Read every control as 'what can an arbitrary caller do?', not 'what does my UI do?' (lesson from listless, see `_brain/wiki/concepts/client-shaped-controls.md`).

## Security

- **Open Google sign-in means `auth != null` is everyone.** -> Every rule requires `email_verified` + `exists(allowed/<lowercased email>)`. `allowed/{email}`: `get` only for your own email, `list` never, no client writes
- **`read` grants `list`.** -> Fine for `recipes` (approved users see all by design), but `allowed` splits `get`/`list` explicitly
- **Stored XSS via `sourceUrl` / `image` (`javascript:` URL in an href) or scraped HTML.** -> Rules reject `sourceUrl`/link URLs not matching `^https?://` and `image` not matching `^https://`; client re-checks scheme before rendering; every string rendered with `textContent`/DOM APIs, never `innerHTML`; Worker strips tags and decodes entities
- **Rules must bound the document shape, not trust the form.** -> `keys().hasOnly([...])`, type checks on every field, string length caps, list size caps, `rating` int 0-5, `makeAgain` in an enum, `updatedBy == token.email`, `updatedAt == request.time`
- **Worker auth: avoid hand-rolled JWT crypto.** -> Instead of verifying RS256 in the Worker, it decodes the token payload (unverified) only to learn the email, then GETs `allowed/<email>` from Firestore REST with the caller's token. Firestore verifies signature, expiry and project; the rule checks `token.email == <email>`. A forged email cannot pass because the comparison uses the verified token. One allowlist, no secrets in the Worker, ~40 fewer lines of security-critical code
- **Origin check that only binds browsers.** -> Origin allowlist is unconditional exact-match, but it is CORS hygiene only; the auth check is the real gate and applies to curl too
- **SSRF.** -> http/https only, ports 80/443, block localhost, `.local`/`.internal`, IPv4/IPv6 literals (incl. integer/hex forms), manual redirects (max 4) each re-validated, 10 s timeout, 3 MB cap, `text/html` only. Residual: DNS rebinding cannot be checked from a Worker; impact is low because Worker egress is the public internet, not Piers's network
- **CSP (meta tag, since Pages cannot set headers).** -> `script-src 'self' https://www.gstatic.com https://apis.google.com`, no inline script, no inline style attributes, `object-src 'none'`, `base-uri 'self'`, `connect-src` limited to Firebase endpoints + the Worker, `frame-src` limited to Google auth. `frame-ancestors` cannot be set in a meta tag; clickjacking accepted as low risk (no one-click destructive actions, delete has confirm + undo)
- **Shared device: Firestore offline cache keeps recipes in IndexedDB after sign-out.** -> Sign-out calls `terminate()` + `clearIndexedDbPersistence()` then reloads
- **Cost abuse.** -> Firebase on Spark (no billing account) and Worker on free plan: worst case is a quota cap, never a bill
- **Pinned CDN SDK.** -> Firebase SDK version pinned; SRI is not practical for chained ES-module imports. Same accepted risk as listless
- **Seed contains third-party recipe text.** -> `data/seed.json` gitignored; imported through the app by an approved user

## Functionality

- **Re-running the import must not duplicate or clobber.** -> Seed docs get deterministic ids (slug of name); import skips ids that already exist, so notes/ratings are never overwritten
- **Accidental delete.** -> Confirm, then delete with a 6 s 'Undo' toast that rewrites the same doc; Export JSON as the backup
- **Two people editing.** -> Field-level `updateDoc` (notes, rating, cooked) rather than whole-doc writes, so one person's rating does not overwrite the other's notes
- **Ingredient matching across sheet tags and scraped lines.** -> Token match per line: every query word must appear; a token may extend the query by at most 2 chars (tomato ~ tomatoes, olive ~ olives, chilli ~ chillies) but 'pea' does not hit 'peanut'
- **Unscrapable links (Instagram, Google Docs, Ocado if JS-only).** -> Worker returns 422 with a clear message; form stays open for manual entry with the URL kept
- **Login on iOS home-screen app.** -> `signInWithPopup` works in Safari; if the standalone PWA misbehaves, signing in once in Safari is the fallback. Noted in the README
- **Sheet name fixes.** -> Names kept as typed except obvious typo fixes in tags; names 'Korean caulliflower' / 'Vegan caeser salad' / 'White bean ceasar salad' corrected (Piers can edit back)

## Efficiency

- One `onSnapshot` on `recipes` (~60 docs), persistent IndexedDB cache: second load renders from cache instantly, then syncs deltas. All search/filter in memory - no queries, no indexes
- Service worker: app shell + the pinned gstatic SDK files cache-first (versioned URLs are immutable); never caches Firestore, auth or Worker traffic
- No framework, no build: ~1 HTML, 1 JS, 1 CSS. Total first load dominated by the Firebase SDK (~120 KB gz for app+auth+firestore lite? no - full firestore needed for offline cache)
- Images lazy-loaded with `referrerpolicy="no-referrer"`; cards without an image use a CSS initial tile (no extra request)
- Notes autosave debounced (800 ms) and on blur; no write per keystroke

## Second pass after building (8 Dec 2026)

Independent review by a Sonnet subagent (read-only), plus emulator tests. Verdict: no path in for an unapproved account, no HTML sink anywhere. Acted on:

- **List elements untyped in rules** (a `[{}]` in tags could crash the combobox for everyone) -> rules add `join('|').size() <= N` per list, which rejects maps/lists and bounds total size; client runs `cleanRecipe` on every document as it loads. Numbers still pass the rules (join coerces them) and are coerced to strings by the client
- **Worker quota exhaustion** -> per-IP rate limit (20/min, Workers ratelimit binding) before any outbound call; unverified pre-filter on `aud`/`iss`/`exp`/`email_verified` so junk tokens never reach Firestore
- **Quadratic regexes on hostile pages** -> JSON-LD found by linear `indexOf` scan; microdata matches searched in a bounded 20 KB window, max 300 tries; `clean()` caps input. Measured: 2.9 MB hostile page 3 ms, 1.3 MB microdata bomb 4 ms (was 13 s)
- **CSP** -> `script-src` scoped to `gstatic.com/firebasejs/13.4.0/` and `apis.google.com`; dropped `data:` from `img-src`. (Scoping to `apis.google.com/js/` broke real sign-in: the gapi loader pulls `apis.google.com/_/scs/...`. Demo mode never exercises it, so test sign-in against the real project after any CSP change)
- **Service worker** -> network-first for own files (a fix lands on the next load, no mixed versions); cache only offline
- **Malformed `#/r/%` hash** -> decode wrapped

Accepted / documented:

- `frame-src` tightened to the project's own `authDomain` (`recipes-d1e8b.firebaseapp.com`) once the project existed
- `piers.qa` is one origin shared with the other sibling apps; an XSS in any of them could read this app's Firebase session. Each sibling should keep a CSP
- Allowlist keyed on email: prefer Gmail/Workspace addresses (a lapsed custom domain could be re-registered)
- SSRF guard is lexical (`127.0.0.1.nip.io` passes); Workers cannot reach private addresses, so defence in depth only

Tests run:

- `tests/rules.test.mjs`: 41/41 against the Firestore emulator (firebase-tools 13, since 14+ needs Java 21)
- Local `wrangler dev`: no Origin 403, wrong Origin 403, no token 401, forged token 401, unknown route 404, foreign preflight 403
- `tools/test-lib.mjs`: matching, synonyms, suggestions, sanitising
- Browser (demo mode): list, filters, finder, type-ahead, detail, ratings/notes autosave, units, add, `javascript:` link rejected, delete + undo, phone layout via forced media queries
