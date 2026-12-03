import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { logger } from 'firebase-functions';
import { FUNCTIONS_REGION } from '@pizza-sosi/contracts';
import { db, COL } from '../firebase.js';
import { secureCall } from '../security/callable.js';
import { requireStaff } from '../security/auth.js';

/**
 * The menu as ONE ready document (publicData/menu), so a visit to the site costs one read instead of
 * one per dish, and the TV screen re-downloads it only when publicData/menuVersion changes.
 *
 * Rebuilt by a trigger on every change to menuItems – from the admin, a script, anywhere. Stored as a
 * JSON string (no index entries per field; the TV's REST reader gets it as is) in the shape
 * { v: 2, groups: [...], items: [{ ...dish, addOnGroups: [index into groups] }] } – dishes that share
 * the same option group (all pizza sizes) store it once.
 * The site falls back to reading menuItems directly if this document is missing or too big.
 */
const menuRef = () => db.collection(COL.publicData).doc('menu');
const versionRef = () => db.collection(COL.publicData).doc('menuVersion');
/** Firestore's limit is 1 MiB per document; leave room. */
export const MAX_MENU_BYTES = 900_000;

/** What a customer may see of a dish (no timestamps or admin-only fields). */
export function publicItem(id: string, d: FirebaseFirestore.DocumentData) {
  return {
    id,
    name: d.name,
    description: d.description ?? '',
    category: d.category,
    priceAgorot: d.priceAgorot,
    imagePath: d.imagePath ?? null,
    order: typeof d.order === 'number' ? d.order : 0,
    active: d.active === true,
    addOnGroups: Array.isArray(d.addOnGroups) ? d.addOnGroups : [],
    tags: Array.isArray(d.tags) ? d.tags : [],
  };
}

/** Shared option groups stored once; each dish lists the indexes of its groups. */
export function packMenu(items: ReturnType<typeof publicItem>[]) {
  const groups: unknown[] = [];
  const index = new Map<string, number>();
  const packed = items.map((it) => ({
    ...it,
    addOnGroups: (it.addOnGroups as unknown[]).map((g) => {
      const key = JSON.stringify(g);
      let i = index.get(key);
      if (i === undefined) {
        i = groups.push(g) - 1;
        index.set(key, i);
      }
      return i;
    }),
  }));
  return { v: 2 as const, groups, items: packed };
}

export async function rebuildPublicMenu(why: string): Promise<{ count: number; bytes: number; written: boolean }> {
  const snap = await db.collection(COL.menuItems).where('active', '==', true).get();
  const readAt = snap.readTime.toMillis();
  const items = snap.docs.map((d) => publicItem(d.id, d.data())).sort((a, b) => a.order - b.order);
  const json = JSON.stringify(packMenu(items));
  const bytes = Buffer.byteLength(json, 'utf8');
  const tooBig = bytes > MAX_MENU_BYTES;

  // Several changes at once (bulk edit) start several rebuilds: never let an older read overwrite a newer one.
  const written = await db.runTransaction(async (tx) => {
    const cur = await tx.get(menuRef());
    if (Number(cur.get('readAt') ?? 0) > readAt) return false;
    // Nothing changed (e.g. the hourly safety rebuild): leave it, so the TV doesn't re-download.
    if (!tooBig && cur.get('json') === json) return false;
    tx.set(menuRef(), tooBig ? { tooBig: true, json: '[]', count: items.length, readAt } : { json, count: items.length, bytes, readAt });
    tx.set(versionRef(), { version: readAt });
    return true;
  });
  if (tooBig) logger.warn('public menu too big – site reads dishes one by one', { bytes, count: items.length });
  else logger.info('public menu rebuilt', { why, count: items.length, bytes, written });
  return { count: items.length, bytes, written };
}

export const onMenuChanged = onDocumentWritten(
  { document: 'menuItems/{itemId}', region: FUNCTIONS_REGION, retry: false, maxInstances: 2 },
  async (event) => {
    await rebuildPublicMenu(`item ${event.params.itemId}`);
  },
);

/**
 * Safety net: if a rebuild after a change ever failed (a server hiccup), the site would keep showing the
 * previous menu until the next change. Every hour it is checked against the dishes and fixed if needed.
 */
export const publicMenuHourly = onSchedule(
  { schedule: 'every 60 minutes', region: FUNCTIONS_REGION, timeZone: 'Asia/Jerusalem', maxInstances: 1, retryCount: 0 },
  async () => {
    await rebuildPublicMenu('hourly check');
  },
);

/** Builds it now (first time after deploy, or by hand). Staff only. */
export const adminRebuildPublicMenu = secureCall<{ count: number; bytes: number }>(async (req) => {
  requireStaff(req);
  const { count, bytes } = await rebuildPublicMenu('admin');
  return { count, bytes };
});
