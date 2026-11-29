import { HttpsError } from 'firebase-functions/v2/https';
import { FieldValue } from 'firebase-admin/firestore';
import { CancelOrderRequest, type OrderStatus } from '@pizza-sosi/contracts';
import { db, COL } from '../firebase.js';
import { secureCall } from '../security/callable.js';
import { requireAuth } from '../security/auth.js';
import { validate } from '../security/errors.js';
import { customerCanCancel } from '../domain/orderState.js';
import { getPaymentProvider } from '../payments/provider.js';
import { logger } from 'firebase-functions';

export const cancelOrder = secureCall<{ status: OrderStatus }>(async (req) => {
  const uid = requireAuth(req);
  const { orderId, unpaidOnly } = validate(CancelOrderRequest, req.data);
  const ref = db.collection(COL.orders).doc(orderId);

  // Waiting for payment: ask the card company first – the customer may have paid and only then pressed "back".
  const first = await ref.get();
  if (first.exists && first.data()!.uid === uid && first.data()!.status === 'pending_payment' && first.data()!.payment?.providerRef) {
    try {
      const r = await getPaymentProvider().getResult(String(first.data()!.payment.providerRef));
      if (r.status === 'approved') {
        logger.warn('cancel refused: order already paid', { orderId });
        return { status: 'pending_payment' as OrderStatus }; // the payment notice moves it to "placed"
      }
    } catch (e) {
      logger.warn('cancel: payment lookup failed', { orderId, error: (e as Error).message });
    }
  }

  let result: OrderStatus = 'cancelled';
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    // Same answer for "not found" and "not yours" so order ids cannot be probed.
    if (!snap.exists || snap.data()!.uid !== uid) throw new HttpsError('not-found', 'ההזמנה לא נמצאה');
    const status = snap.data()!.status as OrderStatus;
    // Back from the payment page after paying: leave the paid order alone.
    if (unpaidOnly && status !== 'pending_payment') {
      result = status;
      return;
    }
    if (!customerCanCancel(status)) throw new HttpsError('failed-precondition', 'ההזמנה כבר בהכנה ואי אפשר לבטל אותה באתר. התקשרו אלינו');
    const paidByCard = snap.data()!.payment?.status === 'approved';
    const at = new Date().toISOString();
    tx.update(ref, {
      status: 'cancelled',
      // Card refunds are done by staff from the admin page (or automatically once the provider is connected).
      refundRequired: paidByCard,
      updatedAt: FieldValue.serverTimestamp(),
      statusHistory: FieldValue.arrayUnion({ status: 'cancelled', at, by: 'customer' }),
      // From the payment page (back / "cancel" there) the customer never paid; otherwise they cancelled on the tracking page.
      cancellation: { by: 'customer', reason: status === 'pending_payment' ? 'יצא מדף התשלום בלי לשלם' : 'ביטל בעמוד מעקב ההזמנה', from: status, at },
    });
  });
  return { status: result };
});
