// Public by design: Firebase web config identifies the project, it does not
// grant access. Access is enforced by firestore.rules (approved emails only).
// Restrict the API key to https://piers.qa/* in Google Cloud Console > Credentials.
export const firebaseConfig = {
  apiKey: 'AIzaSyAgplbbkHcY6NsDFBQ-605kC05Zlzn81eQ',
  authDomain: 'recipes-d1e8b.firebaseapp.com',
  projectId: 'recipes-d1e8b',
  appId: '1:715426174538:web:32645183144e6e46caf8b3',
};

// Cloudflare Worker that fetches and parses recipe pages (worker/)
// Where emailed invites land. Fixed rather than taken from the page, so an
// invite sent while testing on localhost still opens the real app
export const APP_URL = 'https://piers.qa/recipes/';

export const SCRAPE_URL = 'https://recipes-scrape.piers-carrigan.workers.dev/scrape';
