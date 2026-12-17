// Recipes app. Vanilla ES modules, no build.
// Security: every piece of recipe data reaches the page through textContent or
// a checked attribute (see h()), never innerHTML. URLs pass safeUrl() first.
import { firebaseConfig, SCRAPE_URL, APP_URL } from './config.js';
import { cleanRecipe, safeUrl, slug, validId, searchRecipes, recipeUses, suggest, topTags, LIMITS, dishEmoji, canonicalOf, mainIngredients, isNewIngredient, usageCount, tagCount } from './lib.js';
import { convertText, scaleText, baseServings } from './units.js';
import { QUOTES } from './quotes.js';
import { guessTag, tidyLine, tidyServings } from './worker/src/parse.js';
import { photoSearchUrl, pickPhoto } from './worker/src/photo.js';

const SDK = 'https://www.gstatic.com/firebasejs/13.4.0/';
const $ = (s, root = document) => root.querySelector(s);
const body = document.body;

// ---------- Tiny DOM helper (text only, no HTML parsing) ----------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'href' || k === 'src') {
      const u = k === 'src' ? safeUrl(v, true) : (v.startsWith('#') ? v : safeUrl(v));
      if (u) el.setAttribute(k, u);
    } else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}
const icon = (id, cls) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `icons/sprite.svg#${id}`);
  svg.append(use);
  return svg;
};

// ---------- State ----------
const state = {
  user: null,
  recipes: [],          // [{id, ...fields}]
  byId: new Map(),
  inspiration: [],
  categories: [], // [{ name, colour }] from meta/categories: the tags' order and colours
  added: [], // ingredients typed in by hand, shared by everyone (meta/ingredients)
  q: '', cat: '', status: '',
  sort: localStorage.getItem('sort') || 'az',
  units: localStorage.getItem('units') || 'as',
  findTags: [],
  route: { name: 'home' },
  admin: false,
  people: { allowed: [], requests: [] },
};
const LINK_EMAIL_KEY = 'signin-email';
let store = null;

// ---------- Toast ----------
let toastTimer;
function toast(text, action) {
  const t = $('#toast'), btn = $('#toast-action');
  $('#toast-text').textContent = text;
  btn.hidden = !action;
  if (action) { btn.textContent = action.label; btn.onclick = () => { action.run(); t.hidden = true; }; }
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, action ? 7000 : 3500);
}

// ---------- Stores ----------
// Firebase in production; a local demo store on localhost before Firebase is set up.
async function firebaseStore() {
  const [{ initializeApp }, A, F] = await Promise.all([
    import(`${SDK}firebase-app.js`), import(`${SDK}firebase-auth.js`), import(`${SDK}firebase-firestore.js`),
  ]);
  const app = initializeApp(firebaseConfig);
  const auth = A.getAuth(app);
  let db;
  try {
    db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });
  } catch {
    db = F.getFirestore(app);
  }
  const col = F.collection(db, 'recipes');
  const stamp = () => ({ updatedAt: F.serverTimestamp(), updatedBy: state.user.email.toLowerCase() });
  return {
    onUser(cb) { A.onAuthStateChanged(auth, cb); },
    async signIn() {
      const p = new A.GoogleAuthProvider();
      p.setCustomParameters({ prompt: 'select_account' });
      await A.signInWithPopup(auth, p);
    },
    async signOut() {
      await A.signOut(auth);
      // Do not leave the household's recipes in this browser's offline cache
      try { await F.terminate(db); await F.clearIndexedDbPersistence(db); } catch { /* best effort */ }
      location.reload();
    },
    async access(email) {
      try {
        const d = await F.getDoc(F.doc(db, 'allowed', email.toLowerCase()));
        return { approved: d.exists(), admin: d.exists() && d.data().admin === true };
      } catch { return { approved: false, admin: false }; }
    },
    // Passwordless email link. The address is remembered so the link opened on
    // this device can finish without asking again
    async sendLink(email) {
      await A.sendSignInLinkToEmail(auth, email, { url: location.origin + location.pathname, handleCodeInApp: true });
      localStorage.setItem(LINK_EMAIL_KEY, email);
    },
    // An admin emails someone else a sign-in link. Nothing is remembered on this
    // device, so the invitee confirms their address when they open it
    sendInvite(email) {
      return A.sendSignInLinkToEmail(auth, email, { url: APP_URL, handleCodeInApp: true });
    },
    linkPending() { return A.isSignInWithEmailLink(auth, location.href); },
    isLink(url) { return A.isSignInWithEmailLink(auth, url); },
    async finishLink(email, url = location.href) {
      await A.signInWithEmailLink(auth, email, url);
      localStorage.removeItem(LINK_EMAIL_KEY);
    },
    async myRequest(email) {
      try { const d = await F.getDoc(F.doc(db, 'requests', email.toLowerCase())); return d.exists() ? d.data() : null; } catch { return null; }
    },
    requestAccess(email, name) {
      return F.setDoc(F.doc(db, 'requests', email.toLowerCase()), { name: String(name || '').slice(0, 80), status: 'pending', createdAt: F.serverTimestamp() });
    },
    // ---- admin (the rules refuse all of these for anyone else)
    watchPeople(cb) {
      const people = { allowed: [], requests: [], suggestions: [] };
      const map = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      F.onSnapshot(F.collection(db, 'allowed'), (snap) => { people.allowed = map(snap); cb(people); }, () => {});
      F.onSnapshot(F.collection(db, 'requests'), (snap) => { people.requests = map(snap); cb(people); }, () => {});
      // Suggestions: newest first. Until the rules allow it this errors quietly
      F.onSnapshot(F.collection(db, 'suggestions'), (snap) => {
        people.suggestions = map(snap).sort((a, b) => ((b.createdAt && b.createdAt.toMillis && b.createdAt.toMillis()) || 0) - ((a.createdAt && a.createdAt.toMillis && a.createdAt.toMillis()) || 0));
        cb(people);
      }, () => {});
    },
    suggest(text, page) {
      return F.addDoc(F.collection(db, 'suggestions'), { text, page, by: state.user.email.toLowerCase(), name: String(state.user.displayName || '').slice(0, 80), createdAt: F.serverTimestamp() });
    },
    resolveSuggestion(id) { return F.deleteDoc(F.doc(db, 'suggestions', id)); },
    _allow(b, email, name) {
      b.set(F.doc(db, 'allowed', email), { name: String(name || '').slice(0, 80), addedBy: state.user.email.toLowerCase(), addedAt: F.serverTimestamp() });
    },
    async addPerson(email, name) {
      const b = F.writeBatch(db);
      this._allow(b, email, name);
      if (state.people.requests.some((r) => r.id === email)) b.delete(F.doc(db, 'requests', email));
      await b.commit();
    },
    // A new name is an update. A new email is a new allowed doc (the email is its
    // id) plus deleting the old one, in one batch so nobody is briefly locked out
    async updatePerson(email, newEmail, name) {
      name = String(name || '').slice(0, 80);
      if (newEmail === email) return F.updateDoc(F.doc(db, 'allowed', email), { name });
      const b = F.writeBatch(db);
      this._allow(b, newEmail, name);
      b.delete(F.doc(db, 'allowed', email));
      await b.commit();
    },
    async block(email, name) {
      const b = F.writeBatch(db);
      const me = state.user.email.toLowerCase();
      if (state.people.allowed.some((a) => a.id === email)) b.delete(F.doc(db, 'allowed', email));
      const ref = F.doc(db, 'requests', email);
      if (state.people.requests.some((r) => r.id === email)) b.update(ref, { status: 'blocked', decidedBy: me, decidedAt: F.serverTimestamp() });
      else b.set(ref, { name: String(name || '').slice(0, 80), status: 'blocked', createdAt: F.serverTimestamp(), decidedBy: me, decidedAt: F.serverTimestamp() });
      await b.commit();
    },
    removePerson(email) { return F.deleteDoc(F.doc(db, 'allowed', email)); },
    unblock(email) { return F.deleteDoc(F.doc(db, 'requests', email)); },
    subscribe(cb, onError) {
      F.onSnapshot(col, (snap) => cb(snap.docs.map((d) => ({ id: d.id, ...d.data() }))), onError);
      F.onSnapshot(F.doc(db, 'meta', 'inspiration'), (d) => { state.inspiration = (d.exists() && d.data().items) || []; renderInspiration(); }, () => {});
      F.onSnapshot(F.doc(db, 'meta', 'categories'), (d) => { state.categories = (d.exists() && d.data().items) || []; categoriesChanged(); }, () => {});
      // A listener that errors (rules not published yet, connection refused) stops
      // for good, so watch again after a pause rather than wait for a reload
      const watchAdded = () => F.onSnapshot(F.doc(db, 'meta', 'ingredients'),
        (d) => { state.added = (d.exists() && d.data().items) || []; renderList(); },
        () => setTimeout(watchAdded, 30000));
      watchAdded();
    },
    saveCategories(items) { return F.setDoc(F.doc(db, 'meta', 'categories'), { items }); },
    // arrayUnion, so two people adding at once do not overwrite each other
    addIngredients(names) { return F.setDoc(F.doc(db, 'meta', 'ingredients'), { items: F.arrayUnion(...names) }, { merge: true }); },
    removeIngredient(name) { return F.setDoc(F.doc(db, 'meta', 'ingredients'), { items: F.arrayRemove(name) }, { merge: true }); },
    async renameCategory(from, to) {
      const ids = state.recipes.filter((r) => (r.category || 'Other') === from).map((r) => r.id);
      for (let i = 0; i < ids.length; i += 400) {
        const b = F.writeBatch(db);
        for (const id of ids.slice(i, i + 400)) b.update(F.doc(col, id), { category: to, ...stamp() });
        await b.commit();
      }
    },
    update(id, fields) { return F.updateDoc(F.doc(col, id), { ...fields, ...stamp() }); },
    create(id, data) { return F.setDoc(F.doc(col, id), { ...data, createdAt: F.serverTimestamp(), ...stamp() }); },
    newId() { return F.doc(col).id; },
    remove(id) { return F.deleteDoc(F.doc(col, id)); },
    async importMany(items, inspiration) {
      for (let i = 0; i < items.length; i += 400) {
        const b = F.writeBatch(db);
        for (const { id, data } of items.slice(i, i + 400)) b.set(F.doc(col, id), { ...data, createdAt: F.serverTimestamp(), ...stamp() });
        await b.commit();
      }
      if (inspiration && inspiration.length && !state.inspiration.length) {
        await F.setDoc(F.doc(db, 'meta', 'inspiration'), { items: inspiration.slice(0, 100) });
      }
    },
    async idToken() { return auth.currentUser.getIdToken(); },
  };
}

function demoStore() {
  const KEY = 'demo-recipes';
  let data = JSON.parse(localStorage.getItem(KEY) || 'null');
  let listener = () => {};
  const save = () => { localStorage.setItem(KEY, JSON.stringify(data)); listener(Object.values(data.recipes)); };
  return {
    onUser(cb) { cb({ email: 'demo@localhost', displayName: 'Demo' }); },
    async signIn() {}, async signOut() { localStorage.removeItem(KEY); location.reload(); },
    async access() { return { approved: true, admin: true }; },
    async sendLink() {}, async sendInvite() {}, linkPending() { return false; }, isLink() { return false; }, async finishLink() {},
    async myRequest() { return null; }, async requestAccess() {},
    watchPeople(cb) { this._people = cb; cb({ allowed: [{ id: 'demo@localhost', name: 'Demo', admin: true }], requests: [], suggestions: [] }); },
    async addPerson() {}, async updatePerson() {}, async block() {}, async removePerson() {}, async unblock() {},
    async suggest(text, page) { state.people.suggestions = [{ id: String(Date.now()), text, page, by: 'demo@localhost', name: 'Demo', createdAt: Date.now() }, ...state.people.suggestions]; onPeople(state.people); },
    async resolveSuggestion(id) { state.people.suggestions = state.people.suggestions.filter((s) => s.id !== id); onPeople(state.people); },
    async subscribe(cb) {
      listener = cb;
      if (!data) {
        data = { recipes: {}, inspiration: [] };
        try {
          const seed = await (await fetch('data/seed.json')).json();
          for (const r of seed.recipes) data.recipes[r.id] = { id: r.id, ...cleanRecipe(r), updatedAt: Date.now() };
          data.inspiration = seed.inspiration || [];
        } catch { /* empty demo */ }
      }
      state.inspiration = data.inspiration; renderInspiration();
      state.categories = data.categories || [];
      state.added = data.ingredients || [];
      save();
    },
    async update(id, fields) { Object.assign(data.recipes[id], fields, { updatedAt: Date.now() }); save(); },
    async create(id, d) { data.recipes[id] = { id, ...d, updatedAt: Date.now() }; save(); },
    newId() { return Math.random().toString(36).slice(2, 12); },
    async remove(id) { delete data.recipes[id]; save(); },
    async importMany(items) { for (const { id, data: d } of items) data.recipes[id] = { id, ...d, updatedAt: Date.now() }; save(); },
    async saveCategories(items) { data.categories = items; state.categories = items; save(); categoriesChanged(); },
    async addIngredients(names) { data.ingredients = [...(data.ingredients || []), ...names]; state.added = data.ingredients; save(); renderList(); },
    async removeIngredient(name) { data.ingredients = (data.ingredients || []).filter((n) => n !== name); state.added = data.ingredients; save(); renderList(); },
    async renameCategory(from, to) { for (const r of Object.values(data.recipes)) if ((r.category || 'Other') === from) r.category = to; save(); },
    async idToken() { return ''; },
  };
}

