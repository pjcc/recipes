// Firestore rules tests (102 cases). The emulator refuses a rules file outside its
// project folder and Node resolves packages from the test file's folder, so run
// from a scratch folder that has firebase-tools@13, @firebase/rules-unit-testing
// and firebase installed, with copies laid out as firestore.rules and tests/:
//   cp <repo>/firestore.rules . && mkdir -p tests && cp <repo>/tests/rules.test.mjs tests/
//   sed 's#\.\./firestore#firestore#' <repo>/tests/firebase.json > firebase.json
//   npx firebase emulators:exec --only firestore --project demo-recipes --config firebase.json "node tests/rules.test.mjs"
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, serverTimestamp, writeBatch } from 'firebase/firestore';

const env = await initializeTestEnvironment({
  projectId: 'demo-recipes',
  firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8085 },
});

await env.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  await setDoc(doc(db, 'allowed/ann@example.com'), {});
  await setDoc(doc(db, 'allowed/admin@example.com'), { name: 'Admin', admin: true });
  await setDoc(doc(db, 'allowed/bob@example.com'), { name: 'Bob' });
  await setDoc(doc(db, 'requests/blk@example.com'), { name: '', status: 'blocked', createdAt: new Date(0) });
  await setDoc(doc(db, 'requests/pend@example.com'), { name: 'Pen', status: 'pending', createdAt: new Date(0) });
  await setDoc(doc(db, 'requests/appr@example.com'), { name: 'Ap', status: 'pending', createdAt: new Date(0) });
  await setDoc(doc(db, 'recipes/r1'), { name: 'Soup', createdAt: new Date(0), updatedAt: new Date(0), updatedBy: 'ann@example.com', notes: '' });
});

const as = (email, verified = true) => env.authenticatedContext(email.replace(/\W/g, ''), { email, email_verified: verified }).firestore();
const ann = as('ann@example.com');
const annUpper = as('Ann@Example.com');
const annUnverified = as('ann@example.com', false);
const eve = as('eve@example.com');
const anon = env.unauthenticatedContext().firestore();
const admin = as('admin@example.com');
const adminUnverified = as('admin@example.com', false);
const blk = as('blk@example.com');
const ts = serverTimestamp;
const tip = (by, extra = {}) => ({ text: 'Add a soup tag', page: 'List (#/list)', by, name: 'Ann', createdAt: ts(), ...extra });
const person = (extra = {}) => ({ name: 'New', addedBy: 'admin@example.com', addedAt: ts(), ...extra });
const ask = (extra = {}) => ({ name: 'Eve', status: 'pending', createdAt: ts(), ...extra });

const valid = (email = 'ann@example.com', extra = {}) => ({
  name: 'Toast', category: 'Added', tags: ['Bread'], ingredients: ['1 slice bread'], steps: ['Toast it'],
  sourceUrl: 'https://example.com/toast', links: [{ label: 'Video', url: 'https://example.com/v' }], image: 'https://example.com/t.jpg',
  servings: '1', totalTime: '5 min', cooked: false, rating: 0, makeAgain: '', notes: '',
  createdAt: serverTimestamp(), updatedAt: serverTimestamp(), updatedBy: email, ...extra,
});
const upd = (fields, email = 'ann@example.com') => ({ ...fields, updatedAt: serverTimestamp(), updatedBy: email });

