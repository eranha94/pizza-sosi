import { randomInt } from 'node:crypto';
import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { FieldValue } from 'firebase-admin/firestore';
import {
  WheelSettings,
  WheelOrderRequest,
  GetWheelRewardsRequest,
  DEFAULT_WHEEL,
  categoriesOf,
  categorySingular,
  localParts,
  pickPrize,
  wheelRewardText,
  formatAgorot,
  type WheelPrize,
  type WheelView,
  type WheelRewardView,
} from '@pizza-sosi/contracts';
import { db, COL } from '../firebase.js';
import { secureCall } from '../security/callable.js';
import { requireStaff, requireAuth } from '../security/auth.js';
import { validate } from '../security/errors.js';
import { audit } from '../security/audit.js';
import { rateLimit } from '../security/rateLimit.js';
import { loadStoreSettings } from '../domain/store.js';

const DAY = 86_400_000;
const wheelRef = () => db.collection(COL.settings).doc('wheel');
const statsRef = (now: number) => db.collection(COL.wheelStats).doc(localParts(new Date(now)).date.slice(0, 7));

/** The saved settings without the server's bookkeeping fields (the schema is strict). */
export function parseWheelSettings(saved: Record<string, unknown> | undefined): WheelSettings {
  if (!saved) return DEFAULT_WHEEL;
  const { updatedAt: _u, ...rest } = saved;
  const parsed = WheelSettings.safeParse({ ...DEFAULT_WHEEL, ...rest });
  if (!parsed.success) logger.error('wheel settings unreadable – wheel off', { issues: parsed.error.issues.slice(0, 3) });
  return parsed.success ? parsed.data : { ...DEFAULT_WHEEL, enabled: false };
}

export async function loadWheelSettings(): Promise<WheelSettings> {
  return parseWheelSettings((await wheelRef().get()).data());
}

const prizeText = async (p: WheelPrize) => {
  const cats = categoriesOf(await loadStoreSettings());
  return wheelRewardText(p.reward, (id) => categorySingular(cats, id));
};

/** The wheel's slices: active prizes with a chance, in the owner's order (chances stay on the server). */
const slicesOf = (w: WheelSettings) => w.prizes.filter((p) => p.active && p.chance > 0).map((p) => ({ id: p.id, label: p.label, emoji: p.emoji }));

/** Days after the order is completed in which its spin can still be used. */
const SPIN_WITHIN_DAYS = 7;

/* ---------- Owner ---------- */

export const adminUpdateWheel = secureCall<{ ok: true }>(async (req) => {
  const { uid } = requireStaff(req, ['owner']);
  const s = validate(WheelSettings, req.data);
  await wheelRef().set({ ...s, updatedAt: FieldValue.serverTimestamp() });
  // What the site may show: the banner (on/off, minimum, slices) and the rules for the terms page –
  // there every prize is listed with what it gives, its chance and its monthly limit (fair-play disclosure).
  const cats = categoriesOf(await loadStoreSettings());
  const live = s.prizes.filter((p) => p.active && p.chance > 0);
  await db.collection(COL.settings).doc('wheelPublic').set({
    enabled: s.enabled,
    minOrderAgorot: s.minOrderAgorot,
    slices: slicesOf(s),
    terms: {
      validDays: s.validDays,
      redeemMinOrderAgorot: s.redeemMinOrderAgorot,
      spinWithinDays: SPIN_WITHIN_DAYS,
      prizes: live.map((p) => ({ label: p.label, emoji: p.emoji, text: wheelRewardText(p.reward, (id) => categorySingular(cats, id)), chance: p.chance, monthlyLimit: p.monthlyLimit })),
    },
    updatedAt: FieldValue.serverTimestamp(),
  });
  await audit(uid, 'wheel.settings', 'wheel', { enabled: s.enabled, prizes: s.prizes.length });
  return { ok: true };
});

/* ---------- Customer: the wheel on the order page ---------- */

/**
 * The order link is the key (like tracking): the customer often opens it from WhatsApp in another
 * browser. The prize is tied to the order's phone, so whoever spins, it's that customer's.
 */
async function loadOrder(orderId: string) {
  const snap = await db.collection(COL.orders).doc(orderId).get();
  if (!snap.exists) throw new HttpsError('not-found', 'ההזמנה לא נמצאה');
  return snap;
}

const paidOf = (o: FirebaseFirestore.DocumentData) => Number(o.subtotalAgorot ?? 0) - Number(o.discountAgorot ?? 0);