// ---------- Boot ----------
async function boot() {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  const demo = local && firebaseConfig.apiKey === 'REPLACE_ME';
  try {
    store = demo ? demoStore() : await firebaseStore();
  } catch (e) {
    $('#signin-error').textContent = 'Could not load. Check your connection and reload.';
    body.dataset.state = 'signin';
    return;
  }
  if ('serviceWorker' in navigator && !local) navigator.serviceWorker.register('sw.js').catch(() => {});

  // Home-screen app on iPhone: offer to paste a link. In Safari on iPhone, a
  // link that cannot finish here can be copied across to the app instead
  $('#paste-link').hidden = !(IOS && STANDALONE);
  $('#copy-for-app').hidden = !(IOS && !STANDALONE);

  // Arrived from an emailed sign-in link
  let awaitingLink = false;
  if (store.linkPending()) {
    const saved = localStorage.getItem(LINK_EMAIL_KEY);
    if (saved) await finishLink(saved);
    else awaitingLink = true;
  }

  store.onUser(async (user) => {
    state.user = user;
    if (!user) { body.dataset.state = awaitingLink && store.linkPending() ? 'confirm' : 'signin'; return; }
    const access = await store.access(user.email);
    if (!access.approved) { showDenied(user.email); return; }
    state.admin = access.admin;
    $('#admin-link').hidden = !state.admin;
    if (state.admin) store.watchPeople(onPeople);
    $('#menu-btn').textContent = (user.displayName || user.email).trim()[0].toUpperCase() || '?';
    $('#menu-email').textContent = user.email;
    body.dataset.state = 'app';
    store.subscribe(onRecipes, (err) => {
      if (err && err.code === 'permission-denied') showDenied(user.email);
      else toast('Offline. Changes will sync when you are back online');
    });
    route();
  });
}

// iPhone and iPad (iPadOS reports itself as a Mac with a touch screen), and
// whether the app was opened from the home screen rather than in Safari
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const STANDALONE = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

// Strip the one-time code from the address bar once it has been used (or failed)
const cleanUrl = () => history.replaceState(null, '', location.pathname + location.hash);

async function finishLink(email) {
  try {
    await store.finishLink(email);
    cleanUrl();
    return true;
  } catch (e) {
    const used = e && (e.code === 'auth/invalid-action-code' || e.code === 'auth/expired-action-code');
    if (e && e.code === 'auth/invalid-email') { $('#confirm-error').textContent = 'That is not the address the link was sent to.'; return false; }
    cleanUrl();
    body.dataset.state = 'signin';
    $('#signin-error').textContent = used ? 'That link has expired or was already used. Send a new one.' : `Sign-in did not work (${(e && e.code) || 'unknown error'}).`;
    return false;
  }
}

async function showDenied(email) {
  $('#denied-email').textContent = email;
  body.dataset.state = 'denied';
  const req = await store.myRequest(email);
  const btn = $('#request-btn');
  btn.hidden = !!req;
  $('#denied-msg').textContent = !req ? 'is not on the list yet. Ask for access and Piers can approve it.'
    : req.status === 'blocked' ? 'does not have access to this recipe box.'
    : 'has asked for access. You can sign in once Piers approves it.';
}

// The badge counts access requests and suggestions: both wait on an admin
function onPeople(people) {
  state.people = people;
  const pending = people.requests.filter((r) => r.status === 'pending').length + (people.suggestions || []).length;
  $('#admin-badge').hidden = !pending;
  $('#admin-badge').textContent = String(pending);
  if (pending) $('#menu-btn').dataset.pending = ''; else delete $('#menu-btn').dataset.pending;
  if (state.route.name === 'admin') { renderPeople(); renderSuggestions(); }
}

// ---------- Suggest a change ----------
// No email (the free plan sends 5 a day, all told): suggestions are saved, and
// admins see them on the Admin page with the badge on their avatar
function suggestPage() {
  const r = state.route;
  const rec = (r.name === 'detail' || r.name === 'form') && r.id ? state.byId.get(r.id) : null;
  const where = rec ? rec.name : { find: 'Recipes', list: 'List', admin: 'Admin', form: 'Add a recipe' }[r.name] || 'Recipes';
  return { where, hash: location.hash || '#/' };
}
$('#suggest-btn').addEventListener('click', () => {
  $('#suggest-error').textContent = '';
  $('#suggest-dlg').showModal();
});
$('#suggest-cancel').addEventListener('click', () => $('#suggest-dlg').close());
$('#suggest-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('#suggest-text').value.trim().slice(0, 2000);
  if (!text) { $('#suggest-error').textContent = 'Write what should change first.'; return; }
  const btn = e.currentTarget.querySelector('[type=submit]'); btn.disabled = true;
  const p = suggestPage();
  try {
    await store.suggest(text, `${p.where} (${p.hash})`.slice(0, 200));
    $('#suggest-text').value = '';
    $('#suggest-dlg').close();
    toast('Thanks, sent');
  } catch (x) {
    $('#suggest-error').textContent = x && x.code === 'permission-denied' ? 'Could not send yet: the database rules need publishing (see SETUP).' : `Could not send (${(x && x.code) || 'check your connection'}).`;
  } finally { btn.disabled = false; }
});

function renderSuggestions() {
  const box = $('#ap-suggest');
  if (!box) return;
  const list = state.people.suggestions || [];
  $('#ap-suggest-s').hidden = !list.length;
  $('#ap-suggest-h').textContent = `Suggestions (${list.length})`;
  box.replaceChildren(...list.map((s) => {
    const m = /\((#[^)]*)\)$/.exec(s.page || '');
    const where = (s.page || '').replace(/\s*\(#[^)]*\)$/, '');
    return h('li', { class: 'person suggestion' },
      h('div', { class: 'person-who' },
        h('p', { class: 'suggestion-text', text: s.text }),
        h('div', { class: 'person-meta' }, [s.name, s.by].filter(Boolean).join(' \u00b7 '), s.createdAt ? ` \u00b7 ${when(s.createdAt)}` : '',
          where ? ' \u00b7 ' : '', where && m ? h('a', { href: m[1], text: where }) : where)),
      h('div', { class: 'person-actions' }, armedButton('Done', () => store.resolveSuggestion(s.id))));
  }));
}

function onRecipes(list) {
  // Clean on read too: the rules cannot check every list element's type, and one
  // odd document must not break the app for everyone
  state.recipes = list.filter((r) => r && typeof r.name === 'string' && r.name.trim())
    .map((r) => ({ ...cleanRecipe(r), id: r.id, updatedAt: r.updatedAt, createdAt: r.createdAt }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en-GB'));
  state.byId = new Map(state.recipes.map((r) => [r.id, r]));
  renderCats();
  renderList();
  if (state.route.name === 'detail') patchDetail();
  if (state.route.name === 'admin') { renderAdminStats(); renderFill(); }
  renderInspiration();
}

// ---------- Router ----------
const decode = (s) => { try { return decodeURIComponent(s); } catch { return ''; } };
function parseHash() {
  const p = location.hash.replace(/^#\/?/, '').split('/');
  if (p[0] === 'r' && p[1]) return { name: 'detail', id: decode(p[1]) };
  if (p[0] === 'edit' && p[1]) return { name: 'form', id: decode(p[1]) };
  if (p[0] === 'add') return { name: 'form' };
  if (p[0] === 'admin') return { name: 'admin' };
  // One home page; '#/list' and '#/find' were the two it replaced
  if (p[0] === 'list' || p[0] === 'find') return { name: 'home', old: true };
  return { name: 'home' };
}

let lastHash = '';
// A changed recipe form asks before it is left (a tab, Back or a link)
let formGuard = null;
function route() {
  if (body.dataset.state !== 'app') return;
  // Back button (links are caught before they navigate, below): put the form's
  // address back and ask
  if (formGuard && formGuard() && state.route.name === 'form') {
    const next = parseHash();
    if (!(next.name === 'form' && next.id === state.route.id)) {
      const target = location.hash || '#/';
      history.pushState(null, '', lastHash || '#/add');
      askDiscard(target);
      return;
    }
  }
  flushNotes();
  releaseWake();
  const prev = state.route;
  const r = parseHash();
  if ((r.name === 'admin' && !state.admin) || r.old) { location.replace('#/'); return; }
  state.route = r;
  body.dataset.pane2 = r.name === 'detail' ? 'detail' : r.name === 'form' ? 'form' : r.name === 'admin' ? 'admin' : 'none';
  if (r.name === 'admin') { $('#menu').close(); renderAdmin(); }
  // A fresh chef quote each time the right-hand pane comes back empty
  if (body.dataset.pane2 === 'none' && (prev.name !== 'home' || !$('#quote-text').textContent)) {
    // Random on every load and every return, never the one shown last (even across a refresh)
    const last = +localStorage.getItem('quote');
    let i = Math.floor(Math.random() * (QUOTES.length - 1));
    if (i >= last) i += 1;
    localStorage.setItem('quote', String(i));
    const [text, by] = QUOTES[i];
    $('#quote-text').textContent = `\u201c${text}\u201d`;
    $('#quote-by').textContent = by;
  }
  for (const a of document.querySelectorAll('.tabs a')) {
    const tab = a.dataset.tab;
    const current = tab === 'add' ? r.name === 'form' && !r.id : r.name === 'home' || r.name === 'detail';
    if (current) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  if (r.name === 'detail') renderDetail(r.id);
  if (r.name === 'form') renderForm(r.id);
  markCurrentCard();
  if (prev.name !== r.name || prev.id !== r.id) {
    // On phones each route is its own screen: start at the top
    if (matchMedia('(width < 60rem)').matches && lastHash !== '') window.scrollTo(0, 0);
    else $('#pane2').scrollTop = 0;
  }
  lastHash = location.hash;
}
addEventListener('hashchange', route);
function askDiscard(target) {
  const dlg = $('#discard');
  dlg.onclose = () => {
    if (dlg.returnValue !== 'discard') return;
    formGuard = null;
    location.hash = target;
  };
  dlg.returnValue = '';
  dlg.showModal();
}
// Tabs, the title and cards: ask before leaving a changed form, so history is untouched
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="#"]');
  if (!a || !(formGuard && formGuard()) || state.route.name !== 'form') return;
  if (a.getAttribute('href') === location.hash) return;
  e.preventDefault();
  askDiscard(a.getAttribute('href'));
}, true);
addEventListener('beforeunload', (e) => { if (formGuard && formGuard()) { e.preventDefault(); e.returnValue = ''; } });

function goBack() {
  if (history.length > 1 && lastHash) history.back(); else location.hash = '#/';
}

// ---------- List view ----------
function renderCats() {
  const counts = catCounts();
  const box = $('#cat-chips');
  const chip = (value, label, n) => h('button', {
    type: 'button', class: 'chip', 'aria-pressed': String(state.cat === value), dataset: value ? { cat: value } : {},
    onclick: () => { state.cat = state.cat === value ? '' : value; renderCats(); renderList(); },
  }, value ? h('span', { class: 'dot' }) : null, label, h('span', { class: 'n', text: String(n) }));
  box.replaceChildren(chip('', 'All', state.recipes.length), ...catList().map((c) => chip(c.name, c.name, counts.get(c.name) || 0)),
    // Last in the row, so it wraps only when the row is full; New tag is inside
    h('button', { type: 'button', class: 'chip chip-icon cat-edit', 'aria-label': 'Edit tags', title: 'Edit tags', onclick: tagList }, icon('edit')));
}

// ---------- Tags (recipe categories): order and colour are shared in meta/categories ----------
// 20 ready-made colours, stored as hex; older saves used these names
const PALETTE = [['coral', 'Coral', '#e9a3a0'], ['tomato', 'Tomato', '#e07a5f'], ['orange', 'Orange', '#f4a261'], ['amber', 'Amber', '#f1c07a'], ['lemon', 'Lemon', '#e5d07a'],
  ['olive', 'Olive', '#b5c17a'], ['sage', 'Sage', '#9fcb98'], ['mint', 'Mint', '#b8e0c8'], ['teal', 'Teal', '#8fd1c9'], ['sky', 'Sky', '#9cc5e0'],
  ['ocean', 'Ocean', '#5fa8d3'], ['indigo', 'Indigo', '#8e9be6'], ['lilac', 'Lilac', '#c6b4e3'], ['plum', 'Plum', '#b07fc0'], ['rose', 'Rose', '#e8a7c8'],
  ['berry', 'Berry', '#d16b8f'], ['sand', 'Sand', '#d8b995'], ['cocoa', 'Cocoa', '#a98467'], ['slate', 'Slate', '#8d99ae'], ['stone', 'Stone', '#c5c8bd']];
const HEX = /^#[0-9a-f]{6}$/;
// A saved colour as hex: a hex as it is, an old palette name looked up, else stone
const hexOf = (c) => { const v = String(c || '').toLowerCase(); return HEX.test(v) ? v : (PALETTE.find(([k]) => k === v) || PALETTE[19])[2]; };
const DEFAULT_COLOURS = { 'From Mum': 'coral', 'From me': 'sky', 'From websites': 'lilac', 'Insta & Facebook': 'amber', 'Baking & desserts': 'lemon', Pesto: 'sage', Other: 'stone' };
const catCounts = () => { const m = new Map(); for (const r of state.recipes) m.set(r.category || 'Other', (m.get(r.category || 'Other') || 0) + 1); return m; };

// The saved tags in their order, then any a recipe uses that is not saved yet
function catList() {
  const out = [], seen = new Set();
  for (const c of Array.isArray(state.categories) ? state.categories : []) {
    let name = c && typeof c.name === 'string' ? c.name.trim().slice(0, LIMITS.category) : '';
    if (name === 'Added') name = 'Other';
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, colour: hexOf(c.colour || DEFAULT_COLOURS[name]) });
  }
  for (const r of state.recipes) {
    const name = r.category || 'Other';
    if (!seen.has(name)) { seen.add(name); out.push({ name, colour: hexOf(DEFAULT_COLOURS[name]) }); }
  }
  return out;
}

// Colours go in a constructed stylesheet keyed on data-cat, so every place that
// already sets data-cat (cards, chips, the recipe page) picks them up
const catSheet = new CSSStyleSheet();
document.adoptedStyleSheets = [...document.adoptedStyleSheets, catSheet];
function applyCatColours() {
  catSheet.replaceSync(catList().map((c) => `[data-cat="${CSS.escape(c.name)}"] { --tab: ${hexOf(c.colour)}; }`).join('\n'));
}
function categoriesChanged() {
  applyCatColours();
  if (!state.recipes.length && !state.categories.length) return;
  renderCats();
}

// 20 swatches, then a colour picker and a hex box for anything else. All three
// stay in step, and the hex box always shows the colour that will be saved
function tagSwatches(current) {
  const cur = hexOf(current);
  const picker = h('input', { type: 'color', id: 'tag-picker', value: cur, 'aria-label': 'Pick any colour' });
  const hex = h('input', { type: 'text', id: 'tag-hex', value: cur, maxlength: '7', spellcheck: 'false', autocomplete: 'off', 'data-1p-ignore': true, 'aria-label': 'Colour as a hex code', pattern: '#[0-9a-fA-F]{6}' });
  const radios = [];
  const show = (v, from) => {
    if (from !== 'picker') picker.value = v;
    if (from !== 'hex') hex.value = v;
    hex.setCustomValidity('');
    for (const r of radios) r.checked = r.value === v;
  };
  const box = h('fieldset', { class: 'swatches' }, h('legend', { class: 'label', text: 'Colour' }),
    ...PALETTE.map(([, label, v]) => {
      const inp = h('input', { type: 'radio', name: 'tag-colour', value: v, checked: v === cur, 'aria-label': `${label} ${v}` });
      inp.addEventListener('change', () => show(v, 'swatch'));
      radios.push(inp);
      const sw = h('label', { class: 'swatch', title: `${label} ${v}` }, inp);
      sw.style.setProperty('--sw', v);
      return sw;
    }),
    h('div', { class: 'hex-row' },
      h('label', { class: 'picker-wrap', title: 'Pick any colour' }, picker, h('span', { text: 'Custom' })),
      hex));
  picker.addEventListener('input', () => show(picker.value.toLowerCase(), 'picker'));
  hex.addEventListener('input', () => {
    let v = hex.value.trim().toLowerCase();
    if (v && v[0] !== '#') v = `#${v}`;
    if (HEX.test(v)) show(v, 'hex');
  });
  show(cur);
  box.value = () => { let v = hex.value.trim().toLowerCase(); if (v && v[0] !== '#') v = `#${v}`; return HEX.test(v) ? v : ''; };
  return box;
}

// Add a tag (c null) or edit one: name, colour, and delete when nothing uses it
function tagForm(c) {
  const dlg = $('#tag-dlg');
  const counts = catCounts();
  const used = c ? counts.get(c.name) || 0 : 0;
  const fixed = c && c.name === 'Other'; // the default for new recipes keeps its name
  const taken = new Set(catList().map((x) => x.name.toLowerCase()));
  const nextColour = PALETTE.map((p) => p[2]).find((v) => !catList().some((x) => hexOf(x.colour) === v)) || PALETTE[19][2];
  const name = h('input', { type: 'text', id: 'tag-name', maxlength: String(LIMITS.category), value: c ? c.name : '', required: true, autocomplete: 'off', 'data-1p-ignore': true, disabled: fixed });
  const err = h('p', { class: 'gate-error', role: 'alert' });
  const swatches = tagSwatches(c ? c.colour : nextColour);
  const form = h('form', { class: 'tag-form', novalidate: true },
    h('h1', { class: 'dialog-title', id: 'tag-dlg-title', text: c ? 'Edit tag' : 'New tag' }),
    h('label', { class: 'field' }, h('span', { class: 'label', text: 'Name' }), name),
    fixed ? h('p', { class: 'hint', text: 'New recipes go here unless you pick a tag, so its name stays. Its colour can change.' }) : null,
    c && used ? h('p', { class: 'hint', text: `${used} recipe${used === 1 ? '' : 's'} use${used === 1 ? 's' : ''} this tag.` }) : null,
    swatches,
    err,
    h('div', { class: 'dialog-buttons' },
      h('button', { type: 'submit', class: 'btn btn-primary', text: c ? 'Save' : 'Add tag' }),
      c ? null : h('button', { type: 'button', class: 'btn', text: 'Cancel', onclick: tagList }),
      c ? h('button', { type: 'button', class: 'btn', text: 'Back', onclick: tagList }) : null,
      c && !fixed ? h('button', { type: 'button', class: 'btn btn-danger', text: 'Delete', disabled: used > 0, title: used ? 'Move its recipes to another tag first' : '',
        onclick: async () => {
          try { await store.saveCategories(catList().filter((x) => x.name !== c.name)); if (state.cat === c.name) state.cat = ''; toast(`Deleted the tag \u2018${c.name}\u2019`); tagList(); } catch (e) { saveTagFailed(e); }
        } }) : null));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = fixed ? c.name : name.value.replace(/\s+/g, ' ').trim().slice(0, LIMITS.category);
    const colour = swatches.value();
    if (!colour) { err.textContent = 'Use a hex colour like #9fcb98, or pick one.'; form.querySelector('#tag-hex').focus(); return; }
    if (!v) { err.textContent = 'Give the tag a name.'; name.focus(); return; }
    if ((!c || v.toLowerCase() !== c.name.toLowerCase()) && taken.has(v.toLowerCase())) { err.textContent = 'There is already a tag with that name.'; name.focus(); return; }
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const list = catList();
      if (!c) list.push({ name: v, colour });
      else {
        const i = list.findIndex((x) => x.name === c.name);
        list[i] = { name: v, colour };
        if (v !== c.name && used) await store.renameCategory(c.name, v);
        if (state.cat === c.name) state.cat = v;
      }
      await store.saveCategories(list.slice(0, 100));
      toast(c ? 'Tag saved' : `Added the tag \u2018${v}\u2019`);
      tagList(); // back to the list, as editing one does
    } catch (e2) { saveTagFailed(e2); btn.disabled = false; }
  });
  dlg.replaceChildren(form);
  if (!dlg.open) dlg.showModal();
  if (!fixed) name.focus();
}

