// Recipes app. Vanilla ES modules, no build.
// Security: every piece of recipe data reaches the page through textContent or
// a checked attribute (see h()), never innerHTML. URLs pass safeUrl() first.
import { firebaseConfig, SCRAPE_URL } from './config.js';
import { cleanRecipe, safeUrl, slug, validId, searchRecipes, recipeUses, suggest, topTags, LIMITS } from './lib.js';
import { convertText } from './units.js';
import { guessTag } from './worker/src/parse.js';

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
  q: '', cat: '', status: new Set(),
  sort: localStorage.getItem('sort') || 'az',
  units: localStorage.getItem('units') || 'as',
  findTags: [],
  route: { name: 'list' },
  pane1: 'list',
};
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
    async isApproved(email) {
      try { return (await F.getDoc(F.doc(db, 'allowed', email.toLowerCase()))).exists(); } catch { return false; }
    },
    subscribe(cb, onError) {
      F.onSnapshot(col, (snap) => cb(snap.docs.map((d) => ({ id: d.id, ...d.data() }))), onError);
      F.onSnapshot(F.doc(db, 'meta', 'inspiration'), (d) => { state.inspiration = (d.exists() && d.data().items) || []; renderInspiration(); }, () => {});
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
    async isApproved() { return true; },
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
      save();
    },
    async update(id, fields) { Object.assign(data.recipes[id], fields, { updatedAt: Date.now() }); save(); },
    async create(id, d) { data.recipes[id] = { id, ...d, updatedAt: Date.now() }; save(); },
    newId() { return Math.random().toString(36).slice(2, 12); },
    async remove(id) { delete data.recipes[id]; save(); },
    async importMany(items) { for (const { id, data: d } of items) data.recipes[id] = { id, ...d, updatedAt: Date.now() }; save(); },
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

  store.onUser(async (user) => {
    state.user = user;
    if (!user) { body.dataset.state = 'signin'; return; }
    if (!(await store.isApproved(user.email))) {
      $('#denied-email').textContent = user.email;
      body.dataset.state = 'denied';
      return;
    }
    $('#menu-btn').textContent = (user.displayName || user.email).trim()[0] || '?';
    $('#menu-email').textContent = user.email;
    body.dataset.state = 'app';
    store.subscribe(onRecipes, (err) => {
      if (err && err.code === 'permission-denied') { $('#denied-email').textContent = user.email; body.dataset.state = 'denied'; }
      else toast('Lost connection to the recipe box. Changes will sync when it is back');
    });
    route();
  });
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
  renderFind();
  if (state.route.name === 'detail') patchDetail();
}

