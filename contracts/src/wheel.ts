import { z } from 'zod';
import type { WheelReward } from './pricing.js';

/* ---------- "גלגל סוסי": a spin after a completed order, the prize is for the next order ----------
 * `settings/wheel` – owner only (the chances stay private); `wheelRewards/{id}` – server only;
 * `wheelStats/{YYYY-MM}` – how many of each prize were given this month (monthly limits).
 */

const prizeId = z.string().regex(/^[a-z0-9_-]{2,40}$/);

/** What the prize gives on the next order – same shapes as the loyalty reward, plus a cap for percent. */
export const WheelRewardSchema = z.discriminatedUnion('type', [
  /** One item of a category free (the most expensive one in the cart), up to maxAgorot (0 = no cap). */
  z.object({ type: z.literal('item'), category: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/), maxAgorot: z.number().int().min(0).max(100_000) }).strict(),
  /** ₪ off ("ההזמנה עלינו עד 100 ₪" is an amount prize). */
  z.object({ type: z.literal('amount'), amountAgorot: z.number().int().min(100).max(100_000) }).strict(),
  /** % off, up to maxAgorot (0 = no cap). */
  z.object({ type: z.literal('percent'), percent: z.number().int().min(1).max(100), maxAgorot: z.number().int().min(0).max(100_000) }).strict(),
]);

export const WheelPrizeSchema = z
  .object({
    id: prizeId,
    label: z.string().trim().min(2).max(30),
    emoji: z.string().trim().max(8).default('🎁'),
    /** Chance in percent (all active prizes add up to 100). */
    chance: z.number().min(0).max(100),
    /** At most this many winners a month (null = no limit); when reached the prize is skipped until next month. */
    monthlyLimit: z.number().int().min(1).max(10_000).nullable().default(null),
    active: z.boolean().default(true),
    reward: WheelRewardSchema,
  })
  .strict();
export type WheelPrize = z.infer<typeof WheelPrizeSchema>;

export const WheelSettings = z
  .object({
    enabled: z.boolean(),
    /** Orders below this (after discounts, without delivery) don't get a spin. */
    minOrderAgorot: z.number().int().min(0).max(100_000),
    /** Days the prize can be used. */
    validDays: z.number().int().min(1).max(90),
    /** The next order must reach this to use the prize. */
    redeemMinOrderAgorot: z.number().int().min(0).max(100_000),
    prizes: z.array(WheelPrizeSchema).min(2).max(20),
  })
  .strict()
  .refine((w) => new Set(w.prizes.map((p) => p.id)).size === w.prizes.length, { message: 'פרס כפול', path: ['prizes'] })
  .refine((w) => Math.abs(w.prizes.filter((p) => p.active).reduce((s, p) => s + p.chance, 0) - 100) < 0.01, {
    message: 'סך הסיכויים של הפרסים הפעילים חייב להיות 100%',
    path: ['prizes'],
  })
  .refine((w) => w.prizes.filter((p) => p.active && p.chance > 0).length >= 2, { message: 'צריך לפחות 2 פרסים פעילים', path: ['prizes'] });
export type WheelSettings = z.infer<typeof WheelSettings>;

export const DEFAULT_WHEEL: WheelSettings = {
  enabled: false,
  minOrderAgorot: 6000,
  validDays: 14,
  redeemMinOrderAgorot: 5000,
  prizes: [
    { id: 'drink', label: 'שתייה חינם', emoji: '🥤', chance: 30, monthlyLimit: null, active: true, reward: { type: 'item', category: 'drinks', maxAgorot: 1000 } },
    { id: 'topping', label: 'תוספת עלינו', emoji: '🫒', chance: 25, monthlyLimit: null, active: true, reward: { type: 'amount', amountAgorot: 600 } },
    { id: 'p10', label: '10% הנחה', emoji: '🏷️', chance: 20, monthlyLimit: null, active: true, reward: { type: 'percent', percent: 10, maxAgorot: 2000 } },
    { id: 'upsize', label: 'הגדלה עלינו', emoji: '⬆️', chance: 12, monthlyLimit: null, active: true, reward: { type: 'amount', amountAgorot: 1500 } },
    { id: 'p20', label: '20% הנחה', emoji: '🔥', chance: 8, monthlyLimit: null, active: true, reward: { type: 'percent', percent: 20, maxAgorot: 3000 } },
    { id: 'pizza', label: 'פיצה חינם', emoji: '🍕', chance: 4, monthlyLimit: 10, active: true, reward: { type: 'item', category: 'pizzas', maxAgorot: 7000 } },
    { id: 'jackpot', label: 'ההזמנה עלינו', emoji: '🎉', chance: 1, monthlyLimit: 2, active: true, reward: { type: 'amount', amountAgorot: 10000 } },
  ],
};

/* ---------- Requests ---------- */

export const WheelOrderRequest = z.object({ orderId: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/) }).strict();
export const GetWheelRewardsRequest = z.object({
  phone: z
    .string()
    .transform((s) => s.replace(/[\s-]/g, ''))
    .pipe(z.string().regex(/^0\d{8,9}$/, 'מספר טלפון לא תקין')),
}).strict();

/** What the wheel shows on the order page. Chances are not sent – the slices are equal on screen. */
export type WheelView = {
  enabled: boolean;
  /** Can spin now (order completed, reached the minimum, not spun yet). */
  canSpin: boolean;
  /** Why not, in words (e.g. "מהזמנה של 60 ₪"). */
  reason?: string;
  slices: { id: string; label: string; emoji: string }[];
  /** After the spin. */
  result?: { prizeId: string; label: string; emoji: string; text: string; expiresAt: number; redeemMinOrderAgorot: number };
};

/** A prize waiting for the customer's next order (checkout). */
export type WheelRewardView = { id: string; label: string; emoji: string; text: string; expiresAt: number; redeemMinOrderAgorot: number; reward: WheelReward };