export const getWheel = secureCall<WheelView>(async (req) => {
  const uid = requireAuth(req);
  const { orderId } = validate(WheelOrderRequest, req.data);
  await rateLimit(`wheel:get:${uid}`, 60, 10 * 60);
  const [o, w] = [(await loadOrder(orderId)).data()!, await loadWheelSettings()];
  const slices = slicesOf(w);
  if (o.wheel?.rewardId) {
    const r = o.wheel;
    return { enabled: true, canSpin: false, slices, result: { prizeId: r.prizeId, label: r.label, emoji: r.emoji, text: r.text, expiresAt: r.expiresAt, redeemMinOrderAgorot: r.redeemMinOrderAgorot ?? 0 } };
  }
  if (!w.enabled) return { enabled: false, canSpin: false, slices: [] };
  if (o.status !== 'completed') return { enabled: true, canSpin: false, reason: 'הגלגל נפתח כשההזמנה מסתיימת', slices };
  if (paidOf(o) < w.minOrderAgorot) return { enabled: true, canSpin: false, reason: `הגלגל מהזמנה של ${formatAgorot(w.minOrderAgorot)}`, slices };
  const doneAt = Date.parse(((o.statusHistory ?? []) as { status: string; at: string }[]).filter((h) => h.status === 'completed').pop()?.at ?? '');
  if (doneAt && Date.now() - doneAt > SPIN_WITHIN_DAYS * DAY) return { enabled: true, canSpin: false, reason: 'עבר הזמן לסובב על ההזמנה הזאת', slices };
  return { enabled: true, canSpin: true, slices };
});

export const spinWheel = secureCall<WheelView>(async (req) => {
  const uid = requireAuth(req);
  const { orderId } = validate(WheelOrderRequest, req.data);
  await rateLimit(`wheel:spin:${uid}`, 10, 10 * 60);
  const w = await loadWheelSettings();
  if (!w.enabled) throw new HttpsError('failed-precondition', 'הגלגל לא פעיל כרגע');
  const now = Date.now();
  const orderRef = db.collection(COL.orders).doc(orderId);
  const rewardRef = db.collection(COL.wheelRewards).doc();
  const roll = randomInt(0, 1_000_000) / 1_000_000;

  const won = await db.runTransaction(async (tx) => {
    const [snap, stats] = await Promise.all([tx.get(orderRef), tx.get(statsRef(now))]);
    if (!snap.exists) throw new HttpsError('not-found', 'ההזמנה לא נמצאה');
    const o = snap.data()!;
    if (o.wheel?.rewardId) return null; // already spun – answer with the existing result below
    if (o.status !== 'completed') throw new HttpsError('failed-precondition', 'הגלגל נפתח כשההזמנה מסתיימת');
    if (paidOf(o) < w.minOrderAgorot) throw new HttpsError('failed-precondition', `הגלגל מהזמנה של ${formatAgorot(w.minOrderAgorot)}`);
    const phone = String(o.contact?.phone ?? '').replace(/\D/g, '');
    if (!phone) throw new HttpsError('failed-precondition', 'אין טלפון בהזמנה');

    const given = (stats.data()?.given ?? {}) as Record<string, number>;
    const prize = pickPrize(w.prizes, given, roll);
    if (!prize) throw new HttpsError('failed-precondition', 'אין כרגע פרסים בגלגל');
    const text = await prizeText(prize);
    const expiresAt = now + w.validDays * DAY;
    const result = { prizeId: prize.id, label: prize.label, emoji: prize.emoji, text, expiresAt, redeemMinOrderAgorot: w.redeemMinOrderAgorot, rewardId: rewardRef.id };
    tx.create(rewardRef, {
      phone,
      uid,
      orderId,
      orderNumber: o.number,
      customerName: String(o.customerName ?? ''),
      prize: { id: prize.id, label: prize.label, emoji: prize.emoji, reward: prize.reward },
      text,
      redeemMinOrderAgorot: w.redeemMinOrderAgorot,
      status: 'active',
      expiresAt,
      createdAt: FieldValue.serverTimestamp(),
    });
    tx.update(orderRef, { wheel: result, updatedAt: FieldValue.serverTimestamp() });
    tx.set(statsRef(now), { given: { [prize.id]: FieldValue.increment(1) }, spins: FieldValue.increment(1) }, { merge: true });
    return result;
  });

  const o = (await orderRef.get()).data()!;
  const r = won ?? o.wheel;
  if (won) logger.info('wheel spin', { orderId, prize: won.prizeId });
  return { enabled: true, canSpin: false, slices: slicesOf(w), result: { prizeId: r.prizeId, label: r.label, emoji: r.emoji, text: r.text, expiresAt: r.expiresAt, redeemMinOrderAgorot: r.redeemMinOrderAgorot ?? 0 } };
});

/* ---------- Customer: prizes waiting at checkout (by the phone they typed, like the loyalty card) ---------- */

export async function activeWheelRewards(phone: string, now = Date.now()) {
  const snap = await db.collection(COL.wheelRewards).where('phone', '==', phone).where('status', '==', 'active').limit(10).get();
  return snap.docs.filter((d) => Number(d.data().expiresAt) > now).sort((a, b) => Number(a.data().expiresAt) - Number(b.data().expiresAt));
}

export const getWheelRewards = secureCall<WheelRewardView[]>(async (req) => {
  const uid = requireAuth(req);
  const { phone } = validate(GetWheelRewardsRequest, req.data);
  await rateLimit(`wheel:rewards:${uid}`, 30, 10 * 60);
  return (await activeWheelRewards(phone)).map((d) => {
    const r = d.data();
    return { id: d.id, label: r.prize.label, emoji: r.prize.emoji, text: r.text, expiresAt: r.expiresAt, redeemMinOrderAgorot: r.redeemMinOrderAgorot ?? 0, reward: r.prize.reward };
  });
});
