import { z } from 'zod';

const id = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);

import { ORDER_STATUSES, COVERAGES } from './constants.js';
export const OrderStatus = z.enum(ORDER_STATUSES);
export type OrderStatus = z.infer<typeof OrderStatus>;

export const Fulfillment = z.enum(['pickup', 'delivery']);
export const PaymentMethod = z.enum(['card', 'on_site']);

/** Israeli mobile/landline, digits only after normalisation. */
const phone = z
  .string()
  .transform((s) => s.replace(/[\s-]/g, ''))
  .pipe(z.string().regex(/^0\d{8,9}$/, 'מספר טלפון לא תקין'));

/** What the browser sends for one cart line. Note: no prices – the server prices everything. */
export const CartLineInput = z.object({
  itemId: id,
  quantity: z.number().int().min(1).max(20),
  /** Chosen toppings. `coverage` matters only for toppings that offer half/whole. */
  addOns: z
    .array(z.object({ id, coverage: z.enum(COVERAGES).default('whole') }).strict())
    .max(30)
    .default([]),
  note: z.string().trim().max(200).default(''),
});
export type CartLineInput = z.infer<typeof CartLineInput>;

export const Address = z.object({
  street: z.string().trim().min(2).max(100),
  houseNumber: z.string().trim().max(10).default(''),
  apartment: z.string().trim().max(20).default(''),
  notes: z.string().trim().max(200).default(''),
  /** Delivery area chosen by the customer, when the pizzeria defines areas. */
  zoneId: z.string().max(30).optional(),
});

export const CreateOrderRequest = z
  .object({
    /** Client-generated UUID so a double submit cannot create two orders. */
    idempotencyKey: z.string().uuid(),
    lines: z.array(CartLineInput).min(1).max(30),
    fulfillment: Fulfillment,
    paymentMethod: PaymentMethod,
    /** Online payment: straight to Bit, or Cardcom's page (card, Google Pay, Apple Pay). */
    payWith: z.enum(['card', 'bit']).default('card'),
    customer: z.object({
      name: z.string().trim().min(2).max(60),
      phone,
      email: z.string().trim().toLowerCase().email().max(120),
    }),
    /** Pickup orders: absent or null (the callable SDK sends `undefined` as `null`). */
    address: Address.nullish().transform((a) => a ?? undefined),
    /** "asap", or a time (epoch ms) picked from the offered slots. */
    when: z.union([z.literal('asap'), z.object({ at: z.number().int().positive() }).strict()]).default('asap'),
    note: z.string().trim().max(300).default(''),
    /** The customer agreed to get order updates on WhatsApp (explicit opt-in, required by WhatsApp). */
    notifyWhatsapp: z.boolean().default(false),
    /** Coupon code typed at checkout (checked again by the server). */
    couponCode: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{3,20}$/)
      .nullish()
      .transform((c) => c ?? undefined),
    /** Use the loyalty-card reward on this order. */
    useLoyaltyReward: z.boolean().default(false),
    /** Use a "גלגל סוסי" prize (id from getWheelRewards) on this order. */
    wheelRewardId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).nullish().transform((v) => v ?? undefined),
  })
  .strict()
  .refine((o) => o.fulfillment === 'pickup' || o.address !== undefined, {
    message: 'נדרשת כתובת למשלוח',
    path: ['address'],
  });
export type CreateOrderRequest = z.infer<typeof CreateOrderRequest>;
export type CreateOrderInput = z.input<typeof CreateOrderRequest>;

export const CreateOrderResponse = z.object({
  orderId: id,
  number: z.number().int().optional(),
  status: OrderStatus,
  totalAgorot: z.number().int(),
  /** Hosted payment page of the payment provider, when paymentMethod is "card". */
  paymentUrl: z.string().url().nullable(),
});
export type CreateOrderResponse = z.infer<typeof CreateOrderResponse>;

/** unpaidOnly: from the checkout page (back from the payment page) – never cancels an order that is already paid. */
export const CancelOrderRequest = z.object({ orderId: id, unpaidOnly: z.boolean().optional() }).strict();
/** Look up an order by its (unguessable) id, e.g. from the WhatsApp tracking link on another device. */
export const GetOrderStatusRequest = z.object({ orderId: id }).strict();
export type GetOrderStatusRequest = z.infer<typeof GetOrderStatusRequest>;
export type CancelOrderRequest = z.infer<typeof CancelOrderRequest>;

/** Priced line as stored on the order (snapshot at order time). */
export const PricedLine = z.object({
  itemId: id,
  name: z.string(),
  quantity: z.number().int(),
  unitPriceAgorot: z.number().int(),
  addOns: z.array(
    z.object({ id, name: z.string(), priceAgorot: z.number().int(), coverage: z.enum(COVERAGES).nullable() }),
  ),
  note: z.string(),
  lineTotalAgorot: z.number().int(),
});
export type PricedLine = z.infer<typeof PricedLine>;

/** The fields of `orders/{id}` that the customer may read. */
export const OrderView = z.object({
  id,
  number: z.number().int(),
  status: OrderStatus,
  fulfillment: Fulfillment,
  paymentMethod: PaymentMethod,
  lines: z.array(PricedLine),
  subtotalAgorot: z.number().int(),
  deliveryFeeAgorot: z.number().int(),
  totalAgorot: z.number().int(),
  customerName: z.string(),
  /** Epoch ms when the order should be ready (estimate for asap orders). */
  readyAt: z.number().int().nullable().default(null),
  scheduled: z.boolean().default(false),
  /** When each status was reached (ISO time). Who changed it is internal and stays out. */
  statusHistory: z.array(z.object({ status: OrderStatus, at: z.string() })).max(60).default([]),
  /** Set when the pizzeria put the order back a step after pressing a status by mistake. */
  correction: z.object({ to: OrderStatus, at: z.string() }).nullable().default(null),
  /** Deals, coupon and loyalty reward taken off the subtotal. */
  discounts: z.array(z.object({ kind: z.enum(['deal', 'coupon', 'loyalty', 'wheel']), label: z.string(), amountAgorot: z.number().int() })).default([]),
  discountAgorot: z.number().int().default(0),
  /** Card payment state for the customer (only these two fields leave the server). */
  payment: z.object({ status: z.string().default(''), cardSuffix: z.string().default('') }).nullish().transform((p) => p ?? null),
});
export type OrderView = z.infer<typeof OrderView>;