// ---------- Router ----------
const decode = (s) => { try { return decodeURIComponent(s); } catch { return ''; } };
function parseHash() {
  const p = location.hash.replace(/^#\/?/, '').split('/');
  if (p[0] === 'r' && p[1]) return { name: 'detail', id: decode(p[1]) };
  if (p[0] === 'edit' && p[1]) return { name: 'form', id: decode(p[1]) };
  if (p[0] === 'add') return { name: 'form' };
  if (p[0] === 'find') return { name: 'find' };
  return { name: 'list' };
}

let lastHash = '';
function route() {
  if (body.dataset.state !== 'app') return;
  flushNotes();
  releaseWake();
  const prev = state.route;
  const r = parseHash();
  state.route = r;
  if (r.name === 'list' || r.name === 'find') state.pane1 = r.name;
  body.dataset.pane1 = state.pane1;
  body.dataset.pane2 = r.name === 'detail' ? 'detail' : r.name === 'form' ? 'form' : 'none';
  for (const a of document.querySelectorAll('.tabs a')) {
    const tab = a.dataset.tab;
    const current = tab === 'add' ? r.name === 'form' && !r.id : (r.name === 'list' || r.name === 'find') ? tab === r.name : tab === state.pane1 && r.name === 'detail';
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

function goBack() {
  if (history.length > 1 && lastHash) history.back(); else location.hash = state.pane1 === 'find' ? '#/find' : '#/';
}

// ---------- List view ----------
function renderCats() {
  const counts = new Map();
  for (const r of state.recipes) counts.set(r.category || 'Added', (counts.get(r.category || 'Added') || 0) + 1);
  const box = $('#cat-chips');
  const chip = (value, label, n) => h('button', {
    type: 'button', class: 'chip', 'aria-pressed': String(state.cat === value), dataset: value ? { cat: value } : {},
    onclick: () => { state.cat = state.cat === value ? '' : value; renderCats(); renderList(); },
  }, value ? h('span', { class: 'dot' }) : null, label, h('span', { class: 'n', text: String(n) }));
  box.replaceChildren(chip('', 'All', state.recipes.length), ...[...counts].map(([c, n]) => chip(c, c, n)));
}

function card(r, extra) {
  const thumb = r.image
    ? h('img', { class: 'thumb', src: r.image, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer', width: 56, height: 56, onerror: (e) => e.target.replaceWith(h('span', { class: 'thumb', 'aria-hidden': 'true', text: r.name[0] })) })
    : h('span', { class: 'thumb', 'aria-hidden': 'true', text: r.name[0] });
  const meta = [
    r.cooked ? h('span', { class: 'stamp' }, icon('check'), 'Cooked') : null,
    r.rating ? h('span', { class: 'stars-mini', 'aria-label': `${r.rating} out of 5`, text: '★'.repeat(r.rating) }) : null,
    r.makeAgain === 'yes' ? h('span', { text: 'Make again' }) : null,
    extra || h('span', { class: 'card-tags', text: (r.tags || []).slice(0, 4).join(', ') }),
  ];
  return h('li', {}, h('a', { class: 'card', href: `#/r/${encodeURIComponent(r.id)}`, dataset: { cat: r.category || 'Added', id: r.id } },
    thumb, h('div', {}, h('div', { class: 'card-name', text: r.name }), h('div', { class: 'card-meta' }, meta))));
}

function filteredList() {
  let list = searchRecipes(state.recipes, state.q);
  if (state.cat) list = list.filter((r) => (r.category || 'Added') === state.cat);
  if (state.status.has('cooked')) list = list.filter((r) => r.cooked);
  if (state.status.has('untried')) list = list.filter((r) => !r.cooked);
  if (state.status.has('again')) list = list.filter((r) => r.makeAgain === 'yes');
  const time = (r) => (r.updatedAt && (r.updatedAt.toMillis ? r.updatedAt.toMillis() : r.updatedAt)) || 0;
  if (state.sort === 'rating') list = [...list].sort((a, b) => (b.rating || 0) - (a.rating || 0) || a.name.localeCompare(b.name));
  if (state.sort === 'recent') list = [...list].sort((a, b) => time(b) - time(a));
  return list;
}

function renderList() {
  const list = filteredList();
  $('#list-count').textContent = `${list.length} of ${state.recipes.length} recipes`;
  const ul = $('#list');
  if (!list.length) {
    ul.replaceChildren(h('li', { class: 'empty' },
      state.recipes.length ? h('p', { text: 'Nothing matches. Clear a filter or try another word.' }) : h('p', { text: 'The recipe box is empty. Import the starter recipes from the account menu, or add one.' }),
      h('a', { class: 'btn btn-primary', href: '#/add', text: 'Add a recipe' })));
    return;
  }
  ul.replaceChildren(...list.map((r) => card(r)));
  markCurrentCard();
}

function markCurrentCard() {
  for (const a of document.querySelectorAll('.card[aria-current]')) a.removeAttribute('aria-current');
  if (state.route.name === 'detail') for (const a of document.querySelectorAll(`.card[data-id="${CSS.escape(state.route.id)}"]`)) a.setAttribute('aria-current', 'true');
}

let qTimer;
$('#q').addEventListener('input', (e) => { clearTimeout(qTimer); qTimer = setTimeout(() => { state.q = e.target.value; renderList(); }, 120); });
$('#status-chips').addEventListener('click', (e) => {
  const b = e.target.closest('[data-status]');
  if (!b) return;
  const s = b.dataset.status;
  if (state.status.has(s)) state.status.delete(s); else {
    state.status.add(s);
    if (s === 'cooked') state.status.delete('untried');
    if (s === 'untried') state.status.delete('cooked');
  }
  for (const c of e.currentTarget.children) c.setAttribute('aria-pressed', String(state.status.has(c.dataset.status)));
  renderList();
});
$('#sort').value = state.sort;
$('#sort').addEventListener('change', (e) => { state.sort = e.target.value; localStorage.setItem('sort', state.sort); renderList(); });

// ---------- Ingredient combobox (shared by finder and form) ----------
function tagInput({ root, input, listEl, optionsEl, get, set, placeholderNew = true }) {
  let active = -1, items = [];
  const close = () => { optionsEl.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); active = -1; };
  const commit = (name) => {
    name = String(name || '').trim().slice(0, LIMITS.tag);
    if (!name) return;
    const cur = get();
    if (!cur.some((t) => t.toLowerCase() === name.toLowerCase()) && cur.length < LIMITS.tags) set([...cur, name]);
    input.value = '';
    renderTags();
    open();
  };
  const renderTags = () => {
    listEl.replaceChildren(...get().map((t) => h('li', { class: 'tag-chip' }, t,
      h('button', { type: 'button', 'aria-label': `Remove ${t}`, text: '×', onclick: () => { set(get().filter((x) => x !== t)); renderTags(); input.focus(); } }))));
  };
  const highlight = () => {
    [...optionsEl.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === active)));
    if (active >= 0) { input.setAttribute('aria-activedescendant', optionsEl.children[active].id); optionsEl.children[active].scrollIntoView({ block: 'nearest' }); }
    else input.removeAttribute('aria-activedescendant');
  };
  const open = () => {
    const q = input.value.trim();
    if (!q && document.activeElement !== input) { close(); return; }
    items = suggest(q, state.recipes, get(), 8);
    const typedNew = placeholderNew && q && !items.some((s) => s.name.toLowerCase() === q.toLowerCase());
    const opts = items.map((s, i) => h('li', { role: 'option', id: `${optionsEl.id}-${i}`, 'aria-selected': 'false', onpointerdown: (e) => { e.preventDefault(); commit(s.name); } },
      h('span', {}, s.name, s.also ? h('span', { class: 'opt-also', text: ` (${s.also})` }) : null),
      s.used ? h('span', { class: 'opt-used', text: `Used in ${s.used} ${s.used === 1 ? 'recipe' : 'recipes'}` }) : null));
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
    highlight();
  };
  input.addEventListener('input', open);
  input.addEventListener('focus', open);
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

// ---------- Finder ----------
const finder = tagInput({
  root: $('[data-combobox=find]'), input: $('#find-input'), listEl: $('#find-tags'), optionsEl: $('#find-options'),
  get: () => state.findTags, set: (v) => { state.findTags = v; renderFind(); }, placeholderNew: true,
});

function renderFind() {
  const quick = topTags(state.recipes, 14).filter((t) => !state.findTags.some((x) => x.toLowerCase() === t.name.toLowerCase()));
  $('#find-quick').replaceChildren(...quick.map((t) => h('button', {
    type: 'button', class: 'chip', onclick: () => { state.findTags = [...state.findTags, t.name]; finder.renderTags(); renderFind(); },
  }, t.name, h('span', { class: 'n', text: String(t.used) }))));
  const chosen = state.findTags;
  const ul = $('#find-list');
  if (!chosen.length) {
    $('#find-count').textContent = '';
    ul.replaceChildren(h('li', { class: 'empty' }, h('p', { text: 'Add an ingredient, or tap one of the common ones above.' })));
    return;
  }
  const results = state.recipes.map((r) => {
    const hits = chosen.filter((t) => recipeUses(r, t));
    const needs = (r.tags || []).filter((t) => !chosen.some((c) => recipeUses({ tags: [t] }, c)));
    return { r, hits, needs };
  }).filter((x) => x.hits.length)
    .sort((a, b) => b.hits.length - a.hits.length || a.needs.length - b.needs.length || (b.r.rating || 0) - (a.r.rating || 0));
  $('#find-count').textContent = `${results.length} ${results.length === 1 ? 'recipe uses' : 'recipes use'} ${chosen.length === 1 ? 'it' : 'some of these'}`;
  ul.replaceChildren(...(results.length ? results.map(({ r, hits, needs }) => card(r, h('span', {},
    h('span', { class: 'match', text: chosen.length > 1 ? `Uses ${hits.length} of ${chosen.length}` : 'Uses it' }),
    needs.length ? ` · also needs ${needs.slice(0, 3).join(', ')}${needs.length > 3 ? '…' : ''}` : ''))) : [h('li', { class: 'empty' }, h('p', { text: 'No recipe uses that yet.' }))]));
  markCurrentCard();
}

// ---------- Detail ----------
let notesTimer = null, notesPending = null, wakeLock = null;

function renderDetail(id) {
  const r = state.byId.get(id);
  const el = $('#detail');
  el.dataset.id = id;
  if (!r) {
    el.replaceChildren(h('div', { class: 'd-top' }, backBtn()), h('div', { class: 'd-body' }, h('p', { class: 'empty', text: state.recipes.length ? 'That recipe has gone. It may have been deleted.' : 'Loading…' })));
    return;
  }
  el.dataset.cat = r.category || 'Added';
  el.dataset.sig = sig(r);
  const facts = [
    r.servings ? h('span', { text: `Serves ${r.servings.replace(/^serves\s*/i, '')}` }) : null,
    r.totalTime ? h('span', { text: r.totalTime }) : null,
    r.sourceUrl ? h('a', { href: r.sourceUrl, target: '_blank', rel: 'noopener noreferrer', text: `Original on ${host(r.sourceUrl)}` }) : null,
    ...(r.links || []).map((l) => h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer', text: l.label })),
  ];
  const hasBody = (r.ingredients && r.ingredients.length) || (r.steps && r.steps.length);
  el.replaceChildren(
    h('div', { class: 'd-top' }, backBtn(), h('span', { class: 'd-cat' }, h('span', { class: 'dot' }), r.category || 'Added')),
    r.image ? h('div', { class: 'd-hero' }, h('img', { src: r.image, alt: '', referrerpolicy: 'no-referrer', decoding: 'async', onerror: (e) => e.target.parentElement.remove() })) : null,
    h('header', { class: 'd-head' }, h('h1', { class: 'd-name', id: 'd-name', text: r.name }), h('div', { class: 'd-facts' }, facts)),
    h('div', { class: 'd-body' },
      mineBlock(r),
      hasBody ? null : missingBlock(r),
      (r.ingredients && r.ingredients.length) || (r.tags && r.tags.length) ? ingredientsBlock(r) : null,
      r.steps && r.steps.length ? h('section', { class: 'd-section' }, h('h2', { text: 'Method' }),
        h('ol', { class: 'steps', id: 'd-steps' }, r.steps.map((s) => h('li', {}, h('span', { dataset: { raw: s }, text: convertText(s, state.units) }))))) : null),
    h('div', { class: 'd-actions' },
      h('a', { class: 'btn', href: `#/edit/${encodeURIComponent(r.id)}`, text: 'Edit recipe' }),
      'wakeLock' in navigator ? h('button', { type: 'button', class: 'btn wake', 'aria-pressed': 'false', onclick: toggleWake, text: 'Keep screen on' }) : null,
      h('button', { type: 'button', class: 'btn btn-danger', onclick: () => confirmDelete(r), text: 'Delete' })),
  );
}

const sig = (r) => JSON.stringify([r.name, r.category, r.image, r.ingredients, r.steps, r.tags, r.servings, r.totalTime, r.sourceUrl, r.links]);
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return 'the web'; } };
const backBtn = () => h('button', { type: 'button', class: 'icon-btn back-btn', 'aria-label': 'Back to list', onclick: goBack }, icon('back'));

function mineBlock(r) {
  const save = (fields, label) => store.update(r.id, fields).then(() => label && savedNote(label)).catch(saveFailed);
  const cooked = h('button', { type: 'button', class: 'toggle', id: 'd-cooked', 'aria-pressed': String(!!r.cooked),
    onclick: (e) => { const v = e.currentTarget.getAttribute('aria-pressed') !== 'true'; e.currentTarget.setAttribute('aria-pressed', String(v)); save({ cooked: v }); } },
  icon('check'), 'Cooked it');

  const stars = h('fieldset', { class: 'stars', id: 'd-stars' }, h('legend', { class: 'visually-hidden', text: 'Rating' }));
  for (let n = 5; n >= 1; n--) {
    const inp = h('input', { type: 'radio', name: 'rating', value: String(n), id: `star-${n}`, checked: (r.rating || 0) === n,
      onchange: () => save({ rating: n }) });
    // Click the current star again to clear the rating
    const lab = h('label', { for: `star-${n}`, title: `${n} out of 5` }, icon('star'), h('span', { class: 'visually-hidden', text: `${n} star${n > 1 ? 's' : ''}` }));
    lab.addEventListener('click', (e) => { if (inp.checked) { e.preventDefault(); inp.checked = false; save({ rating: 0 }); } });
    stars.append(inp, lab);
  }
  const again = h('fieldset', { class: 'seg-wrap', id: 'd-again' }, h('legend', { class: 'label', text: 'Make again?' }),
    h('div', { class: 'segmented' }, [['yes', 'Yes'], ['maybe', 'Maybe'], ['no', 'No']].map(([v, l]) => h('label', {},
      h('input', { type: 'radio', name: 'again', value: v, checked: r.makeAgain === v, onchange: () => save({ makeAgain: v }) }), l))));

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
    h('div', { class: 'mine-row' }, cooked, h('div', { class: 'stars-wrap' }, h('span', { class: 'label', text: 'Rating' }), stars)),
    again,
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

function ingredientsBlock(r) {
  const unitSel = h('select', { 'aria-label': 'Units', onchange: (e) => { state.units = e.target.value; localStorage.setItem('units', state.units); applyUnits(); } },
    [['as', 'As written'], ['metric', 'Metric'], ['us', 'US cups']].map(([v, l]) => h('option', { value: v, selected: state.units === v, text: l })));
  const lines = r.ingredients || [];
  return h('section', { class: 'd-section' },
    h('h2', {}, 'Ingredients', lines.length ? h('span', { class: 'units' }, unitSel) : null),
    lines.length ? h('ul', { class: 'ingredients', id: 'd-ingredients' }, lines.map((line, i) => h('li', {},
      h('label', {}, h('input', { type: 'checkbox', id: `ing-${i}` }), h('span', { dataset: { raw: line }, text: convertText(line, state.units) }))))) : null,
    r.tags && r.tags.length ? h('div', { class: 'tag-row', 'aria-label': 'Main ingredients' }, r.tags.map((t) => h('span', { class: 'tag', text: t }))) : null);
}

function applyUnits() {
  for (const s of document.querySelectorAll('#detail [data-raw]')) s.textContent = convertText(s.dataset.raw, state.units);
}

function missingBlock(r) {
  const fetchable = r.sourceUrl && !/instagram\.com|facebook\.com|tiktok\.com/i.test(r.sourceUrl);
  return h('div', { class: 'd-missing' },
    h('p', { text: fetchable ? 'Only the main ingredients are saved for this one. Fetch the full recipe from its link, or add it by hand.' : 'Only the main ingredients are saved for this one. Add the full recipe by hand when you next make it.' }),
    h('div', { class: 'pick-list' },
      fetchable ? h('button', { type: 'button', class: 'btn btn-primary', onclick: (e) => fetchInto(r, e.currentTarget), text: 'Fetch recipe from link' }) : null,
      h('a', { class: 'btn', href: `#/edit/${encodeURIComponent(r.id)}`, text: 'Add by hand' })));
}

async function fetchInto(r, btn) {
  btn.disabled = true; btn.textContent = 'Fetching…';
  try {
    const res = await scrape(r.sourceUrl);
    const best = pickByName(res.recipes, r.name);
    const c = cleanRecipe({ ...r, ...best, name: r.name, tags: r.tags && r.tags.length ? r.tags : guessTags(best.ingredients) });
    await store.update(r.id, { ingredients: c.ingredients, steps: c.steps, servings: c.servings, totalTime: c.totalTime, image: c.image || r.image || '', tags: c.tags });
    toast('Recipe fetched');
  } catch (e) {
    toast(e.message);
    btn.disabled = false; btn.textContent = 'Fetch recipe from link';
  }
}

// Remote change while the recipe is open: update controls in place so a
// half-typed note is never wiped, and rebuild only if the recipe text changed
function patchDetail() {
  const id = state.route.id, r = state.byId.get(id), el = $('#detail');
  if (!r || el.dataset.id !== id || el.dataset.sig !== sig(r) || !$('#d-cooked')) { renderDetail(id); return; }
  $('#d-cooked').setAttribute('aria-pressed', String(!!r.cooked));
  for (const i of document.querySelectorAll('#d-stars input')) i.checked = +i.value === (r.rating || 0);
  for (const i of document.querySelectorAll('#d-again input')) i.checked = i.value === r.makeAgain;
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
      location.hash = state.pane1 === 'find' ? '#/find' : '#/';
      toast(`Deleted "${r.name}"`, { label: 'Undo', run: () => store.create(id, cleanRecipe(data)).then(() => toast('Restored')).catch(saveFailed) });
    } catch (e) { saveFailed(e); }
  }, { once: true });
}

