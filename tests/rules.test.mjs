// Firestore rules tests. From a folder with firebase-tools@13, @firebase/rules-unit-testing and firebase installed:
//   npx firebase emulators:exec --only firestore --project demo-recipes --config <repo>/tests/firebase.json "node <repo>/tests/rules.test.mjs"
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, serverTimestamp } from 'firebase/firestore';

const env = await initializeTestEnvironment({
  projectId: 'demo-recipes',
  firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8085 },
});

await env.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  await setDoc(doc(db, 'allowed/ann@example.com'), {});
  await setDoc(doc(db, 'recipes/r1'), { name: 'Soup', createdAt: new Date(0), updatedAt: new Date(0), updatedBy: 'ann@example.com', notes: '' });
});

const as = (email, verified = true) => env.authenticatedContext(email.replace(/\W/g, ''), { email, email_verified: verified }).firestore();
const ann = as('ann@example.com');
const annUpper = as('Ann@Example.com');
const annUnverified = as('ann@example.com', false);
const eve = as('eve@example.com');
const anon = env.unauthenticatedContext().firestore();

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
  ['cannot write other meta docs', () => assertFails(setDoc(doc(ann, 'meta/config'), { items: [] }))],
  ['unapproved cannot read meta', () => assertFails(getDoc(doc(eve, 'meta/inspiration')))],
  ['approved can delete', () => assertSucceeds(deleteDoc(doc(ann, 'recipes/toast')))],
];

let failed = 0;
for (const [name, fn] of cases) {
  try { await fn(); console.log(`PASS  ${name}`); } catch (e) { failed++; console.log(`FAIL  ${name}: ${e.message.split('\n')[0]}`); }
}
await env.cleanup();
console.log(`\n${cases.length - failed}/${cases.length} passed`);
process.exit(failed ? 1 : 0);
