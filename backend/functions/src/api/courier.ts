import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { FieldValue } from 'firebase-admin/firestore';
import { UpdateCourierRequest, CallCourierRequest, formatAgorot } from '@pizza-sosi/contracts';
import { db, COL } from '../firebase.js';
import { secureCall } from '../security/callable.js';
import { requireStaff } from '../security/auth.js';
import { validate } from '../security/errors.js';
import { audit } from '../security/audit.js';
import { loadWhatsappConfig, sendTemplate, toWhatsappNumber, isUnapprovedTemplate, COURIER_TEMPLATE, COURIER_TEMPLATE_SPLIT } from '../notify/whatsapp.js';

/*
 * "🛵 קריאה לשליח": one press on a delivery order sends the courier a WhatsApp from the business number –
 * order number, customer, address, what to collect, and a Waze button to the address.
 * The courier's phone is private (settings/courier, owner-only).
 */
const courierRef = () => db.collection(COL.settings).doc('courier');

export const adminUpdateCourier = secureCall<{ ok: true }>(async (req) => {
  const { uid } = requireStaff(req, ['owner']);
  const { phone, city } = validate(UpdateCourierRequest, req.data);
  await courierRef().set({ phone, city, updatedAt: FieldValue.serverTimestamp(), updatedBy: uid });
  await audit(uid, 'courier.update', 'courier', { hasPhone: Boolean(phone) });
  return { ok: true };
});

/** WhatsApp template parameters can't hold line breaks, tabs or long runs of spaces. */
export const oneLine = (s: string, max = 120) => s.replace(/[\t\r\n]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, max) || '-';

type OrderDoc = {
  number: number;
  status: string;
  fulfillment: string;
  customerName?: string;
  contact?: { phone?: string };
  address?: { street?: string; houseNumber?: string; apartment?: string; notes?: string; zoneName?: string } | null;
  paymentMethod?: string;
  payment?: { status?: string };
  totalAgorot: number;
  deliveryFeeAgorot?: number;
};

/**
 * The message parts and the Waze search text.
 * split: [number, name, phone, address, order cost, delivery fee, collect] for the new template;
 * params: [number, name, phone, address, collect-with-breakdown] for the original one.
 */
export function courierMessage(o: OrderDoc, city: string) {
  const a = o.address ?? {};
  const street = [a.street, a.houseNumber].filter(Boolean).join(' ');
  const address = [street, a.apartment ? `דירה ${a.apartment}` : '', a.zoneName ?? '', a.notes ? `(${a.notes})` : ''].filter(Boolean).join(', ');
  const fee = Math.max(0, Math.min(o.deliveryFeeAgorot ?? 0, o.totalAgorot));
  const food = o.totalAgorot - fee;
  const collect =
    o.paymentMethod === 'card'
      ? o.payment?.status === 'approved'
        ? 'שולם אונליין – אין גבייה'
        : 'תשלום אונליין לא אושר – לבדוק בחנות'
      : `${formatAgorot(o.totalAgorot)} (תשלום במקום)`;
  const feeText = fee ? formatAgorot(fee) : 'חינם';
  const head = [String(o.number), oneLine(o.customerName ?? ''), oneLine(o.contact?.phone ?? '', 20), oneLine(address, 200)];
  return {
    split: [...head, formatAgorot(food), feeText, oneLine(collect, 60)],
    params: [...head, oneLine(`${collect} | הזמנה ${formatAgorot(food)} + משלוח ${feeText}`, 120)],
    waze: encodeURIComponent([street, city].filter(Boolean).join(' ')),
  };
}

const CALLABLE = new Set(['accepted', 'preparing', 'almost_ready', 'ready', 'out_for_delivery']);

export const adminCallCourier = secureCall<{ ok: true; at: number }>(async (req) => {
  const { uid } = requireStaff(req);
  const { orderId } = validate(CallCourierRequest, req.data);
  const ref = db.collection(COL.orders).doc(orderId);
  const [snap, courier, cfg] = await Promise.all([ref.get(), courierRef().get(), loadWhatsappConfig()]);
  const o = snap.data() as OrderDoc | undefined;
  if (!o) throw new HttpsError('not-found', 'ההזמנה לא נמצאה');
  if (o.fulfillment !== 'delivery') throw new HttpsError('failed-precondition', 'זו הזמנת איסוף');
  if (!CALLABLE.has(o.status)) throw new HttpsError('failed-precondition', 'אפשר לקרוא לשליח רק להזמנה פעילה');
  const to = toWhatsappNumber(String(courier.data()?.phone ?? ''));
  if (!to) throw new HttpsError('failed-precondition', 'לא הוגדר טלפון שליח (בעלים ← חנות ← שליח)');
  if (!cfg) throw new HttpsError('failed-precondition', 'וואטסאפ לא מחובר');
  const { split, params, waze } = courierMessage(o, String(courier.data()?.city ?? ''));
  const send = (template: string, bodyParams: string[]) => sendTemplate(cfg, { to, template, language: cfg.language, bodyParams, buttonParam: waze, exactName: true });
  try {
    try {
      await send(COURIER_TEMPLATE_SPLIT, split);
    } catch (e) {
      if (!isUnapprovedTemplate(e)) throw e;
      await send(COURIER_TEMPLATE, params); // the split version isn't approved yet
    }
  } catch (e) {
    logger.error('courier whatsapp failed', { orderId, error: (e as Error).message });
    throw new HttpsError('unavailable', 'ההודעה לשליח לא נשלחה. אפשר לנסות שוב או להתקשר אליו');
  }
  const at = Date.now();
  await ref.update({ courierCalledAt: at, courierCalls: FieldValue.increment(1) });
  await audit(uid, 'order.courier', orderId, {});
  return { ok: true, at };
});