// Sortable column headers, shared by Edit tags and Edit ingredients: the name
// A to Z first; 'Used in' most first on its first press, then flips
function sortHeads(cur, set, nameLabel, idPrefix) {
  const btn = (k, label) => h('button', { type: 'button', class: 'ing-sort', id: `${idPrefix}-${k}`,
    'aria-label': `${label}, sort${cur.key === k ? (cur.dir > 0 ? ', ascending' : ', descending') : ''}`,
    onclick: () => { set(cur.key === k ? { key: k, dir: -cur.dir } : { key: k, dir: k === 'used' ? -1 : 1 }); $(`#${idPrefix}-${k}`).focus(); } },
    label, cur.key === k ? h('span', { class: 'ing-arrow', 'aria-hidden': 'true', text: cur.dir > 0 ? '\u25b2' : '\u25bc' }) : null);
  return h('h2', { class: 'ing-sub ing-head' }, btn('name', nameLabel), btn('used', 'Used in'));
}
const bySort = (cur) => (a, b) => (cur.key === 'used' ? (a.used - b.used) * cur.dir : 0) || a.name.localeCompare(b.name) * (cur.key === 'name' ? cur.dir : 1);

// Only this panel's view is sorted; the tag chips keep their saved order
let tagSort = { key: 'name', dir: 1 };
function tagList() {
  const dlg = $('#tag-dlg');
  const counts = catCounts();
  const tags = catList().map((c) => ({ ...c, used: counts.get(c.name) || 0 })).sort(bySort(tagSort));
  dlg.replaceChildren(
    h('h1', { class: 'dialog-title', id: 'tag-dlg-title', text: 'Edit tags' }),
    h('div', { class: 'tag-head' }, sortHeads(tagSort, (v) => { tagSort = v; tagList(); }, 'Tag', 'tag-sort')),
    h('ul', { class: 'tag-list' }, tags.map((c) => h('li', { dataset: { cat: c.name } },
      h('button', { type: 'button', class: 'tag-row-btn', 'aria-label': `Edit ${c.name}`, onclick: () => tagForm(c) },
        h('span', { class: 'dot' }), h('span', { class: 'tag-row-name', text: c.name }), h('span', { class: 'n', text: String(c.used) }))))),
    h('div', { class: 'dialog-buttons' },
      h('button', { type: 'button', class: 'btn', onclick: () => tagForm(null) }, icon('plus'), 'New tag'),
      h('button', { type: 'button', class: 'btn btn-quiet', text: 'Done', id: 'tag-done', autofocus: true, onclick: () => dlg.close() })));
  if (!dlg.open) dlg.showModal(); else $('#tag-done').focus();
}

// Everyone's typed-in ingredients. One that is no recipe's tag can be deleted; one
// that is stays, since it shows in the chips as a recipe tag anyway
let ingSort = { key: 'name', dir: 1 };
// The panel's frame (title, Paste a list, Done) is static, so a re-render
// never wipes a list being pasted; only the scrolling lists are rebuilt
function ingredientList() {
  const dlg = $('#ing-dlg');
  const rows = [...state.added].sort((a, b) => a.localeCompare(b)).map((name) => {
    const used = tagCount(state.recipes, name);
    // One tap deletes: the shared list is easy to add back to
    const del = h('button', { type: 'button', class: 'btn btn-sm', text: 'Delete', onclick: async () => {
      del.disabled = true;
      const before = state.added;
      state.added = before.filter((n) => n !== name);
      renderList();
      try { await store.removeIngredient(name); toast(`Deleted \u2018${name}\u2019`); } catch (e) { state.added = before; renderList(); toast(`Did not work: ${(e && e.code) || 'check your connection'}`); }
    } });
    return h('li', { class: 'ing-row' }, h('span', { class: 'ing-name', text: name }),
      used ? h('span', { class: 'n', text: String(used) }) : del);
  });
  // Below: every ingredient the recipes use, for reference (they belong to
  // recipes, so they are changed by editing a recipe, not here)
  const typed = new Set(state.added.map((n) => n.toLowerCase()));
  const inRecipes = topTags(state.recipes, Infinity).filter((t) => !typed.has(t.name.toLowerCase()))
    .sort(bySort(ingSort))
    .map((t) => h('li', { class: 'ing-row' }, h('span', { class: 'ing-name', text: t.name }),
      h('span', { class: 'n', text: String(t.used) })));
  $('#ing-scroll').replaceChildren(
    rows.length ? h('ul', { class: 'ing-list' }, rows) : '',
    inRecipes.length ? sortHeads(ingSort, (v) => { ingSort = v; ingredientList(); }, `In recipes (${inRecipes.length})`, 'ing-sort') : '',
    inRecipes.length ? h('ul', { class: 'ing-list' }, inRecipes) : '');
  if (!dlg.open) { bulkOpen(false); dlg.showModal(); }
}
$('#ing-done').addEventListener('click', () => $('#ing-dlg').close());

function saveTagFailed(e) {
  toast(e && e.code === 'permission-denied' ? 'Tags cannot be saved yet: the database rules need publishing (see SETUP)' : `Not saved: ${e && e.message ? e.message : 'check your connection'}`);
}

