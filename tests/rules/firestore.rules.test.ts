// Runs against the Firestore emulator: `pnpm test:rules` (root).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { initializeTestEnvironment, assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, getDocs, collection, query, where, updateDoc } from 'firebase/firestore';

let env: RulesTestEnvironment;
const staffClaims = { role: 'staff', firebase: { sign_in_provider: 'password', sign_in_second_factor: 'totp' } };

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-pizza-sosi',
    firestore: { rules: readFileSync(resolve(import.meta.dirname, '../../backend/firebase/firestore.rules'), 'utf8') },
  });
});
afterAll(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'menuItems/p1'), { name: 'פיצה', active: true, priceAgorot: 5900 });
    await setDoc(doc(db, 'orders/o1'), { uid: 'alice', status: 'accepted', totalAgorot: 5900 });
    await setDoc(doc(db, 'settings/admin'), { password: 'legacy' });
    await setDoc(doc(db, 'counters/orders'), { last: 1001 });
  });
});

describe('menu', () => {
  it('anyone can read', () => assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), 'menuItems/p1'))));
  it('nobody can write from the browser, not even staff', async () => {
    await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), 'menuItems/p2'), { name: 'x' }));
    await assertFails(updateDoc(doc(env.authenticatedContext('s', staffClaims).firestore(), 'menuItems/p1'), { priceAgorot: 1 }));
  });
});

describe('menu as one document (publicData)', () => {
  it('anyone can read it, nobody can write it from the browser', async () => {
    await assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), 'publicData/menu')));
    await assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), 'publicData/menuVersion')));
    await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), 'publicData/menu'), { json: '[]' }));
    await assertFails(setDoc(doc(env.authenticatedContext('s', staffClaims).firestore(), 'publicData/menuVersion'), { version: 1 }));
  });
});

describe('automatic error reports (clientErrors)', () => {
  const ownerClaims = { ...staffClaims, role: 'owner' };
  it('only the owner reads them; nobody writes from the browser', async () => {
    await assertSucceeds(getDocs(collection(env.authenticatedContext('o', ownerClaims).firestore(), 'clientErrors')));
    await assertSucceeds(getDocs(collection(env.authenticatedContext('o', ownerClaims).firestore(), 'clientErrors/x/events')));
    await assertFails(getDocs(collection(env.authenticatedContext('s', staffClaims).firestore(), 'clientErrors')));
    await assertFails(getDocs(collection(env.unauthenticatedContext().firestore(), 'clientErrors')));
    await assertFails(setDoc(doc(env.authenticatedContext('o', ownerClaims).firestore(), 'clientErrors/x'), { count: 1 }));
  });
});

describe('orders', () => {
  it('owner of the order can read it', () => assertSucceeds(getDoc(doc(env.authenticatedContext('alice').firestore(), 'orders/o1'))));
  it('another user cannot read it', () => assertFails(getDoc(doc(env.authenticatedContext('bob').firestore(), 'orders/o1'))));
  it('a user can list only their own orders', async () => {
    const db = env.authenticatedContext('bob').firestore();
    await assertSucceeds(getDocs(query(collection(db, 'orders'), where('uid', '==', 'bob'))));
    await assertFails(getDocs(collection(db, 'orders')));
  });
  it('customer cannot create or change orders directly', async () => {
    const db = env.authenticatedContext('alice').firestore();
    await assertFails(setDoc(doc(db, 'orders/o2'), { uid: 'alice', status: 'paid', totalAgorot: 1 }));
    await assertFails(updateDoc(doc(db, 'orders/o1'), { status: 'paid' }));
  });
  it('staff with MFA can read all; staff without MFA cannot', async () => {
    await assertSucceeds(getDocs(collection(env.authenticatedContext('s', staffClaims).firestore(), 'orders')));
    await assertFails(getDocs(collection(env.authenticatedContext('s2', { role: 'staff' }).firestore(), 'orders')));
  });
});

describe('closed collections', () => {
  it('legacy admin settings (old password) are not readable', () =>
    assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'settings/admin'))));
  it('counters are not readable', () => assertFails(getDoc(doc(env.authenticatedContext('alice').firestore(), 'counters/orders'))));
});

describe('deals, coupons and the loyalty card', () => {
  it('anyone can read deals and the loyalty rules, nobody can write them', async () => {
    const db = env.unauthenticatedContext().firestore();
    await assertSucceeds(getDoc(doc(db, 'deals/d1')));
    await assertSucceeds(getDoc(doc(db, 'settings/loyalty')));
    await assertFails(setDoc(doc(env.authenticatedContext('alice').firestore(), 'deals/d1'), { priceAgorot: 1 }));
  });
  it('coupon codes are hidden from customers (only the owner sees them)', async () => {
    await assertFails(getDoc(doc(env.authenticatedContext('alice').firestore(), 'coupons/WELCOME10')));
    await assertFails(getDocs(collection(env.authenticatedContext('s', staffClaims).firestore(), 'coupons')));
    await assertSucceeds(getDocs(collection(env.authenticatedContext('o', { ...staffClaims, role: 'owner' }).firestore(), 'coupons')));
  });
  it('loyalty cards are closed, also to staff', async () => {
    await assertFails(getDoc(doc(env.authenticatedContext('alice').firestore(), 'loyalty/0521234567')));
    await assertFails(getDoc(doc(env.authenticatedContext('o', { ...staffClaims, role: 'owner' }).firestore(), 'loyalty/0521234567')));
  });
});
