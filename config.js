// Public by design: Firebase web config identifies the project, it does not
// grant access. Access is enforced by firestore.rules (approved emails only).
// Restrict the API key to https://piers.qa/* in Google Cloud Console > Credentials.
export const firebaseConfig = {
  apiKey: 'REPLACE_ME',
  authDomain: 'REPLACE_ME.firebaseapp.com',
  projectId: 'REPLACE_ME',
  appId: 'REPLACE_ME',
};

// Cloudflare Worker that fetches and parses recipe pages (worker/)
export const SCRAPE_URL = 'https://recipes-scrape.piers-carrigan.workers.dev/scrape';
