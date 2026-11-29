import { HttpsError } from 'firebase-functions/v2/https';
import { FieldValue } from 'firebase-admin/firestore';
import {
  SetOrderStatusRequest,
  CorrectOrderStatusRequest,
  ORDER_STEPS,
  UpdateStoreSettingsRequest,
  UpsertMenuItemRequest,
  DeleteMenuItemRequest,
  BulkUpdateOptionRequest,
  SetAvailabilityRequest,
  CATEGORY_IDS,
  categoriesOf,
  type OrderStatus,
} from '@pizza-sosi/contracts';
import { db, COL } from '../firebase.js';
import { loadStoreSettings } from '../domain/store.js';
import { secureCall } from '../security/callable.js';
import { requireStaff } from '../security/auth.js';
import { validate } from '../security/errors.js';
import { audit } from '../security/audit.js';
import { canTransition, correctionTargets } from '../domain/orderState.js';
import { refreshScreenBoard } from '../domain/screenBoard.js';

/** A readable name for the staff member (name, else the email's user part, else the phone). */
function staffName(token: { name?: unknown; email?: unknown; phone_number?: unknown }): string {
  if (typeof token.name === 'string' && token.name.trim()) return token.name.trim().slice(0, 40);
  if (typeof token.email === 'string' && token.email) return token.email.split('@')[0]!.slice(0, 40);
  if (typeof token.phone_number === 'string') return token.phone_number;
  return '';
}

export const adminSetOrderStatus = secureCall<{ status: OrderStatus }>(async (req) => {
  const { uid } = requireStaff(req);
  const { orderId, status, reason } = validate(SetOrderStatusRequest, req.data);
  const ref = db.collection(COL.orders).doc(orderId);
  const name = staffName(req.auth!.token);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError('not-found', 'ההזמנה לא נמצאה');
    const from = snap.data()!.status as OrderStatus;
    if (!canTransition(from, status, snap.data()!.fulfillment)) throw new HttpsError('failed-precondition', `אי אפשר לעבור מ-${from} ל-${status}`);
    const at = new Date().toISOString();
    tx.update(ref, {
      status,
      updatedAt: FieldValue.serverTimestamp(),
      statusHistory: FieldValue.arrayUnion({ status, at, by: uid, ...(name ? { byName: name } : {}) }),
      ...(status === 'cancelled' ? { cancellation: { by: 'staff', uid, name, reason: reason || '', from, at } } : {}),
    });
  });
  await Promise.all([audit(uid, 'order.status', orderId, { status }), refreshScreenBoard()]);
  return { status };
});

/** How long after it was placed an order can still be put back ("pressed by mistake"). */
const CORRECTION_WINDOW_MS = 24 * 60 * 60_000;

/**
 * "Pressed by mistake": put an order back to an earlier step. The customer's tracking page shows an apology,
 * and if they already got a WhatsApp about the wrong step they get an apology there too (orderNotifications).
 * WhatsApp claims for the undone steps are cleared, so the real update goes out when the order gets there.
 */