function card(r, extra) {
  const noPhoto = () => h('span', { class: 'thumb thumb-emoji', 'aria-hidden': 'true', text: dishEmoji(r) });
  const thumb = r.image
    ? h('img', { class: 'thumb', src: r.image, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer', width: 56, height: 56, onerror: (e) => e.target.replaceWith(noPhoto()) })
    : noPhoto();
  const meta = [
    r.cooked ? h('span', { class: 'stamp' }, icon('check'), 'Cooked') : null,
    r.rating ? h('span', { class: 'stars-mini', 'aria-label': `${r.rating} out of 5`, text: '★'.repeat(r.rating) }) : null,
    r.makeAgain === 'yes' ? h('span', { text: 'Make again' }) : null,
    extra || h('span', { class: 'card-tags', text: mainIngredients(r).slice(0, 4).join(', ') }),
  ];
  return h('li', {}, h('a', { class: 'card', href: `#/r/${encodeURIComponent(r.id)}`, dataset: { cat: r.category || 'Other', id: r.id } },
    thumb, h('div', {}, h('div', { class: 'card-name', text: r.name }), h('div', { class: 'card-meta' }, meta))));
}

function filteredList() {
  let list = searchRecipes(state.recipes, state.q);
  if (state.cat) list = list.filter((r) => (r.category || 'Other') === state.cat);
  if (state.status === 'cooked') list = list.filter((r) => r.cooked);
  if (state.status === 'again') list = list.filter((r) => r.makeAgain === 'yes');
  const time = (r) => (r.updatedAt && (r.updatedAt.toMillis ? r.updatedAt.toMillis() : r.updatedAt)) || 0;
  if (state.sort === 'rating') list = [...list].sort((a, b) => (b.rating || 0) - (a.rating || 0) || a.name.localeCompare(b.name));
  if (state.sort === 'recent') list = [...list].sort((a, b) => time(b) - time(a));
  const made = (r) => (r.createdAt && (r.createdAt.toMillis ? r.createdAt.toMillis() : r.createdAt)) || 0;
  if (state.sort === 'added') list = [...list].sort((a, b) => made(b) - made(a) || a.name.localeCompare(b.name));
  return list;
}

// The one recipe list. Text, tag and status narrow it; chosen ingredients
// then split it into recipes using all of them and those using some
function renderList() {
  applyCatColours();
  if ($('#ing-dlg').open) ingredientList();
  const list = filteredList();
  const chosen = state.findTags;
  const ul = $('#list');
  $('#sort-wrap').hidden = chosen.length > 0; // ranked by matches instead
  // The icon says which order is on in its tooltip, and darkens when it is not A to Z
  const sortItem = $(`#sort-menu [data-value="${state.sort}"]`) || $('#sort-menu li');
  $('#sort-btn').title = `Sort: ${sortItem.textContent}`;
  $('#sort-btn').toggleAttribute('data-on', state.sort !== 'az');
  for (const li of $('#sort-menu').children) li.setAttribute('aria-checked', String(li === sortItem));
  $('#find-input').placeholder = chosen.length ? 'Add another' : 'Search, or add what you have';
  $('#find-clear').hidden = !chosen.length;
  // Status chips show counts, like the tags
  const nStatus = { '': state.recipes.length, cooked: state.recipes.filter((r) => r.cooked).length, again: state.recipes.filter((r) => r.makeAgain === 'yes').length };
  for (const c of $('#status-chips').children) {
    const n = c.querySelector('.n') || c.appendChild(h('span', { class: 'n' }));
    n.textContent = String(nStatus[c.dataset.status]);
  }
  const nf = (state.cat ? 1 : 0) + (state.status ? 1 : 0);
  $('#filter-toggle').replaceChildren('Filter', nf ? h('span', { class: 'n', text: String(nf) }) : '');
  if (chosen.length) { renderRanked(list, chosen); markCurrentCard(); return; }
  $('#list-count').textContent = `${list.length} of ${state.recipes.length} recipes`;
  if (!list.length) {
    ul.replaceChildren(h('li', { class: 'empty' },
      state.recipes.length ? h('p', { text: 'Nothing matches. Clear a filter or try another word.' }) : h('p', { text: 'The recipe box is empty. Import the starter recipes from the account menu, or add one.' }),
      h('a', { class: 'btn btn-primary', href: '#/add', text: 'Add a recipe' })));
    return;
  }
  ul.replaceChildren(...list.map((r) => card(r)));
  markCurrentCard();
}

function renderRanked(list, chosen) {
  const ul = $('#list');
  const results = list.map((r) => {
    const hits = chosen.filter((t) => recipeUses(r, t));
    const needs = (r.tags || []).filter((t) => !chosen.some((c) => recipeUses({ tags: [t] }, c)));
    return { r, hits, needs };
  }).filter((x) => x.hits.length)
    .sort((a, b) => b.hits.length - a.hits.length || a.needs.length - b.needs.length || (b.r.rating || 0) - (a.r.rating || 0));
  const all = results.filter((x) => x.hits.length === chosen.length);
  const some = results.filter((x) => x.hits.length < chosen.length);
  const uses = (n, what) => `${n} ${n === 1 ? 'recipe uses' : 'recipes use'} ${what}`;
  const findCard = ({ r, hits, needs }) => card(r, h('span', {},
    // The chosen ingredients this recipe uses, by name
    h('span', { class: 'match', text: hits.join(', ') }),
    needs.length ? ` \u00b7 also needs ${needs.slice(0, 3).join(', ')}${needs.length > 3 ? '\u2026' : ''}` : ''));
  $('#list-count').textContent = chosen.length === 1 ? uses(all.length, 'it')
    : all.length ? uses(all.length, 'all of these') : 'No recipe uses all of these';
  const narrowed = state.q.trim() || state.cat || state.status;
  ul.replaceChildren(
    ...all.map(findCard),
    ...(some.length ? [h('li', { class: 'find-sub' }, h('p', { class: 'count', text: uses(some.length, 'some of these') })), ...some.map(findCard)] : []),
    ...(results.length ? [] : [h('li', { class: 'empty' }, h('p', { text: narrowed ? 'Nothing matches. Clear a filter or the search.' : 'No recipe uses that yet.' }))]));
}

function markCurrentCard() {
  for (const a of document.querySelectorAll('.card[aria-current]')) a.removeAttribute('aria-current');
  if (state.route.name === 'detail') for (const a of document.querySelectorAll(`.card[data-id="${CSS.escape(state.route.id)}"]`)) a.setAttribute('aria-current', 'true');
}

let qTimer;
$('#find-input').addEventListener('input', (e) => { clearTimeout(qTimer); qTimer = setTimeout(() => { state.q = e.target.value; renderList(); }, 120); });
// Filters fold away on phones behind one button
$('#filter-toggle').addEventListener('click', (e) => {
  const open = $('#filters').classList.toggle('open');
  e.currentTarget.setAttribute('aria-expanded', String(open));
});
$('#status-chips').addEventListener('click', (e) => {
  const b = e.target.closest('[data-status]');
  if (!b) return;
  // One at a time, like the tags row; pressing the current one goes back to All
  const s = b.dataset.status;
  state.status = state.status === s ? '' : s;
  for (const c of e.currentTarget.children) c.setAttribute('aria-pressed', String(state.status === c.dataset.status));
  renderList();
});
// Sort menu: opens under the icon; arrows move, Enter or a tap picks, Escape or a click away closes
const sortMenu = $('#sort-menu'), sortBtn = $('#sort-btn');
function sortOpen(open) {
  sortMenu.hidden = !open;
  sortBtn.setAttribute('aria-expanded', String(open));
  if (open) ($('#sort-menu [aria-checked=true]') || sortMenu.firstElementChild).focus();
}
function sortPick(value) {
  state.sort = value; localStorage.setItem('sort', value);
  sortOpen(false); sortBtn.focus();
  renderList();
}
sortBtn.addEventListener('click', () => sortOpen(sortMenu.hidden));
sortMenu.addEventListener('click', (e) => { const li = e.target.closest('[data-value]'); if (li) sortPick(li.dataset.value); });
sortMenu.addEventListener('keydown', (e) => {
  const items = [...sortMenu.children], i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus(); }
  else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (i >= 0) sortPick(items[i].dataset.value); }
  else if (e.key === 'Escape' || e.key === 'Tab') { if (e.key === 'Escape') e.preventDefault(); sortOpen(false); if (e.key === 'Escape') sortBtn.focus(); }
});
document.addEventListener('pointerdown', (e) => { if (!sortMenu.hidden && !e.target.closest('#sort-wrap')) sortOpen(false); });

// ---------- Ingredient combobox (shared by finder and form) ----------
// browse: what to list when the box is focused but empty. preferText: words
// that should stay a search on Enter (recipe names) rather than become a chip
function tagInput({ root, input, listEl, optionsEl, get, set, placeholderNew = true, closeOnPick = false, split = null, browse = null, preferText = null }) {
  let active = -1, items = [];
  const close = () => { optionsEl.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); active = -1; };
  const commit = (raw) => {
    raw = String(raw || '').trim();
    if (!raw) return;
    // 'feta, spinach, 2 lemons' in the box adds three, as Paste a list does
    const names = split && /[,;\n\r\u2022]/.test(raw) ? split(raw) : [raw.slice(0, LIMITS.tag)];
    const cur = get(), added = [];
    for (const name of names) {
      if (cur.length + added.length >= LIMITS.tags) break;
      if (![...cur, ...added].some((t) => t.toLowerCase() === name.toLowerCase())) added.push(name);
    }
    // Cleared first, so a search reading the box sees it empty
    input.value = '';
    if (added.length) { set([...cur, ...added]); rememberIngredients(added); }
    renderTags();
    if (!closeOnPick) { open(); return; }
    // Finder: close the list so the results show at once. On touch, drop the
    // keyboard too and bring the results into view
    close();
    if (matchMedia('(pointer: coarse)').matches) { input.blur(); afterPick(); }
  };
  const renderTags = () => {
    listEl.replaceChildren(...get().map((t) => h('li', { class: 'tag-chip' }, t,
      h('button', { type: 'button', 'aria-label': `Remove ${t}`, text: '×', onclick: () => {
        set(get().filter((x) => x !== t)); renderTags();
        // Finder: focusing the box would open the suggestions over the results
        if (!closeOnPick) input.focus();
      } }))));
  };
  const highlight = () => {
    [...optionsEl.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === active)));
    if (active >= 0) { input.setAttribute('aria-activedescendant', optionsEl.children[active].id); optionsEl.children[active].scrollIntoView({ block: 'nearest' }); }
    else input.removeAttribute('aria-activedescendant');
  };
  const open = () => {
    const q = input.value.trim();
    if (!q && document.activeElement !== input) { close(); return; }
    items = !q && browse ? browse() : suggest(q, state.recipes, get(), 8, state.added);
    const typedNew = placeholderNew && q && !items.some((s) => s.name.toLowerCase() === q.toLowerCase());
    const opts = items.map((s, i) => h('li', { role: 'option', id: `${optionsEl.id}-${i}`, 'aria-selected': 'false', onpointerdown: (e) => { e.preventDefault(); commit(s.name); } },
      h('span', {}, s.name, s.also ? h('span', { class: 'opt-also', text: ` (${s.also})` }) : null),
      s.used ? h('span', { class: 'opt-used', text: `Used in ${s.used} ${s.used === 1 ? 'recipe' : 'recipes'}` })
        : s.added ? h('span', { class: 'opt-used', text: 'Typed in' }) : null));
    if (typedNew) {
      items.push({ name: q });
      opts.push(h('li', { role: 'option', id: `${optionsEl.id}-${opts.length}`, 'aria-selected': 'false', onpointerdown: (e) => { e.preventDefault(); commit(q); } },
        h('span', { class: 'opt-new' }, 'Add ', h('strong', { text: `"${q}"` }))));
    }
    optionsEl.replaceChildren(...opts);
    const show = opts.length > 0 && (q || document.activeElement === input);
    optionsEl.hidden = !show;
    input.setAttribute('aria-expanded', String(show));
    // Enter takes the best suggestion; reaching 'Add "x"' needs the arrow keys or a tap
    active = q && items.length && items[0].name !== q ? 0 : -1;
    if (q && items.length && items[0].name.toLowerCase() === q.toLowerCase()) active = 0;
    // An exact ingredient name some recipe uses ('feta') still becomes a chip on
    // Enter; 'pesto' (in names, but no recipe lists it) stays a search
    const exact = items.length && items[0].used > 0 && items[0].name.toLowerCase() === q.toLowerCase();
    if (preferText && q && !exact && preferText(q)) active = -1;
    highlight();
  };
  input.addEventListener('input', open);
  input.addEventListener('focus', open);
  // A text box drops a pasted list's line breaks, so split it before it lands
  if (split) input.addEventListener('paste', (e) => {
    const text = e.clipboardData && e.clipboardData.getData('text');
    if (!text || !/[,;\n\r\u2022]/.test(text.trim())) return;
    e.preventDefault();
    commit(`${input.value} ${text}`.trim());
  });
  input.addEventListener('blur', () => setTimeout(close, 120));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (optionsEl.hidden) open();
      const n = optionsEl.children.length;
      if (!n) return;
      active = e.key === 'ArrowDown' ? (active + 1) % n : (active <= 0 ? n - 1 : active - 1);
      highlight();
    } else if (e.key === 'Enter' || (e.key === ',' && input.value.trim())) {
      if (!input.value.trim() && active < 0) return;
      e.preventDefault();
      // With nothing highlighted, Enter keeps the words as a search
      if (e.key === 'Enter' && active < 0 && preferText) {
        close();
        if (matchMedia('(pointer: coarse)').matches) { input.blur(); afterPick(); }
        return;
      }
      commit(active >= 0 ? items[active].name : input.value);
    } else if (e.key === 'Escape') {
      if (!optionsEl.hidden) { e.preventDefault(); close(); }
    } else if (e.key === 'Backspace' && !input.value && get().length) {
      set(get().slice(0, -1)); renderTags();
    }
  });
  root.addEventListener('click', (e) => { if (e.target === root || e.target === listEl) input.focus(); });
  renderTags();
  return { renderTags, refresh: open };
}

// Ingredients typed in by hand join a shared list, so they stay in everyone's
// suggestions even when no recipe uses them. A failed save never blocks the search
const ADDED_MAX = 500;
let addedWarned = false;
function rememberIngredients(names) {
  const fresh = [];
  for (const n of names) if (isNewIngredient(n, state.recipes, [...state.added, ...fresh])) fresh.push(n);
  const room = ADDED_MAX - state.added.length;
  if (!fresh.length || room <= 0) return;
  const saving = fresh.slice(0, room);
  state.added = [...state.added, ...saving];
  renderList();
  store.addIngredients(saving).catch((e) => {
    state.added = state.added.filter((n) => !saving.includes(n));
    renderList();
    if (addedWarned) return;
    addedWarned = true;
    toast(e && e.code === 'permission-denied' ? 'Ingredients typed in cannot be saved for everyone yet: the database rules need publishing (see SETUP)' : 'Could not save that ingredient for everyone');
  });
}

