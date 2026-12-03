import { HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { FieldValue } from "firebase-admin/firestore";
import {
  CreateOrderRequest,
  storeStatus,
  isValidScheduledTime,
  effectivePrep,
  deliveryOpen,
  localParts,
  dealIsOn,
  applyDeals,
  loyaltyDiscount,
  couponDiscount,
  couponLabel,
  type CreateOrderResponse,
  type Discount,
  categoriesOf,
} from "@pizza-sosi/contracts";
import { db, COL } from "../firebase.js";
import { secureCall } from "../security/callable.js";
import { requireAuth } from "../security/auth.js";
import { validate } from "../security/errors.js";
import { rateLimit } from "../security/rateLimit.js";
import { priceCart, PricingError } from "../domain/pricing.js";
import { initialStatus } from "../domain/orderState.js";
import { loadMenuItems, loadStoreSettings } from "../domain/store.js";
import { getPaymentProvider } from "../payments/provider.js";
import {
  loadActiveDeals,
  loadLoyaltySettings,
  loyaltyRef,
  rewardLabel,
} from "../domain/promos.js";
import { wheelDiscount } from "@pizza-sosi/contracts";
import { couponProblem, couponUseRef } from "./promos.js";
import { paymentWebhookUrl } from "./paymentWebhook.js";

export const createOrder = secureCall<CreateOrderResponse>(async (req) => {
  const uid = requireAuth(req);
  const input = validate(CreateOrderRequest, req.data);

  // Same idempotency key from the same user → return the order already created.
  const idemRef = db
    .collection(COL.idempotency)
    .doc(`${uid}_${input.idempotencyKey}`);
  const existing = await idemRef.get();
  if (existing.exists) return existing.data()!.response as CreateOrderResponse;

  await rateLimit(`order:uid:${uid}`, 5, 10 * 60);
  await rateLimit(`order:phone:${input.customer.phone}`, 8, 60 * 60);

  const settings = await loadStoreSettings();
  const now = new Date();
  // When: "asap" needs the store open now; a scheduled time must be one we could have offered.
  let readyAt: number;
  if (input.when === "asap") {
    const status = storeStatus(settings, now);
    if (status.state !== "open")
      throw new HttpsError(
        "failed-precondition",
        "הפיצריה סגורה כרגע. אפשר להזמין מראש לשעה שבה אנחנו פתוחים",
      );
    readyAt = now.getTime() + effectivePrep(settings, now) * 60000;
  } else {
    if (!isValidScheduledTime(settings, now, input.when.at))
      throw new HttpsError(
        "failed-precondition",
        "השעה שנבחרה כבר לא זמינה. בחרו שעה אחרת",
      );
    readyAt = input.when.at;
  }
  if (input.fulfillment === "delivery" && !deliveryOpen(settings, now))
    throw new HttpsError(
      "failed-precondition",
      settings.deliveryEnabled
        ? "יש עומס כרגע ומשלוחים מושהים. אפשר להזמין באיסוף עצמי"
        : "משלוחים לא זמינים כרגע",
    );

  const provider = getPaymentProvider();
  if (input.paymentMethod === "card") {
    const mode = settings.cardPayments ?? "off";
    const notYet = new HttpsError(
      "failed-precondition",
      "תשלום באשראי עוד לא זמין. אפשר לשלם במקום",
    );
    if (mode === "off") throw notYet;
    if (!(await provider.isConfigured())) {
      logger.error("card payment refused: provider credentials not readable");
      throw notYet;
    }
    if (mode === "test") {
      // While testing, only the owner's own phone can pay by card.
      const testPhone = String(
        (await db.collection(COL.settings).doc("payments").get()).data()
          ?.testPhone ?? "",
      ).replace(/\D/g, "");
      if (!testPhone || testPhone !== input.customer.phone.replace(/\D/g, "")) {
        logger.warn("card payment refused: not the test phone");
        throw new HttpsError(
          "failed-precondition",
          "האשראי במצב בדיקה – רק מהטלפון שהוגדר לבדיקה ב-admin",
        );
      }
    }
  }

  // Delivery fee and minimum: per area when the pizzeria defined areas, otherwise one for everywhere.
  let deliveryFee = 0;
  let minOrder = settings.minOrderAgorot;
  let zoneName: string | null = null;
  if (input.fulfillment === "delivery") {
    deliveryFee = settings.deliveryFeeAgorot;
    if (settings.deliveryZones.length > 0) {
      const zone = settings.deliveryZones.find(
        (z) => z.id === input.address?.zoneId,
      );
      if (!zone)
        throw new HttpsError("failed-precondition", "בחרו יישוב / אזור למשלוח");
      deliveryFee = zone.feeAgorot;
      minOrder = zone.minOrderAgorot;
      zoneName = zone.name;
    }
  }

  const menu = await loadMenuItems(input.lines.map((l) => l.itemId));
  let priced;
  try {
    priced = priceCart(input.lines, menu, deliveryFee);
  } catch (e) {
    if (e instanceof PricingError)
      throw new HttpsError("failed-precondition", e.message, { code: e.code });
    throw e;
  }
  if (priced.subtotalAgorot < minOrder)
    throw new HttpsError(
      "failed-precondition",
      `מינימום הזמנה${zoneName ? ` ל${zoneName}` : ""}: ${minOrder / 100} ₪`,
    );

  // Discounts, in this order: deals found in the cart → loyalty reward → coupon (each on what is left).
  const today = localParts(now);
  const deals = (await loadActiveDeals()).filter((d) =>
    dealIsOn(d, today.date, today.weekday),
  );
  const discounts: Discount[] = applyDeals(
    input.lines,
    deals,
    (id) => menu.get(id)?.priceAgorot,
  );
  const leftAfter = () =>
    priced.subtotalAgorot - discounts.reduce((s, d) => s + d.amountAgorot, 0);
  const phoneKey = input.customer.phone.replace(/\D/g, "");
  if (input.useLoyaltyReward) {
    const loyalty = await loadLoyaltySettings();
    if (!loyalty.enabled)
      throw new HttpsError(
        "failed-precondition",
        "כרטיסיית הנאמנות לא פעילה כרגע",
      );
    const r = loyaltyDiscount(
      loyalty.reward,
      priced.lines.map((l) => ({
        itemId: l.itemId,
        quantity: l.quantity,
        category: menu.get(l.itemId)!.category,
        basePriceAgorot: menu.get(l.itemId)!.priceAgorot,
      })),
      leftAfter(),
    );
    if ("error" in r) throw new HttpsError("failed-precondition", r.error);
    discounts.push({
      kind: "loyalty",
      label: `הטבת כרטיסייה: ${rewardLabel(loyalty, categoriesOf(settings))}`,
      amountAgorot: r.amountAgorot,
    });
  }
  const couponRef = input.couponCode
    ? db.collection(COL.coupons).doc(input.couponCode)
    : null;
  const useRef = input.couponCode
    ? couponUseRef(input.couponCode, phoneKey)
    : null;
  const cardRef = input.useLoyaltyReward ? loyaltyRef(phoneKey) : null;
  const wheelRef = input.wheelRewardId
    ? db.collection(COL.wheelRewards).doc(input.wheelRewardId)
    : null;
  const cartForPrize = priced.lines.map((l) => ({
    category: menu.get(l.itemId)!.category,
    basePriceAgorot: menu.get(l.itemId)!.priceAgorot,
  }));

  const orderRef = db.collection(COL.orders).doc();
  const counterRef = db.collection(COL.counters).doc("orders");
  const status = initialStatus(input.paymentMethod);

  // The order number comes from its own tiny transaction: the counter is locked for milliseconds, not
  // for the whole order, so a rush of orders at the same moment doesn't queue up behind it. (An order
  // refused below leaves a gap in the numbering – harmless.)
  const number = await withContentionRetry(() =>
    db.runTransaction(async (tx) => {
      const c = await tx.get(counterRef);
      const next = ((c.data()?.last as number | undefined) ?? 1000) + 1;
      tx.set(counterRef, { last: next }, { merge: true });
      return next;
    }),
  );

  const { totals } = await withContentionRetry(() =>
    db.runTransaction(async (tx) => {
      // All reads first (Firestore transactions), then checks, then writes.
      const [coupon, use, card, prize] = await Promise.all([
        couponRef ? tx.get(couponRef) : null,
        useRef ? tx.get(useRef) : null,
        cardRef ? tx.get(cardRef) : null,
        wheelRef ? tx.get(wheelRef) : null,
      ]);
      const all = [...discounts];
      // "גלגל סוסי" prize: this phone's, still active and not expired; after the loyalty reward, before a coupon.
      if (prize) {
        const p = prize.data();
        if (
          !p ||
          p.phone !== phoneKey ||
          p.status !== "active" ||
          Number(p.expiresAt) <= now.getTime()
        )
          throw new HttpsError(
            "failed-precondition",
            "הזכייה בגלגל כבר לא בתוקף",
          );
        const left =
          priced.subtotalAgorot - all.reduce((s, d) => s + d.amountAgorot, 0);
        if (left < Number(p.redeemMinOrderAgorot ?? 0))
          throw new HttpsError(
            "failed-precondition",
            `הזכייה בגלגל בתוקף מהזמנה של ${Number(p.redeemMinOrderAgorot) / 100} ₪`,
          );
        const r = wheelDiscount(p.prize.reward, cartForPrize, left);
        if ("error" in r) throw new HttpsError("failed-precondition", r.error);
        all.push({
          kind: "wheel",
          label: `גלגל סוסי: ${p.prize.label}`,
          amountAgorot: r.amountAgorot,
        });
      }
      if (coupon) {
        const cd = coupon.data();
        const problem = couponProblem(
          cd,
          now,
          Boolean(cd?.oncePerPhone && use?.exists),
        );
        if (problem) throw new HttpsError("failed-precondition", problem);
        const left =
          priced.subtotalAgorot - all.reduce((s, d) => s + d.amountAgorot, 0);
        const r = couponDiscount(
          {
            type: cd!.type,
            value: cd!.value,
            minOrderAgorot: Number(cd!.minOrderAgorot ?? 0),
          },
          left,
        );
        if ("error" in r) throw new HttpsError("failed-precondition", r.error);
        all.push({
          kind: "coupon",
          label: couponLabel({
            code: input.couponCode!,
            type: cd!.type,
            value: cd!.value,
          }),
          amountAgorot: r.amountAgorot,
        });
      }
      if (card && !(Number(card.data()?.rewards ?? 0) > 0))
        throw new HttpsError(
          "failed-precondition",
          "אין כרגע הטבה זמינה בכרטיסייה",
        );
      const discountAgorot = Math.min(
        priced.subtotalAgorot,
        all.reduce((s, d) => s + d.amountAgorot, 0),
      );
      const t = {
        discounts: all,
        discountAgorot,
        totalAgorot:
          priced.subtotalAgorot - discountAgorot + priced.deliveryFeeAgorot,
      };

      const next = number;
      if (coupon && couponRef && useRef) {
        tx.update(couponRef, { usedCount: FieldValue.increment(1) });
        tx.set(useRef, {
          orderId: orderRef.id,
          at: FieldValue.serverTimestamp(),
        });
      }
      if (card && cardRef)
        tx.update(cardRef, {
          rewards: FieldValue.increment(-1),
          updatedAt: FieldValue.serverTimestamp(),
        });
      if (prize && wheelRef)
        tx.update(wheelRef, {
          status: "used",
          usedOrderId: orderRef.id,
          usedAt: FieldValue.serverTimestamp(),
        });
      tx.create(orderRef, {
        uid,
        number: next,
        status,
        fulfillment: input.fulfillment,
        paymentMethod: input.paymentMethod,
        lines: priced.lines,
        subtotalAgorot: priced.subtotalAgorot,
        discounts: t.discounts,
        discountAgorot: t.discountAgorot,
        couponCode: input.couponCode ?? null,
        loyalty: { redeemed: Boolean(card), stamped: false },
        ...(prize ? { wheelRedeemed: { rewardId: wheelRef!.id } } : {}),
        deliveryFeeAgorot: priced.deliveryFeeAgorot,
        totalAgorot: t.totalAgorot,
        customerName: input.customer.name,
        // Contact details: readable only by the customer and staff (see firestore.rules).
        contact: { phone: input.customer.phone, email: input.customer.email },
        address: input.address
          ? { ...input.address, ...(zoneName && { zoneName }) }
          : null,
        note: input.note,
        readyAt,
        scheduled: input.when !== "asap",
        notify: { whatsapp: input.notifyWhatsapp },
        payment: {
          provider: provider.name,
          providerRef: null,
          status: input.paymentMethod === "card" ? "pending" : "on_site",
        },
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        statusHistory: [{ status, at: new Date().toISOString(), by: "system" }],
      });
      return { totals: t };
    }),
  );

  let paymentUrl: string | null = null;
  if (input.paymentMethod === "card") {
    // Back to the site the customer came from (only our own sites).
    const o = String(req.rawRequest.headers.origin ?? "");
    const origin =
      /^https:\/\/(pizza-sosi\.co\.il|www\.pizza-sosi\.co\.il|pizza-sosi[a-z-]*\.web\.app)$/.test(
        o,
      ) || /^http:\/\/localhost:\d+$/.test(o)
        ? o
        : "https://pizza-sosi.co.il";
    try {
      const page = await provider.createPaymentPage({
        orderId: orderRef.id,
        amountAgorot: totals.totalAgorot,
        description: `פיצה סוסי – הזמנה #${number}`,
        customer: input.customer,
        successUrl: `${origin}/order/${orderRef.id}`,
        cancelUrl: `${origin}/checkout?paycancel=${orderRef.id}`,
        notifyUrl: paymentWebhookUrl(),
        receiptLines: receiptLines(priced, totals, number),
      });
      // Bit asked for but not enabled on the terminal: Cardcom's page still takes the payment.
      paymentUrl =
        input.payWith === "bit" && page.bitUrl ? page.bitUrl : page.url;
      await orderRef.update({ "payment.providerRef": page.providerRef });
    } catch (e) {
      // No payment page: cancel the order right away (gives back a coupon/reward) and tell the customer.
      logger.error("payment page failed", {
        orderId: orderRef.id,
        error: (e as Error).message,
      });
      await orderRef.update({
        status: "cancelled",
        updatedAt: FieldValue.serverTimestamp(),
        statusHistory: FieldValue.arrayUnion({
          status: "cancelled",
          at: new Date().toISOString(),
          by: "system",
        }),
        cancellation: {
          by: "system",
          reason: "דף התשלום לא נפתח",
          from: status,
          at: new Date().toISOString(),
        },
      });
      throw new HttpsError(
        "unavailable",
        "דף התשלום לא נפתח כרגע. אפשר לנסות שוב או לבחור תשלום במקום",
      );
    }
  }

  const response: CreateOrderResponse = {
    orderId: orderRef.id,
    number,
    status,
    totalAgorot: totals.totalAgorot,
    paymentUrl,
  };
  await idemRef.set({ response, createdAt: FieldValue.serverTimestamp() });
  logger.info("order created", {
    orderId: orderRef.id,
    number,
    total: totals.totalAgorot,
    discount: totals.discountAgorot,
    method: input.paymentMethod,
  });
  return response;
});

/**
 * Receipt lines that add up exactly to what the customer pays. Item by item (+ delivery) when there is
 * no discount; with a discount, one line for the whole order, so the sum always matches the charge.
 */
export function receiptLines(
  priced: {
    lines: { name: string; quantity: number; unitPriceAgorot: number }[];
    deliveryFeeAgorot: number;
  },
  totals: { discountAgorot: number; totalAgorot: number },
  number: number,
): { description: string; quantity: number; unitAgorot: number }[] {
  if (totals.discountAgorot > 0)
    return [
      {
        description: `הזמנה #${number} – פיצה סוסי`,
        quantity: 1,
        unitAgorot: totals.totalAgorot,
      },
    ];
  const lines = priced.lines.map((l) => ({
    description: l.name,
    quantity: l.quantity,
    unitAgorot: l.unitPriceAgorot,
  }));
  if (priced.deliveryFeeAgorot > 0)
    lines.push({
      description: "משלוח",
      quantity: 1,
      unitAgorot: priced.deliveryFeeAgorot,
    });
  return lines;
}

/**
 * Runs a Firestore transaction again when it lost a lock race (ABORTED / lock timeout) – what a rush of
 * orders at the same second causes – with a short random pause, instead of failing the customer's order.
 */
export async function withContentionRetry<T>(
  run: () => Promise<T>,
  attempts = 6,
): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await run();
    } catch (e) {
      const code = (e as { code?: number | string }).code;
      const contention =
        code === 10 ||
        code === "aborted" ||
        /ABORTED|lock timeout|contention/i.test(String((e as Error).message));
      if (!contention || i >= attempts) throw e;
      await new Promise((r) => setTimeout(r, 40 * i + Math.random() * 160 * i));
    }
  }
}