export const adminCorrectOrderStatus = secureCall<{ status: OrderStatus }>(async (req) => {
  const { uid } = requireStaff(req);
  const { orderId, status } = validate(CorrectOrderStatusRequest, req.data);
  const ref = db.collection(COL.orders).doc(orderId);
  let from: OrderStatus | null = null;
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError('not-found', 'ההזמנה לא נמצאה');
    const o = snap.data()!;
    from = o.status as OrderStatus;
    const fulfillment = o.fulfillment as 'pickup' | 'delivery';
    const created = o.createdAt?.toMillis?.() ?? 0;
    if (Date.now() - created > CORRECTION_WINDOW_MS) throw new HttpsError('failed-precondition', 'אפשר לתקן סטטוס רק ב-24 השעות הראשונות של ההזמנה');
    type H = { status: OrderStatus; at: string; by?: string };
    const history = (o.statusHistory ?? []) as H[];
    // A customer's own cancel stays – unless the card payment went through anyway (left the payment page while it was processing).
    const paid = ['approved', 'review'].includes(o.payment?.status) && o.payment?.paidAgorot === o.totalAgorot;
    if (from === 'cancelled' && !paid && history.some((h) => h.status === 'cancelled' && h.by === 'customer'))
      throw new HttpsError('failed-precondition', 'הלקוח ביטל את ההזמנה בעצמו – אי אפשר להחזיר אותה');
    if (!correctionTargets(from, fulfillment).includes(status))
      throw new HttpsError('failed-precondition', 'אפשר להחזיר הזמנה רק לשלב שלפני הסטטוס הנוכחי');

    const steps = ORDER_STEPS[fulfillment] as readonly OrderStatus[];
    const upTo = steps.indexOf(status);
    const undone = (s: OrderStatus) => s === 'completed' || s === 'cancelled' || steps.indexOf(s) > upTo;
    const now = new Date().toISOString();
    const clearClaims: Record<string, FieldValue> = {};
    for (const s of Object.keys(o.notifications?.whatsapp ?? {}) as OrderStatus[]) {
      if (undone(s)) clearClaims[`notifications.whatsapp.${s}`] = FieldValue.delete();
    }
    tx.update(ref, {
      status,
      updatedAt: FieldValue.serverTimestamp(),
      statusHistory: history.filter((h) => !undone(h.status)),
      correction: { from, to: status, at: now, by: uid, seq: (o.correction?.seq ?? 0) + 1 },
      ...(from === 'cancelled' ? { cancellation: FieldValue.delete() } : {}),
      // Brought back a paid order: its payment is fine now, nothing to refund.
      ...(from === 'cancelled' && paid ? { 'payment.status': 'approved', needsReview: false, refundRequired: false } : {}),
      ...clearClaims,
    });
  });
  await Promise.all([audit(uid, 'order.status.correct', orderId, { from, to: status }), refreshScreenBoard()]);
  return { status };
});