// ---------- Search and ingredient finder (one field) ----------
// Focused but empty, the box lists the most used ingredients, then everyone's
// typed-in ones even when unused
function browseIngredients() {
  const key = (n) => n.toLowerCase();
  const chosen = new Set(state.findTags.map(key));
  const top = topTags(state.recipes, 14);
  const seen = new Set(top.map((t) => key(t.name)));
  const hand = state.added.filter((n) => !seen.has(key(n)) && seen.add(key(n))).map((n) => ({ name: n, used: usageCount(state.recipes, n), added: true }));
  return [...top, ...hand].filter((t) => !chosen.has(key(t.name)));
}
// A word in some recipe's name ('pesto', 'bolog') stays a search on Enter
const inRecipeName = (q) => { const k = q.trim().toLowerCase(); return k.length > 1 && state.recipes.some((r) => r.name.toLowerCase().includes(k)); };
const finder = tagInput({
  root: $('[data-combobox=find]'), input: $('#find-input'), listEl: $('#find-tags'), optionsEl: $('#find-options'),
  get: () => state.findTags, set: (v) => { state.findTags = v; state.q = $('#find-input').value; renderList(); },
  placeholderNew: true, closeOnPick: true, split: bulkTerms, browse: browseIngredients, preferText: inRecipeName,
});
function afterPick() { $('#list-count').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
$('#ing-edit').addEventListener('click', ingredientList);
// Opens one of the recipes the sidebar is showing right now, filters and all
$('#random-recipe').addEventListener('click', () => {
  const cards = [...document.querySelectorAll('#list .card')];
  if (!cards.length) { toast('No recipes to pick from'); return; }
  const pick = cards[Math.floor(Math.random() * cards.length)];
  location.hash = pick.getAttribute('href');
  // Bring the picked card into view in the sidebar, where it is now highlighted
  pick.scrollIntoView({ block: 'center', behavior: 'smooth' });
});
// The X in the box clears every chosen ingredient (and any words typed)
$('#find-clear').addEventListener('click', () => {
  $('#find-input').value = '';
  state.findTags = []; state.q = '';
  finder.renderTags();
  renderList();
});

// Paste a list: split on commas, semicolons and new lines, strip amounts and
// prep words ('200g pasta' -> 'Pasta'), use the usual name for known
// ingredients, and skip any already chosen
function bulkTerms(text) {
  const out = [];
  for (const part of String(text || '').split(/[,;\n\r\u2022]+/)) {
    const raw = part.replace(/^\s*[-*\u2022\d.)]+\s+/, '').trim();
    if (!raw) continue;
    const t = guessTag(raw) || raw.slice(0, LIMITS.tag);
    const name = canonicalOf(t) || t;
    if (name && !out.some((x) => x.toLowerCase() === name.toLowerCase())) out.push(name);
  }
  return out;
}
function bulkOpen(open) {
  $('#bulk-box').hidden = !open;
  $('#bulk-toggle').setAttribute('aria-expanded', String(open));
  $('#bulk-toggle').hidden = open;
  if (open) $('#bulk-text').focus();
}
$('#bulk-toggle').addEventListener('click', () => bulkOpen(true));
$('#bulk-cancel').addEventListener('click', () => { $('#bulk-text').value = ''; bulkOpen(false); $('#bulk-toggle').focus(); });
// Add ingredients (in the Edit ingredients panel): new names join everyone's
// typed-in list; ones already known (common, or on a recipe) are skipped
$('#bulk-add').addEventListener('click', () => {
  const terms = bulkTerms($('#bulk-text').value);
  if (!terms.length) return; // nothing typed: nothing to do
  const fresh = [];
  for (const t of terms) if (isNewIngredient(t, state.recipes, [...state.added, ...fresh])) fresh.push(t);
  rememberIngredients(fresh);
  $('#bulk-text').value = '';
  bulkOpen(false);
  $('#bulk-toggle').focus();
  const known = terms.length - fresh.length;
  toast(`Added ${fresh.length} ingredient${fresh.length === 1 ? '' : 's'}${known ? `, ${known} already known` : ''}`);
});

// ---------- Detail ----------
let notesTimer = null, notesPending = null, wakeLock = null;

function renderDetail(id) {
  const r = state.byId.get(id);
  const el = $('#detail');
  el.dataset.id = id;
  if (!r) {
    el.replaceChildren(h('div', { class: 'd-body' }, h('p', { class: 'empty', text: state.recipes.length ? 'That recipe has gone. It may have been deleted.' : 'Loading…' })));
    return;
  }
  el.dataset.cat = r.category || 'Other';
  el.dataset.sig = sig(r);
  servesNow = 0;
  const facts = [
    r.servings ? h('span', { text: `Serves ${r.servings.replace(/^serves\s*/i, '')}` }) : null,
    r.totalTime ? h('span', { text: r.totalTime }) : null,
    r.sourceUrl ? h('a', { href: r.sourceUrl, target: '_blank', rel: 'noopener noreferrer', text: `Original on ${host(r.sourceUrl)}` }) : null,
    ...(r.links || []).map((l) => h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer', text: l.label })),
    h('span', { class: 'd-cat' }, h('span', { class: 'dot' }), r.category || 'Other'),
  ];
  const hasBody = (r.ingredients && r.ingredients.length) || (r.steps && r.steps.length);
  el.replaceChildren(...[
    r.image ? h('div', { class: 'd-hero' }, h('img', { src: r.image, alt: '', referrerpolicy: 'no-referrer', decoding: 'async', onerror: (e) => e.target.parentElement.remove() })) : null,
    h('header', { class: 'd-head' }, h('h1', { class: 'd-name', id: 'd-name', text: r.name }), h('div', { class: 'd-facts' }, facts)),
    h('div', { class: 'd-body' },
      mineBlock(r),
      hasBody ? null : missingBlock(r),
      (r.ingredients && r.ingredients.length) || (r.tags && r.tags.length) ? ingredientsBlock(r) : null,
      r.steps && r.steps.length ? h('section', { class: 'd-section' }, h('h2', { text: 'Method' }),
        h('ol', { class: 'steps', id: 'd-steps' }, r.steps.map((s, i) => h('li', {},
          h('label', {}, h('input', { type: 'checkbox', id: `step-${i}`, 'aria-label': `Step ${i + 1} done` }), h('span', { dataset: { raw: s }, text: convertText(s, state.units) })))))) : null),
    h('div', { class: 'd-actions' },
      h('a', { class: 'btn', href: `#/edit/${encodeURIComponent(r.id)}`, text: 'Edit' }),
      'wakeLock' in navigator ? h('button', { type: 'button', class: 'btn wake', 'aria-pressed': 'false', onclick: toggleWake, text: 'Keep screen on' }) : null,
      r.image ? null : h('button', { type: 'button', class: 'btn', text: 'Find a photo', onclick: (e) => photoInto(r, e.currentTarget) }),
      h('button', { type: 'button', class: 'btn btn-danger', onclick: () => confirmDelete(r), text: 'Delete' })),
  ].filter(Boolean));
}

const sig = (r) => JSON.stringify([r.name, r.category, r.image, r.ingredients, r.steps, r.tags, r.servings, r.totalTime, r.sourceUrl, r.links]);
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return 'the web'; } };

function mineBlock(r) {
  const save = (fields, label) => store.update(r.id, fields).then(() => label && savedNote(label)).catch(saveFailed);
  const cooked = h('button', { type: 'button', class: 'toggle', id: 'd-cooked', 'aria-pressed': String(!!r.cooked),
    onclick: (e) => { const v = e.currentTarget.getAttribute('aria-pressed') !== 'true'; e.currentTarget.setAttribute('aria-pressed', String(v)); save({ cooked: v }); } },
  icon('check'), 'Cooked');

  const stars = h('fieldset', { class: 'stars', id: 'd-stars' }, h('legend', { class: 'visually-hidden', text: 'Rating' }));
  for (let n = 5; n >= 1; n--) {
    const inp = h('input', { type: 'radio', name: 'rating', value: String(n), id: `star-${n}`, checked: (r.rating || 0) === n,
      onchange: () => save({ rating: n }) });
    // Click the current star again to clear the rating
    const lab = h('label', { for: `star-${n}`, title: `${n} out of 5` }, icon('star'), h('span', { class: 'visually-hidden', text: `${n} star${n > 1 ? 's' : ''}` }));
    lab.addEventListener('click', (e) => { if (inp.checked) { e.preventDefault(); inp.checked = false; save({ rating: 0 }); } });
    stars.append(inp, lab);
  }
  const again = h('label', { class: 'again-check' },
    h('input', { type: 'checkbox', id: 'd-again', checked: r.makeAgain === 'yes', onchange: (e) => save({ makeAgain: e.target.checked ? 'yes' : '' }) }),
    'Make again');

  const notes = h('textarea', { id: 'd-notes', rows: '3', maxlength: String(LIMITS.notes), placeholder: 'Tweaks, swaps, who liked it…' });
  notes.value = r.notes || '';
  notes.addEventListener('input', () => {
    notesPending = { id: r.id, value: notes.value };
    $('#d-save').textContent = 'Saving…';
    clearTimeout(notesTimer);
    notesTimer = setTimeout(flushNotes, 800);
  });
  notes.addEventListener('blur', flushNotes);

  return h('section', { class: 'd-mine', 'aria-label': 'Your notes' },
    h('div', { class: 'mine-row' }, cooked, h('div', { class: 'stars-wrap' }, h('span', { class: 'label', text: 'Rating' }), stars), again),
    h('label', {}, h('span', { class: 'label', text: 'Notes' }), notes, h('div', { class: 'save-state', id: 'd-save', 'aria-live': 'polite' })));
}

function flushNotes() {
  clearTimeout(notesTimer);
  if (!notesPending) return;
  const { id, value } = notesPending;
  notesPending = null;
  store.update(id, { notes: value.slice(0, LIMITS.notes) }).then(() => savedNote('Notes saved')).catch(saveFailed);
}
addEventListener('pagehide', flushNotes);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushNotes(); else if (wakeLock === 'wanted') requestWake(); });

function savedNote(text) { const s = $('#d-save'); if (s) s.textContent = text; }
function saveFailed(e) { toast(`Not saved: ${e && e.code === 'permission-denied' ? 'your account cannot edit' : 'check your connection'}`); }

// How many the ingredients are shown for, while this recipe is open. Starts at
// the recipe's own number; never saved
let servesNow = 0;
// With a serving count, servesNow is people; without one it is a multiplier
const servesFactor = (r) => { const b = baseServings(r.servings); return !servesNow ? 1 : b ? servesNow / b : servesNow; };
const timesText = (x) => `\u00d7${Math.floor(x) || ''}${x % 1 ? '\u00bd' : ''}`;

// Recipes with no serving count (most from the spreadsheet) scale by a
// multiplier instead, half to four times, so every recipe gets a slider
function timesControl() {
  servesNow = 1;
  const out = h('output', { class: 'serves-n', for: 'd-serves', text: timesText(1) });
  const reset = h('button', { type: 'button', class: 'link-btn', hidden: true, text: 'Back to \u00d71' });
  const range = h('input', { type: 'range', id: 'd-serves', min: '1', max: '8', step: '1', value: '2', 'aria-label': 'Amount, times the recipe' });
  const set = (halves) => {
    servesNow = halves / 2; range.value = String(halves); out.textContent = timesText(servesNow);
    range.setAttribute('aria-valuetext', `${servesNow} times`);
    reset.hidden = halves === 2;
    applyUnits();
  };
  range.addEventListener('input', () => set(+range.value));
  reset.addEventListener('click', () => set(2));
  return h('div', { class: 'serves' }, h('span', { class: 'label' }, 'Amount ', out), range, reset);
}

function servesControl(r) {
  const base = baseServings(r.servings);
  // Nothing to scale when no line has an amount (lists of names only)
  if (!base) return (r.ingredients || []).some((l) => /\d/.test(l)) ? timesControl() : null;
  servesNow = base;
  const word = /^\s*makes\b/i.test(r.servings) ? 'Makes' : 'Serves';
  const out = h('output', { class: 'serves-n', for: 'd-serves', text: String(base) });
  const reset = h('button', { type: 'button', class: 'link-btn', hidden: true, text: `Back to ${base}` });
  const range = h('input', { type: 'range', id: 'd-serves', min: '1', max: String(Math.max(10, base)), step: '1', value: String(base),
    'aria-label': `${word}, number of people` });
  const set = (n) => {
    servesNow = n; range.value = String(n); out.textContent = String(n);
    range.setAttribute('aria-valuetext', `${word} ${n}`);
    reset.hidden = n === base;
    applyUnits();
  };
  range.addEventListener('input', () => set(+range.value));
  reset.addEventListener('click', () => set(base));
  return h('div', { class: 'serves' }, h('span', { class: 'label' }, `${word} `, out), range, reset);
}

function ingredientsBlock(r) {
  const unitSel = h('select', { 'aria-label': 'Units', onchange: (e) => { state.units = e.target.value; localStorage.setItem('units', state.units); applyUnits(); } },
    [['as', 'As written'], ['metric', 'Metric'], ['us', 'US cups']].map(([v, l]) => h('option', { value: v, selected: state.units === v, text: l })));
  // Recipes saved with only their main ingredients show those as the list
  const lines = r.ingredients && r.ingredients.length ? r.ingredients : r.tags || [];
  return h('section', { class: 'd-section' },
    h('h2', {}, 'Ingredients', lines.length ? h('span', { class: 'units' }, unitSel) : null),
    lines.length ? servesControl(r) : null,
    lines.length ? h('ul', { class: 'ingredients', id: 'd-ingredients' }, lines.map((line, i) => h('li', {},
      h('label', {}, h('input', { type: 'checkbox', id: `ing-${i}` }), h('span', { dataset: { raw: line, scale: '1' }, text: convertText(line, state.units) }))))) : null);
}

function applyUnits() {
  const r = state.byId.get($('#detail').dataset.id);
  const f = r ? servesFactor(r) : 1;
  for (const s of document.querySelectorAll('#detail [data-raw]')) s.textContent = convertText(s.dataset.scale ? scaleText(s.dataset.raw, f) : s.dataset.raw, state.units);
}

function missingBlock(r) {
  const fetchable = FETCHABLE(r.sourceUrl);
  return h('div', { class: 'd-missing' },
    h('p', { text: fetchable ? 'Only the ingredients are saved. Fetch the method from the link, or add it by hand.' : 'Only the ingredients are saved. Add the method when you next make it.' }),
    h('div', { class: 'pick-list' },
      fetchable ? h('button', { type: 'button', class: 'btn btn-primary', onclick: (e) => fetchInto(r, e.currentTarget), text: 'Fetch from link' }) : null,
      h('a', { class: 'btn', href: `#/edit/${encodeURIComponent(r.id)}`, text: 'Add by hand' })));
}