// ---------- Add / edit form ----------
let formTags = [];
function renderForm(id) {
  const editing = id ? state.byId.get(id) : null;
  if (id && !editing) { $('#form-view').replaceChildren(h('p', { class: 'empty', text: state.recipes.length ? 'That recipe has gone.' : 'Loading…' })); return; }
  const r = editing || cleanRecipe({ category: 'Added' });
  formTags = [...(r.tags || [])];
  const cats = [...new Set(['Added', ...state.recipes.map((x) => x.category || 'Added')])];

  const field = (label, control, help) => h('label', {}, h('span', { class: 'label', text: label }), control, help ? h('div', { class: 'field-help', text: help }) : null);
  const name = h('input', { type: 'text', name: 'name', required: true, maxlength: String(LIMITS.name), value: r.name, autocomplete: 'off' });
  const cat = h('select', { name: 'category' }, cats.map((c) => h('option', { value: c, selected: c === (r.category || 'Added'), text: c })));
  const ingredients = h('textarea', { name: 'ingredients', rows: '8', placeholder: '250g cherry tomatoes\n2 garlic cloves\n…' });
  ingredients.value = (r.ingredients || []).join('\n');
  const steps = h('textarea', { name: 'steps', rows: '8', placeholder: 'Heat the oven to 200C.\nRoast the tomatoes for 20 minutes.\n…' });
  steps.value = (r.steps || []).join('\n');
  const servings = h('input', { type: 'text', name: 'servings', maxlength: '60', value: r.servings, placeholder: '4' });
  const time = h('input', { type: 'text', name: 'totalTime', maxlength: '60', value: r.totalTime, placeholder: '45 min' });
  const source = h('input', { type: 'url', name: 'sourceUrl', value: r.sourceUrl, placeholder: 'https://…', inputmode: 'url' });
  let image = r.image || '';

  const tagRoot = h('div', { class: 'tag-input' });
  const tagList = h('ul', { class: 'tag-list', 'aria-label': 'Main ingredients' });
  const tagInp = h('input', { type: 'text', id: 'form-tag-input', placeholder: 'Add a main ingredient', role: 'combobox', 'aria-expanded': 'false', 'aria-autocomplete': 'list', 'aria-controls': 'form-tag-options', autocomplete: 'off', enterkeyhint: 'done' });
  const tagOpts = h('ul', { class: 'options', id: 'form-tag-options', role: 'listbox', 'aria-label': 'Ingredient suggestions', hidden: true });
  tagRoot.append(tagList, tagInp, tagOpts);
  const suggestions = h('div', { class: 'pick-list', 'aria-label': 'Suggested from the ingredient list' });
  const tags = tagInput({ root: tagRoot, input: tagInp, listEl: tagList, optionsEl: tagOpts, get: () => formTags, set: (v) => { formTags = v; showSuggestions(); } });
  const showSuggestions = () => {
    const s = guessTags(ingredients.value.split('\n')).filter((t) => !recipeUses({ tags: formTags }, t)).slice(0, 10);
    suggestions.replaceChildren(...(s.length ? [h('span', { class: 'field-help', text: 'From your ingredients:' })] : []),
      ...s.map((t) => h('button', { type: 'button', class: 'chip', onclick: () => { formTags = [...formTags, t]; tags.renderTags(); showSuggestions(); } }, `+ ${t}`)));
  };
  ingredients.addEventListener('change', showSuggestions);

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
    if (!formTags.length) { formTags = guessTags(x.ingredients || []).slice(0, 6); tags.renderTags(); }
    showSuggestions();
    fetchMsg.textContent = '';
    choose.replaceChildren();
    toast('Recipe filled in. Check it, then save');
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
    } finally { fetchBtn.disabled = false; fetchBtn.textContent = 'Fetch'; }
  } });
  fetchUrl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); fetchBtn.click(); } });

  const errorEl = h('p', { class: 'field-error', role: 'alert' });
  const form = h('form', { class: 'rform', novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    if (!name.value.trim()) { errorEl.textContent = 'Give the recipe a name.'; name.focus(); return; }
    if (source.value && !safeUrl(source.value)) { errorEl.textContent = 'The link must start with https:// or http://'; source.focus(); return; }
    const data = cleanRecipe({ ...(editing || {}), name: name.value, category: cat.value, tags: formTags, ingredients: ingredients.value, steps: steps.value, servings: servings.value, totalTime: time.value, sourceUrl: source.value, image });
    const saveBtn = e.submitter || form.querySelector('[type=submit]');
    saveBtn.disabled = true;
    try {
      let rid = editing && editing.id;
      if (editing) {
        await store.update(rid, { name: data.name, category: data.category, tags: data.tags, ingredients: data.ingredients, steps: data.steps, servings: data.servings, totalTime: data.totalTime, sourceUrl: data.sourceUrl, image: data.image });
      } else {
        rid = store.newId();
        await store.create(rid, data);
      }
      toast(editing ? 'Changes saved' : 'Recipe added');
      location.replace(`#/r/${encodeURIComponent(rid)}`);
    } catch (err) { saveFailed(err); saveBtn.disabled = false; }
  } },
  h('div', { class: 'd-top' }, backBtn()),
  h('h1', { text: editing ? 'Edit recipe' : 'Add a recipe' }),
  editing ? null : h('div', { class: 'fetch-box' },
    h('label', { class: 'label', for: 'fetch-url', text: 'From a link' }),
    h('div', { class: 'fetch-row' }, fetchUrl, fetchBtn),
    h('div', { class: 'field-help', text: 'Keeps the ingredients and steps, drops the life story. Some sites (and Instagram) block this; fill the form in by hand instead.' }),
    fetchMsg, choose),
  field('Name', name),
  h('div', { class: 'grid-2' }, field('Category', cat), field('Link to original', source)),
  h('div', {}, h('span', { class: 'label', id: 'tags-label', text: 'Main ingredients' }), tagRoot,
    h('div', { class: 'field-help', text: 'These power "What can I make?". Type to pick from common ingredients; the ones you already use show how many recipes have them.' }), suggestions),
  field('Ingredients', ingredients, 'One per line, with amounts.'),
  field('Method', steps, 'One step per line.'),
  h('div', { class: 'grid-2' }, field('Serves', servings), field('Time', time)),
  errorEl,
  h('div', { class: 'form-actions' },
    h('button', { type: 'submit', class: 'btn btn-primary', text: editing ? 'Save changes' : 'Save recipe' }),
    h('button', { type: 'button', class: 'btn btn-quiet', text: 'Cancel', onclick: goBack })));
  tagInp.setAttribute('aria-labelledby', 'tags-label');
  $('#form-view').replaceChildren(form);
  showSuggestions();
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
  if (!res.ok || !Array.isArray(data.recipes) || !data.recipes.length) throw new Error(data.error || 'No recipe found on that page. Add it by hand instead.');
  return data;
}