const cases = [
  ['anon cannot read recipes', () => assertFails(getDocs(collection(anon, 'recipes')))],
  ['unapproved cannot read recipes', () => assertFails(getDocs(collection(eve, 'recipes')))],
  ['unapproved cannot get one recipe', () => assertFails(getDoc(doc(eve, 'recipes/r1')))],
  ['unapproved cannot create', () => assertFails(setDoc(doc(eve, 'recipes/x'), valid('eve@example.com')))],
  ['unapproved cannot delete', () => assertFails(deleteDoc(doc(eve, 'recipes/r1')))],
  ['unverified email is refused', () => assertFails(getDocs(collection(annUnverified, 'recipes')))],
  ['approved can read', () => assertSucceeds(getDocs(collection(ann, 'recipes')))],
  ['approved with mixed-case email can read', () => assertSucceeds(getDocs(collection(annUpper, 'recipes')))],
  ['can get own allowed doc', () => assertSucceeds(getDoc(doc(ann, 'allowed/ann@example.com')))],
  ['unapproved can check own (missing) allowed doc', () => assertSucceeds(getDoc(doc(eve, 'allowed/eve@example.com')))],
  ['cannot get someone else\'s allowed doc', () => assertFails(getDoc(doc(eve, 'allowed/ann@example.com')))],
  ['cannot list allowlist', () => assertFails(getDocs(collection(ann, 'allowed')))],
  ['cannot add self to allowlist', () => assertFails(setDoc(doc(eve, 'allowed/eve@example.com'), {}))],
  ['approved cannot edit allowlist', () => assertFails(setDoc(doc(ann, 'allowed/eve@example.com'), {}))],
  ['approved can create valid recipe', () => assertSucceeds(setDoc(doc(ann, 'recipes/toast'), valid()))],
  ['reject javascript: sourceUrl', () => assertFails(setDoc(doc(ann, 'recipes/x1'), valid(undefined, { sourceUrl: 'javascript:alert(1)' })))],
  ['reject http image', () => assertFails(setDoc(doc(ann, 'recipes/x2'), valid(undefined, { image: 'http://example.com/a.jpg' })))],
  ['reject data: link', () => assertFails(setDoc(doc(ann, 'recipes/x3'), valid(undefined, { links: [{ label: 'x', url: 'data:text/html,hi' }] })))],
  ['reject 6 links', () => assertFails(setDoc(doc(ann, 'recipes/x4'), valid(undefined, { links: Array(6).fill({ label: 'x', url: 'https://a.example/' }) })))],
  ['reject rating 6', () => assertFails(setDoc(doc(ann, 'recipes/x5'), valid(undefined, { rating: 6 })))],
  ['reject rating 2.5', () => assertFails(setDoc(doc(ann, 'recipes/x6'), valid(undefined, { rating: 2.5 })))],
  ['reject unknown makeAgain', () => assertFails(setDoc(doc(ann, 'recipes/x7'), valid(undefined, { makeAgain: 'sure' })))],
  ['reject extra field', () => assertFails(setDoc(doc(ann, 'recipes/x8'), valid(undefined, { html: '<b>' })))],
  ['reject empty name', () => assertFails(setDoc(doc(ann, 'recipes/x9'), valid(undefined, { name: '' })))],
  ['reject spoofed updatedBy', () => assertFails(setDoc(doc(ann, 'recipes/x10'), valid('bob@example.com')))],
  ['reject client-chosen createdAt', () => assertFails(setDoc(doc(ann, 'recipes/x11'), valid(undefined, { createdAt: new Date(0) })))],
  ['reject huge notes', () => assertFails(setDoc(doc(ann, 'recipes/x12'), valid(undefined, { notes: 'x'.repeat(5001) })))],
  ['reject 101 ingredients', () => assertFails(setDoc(doc(ann, 'recipes/x13'), valid(undefined, { ingredients: Array(101).fill('a') })))],
  ['number tag passes rules (client coerces on read)', () => assertSucceeds(setDoc(doc(ann, 'recipes/x14'), valid(undefined, { tags: [5] })))],
  ['reject object in steps', () => assertFails(setDoc(doc(ann, 'recipes/x15'), valid(undefined, { steps: [{ a: 1 }] })))],
  ['reject giant tag', () => assertFails(setDoc(doc(ann, 'recipes/x16'), valid(undefined, { tags: ['x'.repeat(2001)] })))],
  ['empty lists are fine', () => assertSucceeds(setDoc(doc(ann, 'recipes/x17'), valid(undefined, { tags: [], ingredients: [], steps: [] })))],
  ['reject very long id', () => assertFails(setDoc(doc(ann, `recipes/${'a'.repeat(81)}`), valid()))],
  ['approved can update notes', () => assertSucceeds(updateDoc(doc(ann, 'recipes/r1'), upd({ notes: 'Nice' })))],
  ['update cannot change createdAt', () => assertFails(updateDoc(doc(ann, 'recipes/r1'), upd({ createdAt: new Date() })))],
  ['update cannot set javascript: url', () => assertFails(updateDoc(doc(ann, 'recipes/r1'), upd({ sourceUrl: 'javascript:alert(1)' })))],
  ['update needs fresh updatedAt', () => assertFails(updateDoc(doc(ann, 'recipes/r1'), { notes: 'x', updatedBy: 'ann@example.com' }))],
  ['approved can write inspiration', () => assertSucceeds(setDoc(doc(ann, 'meta/inspiration'), { items: ['Riverford'] }))],
  ['approved can write categories', () => assertSucceeds(setDoc(doc(ann, 'meta/categories'), { items: [{ name: 'Soups', colour: 'teal' }] }))],
  ['categories keep to items only', () => assertFails(setDoc(doc(ann, 'meta/categories'), { items: [], extra: 1 }))],
  ['approved can write ingredients', () => assertSucceeds(setDoc(doc(ann, 'meta/ingredients'), { items: ['Gochujang mayo'] }))],
  ['ingredients must be strings', () => assertFails(setDoc(doc(ann, 'meta/ingredients'), { items: [{ name: 'x' }] }))],
  ['ingredients capped at 500', () => assertFails(setDoc(doc(ann, 'meta/ingredients'), { items: Array.from({ length: 501 }, (_, i) => `i${i}`) }))],
  ['other meta docs stay closed', () => assertFails(setDoc(doc(ann, 'meta/other'), { items: [] }))],
  ['cannot write other meta docs', () => assertFails(setDoc(doc(ann, 'meta/config'), { items: [] }))],
  ['unapproved cannot read meta', () => assertFails(getDoc(doc(eve, 'meta/inspiration')))],
  ['approved can delete', () => assertSucceeds(deleteDoc(doc(ann, 'recipes/toast')))],

  // Admin: allowlist
  ['admin can list allowlist', () => assertSucceeds(getDocs(collection(admin, 'allowed')))],
  ['admin can get someone else\'s allowed doc', () => assertSucceeds(getDoc(doc(admin, 'allowed/ann@example.com')))],
  ['unverified admin cannot list allowlist', () => assertFails(getDocs(collection(adminUnverified, 'allowed')))],
  ['admin can add a person', () => assertSucceeds(setDoc(doc(admin, 'allowed/new@example.com'), person()))],
  ['admin cannot grant admin from the app', () => assertFails(setDoc(doc(admin, 'allowed/n2@example.com'), person({ admin: true })))],
  ['admin cannot add mixed-case id', () => assertFails(setDoc(doc(admin, 'allowed/N3@example.com'), person()))],
  ['admin cannot add non-email id', () => assertFails(setDoc(doc(admin, 'allowed/not-an-email'), person()))],
  ['admin cannot spoof addedBy', () => assertFails(setDoc(doc(admin, 'allowed/n4@example.com'), person({ addedBy: 'ann@example.com' })))],
  ['admin cannot client-date addedAt', () => assertFails(setDoc(doc(admin, 'allowed/n5@example.com'), person({ addedAt: new Date(0) })))],
  ['admin cannot grant admin by update', () => assertFails(updateDoc(doc(admin, 'allowed/bob@example.com'), { admin: true }))],
  ['admin can rename a person', () => assertSucceeds(updateDoc(doc(admin, 'allowed/bob@example.com'), { name: 'Robert' }))],
  ['admin cannot change addedBy', () => assertFails(updateDoc(doc(admin, 'allowed/bob@example.com'), { addedBy: 'x@example.com' }))],
  ['admin name capped at 80', () => assertFails(updateDoc(doc(admin, 'allowed/bob@example.com'), { name: 'x'.repeat(81) }))],
  ['non-admin cannot rename', () => assertFails(updateDoc(doc(ann, 'allowed/bob@example.com'), { name: 'Bobby' }))],
  ['admin moves access to a new email in one batch', () => { const b = writeBatch(admin); b.set(doc(admin, 'allowed/bob2@example.com'), person({ name: 'Bob' })); b.delete(doc(admin, 'allowed/bob@example.com')); return assertSucceeds(b.commit()); }],
  ['admin cannot remove self', () => assertFails(deleteDoc(doc(admin, 'allowed/admin@example.com')))],
  ['non-admin cannot remove people', () => assertFails(deleteDoc(doc(ann, 'allowed/bob@example.com')))],
  ['admin can remove someone', () => assertSucceeds(deleteDoc(doc(admin, 'allowed/bob@example.com')))],
  ['removed person loses access', () => assertFails(getDocs(collection(as('bob@example.com'), 'recipes')))],

  // Access requests
  ['stranger can ask for access', () => assertSucceeds(setDoc(doc(eve, 'requests/eve@example.com'), ask()))],
  ['stranger can read own request', () => assertSucceeds(getDoc(doc(eve, 'requests/eve@example.com')))],
  ['stranger cannot change own request', () => assertFails(updateDoc(doc(eve, 'requests/eve@example.com'), { name: 'Evil' }))],
  ['stranger cannot ask for someone else', () => assertFails(setDoc(doc(eve, 'requests/zed@example.com'), ask()))],
  ['stranger cannot self-approve status', () => assertFails(setDoc(doc(as('sam@example.com'), 'requests/sam@example.com'), ask({ status: 'approved' })))],
  ['unverified cannot ask', () => assertFails(setDoc(doc(as('uv@example.com', false), 'requests/uv@example.com'), ask()))],
  ['request rejects extra fields', () => assertFails(setDoc(doc(as('xf@example.com'), 'requests/xf@example.com'), ask({ admin: true })))],
  ['blocked person cannot ask again', () => assertFails(setDoc(doc(blk, 'requests/blk@example.com'), ask()))],
  ['blocked person still has no access', () => assertFails(getDocs(collection(blk, 'recipes')))],
  ['stranger cannot list requests', () => assertFails(getDocs(collection(eve, 'requests')))],
  ['non-admin cannot list requests', () => assertFails(getDocs(collection(ann, 'requests')))],
  ['admin can list requests', () => assertSucceeds(getDocs(collection(admin, 'requests')))],
  ['admin approves in one batch', () => { const b = writeBatch(admin); b.set(doc(admin, 'allowed/appr@example.com'), person({ name: 'Ap' })); b.delete(doc(admin, 'requests/appr@example.com')); return assertSucceeds(b.commit()); }],
  ['approved request gives access', () => assertSucceeds(getDocs(collection(as('appr@example.com'), 'recipes')))],
  ['admin can block a pending request', () => assertSucceeds(updateDoc(doc(admin, 'requests/pend@example.com'), { status: 'blocked', decidedBy: 'admin@example.com', decidedAt: ts() }))],
  ['block cannot rename', () => assertFails(updateDoc(doc(admin, 'requests/pend@example.com'), { name: 'X', status: 'blocked', decidedBy: 'admin@example.com', decidedAt: ts() }))],
  ['block cannot spoof decidedBy', () => assertFails(updateDoc(doc(admin, 'requests/pend@example.com'), { status: 'blocked', decidedBy: 'ann@example.com', decidedAt: ts() }))],
  ['non-admin cannot block', () => assertFails(updateDoc(doc(ann, 'requests/eve@example.com'), { status: 'blocked', decidedBy: 'ann@example.com', decidedAt: ts() }))],
  ['admin can pre-block an address', () => assertSucceeds(setDoc(doc(admin, 'requests/spam@example.com'), { name: '', status: 'blocked', createdAt: ts(), decidedBy: 'admin@example.com', decidedAt: ts() }))],
  ['admin cannot create a pending request for others', () => assertFails(setDoc(doc(admin, 'requests/p2@example.com'), { name: '', status: 'pending', createdAt: ts(), decidedBy: 'admin@example.com', decidedAt: ts() }))],
  ['admin cannot block self', () => assertFails(setDoc(doc(admin, 'requests/admin@example.com'), { name: '', status: 'blocked', createdAt: ts(), decidedBy: 'admin@example.com', decidedAt: ts() }))],
  ['non-admin cannot unblock', () => assertFails(deleteDoc(doc(ann, 'requests/blk@example.com')))],
  ['admin can unblock', () => assertSucceeds(deleteDoc(doc(admin, 'requests/blk@example.com')))],
  ['unblocked person can ask again', () => assertSucceeds(setDoc(doc(blk, 'requests/blk@example.com'), ask({ name: '' })))],
  ['approved can suggest', () => assertSucceeds(setDoc(doc(ann, 'suggestions/s1'), tip('ann@example.com')))],
  ['suggestion must be in own name', () => assertFails(setDoc(doc(ann, 'suggestions/s2'), tip('bob@example.com')))],
  ['suggestion cannot be empty', () => assertFails(setDoc(doc(ann, 'suggestions/s3'), tip('ann@example.com', { text: '' })))],
  ['suggestion capped at 2000', () => assertFails(setDoc(doc(ann, 'suggestions/s4'), tip('ann@example.com', { text: 'x'.repeat(2001) })))],
  ['suggestion keeps to its fields', () => assertFails(setDoc(doc(ann, 'suggestions/s5'), tip('ann@example.com', { admin: true })))],
  ['suggestion needs server time', () => assertFails(setDoc(doc(ann, 'suggestions/s6'), tip('ann@example.com', { createdAt: new Date(0) })))],
  ['unapproved cannot suggest', () => assertFails(setDoc(doc(eve, 'suggestions/s7'), tip('eve@example.com')))],
  ['non-admin cannot read suggestions', () => assertFails(getDocs(collection(ann, 'suggestions')))],
  ['admin can read suggestions', () => assertSucceeds(getDocs(collection(admin, 'suggestions')))],
  ['nobody edits a suggestion', () => assertFails(updateDoc(doc(admin, 'suggestions/s1'), { text: 'changed' }))],
  ['non-admin cannot clear a suggestion', () => assertFails(deleteDoc(doc(ann, 'suggestions/s1')))],
  ['admin can clear a suggestion', () => assertSucceeds(deleteDoc(doc(admin, 'suggestions/s1')))],
];

let failed = 0;
for (const [name, fn] of cases) {
  try { await fn(); console.log(`PASS  ${name}`); } catch (e) { failed++; console.log(`FAIL  ${name}: ${e.message.split('\n')[0]}`); }
}
await env.cleanup();
console.log(`\n${cases.length - failed}/${cases.length} passed`);
process.exit(failed ? 1 : 0);