export const adminUpdateStoreSettings = secureCall<{ ok: true }>(async (req) => {
  const { uid } = requireStaff(req, ['owner', 'staff']);
  const patch = validate(UpdateStoreSettingsRequest, req.data);
  if (patch.categories) await checkCategories(patch.categories);
  await db.collection(COL.settings).doc('store').set({ ...patch, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  await audit(uid, 'store.settings', 'store', patch);
  return { ok: true };
});

/** Built-in categories stay (they can be hidden), ids are unique, and a category that still has dishes can't be removed. */
async function checkCategories(list: { id: string; label: string }[]) {
  const ids = list.map((c) => c.id);
  if (new Set(ids).size !== ids.length) throw new HttpsError('invalid-argument', 'יש קטגוריה כפולה');
  const missing = CATEGORY_IDS.filter((c) => !ids.includes(c));
  if (missing.length) throw new HttpsError('invalid-argument', 'אי אפשר למחוק קטגוריה מובנית – אפשר להסתיר אותה');
  const used = new Set((await db.collection(COL.menuItems).select('category').get()).docs.map((d) => String(d.data().category)));
  const removedInUse = [...used].filter((c) => !ids.includes(c));
  if (removedInUse.length) throw new HttpsError('failed-precondition', 'יש מנות בקטגוריה שנמחקה – קודם להעביר אותן לקטגוריה אחרת');
}

export const adminUpsertMenuItem = secureCall<{ id: string }>(async (req) => {
  const { uid } = requireStaff(req, ['owner']);
  const input = validate(UpsertMenuItemRequest, req.data);
  if (!categoriesOf(await loadStoreSettings()).some((c) => c.id === input.category)) throw new HttpsError('invalid-argument', 'הקטגוריה לא קיימת');
  // Option ids must be unique inside a group, and a default must point to one of the group's options.
  for (const g of input.addOnGroups) {
    const ids = g.options.map((o) => o.id).filter(Boolean);
    if (new Set(ids).size !== ids.length) throw new HttpsError('invalid-argument', `אפשרות כפולה בקבוצה "${g.name}"`);
    if (g.defaultOptionId && !ids.includes(g.defaultOptionId)) throw new HttpsError('invalid-argument', `ברירת מחדל לא תקינה בקבוצה "${g.name}"`);
    if (g.selection === 'single' && g.options.some((o) => o.halfAgorot !== null))
      throw new HttpsError('invalid-argument', `בבחירת חובה אין מחיר חצי ("${g.name}")`);
  }
  if (input.id && !(await db.collection(COL.menuItems).doc(input.id).get()).exists)
    throw new HttpsError('not-found', 'הפריט לא נמצא');
  const ref = input.id ? db.collection(COL.menuItems).doc(input.id) : db.collection(COL.menuItems).doc();
  const newId = () => db.collection('_').doc().id;
  const addOnGroups = input.addOnGroups.map((g) => ({
    ...g,
    maxSelect: g.selection === 'multi' ? g.maxSelect : null,
    id: g.id ?? newId(),
    options: g.options.map((o) => ({ ...o, id: o.id ?? newId() })),
  }));
  const { id: _ignored, ...rest } = input;
  await ref.set({ ...rest, addOnGroups, updatedAt: FieldValue.serverTimestamp() }, { merge: false });
  await audit(uid, input.id ? 'menu.update' : 'menu.create', ref.id, { name: input.name, priceAgorot: input.priceAgorot });
  return { id: ref.id };
});

export const adminDeleteMenuItem = secureCall<{ ok: true }>(async (req) => {
  const { uid } = requireStaff(req, ['owner']);
  const { id } = validate(DeleteMenuItemRequest, req.data);
  // Soft delete: keep history for past orders and allow undo.
  await db.collection(COL.menuItems).doc(id).update({ active: false, deletedAt: FieldValue.serverTimestamp() });
  await audit(uid, 'menu.delete', id);
  return { ok: true };
});

/** Update one add-on (by name) on every menu item that has it. dryRun returns what would change. */
export const adminBulkUpdateOption = secureCall<{ items: string[] }>(async (req) => {
  const { uid } = requireStaff(req, ['owner']);
  const input = validate(BulkUpdateOptionRequest, req.data);
  const snap = await db.collection(COL.menuItems).get();
  const batch = db.batch();
  const items: string[] = [];
  for (const doc of snap.docs) {
    const d = doc.data();
    if (d.deletedAt || (input.category && d.category !== input.category)) continue;
    let touched = false;
    const groups = (d.addOnGroups ?? []).map((g: { selection?: string; options: Record<string, unknown>[] }) => {
      if ((g.selection ?? 'multi') !== 'multi') return g;
      return {
        ...g,
        options: g.options.map((o) => {
          if (o.name !== input.optionName) return o;
          touched = true;
          return {
            ...o,
            ...(input.wholeAgorot !== undefined && { wholeAgorot: input.wholeAgorot }),
            ...(input.halfAgorot !== undefined && { halfAgorot: input.halfAgorot }),
            ...(input.active !== undefined && { active: input.active }),
          };
        }),
      };
    });
    if (!touched) continue;
    items.push(String(d.name));
    if (!input.dryRun) batch.update(doc.ref, { addOnGroups: groups, updatedAt: FieldValue.serverTimestamp() });
  }
  if (!input.dryRun && items.length) {
    await batch.commit();
    await audit(uid, 'menu.bulkOption', input.optionName, { ...input, count: items.length });
  }
  return { items };
});

/** "Sold out" / "back in stock" – a dish, or a topping everywhere it appears. Staff can do it during service. */
export const adminSetAvailability = secureCall<{ count: number }>(async (req) => {
  const { uid } = requireStaff(req, ['owner', 'staff']);
  const input = validate(SetAvailabilityRequest, req.data);
  if (input.kind === 'item') {
    const ref = db.collection(COL.menuItems).doc(input.id);
    if (!(await ref.get()).exists) throw new HttpsError('not-found', 'הפריט לא נמצא');
    await ref.update({ active: input.active, updatedAt: FieldValue.serverTimestamp() });
    await audit(uid, input.active ? 'menu.available' : 'menu.soldOut', input.id, {});
    return { count: 1 };
  }
  const snap = await db.collection(COL.menuItems).get();
  const batch = db.batch();
  let count = 0;
  for (const doc of snap.docs) {
    const groups = (doc.data().addOnGroups ?? []) as { options: { name: string; active: boolean }[] }[];
    if (!groups.some((g) => g.options.some((o) => o.name === input.name && o.active !== input.active))) continue;
    batch.update(doc.ref, {
      addOnGroups: groups.map((g) => ({ ...g, options: g.options.map((o) => (o.name === input.name ? { ...o, active: input.active } : o)) })),
      updatedAt: FieldValue.serverTimestamp(),
    });
    count++;
  }
  if (count) await batch.commit();
  await audit(uid, input.active ? 'option.available' : 'option.soldOut', input.name, { count });
  return { count };
});
