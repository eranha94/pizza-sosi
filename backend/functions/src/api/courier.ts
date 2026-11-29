import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { FieldValue } from 'firebase-admin/firestore';
import { UpdateCourierRequest, CallCourierRequest, formatAgorot } from '@pizza-sosi/contracts';
import { db, COL } from '../firebase.js';
import { secureCall } from '../security/callable.js';
import { requireStaff } from '../security/auth.js';
import { validate } from '../security/errors.js';
import { audit } from '../security/audit.js';
import { loadWhatsappConfig, sendTemplate, toWhatsappNumber, COURIER_TEMPLATE } from '../notify/whatsapp.js';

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
};

/** The message parts: [number, name, phone, address, collect] and the Waze search text. */
export function courierMessage(o: OrderDoc, city: string) {
  const a = o.address ?? {};
  const street = [a.street, a.houseNumber].filter(Boolean).join(' ');
  const address = [street, a.apartment ? `דירה ${a.apartment}` : '', a.zoneName ?? '', a.notes ? `(${a.notes})` : ''].filter(Boolean).join(', ');
  const collect =
    o.paymentMethod === 'card'
      ? o.payment?.status === 'approved'
        ? 'שולם אונליין – אין גבייה'
        : 'תשלום אונליין לא אושר – לבדוק בחנות'
      : `${formatAgorot(o.totalAgorot)} (תשלום במקום)`;
  return {
    params: [String(o.number), oneLine(o.customerName ?? ''), oneLine(o.contact?.phone ?? '', 20), oneLine(address, 200), oneLine(collect, 60)],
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
  const { params, waze } = courierMessage(o, String(courier.data()?.city ?? ''));
  try {
    await sendTemplate(cfg, { to, template: COURIER_TEMPLATE, language: cfg.language, bodyParams: params, buttonParam: waze, exactName: true });
  } catch (e) {
    logger.error('courier whatsapp failed', { orderId, error: (e as Error).message });
    throw new HttpsError('unavailable', 'ההודעה לשליח לא נשלחה. אפשר לנסות שוב או להתקשר אליו');
  }
  const at = Date.now();
  await ref.update({ courierCalledAt: at, courierCalls: FieldValue.increment(1) });
  await audit(uid, 'order.courier', orderId, {});
  return { ok: true, at };
});