async function fetchInto(r, btn) {
  btn.disabled = true; btn.textContent = 'Fetching…';
  try {
    const out = await fillRecipe(r);
    toast(out.details ? (out.photo ? 'Recipe and photo fetched' : 'Recipe fetched') : out.photo ? `${out.error} Found a photo though` : out.error);
    if (!out.details) { btn.disabled = false; btn.textContent = 'Fetch from link'; }
  } catch (e) {
    toast(e.message);
    btn.disabled = false; btn.textContent = 'Fetch from link';
  }
}

async function photoInto(r, btn) {
  btn.disabled = true; btn.textContent = 'Looking…';
  try {
    const p = await findPhoto(r.name);
    if (!p) { toast('No matching photo found'); btn.disabled = false; btn.textContent = 'Find a photo'; return; }
    await store.update(r.id, { image: p.image, links: withCredit(r.links, p.credit) });
    toast('Photo added. The credit is under the title');
  } catch (e) { toast(e.message); btn.disabled = false; btn.textContent = 'Find a photo'; }
}

// Openly licensed photos need a credit; it goes in the recipe's links
function withCredit(links, credit) {
  const list = Array.isArray(links) ? links.filter((l) => !/^Photo: /.test(l.label)) : [];
  return credit && list.length < LIMITS.links ? [...list, { label: credit.label, url: credit.url }] : list;
}

const FETCHABLE = (u) => !!u && !/instagram\.com|facebook\.com|tiktok\.com/i.test(u);
const needsDetails = (r) => !(r.steps && r.steps.length);

// One recipe: fetch its details from its link if they are missing, keep the
// page's photo, otherwise search for an openly licensed one. Never replaces
// anything already filled in. Returns what changed, for the caller to report
async function fillRecipe(r, { pace } = {}) {
  const out = { details: false, photo: false, error: '' };
  const patch = {};
  let image = r.image || '';
  let links = r.links || [];
  if (needsDetails(r) && FETCHABLE(r.sourceUrl)) {
    try {
      const res = await scrape(r.sourceUrl);
      const best = pickByName(res.recipes, r.name);
      const c = cleanRecipe({ ...r, ...best, name: r.name, tags: r.tags && r.tags.length ? r.tags : guessTags(best.ingredients) });
      Object.assign(patch, { ingredients: c.ingredients, steps: c.steps, servings: r.servings || c.servings, totalTime: r.totalTime || c.totalTime, tags: c.tags });
      if (!image && c.image) image = c.image;
      out.details = true;
    } catch (e) {
      out.error = e.message;
      if (!image && e.image) image = e.image; // no recipe on the page, but it had a photo
    }
    if (pace) await pace();
  }
  if (!image) {
    try {
      const p = await findPhoto(r.name);
      if (p) { image = p.image; links = withCredit(links, p.credit); }
    } catch (e) { if (!out.error) out.error = e.message; out.busy = !!e.busy; }
    if (pace) await pace();
  }
  if (image && image !== r.image) { patch.image = image; out.photo = true; }
  if (links !== (r.links || [])) patch.links = links;
  if (Object.keys(patch).length) await store.update(r.id, patch);
  return out;
}

// Remote change while the recipe is open: update controls in place so a
// half-typed note is never wiped, and rebuild only if the recipe text changed
function patchDetail() {
  const id = state.route.id, r = state.byId.get(id), el = $('#detail');
  if (!r || el.dataset.id !== id || el.dataset.sig !== sig(r) || !$('#d-cooked')) { renderDetail(id); return; }
  $('#d-cooked').setAttribute('aria-pressed', String(!!r.cooked));
  for (const i of document.querySelectorAll('#d-stars input')) i.checked = +i.value === (r.rating || 0);
  $('#d-again').checked = r.makeAgain === 'yes';
  const n = $('#d-notes');
  if (n && document.activeElement !== n && !notesPending && n.value !== (r.notes || '')) n.value = r.notes || '';
}

async function requestWake() {
  try { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { if (wakeLock !== 'wanted') updateWakeBtn(false); }); updateWakeBtn(true); } catch { updateWakeBtn(false); }
}
function toggleWake() {
  if (wakeLock && wakeLock !== 'wanted') { const l = wakeLock; wakeLock = null; l.release(); updateWakeBtn(false); } else requestWake();
}
function releaseWake() { if (wakeLock && wakeLock !== 'wanted') wakeLock.release(); wakeLock = null; }
function updateWakeBtn(on) { const b = $('.wake'); if (b) { b.setAttribute('aria-pressed', String(on)); b.textContent = on ? 'Screen stays on' : 'Keep screen on'; } }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && wakeLock && wakeLock !== 'wanted') wakeLock = 'wanted'; });

// ---------- Delete with undo ----------
function confirmDelete(r) {
  const dlg = $('#confirm');
  $('#confirm-text').textContent = `"${r.name}" will be removed for everyone.`;
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', async () => {
    const choice = dlg.returnValue;
    dlg.returnValue = '';
    if (choice !== 'delete') return;
    const { id, createdAt, updatedAt, updatedBy, ...data } = r;
    try {
      await store.remove(id);
      location.hash = '#/';
      toast(`Deleted "${r.name}"`, { label: 'Undo', run: () => store.create(id, cleanRecipe(data)).then(() => toast('Restored')).catch(saveFailed) });
    } catch (e) { saveFailed(e); }
  }, { once: true });
}

// ---------- Add / edit form ----------
function renderForm(id) {
  const editing = id ? state.byId.get(id) : null;
  if (id && !editing) { $('#form-view').replaceChildren(h('p', { class: 'empty', text: state.recipes.length ? 'That recipe has gone.' : 'Loading…' })); return; }
  // A new recipe starts in the tag being browsed, else 'Other' (listed last)
  const r = editing || cleanRecipe({ category: state.cat || 'Other' });
  const cats = [...new Set([...catList().map((x) => x.name).filter((n) => n !== 'Other'), 'Other'])];

  const field = (label, control, help) => h('label', {}, h('span', { class: 'label', text: label }), control, help ? h('div', { class: 'field-help', text: help }) : null);
  const name = h('input', { type: 'text', name: 'name', required: true, maxlength: String(LIMITS.name), value: r.name, autocomplete: 'off' });
  const cat = h('select', { name: 'category' }, cats.map((c) => h('option', { value: c, selected: c === (r.category || 'Other'), text: c })));
  const ingredients = h('textarea', { name: 'ingredients', rows: '8', placeholder: '250g cherry tomatoes\n2 garlic cloves\n…' });
  // One list: recipes saved with only their main ingredients start from those
  ingredients.value = (r.ingredients && r.ingredients.length ? r.ingredients : r.tags || []).join('\n');
  const steps = h('textarea', { name: 'steps', rows: '8', placeholder: 'Heat the oven to 200C.\nRoast the tomatoes for 20 minutes.\n…' });
  steps.value = (r.steps || []).join('\n');
  const servings = h('input', { type: 'text', name: 'servings', maxlength: '60', value: r.servings, placeholder: '4' });
  const time = h('input', { type: 'text', name: 'totalTime', maxlength: '60', value: r.totalTime, placeholder: '45 min' });
  const source = h('input', { type: 'url', name: 'sourceUrl', value: r.sourceUrl, placeholder: 'https://…', inputmode: 'url' });
  let image = r.image || '';
  let links = r.links || [];

  // URL import
  const fetchUrl = h('input', { type: 'url', id: 'fetch-url', placeholder: 'Paste a recipe link', inputmode: 'url', autocomplete: 'off', value: editing ? '' : '' });
  const fetchMsg = h('div', { class: 'field-error', 'aria-live': 'polite' });
  const choose = h('div', { class: 'pick-list' });
  const fill = (x) => {
    if (x.name) name.value = x.name;
    ingredients.value = (x.ingredients || []).join('\n');
    steps.value = (x.steps || []).join('\n');
    servings.value = x.servings || '';
    time.value = x.totalTime || '';
    image = x.image || image;
    fetchMsg.textContent = '';
    choose.replaceChildren();
    toast('Recipe filled in. Check it, then save');
    if (!image) lookForPhoto(x.name || name.value);
  };
  // No photo on the page: try an openly licensed one, quietly
  const lookForPhoto = async (q) => {
    try {
      const p = q && await findPhoto(q);
      if (p && !image) { image = p.image; links = withCredit(links, p.credit); fetchMsg.textContent = 'Found a photo for it too.'; }
    } catch { /* optional */ }
  };
  const fetchBtn = h('button', { type: 'button', class: 'btn btn-primary', text: 'Fetch', onclick: async () => {
    const url = safeUrl(fetchUrl.value);
    if (!url) { fetchMsg.textContent = 'Paste a full link starting with https://'; fetchUrl.focus(); return; }
    fetchBtn.disabled = true; fetchBtn.textContent = 'Fetching…'; fetchMsg.textContent = '';
    try {
      const res = await scrape(url);
      source.value = res.sourceUrl || url;
      if (res.recipes.length > 1) {
        fetchMsg.textContent = 'That page has more than one recipe. Pick one:';
        choose.replaceChildren(...res.recipes.map((x) => h('button', { type: 'button', class: 'chip', onclick: () => fill(x), text: x.name || 'Untitled' })));
      } else fill(res.recipes[0]);
    } catch (e) {
      fetchMsg.textContent = e.message;
      if (!source.value) source.value = url;
      if (e.image && !image) image = e.image;
    } finally { fetchBtn.disabled = false; fetchBtn.textContent = 'Fetch'; }
  } });
  fetchUrl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); fetchBtn.click(); } });

  const errorEl = h('p', { class: 'field-error', role: 'alert' });
  const form = h('form', { class: 'rform', novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    if (!name.value.trim()) { errorEl.textContent = 'Give the recipe a name.'; name.focus(); return; }
    if (source.value && !safeUrl(source.value)) { errorEl.textContent = 'The link must start with https:// or http://'; source.focus(); return; }
    // The ingredient list is the only field: the short names that power
    // 'What can I make?' and the cards are worked out from it
    const lines = ingredients.value.split('\n').map((s) => s.trim()).filter(Boolean);
    const data = cleanRecipe({ ...(editing || {}), name: name.value, category: cat.value, tags: guessTags(lines), ingredients: ingredients.value, steps: steps.value, servings: servings.value, totalTime: time.value, sourceUrl: source.value, image, links });
    const saveBtn = e.submitter || form.querySelector('[type=submit]');
    saveBtn.disabled = true;
    try {
      let rid = editing && editing.id;
      if (editing) {
        await store.update(rid, { name: data.name, category: data.category, tags: data.tags, ingredients: data.ingredients, steps: data.steps, servings: data.servings, totalTime: data.totalTime, sourceUrl: data.sourceUrl, image: data.image, links: data.links });
      } else {
        rid = store.newId();
        await store.create(rid, data);
      }
      toast(editing ? 'Changes saved' : 'Recipe added');
      formGuard = null;
      location.replace(`#/r/${encodeURIComponent(rid)}`);
    } catch (err) { saveFailed(err); saveBtn.disabled = false; }
  } },
  h('h1', { text: editing ? 'Edit recipe' : 'Add a recipe' }),
  editing ? null : h('div', { class: 'fetch-box' },
    h('label', { class: 'label', for: 'fetch-url', text: 'From a link' }),
    h('div', { class: 'fetch-row' }, fetchUrl, fetchBtn),
    h('div', { class: 'field-help', text: 'Keeps the ingredients and method, drops the life story. Some sites, Instagram included, block this.' }),
    fetchMsg, choose),
  field('Name', name),
  h('div', { class: 'grid-2' }, field('Tag', cat), field('Link', source)),
  field('Ingredients', ingredients, 'One per line, with amounts.'),
  field('Method', steps, 'One per line.'),
  h('div', { class: 'grid-2' }, field('Serves', servings), field('Time', time)),
  errorEl,
  h('div', { class: 'form-actions' },
    h('button', { type: 'submit', class: 'btn btn-primary', text: 'Save' }),
    h('button', { type: 'button', class: 'btn btn-quiet', text: 'Cancel', onclick: () => { formGuard = null; goBack(); } })));
  $('#form-view').replaceChildren(form);
  // Changed means any field differs from how it opened, typed or fetched
  const snap = () => [...form.querySelectorAll('input, textarea, select')].filter((el) => el.id !== 'fetch-url').map((el) => el.value).join('\u0001');
  const opened = snap();
  formGuard = () => form.isConnected && snap() !== opened;
  if (!editing && !matchMedia('(pointer: coarse)').matches) fetchUrl.focus();
}

