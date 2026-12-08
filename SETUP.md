# Setup - getting it live at piers.qa/recipes

About 20 minutes, all clicks except one `wrangler deploy`. Do the steps in order: the app needs the Firebase config before it can sign anyone in.

## 1. Firebase project (free Spark plan)

1. Open the [Firebase console](https://console.firebase.google.com/), select **Create a project**, name it e.g. `recipes`, and turn Google Analytics off. Leave it on the **Spark** plan: no billing account means abuse can only hit a quota, never a bill
2. **Build > Authentication > Get started > Sign-in method > Google > Enable**, pick your support email, **Save**. Then **Add new provider > Email/Password**: turn on **Email link (passwordless sign-in)** and leave plain Email/Password off, **Save**. That gives non-Google addresses a sign-in link by email. The Spark plan sends at most 5 of these a day, shared by everyone (Google sign-in has no limit). Password accounts are unverified, so the rules refuse them even if that toggle is ever turned on
3. **Authentication > Settings > Authorised domains > Add domain**: `piers.qa` (and `127.0.0.1` if you want to test locally against real data)
4. **Build > Firestore Database > Create database**, location `europe-west2 (London)`, **production mode**
5. **Firestore > Rules**: replace everything with the contents of [`firestore.rules`](firestore.rules), then **Publish**. Rules never deploy with the site: re-paste after any change to that file
6. **Firestore > Data > Start collection**: ID `allowed`. First document ID = your email **in lowercase**; add `name` = `Piers` and a **boolean** field `admin` = `true`. The admin flag can only be set here in the console; it shows the app's **Admin** page, from which you add, approve, remove and block everyone else. Deleting a document revokes that person immediately
7. **Project settings (cog) > General > Your apps > Web (`</>`)**: register an app called `recipes` (no Firebase Hosting). Copy `apiKey`, `authDomain`, `projectId` and `appId` into [`config.js`](config.js). These values are public by design; the rules are what protect the data
8. Restrict the API key: [Google Cloud console > Credentials](https://console.cloud.google.com/apis/credentials) (pick the project), open **Browser key (auto created by Firebase)**, **Application restrictions > Websites**, add `https://piers.qa/*` **and** `https://<project-id>.firebaseapp.com/*` (the Google sign-in popup runs on that domain with the same key, so leaving it out breaks sign-in), plus `http://localhost:8080/*` for local testing. Save

## 2. Recipe fetcher (Cloudflare Worker)

1. In [`worker/wrangler.toml`](worker/wrangler.toml) set `FIREBASE_PROJECT_ID` to your project ID
2. In a terminal:
   ```
   cd C:\dev\recipe_collator\worker
   npx wrangler deploy
   ```
   If it says 'Failed to automatically retrieve account IDs', uncomment `account_id` in `wrangler.toml` and paste the 32-character ID from any `dash.cloudflare.com/<id>/...` URL
3. Wrangler prints the Worker URL. If it is not `https://recipes-scrape.piers-carrigan.workers.dev`, update `SCRAPE_URL` in `config.js` **and** the `connect-src` entry in the CSP at the top of `index.html`

The Worker holds no secrets. It only answers signed-in users whose email is in `allowed/`, and it limits each IP to 20 requests a minute.

## 3. GitHub Pages

1. Create the public repo `pjcc/recipes` and push `main` (Claude can do this on request)
2. Repo **Settings > Pages > Build and deployment > Deploy from a branch > `main` / root > Save**
3. After a minute or two the app is at <https://piers.qa/recipes/> (the user site's custom domain carries over to project sites)

## 4. First sign-in and the starter recipes

1. Open <https://piers.qa/recipes/>, **Sign in with Google**
2. Tap your initial (top right) > **Admin** > Backup > **Import recipes (JSON)** > choose `C:\dev\recipe_collator\data\seed.json`. That file stays on your machine (it is gitignored, because it holds text copied from recipe sites)
3. Import never overwrites: running it again skips recipes that already exist, so notes and ratings are safe

## Later

- **People**: account menu > **Admin**. Add an address, then press **Invite** to email them a sign-in link (or tell them to sign in themselves), or approve them when they ask from the sign-in screen. An invitee types their address once when they open the link, because their device did not send it. Block keeps someone out and stops them asking again. Nobody can remove their own access, so an admin cannot lock themselves out
- **Another admin**: add them from the Admin page, then add `admin` = `true` (boolean) to their `allowed` document in the console
- **Email links not arriving**: check spam, then the 5-a-day Spark limit (the app says so when it is hit). Google sign-in always works for Google accounts
- **Back up**: Admin > Backup > **Export backup (JSON)**. The same file can be imported back from there
- **Missing methods and photos**: Admin > Fill in missing > **Fetch all missing**. It runs in your tab at one fetch every 3 seconds (the Worker allows 20 a minute), so keep the tab open. Recipes whose only link is Instagram or Facebook, or that have no link, need adding by hand
- **Deploying a change to the site**: push to `main`, and bump `VERSION` in `sw.js` so phones pick up the new shell
- **Changing the rules**: edit `firestore.rules`, run the tests (`tests/rules.test.mjs`, see its header), then paste into the console
- **Known Google trap**: Google deletes an OAuth client after about 5 months without a fresh Google sign-in, even if the app is in daily use (Firebase keeps you signed in with its own tokens). If you get an 'inactive OAuth client' email, sign out and back in once