// ---------- Menu: export / import / sign out ----------
$('#menu-btn').addEventListener('click', () => $('#menu').showModal());
$('#signin-btn').addEventListener('click', async () => {
  $('#signin-error').textContent = '';
  try { await store.signIn(); } catch (e) {
    if (e && (e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request')) return;
    $('#signin-error').textContent = e && e.code === 'auth/popup-blocked' ? 'Your browser blocked the sign-in window. Allow pop-ups for this site and try again.' : `Sign-in did not work (${(e && e.code) || 'unknown error'}). Try again.`;
  }
});
$('#denied-signout').addEventListener('click', () => store.signOut());
$('#signout-btn').addEventListener('click', () => { flushNotes(); store.signOut(); });

$('#export-btn').addEventListener('click', () => {
  const recipes = state.recipes.map(({ id, createdAt, updatedAt, updatedBy, ...rest }) => ({ id, ...cleanRecipe(rest) }));
  const blob = new Blob([JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), recipes, inspiration: state.inspiration }, null, 1)], { type: 'application/json' });
  const a = h('a', { download: `recipes-${new Date().toISOString().slice(0, 10)}.json` });
  a.href = URL.createObjectURL(blob);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$('#import-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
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
    $('#menu').close();
    toast(`Imported ${items.length} recipe${items.length === 1 ? '' : 's'}${skipped ? `, skipped ${skipped} already here` : ''}`);
  } catch (err) {
    toast(err instanceof SyntaxError ? 'That file is not valid JSON.' : (err.message || 'Import failed'));
  }
});

function renderInspiration() {
  const d = $('#inspiration');
  d.hidden = !state.inspiration.length;
  $('#inspiration-list').replaceChildren(...state.inspiration.map((s) => h('li', { text: s })));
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