function guessTags(lines) {
  const out = [];
  for (const l of lines || []) {
    const t = guessTag(l);
    if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out;
}

function pickByName(list, name) {
  const want = new Set((name || '').toLowerCase().match(/[a-z]{3,}/g) || []);
  let best = list[0], score = -1;
  for (const r of list) {
    const s = ((r.name || '').toLowerCase().match(/[a-z]{3,}/g) || []).filter((w) => want.has(w)).length;
    if (s > score) { best = r; score = s; }
  }
  return best;
}

async function scrape(url) {
  let res;
  try {
    res = await fetch(SCRAPE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await store.idToken()}` },
      body: JSON.stringify({ url }),
    });
  } catch { throw new Error('Could not reach the recipe fetcher. Check your connection.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !Array.isArray(data.recipes) || !data.recipes.length) {
    const err = new Error(data.error || 'No recipe found on that page. Add it by hand instead.');
    err.image = typeof data.image === 'string' && data.image.startsWith('https://') ? data.image : '';
    err.busy = res.status === 429;
    throw err;
  }
  // The Worker tidies these too; doing it here as well covers an older deployed Worker
  const tidy = (v) => (Array.isArray(v) ? v.map((x) => tidyLine(String(x))).filter(Boolean) : []);
  data.recipes = data.recipes.map((r) => ({ ...r, ingredients: tidy(r.ingredients), steps: tidy(r.steps), servings: tidyServings(r.servings) }));
  return data;
}

// Photo search goes straight from the browser to Openverse: its anonymous
// limit (100 a minute, 1,000 a day) is then this household's own, whereas the
// Worker shares Cloudflare's outbound addresses, which Openverse throttles
async function findPhoto(name) {
  const api = photoSearchUrl(String(name || '').slice(0, 120));
  if (!api) return null;
  let res;
  try {
    res = await fetch(api, { headers: { Accept: 'application/json' }, referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(10000) });
  } catch { throw new Error('Could not reach the photo search. Check your connection.'); }
  if (!res.ok) { const e = new Error(res.status === 429 ? 'Photo search is busy. Try again later' : 'Photo search did not answer'); e.busy = res.status === 429; throw e; }
  return pickPhoto(await res.json().catch(() => ({})), name);
}

// ---------- Admin (shown to admins only; the rules enforce it) ----------
const when = (t) => {
  const ms = t && (t.toMillis ? t.toMillis() : t);
  return ms ? new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
};
const FB_CONSOLE = `https://console.firebase.google.com/project/${firebaseConfig.projectId}`;
const outLink = (href, text) => h('a', { class: 'btn', href, target: '_blank', rel: 'noopener noreferrer', text });

// Destructive admin actions take two clicks: the first arms the button for a few seconds
function armedButton(label, run) {
  let armed = false, timer;
  const b = h('button', { type: 'button', class: 'btn', text: label, onclick: async () => {
    if (!armed) {
      armed = true; b.textContent = `Confirm ${label.toLowerCase()}`; b.classList.add('btn-danger');
      timer = setTimeout(() => { armed = false; b.textContent = label; b.classList.remove('btn-danger'); }, 4000);
      return;
    }
    clearTimeout(timer); b.disabled = true;
    try { await run(); } catch (e) { toast(`Did not work: ${(e && e.code) || 'check your connection'}`); b.disabled = false; }
  } });
  return b;
}

// Invites sent this session, so a list refresh keeps showing 'Invite sent'
const invited = new Set();
// Edit turns the row into a small form. Your own email and an admin's stay fixed:
// a new email is a new allowed doc, and the admin flag is set only in the console
function editPersonButton(a, me) {
  return h('button', { type: 'button', class: 'btn', text: 'Edit', onclick: (e) => {
    const li = e.currentTarget.closest('.person');
    const fixed = a.id === me || a.admin === true;
    const email = h('input', { type: 'email', value: a.id, autocomplete: 'off', inputmode: 'email', disabled: fixed, 'aria-label': 'Email' });
    const name = h('input', { type: 'text', value: a.name || '', maxlength: 80, autocomplete: 'off', placeholder: 'Name', 'aria-label': 'Name' });
    const err = h('p', { class: 'field-error', role: 'alert' });
    const form = h('form', { class: 'add-person edit-person', novalidate: true, onsubmit: async (ev) => {
      ev.preventDefault();
      err.textContent = '';
      const em = email.value.trim().toLowerCase();
      if (!EMAIL_RE.test(em)) { err.textContent = 'Enter a full email address.'; return; }
      if (em !== a.id && state.people.allowed.some((x) => x.id === em)) { err.textContent = 'That address already has access.'; return; }
      const save = form.querySelector('[type=submit]'); save.disabled = true;
      try {
        await store.updatePerson(a.id, em, name.value.trim());
        toast(em === a.id ? 'Saved' : `Moved access to ${em}`);
        renderPeople();
      } catch (x) {
        err.textContent = x && x.code === 'permission-denied' ? 'Not saved: the database rules need publishing (see SETUP).' : `Not saved (${(x && x.code) || 'check your connection'}).`;
        save.disabled = false;
      }
    } },
    email, name,
    h('div', { class: 'person-actions' },
      h('button', { type: 'submit', class: 'btn btn-primary', text: 'Save' }),
      h('button', { type: 'button', class: 'btn', text: 'Cancel', onclick: renderPeople })));
    li.replaceChildren(form, err);
    name.focus();
  } });
}

function inviteButton(email) {
  const b = h('button', { type: 'button', class: 'btn', text: invited.has(email) ? 'Invite sent' : 'Invite', disabled: invited.has(email),
    title: 'Email them a sign-in link', onclick: async () => {
      b.disabled = true; b.textContent = 'Sending\u2026';
      try {
        await store.sendInvite(email);
        invited.add(email);
        b.textContent = 'Invite sent';
        toast(`Sign-in link sent to ${email}`);
      } catch (e) {
        b.disabled = false; b.textContent = 'Invite';
        toast(e && e.code === 'auth/quota-exceeded' ? 'Too many sign-in emails today. Try again tomorrow' : `Could not send (${(e && e.code) || 'check your connection'})`);
      }
    } });
  return b;
}

function renderAdmin() {
  const err = h('p', { class: 'field-error', role: 'alert' });
  const email = h('input', { type: 'email', autocomplete: 'off', inputmode: 'email', placeholder: 'name@example.com', required: true });
  const name = h('input', { type: 'text', autocomplete: 'off', placeholder: 'Optional', maxlength: 80 });
  const addForm = h('form', { class: 'add-person', novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    err.textContent = '';
    const em = email.value.trim().toLowerCase();
    if (!EMAIL_RE.test(em)) { err.textContent = 'Enter a full email address.'; return; }
    if (state.people.allowed.some((a) => a.id === em)) { err.textContent = 'They already have access.'; return; }
    const btn = addForm.querySelector('button'); btn.disabled = true;
    try {
      await store.addPerson(em, name.value.trim());
      email.value = ''; name.value = '';
      toast(`Added ${em}`);
    } catch (x) { err.textContent = `Could not add them (${(x && x.code) || 'check your connection'}).`; }
    finally { btn.disabled = false; }
  } },
  h('label', {}, h('span', { class: 'label', text: 'Email' }), email),
  h('label', {}, h('span', { class: 'label', text: 'Name' }), name),
  h('button', { type: 'submit', class: 'btn btn-primary', text: 'Add' }));

  const checkOut = h('span', { class: 'check-result', role: 'status' });

  // Three cards: people, the recipes themselves, and the services behind them
  const sub = (text, id) => h('h3', { class: 'admin-sub', text, id });
  // No back arrow: the header's tabs and title already leave the page
  $('#admin-view').replaceChildren(h('div', { class: 'admin' },
    h('h1', { text: 'Admin' }),
    h('section', { class: 'admin-section', id: 'ap-suggest-s', hidden: true },
      h('h2', { id: 'ap-suggest-h' }),
      h('p', { class: 'hint', text: 'From the Suggest button in the header. Done clears one for everyone.' }),
      h('ul', { class: 'people', id: 'ap-suggest' })),
    h('section', { class: 'admin-section' },
      h('h2', { text: 'People' }),
      h('div', { class: 'admin-group waiting', id: 'ap-pending-s', hidden: true }, sub('', 'ap-pending-h'), h('ul', { class: 'people', id: 'ap-pending' })),
      h('div', { class: 'admin-group' }, sub('', 'ap-allowed-h'), h('ul', { class: 'people', id: 'ap-allowed' })),
      h('details', { class: 'admin-group admin-more', id: 'ap-blocked-s', hidden: true },
        h('summary', { id: 'ap-blocked-h' }),
        h('p', { class: 'hint', text: 'They cannot sign in or ask again until you unblock them.' }), h('ul', { class: 'people', id: 'ap-blocked' })),
      h('div', { class: 'admin-group' }, sub('Add someone'), addForm, err,
        h('p', { class: 'hint', text: 'Google accounts sign in with Google; anyone else gets a link by email, or press Invite to send one. The free plan sends 5 sign-in emails a day in all.' }))),
    h('section', { class: 'admin-section' },
      h('h2', { text: 'Recipe box' }),
      h('div', { class: 'stats', id: 'ap-stats' }),
      h('div', { class: 'admin-group' }, sub('Fill in missing'),
        h('p', { class: 'hint', id: 'fill-counts' }),
        h('div', { class: 'link-list' },
          h('button', { type: 'button', class: 'btn btn-primary', id: 'fill-btn', onclick: toggleFillAll }),
          h('span', { class: 'check-result', id: 'fill-status', role: 'status' })),
        h('details', { class: 'fill-failed', id: 'fill-failed', hidden: true }, h('summary', { id: 'fill-failed-sum' }), h('ul', { id: 'fill-failed-list' }))),
      h('div', { class: 'admin-group' }, sub('Backup'),
        h('div', { class: 'link-list' },
          h('button', { type: 'button', class: 'btn', text: 'Export backup', onclick: exportBackup }),
          h('label', { class: 'btn file-btn' }, 'Import recipes',
            h('input', { type: 'file', accept: 'application/json,.json', class: 'visually-hidden', onchange: (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importBackup(f); } }))),
        h('p', { class: 'hint', text: 'One JSON file with every recipe, note and rating. Importing only adds recipes that are not here yet.' }))),
    h('section', { class: 'admin-section' },
      h('h2', { text: 'Behind the scenes' }),
      h('div', { class: 'link-list' },
        outLink(`${FB_CONSOLE}/authentication/users`, 'Sign-ins'),
        outLink(`${FB_CONSOLE}/firestore/databases/-default-/data`, 'Database'),
        outLink(`${FB_CONSOLE}/firestore/databases/-default-/security/rules`, 'Access rules'),
        outLink(`${FB_CONSOLE}/usage`, 'Usage'),
        outLink('https://dash.cloudflare.com/', 'Cloudflare'),
        outLink('https://github.com/pjcc/recipes', 'Code')),
      h('div', { class: 'link-list' }, h('button', { type: 'button', class: 'btn', text: 'Check the recipe fetcher', onclick: () => checkFetcher(checkOut) }), checkOut),
      h('p', { class: 'hint', text: 'The Cloudflare Worker behind \u2018Add from a link\u2019 and Fill in missing: 20 pages a minute each.' }))));
  renderPeople();
  renderSuggestions();
  renderAdminStats();
  renderFill();
}

// ---- Fill in missing: one pass over every recipe lacking a method or a photo.
// Runs in this tab with your own sign-in, so the rules apply as usual. Paced at
// one fetcher call every 3.2 s to stay under its 20-a-minute limit
let fill = null; // { stop, done, total, details, photos, failed: [{id, name, why}] }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fillQueue = () => state.recipes.filter((r) => (needsDetails(r) && FETCHABLE(r.sourceUrl)) || !r.image);

function renderFill() {
  const counts = $('#fill-counts');
  if (!counts) return;
  const rs = state.recipes;
  const fetchable = rs.filter((r) => needsDetails(r) && FETCHABLE(r.sourceUrl)).length;
  const unfetchable = rs.filter((r) => needsDetails(r) && !FETCHABLE(r.sourceUrl)).length;
  const noPhoto = rs.filter((r) => !r.image).length;
  const calls = fetchable + noPhoto;
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  counts.textContent = calls
    ? `${plural(fetchable, 'method')} to fetch from recipe links and ${plural(noPhoto, 'photo')} to find. About ${Math.max(1, Math.ceil(calls * 3.4 / 60))} min with this tab open; nothing already there is replaced.`
    : 'Every recipe with a usable link has its method and a photo.';
  if (unfetchable) counts.textContent += ` ${plural(unfetchable, 'recipe')} without a usable link (an Instagram post or none) need${unfetchable === 1 ? 's' : ''} the method adding by hand.`;
  const btn = $('#fill-btn');
  btn.textContent = fill && !fill.finished ? 'Stop' : 'Fetch all missing';
  btn.disabled = !fill && !fillQueue().length;
  const st = $('#fill-status');
  st.textContent = !fill ? (fillQueue().length ? '' : 'Nothing to fill in')
    : `${fill.finished ? (fill.stop ? 'Stopped' : 'Done') : `Working: ${fill.done} of ${fill.total}`} \u00b7 ${fill.details} method${fill.details === 1 ? '' : 's'}, ${fill.photos} photo${fill.photos === 1 ? '' : 's'}${fill.note ? ` \u00b7 ${fill.note}` : ''}`;
  const failed = fill ? fill.failed : [];
  $('#fill-failed').hidden = !failed.length;
  $('#fill-failed-sum').textContent = `${failed.length} could not be filled in`;
  $('#fill-failed-list').replaceChildren(...failed.map((f) => h('li', {}, h('a', { href: `#/r/${encodeURIComponent(f.id)}`, text: f.name }), h('span', { class: 'person-meta', text: ` \u00b7 ${f.why}` }))));
}

async function toggleFillAll() {
  if (fill && !fill.finished) { fill.stop = true; fill.note = 'stopping after this one'; renderFill(); return; }
  const queue = fillQueue().map((r) => r.id);
  fill = { stop: false, finished: false, done: 0, total: queue.length, details: 0, photos: 0, failed: [], note: '' };
  renderFill();
  const pace = () => sleep(3200);
  for (let i = 0; i < queue.length && !fill.stop; i++) {
    const r = state.byId.get(queue[i]);
    if (r) {
      try {
        const out = await fillRecipe(r, { pace });
        if (out.busy && !r._retried) { r._retried = true; fill.note = 'photo search is busy, waiting a minute'; renderFill(); await sleep(60000); i--; continue; }
        if (out.details) fill.details++;
        if (out.photo) fill.photos++;
        const left = state.byId.get(r.id) || r;
        const stillMissing = (needsDetails(left) && FETCHABLE(left.sourceUrl) && !out.details) || (!left.image && !out.photo);
        if (stillMissing) fill.failed.push({ id: r.id, name: r.name, why: out.error || (!out.photo ? 'no matching photo found' : 'nothing found') });
        fill.note = '';
      } catch (e) {
        if (e.busy && !r._retried) { r._retried = true; fill.note = 'busy, waiting a minute'; renderFill(); await sleep(60000); i--; continue; }
        fill.failed.push({ id: r.id, name: r.name, why: e.message || 'failed' });
      }
    }
    fill.done = i + 1;
    renderFill();
  }
  fill.finished = true;
  fill.note = '';
  renderFill();
  toast(`Filled in ${fill.details} method${fill.details === 1 ? '' : 's'} and ${fill.photos} photo${fill.photos === 1 ? '' : 's'}`);
}

// Also called as recipes load, so opening #/admin directly does not show zeros
function renderAdminStats() {
  const box = $('#ap-stats');
  if (!box) return;
  const rs = state.recipes;
  const full = rs.filter((r) => r.ingredients.length && r.steps.length).length;
  const stat = (n, label) => h('div', { class: 'stat' }, h('b', { text: String(n) }), h('span', { text: label }));
  box.replaceChildren(stat(rs.length, 'recipes'), stat(rs.filter((r) => r.cooked).length, 'cooked'), stat(rs.filter((r) => r.rating).length, 'rated'),
    stat(full, 'with full method'));
}

function renderPeople() {
  if (!$('#ap-allowed')) return;
  const me = state.user.email.toLowerCase();
  const { allowed, requests } = state.people;
  const pending = requests.filter((r) => r.status === 'pending');
  const blocked = requests.filter((r) => r.status === 'blocked');
  const row = (email, name, meta, actions, pill) => h('li', { class: 'person' },
    h('div', { class: 'person-who' },
      h('div', { class: 'person-email' }, email, pill ? h('span', { class: 'pill', text: pill }) : null),
      h('div', { class: 'person-meta', text: [name, meta].filter(Boolean).join(' \u00b7 ') })),
    h('div', { class: 'person-actions' }, actions));

  $('#ap-pending-s').hidden = !pending.length;
  $('#ap-pending-h').textContent = `Waiting for approval (${pending.length})`;
  $('#ap-pending').replaceChildren(...pending.map((r) => row(r.id, r.name, `asked ${when(r.createdAt)}`, [
    h('button', { type: 'button', class: 'btn btn-primary', text: 'Approve', onclick: (e) => { e.currentTarget.disabled = true; store.addPerson(r.id, r.name).then(() => toast(`Approved ${r.id}`), () => toast('Could not approve. Try again')); } }),
    armedButton('Block', () => store.block(r.id, r.name)),
  ])));

  const sorted = [...allowed].sort((a, b) => (b.admin === true) - (a.admin === true) || a.id.localeCompare(b.id));
  $('#ap-allowed-h').textContent = `Has access (${allowed.length})`;
  $('#ap-allowed').replaceChildren(...sorted.map((a) => row(a.id, a.name,
    a.addedBy ? `added by ${a.addedBy === me ? 'you' : a.addedBy}${a.addedAt ? ` on ${when(a.addedAt)}` : ''}` : '',
    [editPersonButton(a, me), ...(a.id === me ? [] : [inviteButton(a.id), armedButton('Remove', () => store.removePerson(a.id)), armedButton('Block', () => store.block(a.id, a.name))])],
    a.id === me ? 'You' : a.admin === true ? 'Admin' : '')));

  $('#ap-blocked-s').hidden = !blocked.length;
  $('#ap-blocked-h').textContent = `Blocked (${blocked.length})`;
  $('#ap-blocked').replaceChildren(...blocked.map((r) => row(r.id, r.name, r.decidedAt ? `blocked ${when(r.decidedAt)}` : '',
    [armedButton('Unblock', () => store.unblock(r.id))])));
}

async function checkFetcher(out) {
  out.textContent = 'Checking\u2026';
  try {
    const res = await fetch(SCRAPE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await store.idToken()}` },
      body: JSON.stringify({ url: 'https://example.com/' }),
    });
    out.textContent = res.status === 422 ? 'Working: it accepted your sign-in and fetched a test page'
      : res.status === 401 ? 'It answered, but refused your sign-in'
      : res.status === 429 ? 'Working, but busy: try again in a minute'
      : `Unexpected answer (${res.status})`;
  } catch { out.textContent = 'Not reachable from here'; }
}

// ---------- Menu: export / import / sign out ----------
$('#menu-btn').addEventListener('click', () => { $('#menu').showModal(); $('#menu').focus(); });
$('#signin-btn').addEventListener('click', async () => {
  $('#signin-error').textContent = '';
  try { await store.signIn(); } catch (e) {
    if (e && (e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request')) return;
    $('#signin-error').textContent = e && e.code === 'auth/popup-blocked' ? 'Your browser blocked the sign-in window. Allow pop-ups for this site and try again.' : `Sign-in did not work (${(e && e.code) || 'unknown error'}). Try again.`;
  }
});
$('#denied-signout').addEventListener('click', () => store.signOut());

const EMAIL_RE = /^[^@\s/]+@[^@\s/]+\.[^@\s/]+$/;
$('#email-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('#email-input').value.trim().toLowerCase();
  // currentTarget is null once the handler has awaited, so hold the form now
  const form = e.currentTarget;
  const btn = form.querySelector('button');
  $('#signin-error').textContent = '';
  if (!EMAIL_RE.test(email)) { $('#signin-error').textContent = 'Enter a full email address.'; return; }
  btn.disabled = true;
  try {
    await store.sendLink(email);
    form.hidden = true;
    $('#email-sent').hidden = false;
    $('#email-sent').textContent = IOS && STANDALONE
      ? `Sign-in link sent to ${email}. Not there in a minute or two? Check your spam or junk folder.`
      : `Sign-in link sent to ${email}. Open it on this device. Not there in a minute or two? Check your spam or junk folder.`;
  } catch (err) {
    $('#signin-error').textContent = err && err.code === 'auth/quota-exceeded'
      ? 'Too many sign-in emails today. Try again tomorrow, or use Google.'
      : `Could not send the link (${(err && err.code) || 'unknown error'}).`;
  } finally { btn.disabled = false; }
});
// Outlook can wrap links in its Safe Links redirect: the real link is in ?url=
function unwrapLink(text) {
  let url = text.trim();
  try {
    const u = new URL(url);
    if (/safelinks\.protection\.outlook\.com$/.test(u.hostname) && u.searchParams.get('url')) url = u.searchParams.get('url');
  } catch { /* not a URL: isLink says no */ }
  return url;
}

async function signInWithPasted(text) {
  const err = $('#paste-error');
  err.textContent = '';
  const url = unwrapLink(text);
  if (!store.isLink(url)) { err.textContent = 'That is not a sign-in link. Copy the link from the email and try again.'; return; }
  const email = (localStorage.getItem(LINK_EMAIL_KEY) || $('#email-input').value).trim().toLowerCase();
  if (!EMAIL_RE.test(email)) { err.textContent = 'Type your email address in the box above, then paste the link again.'; $('#email-input').focus(); return; }
  try {
    await store.finishLink(email, url);
  } catch (e) {
    const used = e && (e.code === 'auth/invalid-action-code' || e.code === 'auth/expired-action-code');
    err.textContent = used ? 'That link has expired or was already used. Send a new one and paste that.'
      : e && e.code === 'auth/invalid-email' ? `That link was not sent to ${email}. Type the right address above and paste it again.`
      : `Sign-in did not work (${(e && e.code) || 'unknown error'}).`;
  }
}

$('#paste-btn').addEventListener('click', async () => {
  let text = '';
  try { text = await navigator.clipboard.readText(); } catch { /* not allowed: fall back to the box */ }
  if (text) { $('#paste-form').hidden = true; await signInWithPasted(text); return; }
  // No clipboard access: let them paste into a box by hand
  $('#paste-form').hidden = false;
  $('#paste-input').focus();
});
$('#paste-form').addEventListener('submit', (e) => { e.preventDefault(); signInWithPasted($('#paste-input').value); });

$('#copy-link-btn').addEventListener('click', async () => {
  const btn = $('#copy-link-btn');
  try {
    await navigator.clipboard.writeText(location.href);
    btn.textContent = 'Copied. Now open Recipes from your home screen';
  } catch {
    btn.textContent = 'Could not copy. Press and hold the link in the email and choose Copy Link';
  }
});

$('#confirm-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('#confirm-input').value.trim().toLowerCase();
  $('#confirm-error').textContent = '';
  if (!EMAIL_RE.test(email)) { $('#confirm-error').textContent = 'Enter a full email address.'; return; }
  await finishLink(email);
});
$('#request-btn').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    await store.requestAccess(state.user.email, state.user.displayName || '');
    showDenied(state.user.email);
  } catch { toast('Could not send the request. Try again'); btn.disabled = false; }
});
$('#signout-btn').addEventListener('click', () => { flushNotes(); store.signOut(); });

function exportBackup() {
  const recipes = state.recipes.map(({ id, createdAt, updatedAt, updatedBy, ...rest }) => ({ id, ...cleanRecipe(rest) }));
  const blob = new Blob([JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), recipes, inspiration: state.inspiration }, null, 1)], { type: 'application/json' });
  const a = h('a', { download: `recipes-${new Date().toISOString().slice(0, 10)}.json` });
  a.href = URL.createObjectURL(blob);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importBackup(file) {
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error('That file is too big to be a recipe export.');
    const json = JSON.parse(await file.text());
    const incoming = Array.isArray(json) ? json : json.recipes;
    if (!Array.isArray(incoming)) throw new Error('That file has no recipes in it.');
    const items = [];
    let skipped = 0;
    const seen = new Set(state.byId.keys());
    for (const raw of incoming.slice(0, 2000)) {
      const data = cleanRecipe(raw || {});
      if (!data.name) { skipped++; continue; }
      const id = validId(raw.id) ? raw.id : slug(data.name);
      // Never overwrite: existing recipes keep their notes and ratings
      if (seen.has(id)) { skipped++; continue; }
      seen.add(id);
      items.push({ id, data });
    }
    const insp = Array.isArray(json.inspiration) ? json.inspiration.map((s) => String(s).slice(0, 200)).filter(Boolean) : [];
    await store.importMany(items, insp);
    toast(`Imported ${items.length} recipe${items.length === 1 ? '' : 's'}${skipped ? `, skipped ${skipped} already here` : ''}`);
  } catch (err) {
    toast(err instanceof SyntaxError ? 'That file is not valid JSON.' : (err.message || 'Import failed'));
  }
}

// The spreadsheet's list of where recipes come from, as links where the name is
// one we know or an @handle (Instagram)
const KNOWN_SOURCES = [
  [/riverford/i, 'https://www.riverford.co.uk/recipes'], [/waitrose/i, 'https://www.waitrose.com/ecom/recipes'],
  [/foodgawker/i, 'https://foodgawker.com/'], [/bbc good food/i, 'https://www.bbcgoodfood.com/recipes'],
  [/ocado/i, 'https://www.ocado.com/webshop/recipes'], [/tesco/i, 'https://realfood.tesco.com/'],
];
function sourceHref(s) {
  const t = String(s).trim();
  const handle = /^@([A-Za-z0-9._]{1,30})$/.exec(t);
  if (handle) return `https://www.instagram.com/${handle[1]}/`;
  if (/^https?:\/\//i.test(t)) return safeUrl(t);
  const k = KNOWN_SOURCES.find(([re]) => re.test(t));
  return k ? k[1] : '';
}
const recipesText = (n) => `${n} recipe${n === 1 ? '' : 's'}`;
const outItem = (text, href, n) => h('li', {}, href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer', text }) : h('span', { text }),
  n ? h('span', { class: 'n', text: recipesText(n) }) : null);
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

// One list, most used first: the go-to places saved with the recipe box (the
// spreadsheet's list) and every website a recipe links to. A website that is a
// go-to place counts towards it rather than appearing twice
let sitesAll = false;
function renderInspiration() {
  const counts = new Map();
  for (const r of state.recipes) {
    if (!FETCHABLE(r.sourceUrl)) continue;
    const host = hostOf(r.sourceUrl);
    if (host) counts.set(host, (counts.get(host) || 0) + 1);
  }
  const claimed = new Set();
  const rows = state.inspiration.map((s, i) => {
    const href = sourceHref(s);
    const host = href && !/instagram\.com$/.test(hostOf(href)) ? hostOf(href) : '';
    let n = 0;
    if (host) for (const [k, c] of counts) if (k === host || k.endsWith(`.${host}`)) { n += c; claimed.add(k); }
    return { text: s, href, n, i };
  });
  for (const [host, n] of counts) if (!claimed.has(host)) rows.push({ text: host, href: `https://${host}/`, n, i: Infinity });
  // Ties: saved places in their saved order, then websites A to Z
  rows.sort((a, b) => b.n - a.n || a.i - b.i || a.text.localeCompare(b.text));
  const SHOW = 8;
  const items = rows.map((r, i) => { const li = outItem(r.text, r.href, r.n); li.hidden = i >= SHOW && !sitesAll; return li; });
  const more = rows.length > SHOW && !sitesAll
    ? h('li', { class: 'source-more' }, h('button', { type: 'button', class: 'link-btn', text: `Show all ${rows.length}`, onclick: () => { sitesAll = true; renderInspiration(); } }))
    : null;
  $('#inspiration-list').replaceChildren(...items, ...(more ? [more] : []));
  $('#inspiration').hidden = !rows.length;
}

// Light dismiss for the menu where closedby is not supported (Safari)
if (!('closedBy' in HTMLDialogElement.prototype)) {
  const dlg = $('#menu');
  const outside = (e) => { const r = dlg.getBoundingClientRect(); return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom; };
  let down = false;
  dlg.addEventListener('pointerdown', (e) => { down = outside(e); });
  dlg.addEventListener('pointerup', (e) => { if (down && outside(e)) dlg.close(); });
}

boot();
