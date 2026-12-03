/**
 * Zod-free part of the contracts: plain constants and helpers.
 * The browser's first page load imports only this file (no validation library).
 */
export * from './money.js';
export * from './hours.js';

/** The built-in categories (they can be renamed or hidden, not deleted). The owner can add more in the admin. */
export const CATEGORY_IDS = ['pizzas', 'toasts', 'burgers', 'salads', 'drinks', 'specials'] as const;
type Category = (typeof CATEGORY_IDS)[number];
export const CATEGORY_LABELS: Record<Category, string> = {
  pizzas: 'פיצות',
  specials: 'מיוחדים',
  toasts: 'טוסטים',
  burgers: 'המבורגרים',
  salads: 'סלטים',
  drinks: 'שתייה',
};
/** One item of the category, e.g. for "פיצה חינם". */
export const CATEGORY_SINGULAR: Record<Category, string> = {
  pizzas: 'פיצה',
  specials: 'מנה מיוחדת',
  toasts: 'טוסט',
  burgers: 'המבורגר',
  salads: 'סלט',
  drinks: 'שתייה',
};

/** A menu category as the owner set it up (settings/store → categories; the order of the list is the order on the site). */
export interface CategoryDef {
  id: string;
  label: string;
  /** One item of the category, e.g. for "פיצה חינם". */
  singular: string;
  emoji: string;
  /** Hidden from the site (its dishes too) – e.g. a seasonal category. */
  hidden?: boolean;
}
const DEFAULT_EMOJI: Record<Category, string> = { pizzas: '🍕', specials: '⭐', toasts: '🥪', burgers: '🍔', salads: '🥗', drinks: '🥤' };
export const DEFAULT_CATEGORIES: CategoryDef[] = CATEGORY_IDS.map((id) => ({ id, label: CATEGORY_LABELS[id], singular: CATEGORY_SINGULAR[id], emoji: DEFAULT_EMOJI[id] }));
export const isBuiltInCategory = (id: string) => (CATEGORY_IDS as readonly string[]).includes(id);

/** The categories in use: the owner's list, plus any built-in one missing from it (so nothing ever disappears). */
export function categoriesOf(store: { categories?: CategoryDef[] | null } | null | undefined): CategoryDef[] {
  const list = store?.categories?.length ? store.categories : DEFAULT_CATEGORIES;
  const have = new Set(list.map((c) => c.id));
  return [...list, ...DEFAULT_CATEGORIES.filter((c) => !have.has(c.id))];
}
export const categoryLabel = (cats: CategoryDef[], id: string) => cats.find((c) => c.id === id)?.label ?? (CATEGORY_LABELS as Record<string, string>)[id] ?? id;
export const categorySingular = (cats: CategoryDef[], id: string) =>
  cats.find((c) => c.id === id)?.singular || (CATEGORY_SINGULAR as Record<string, string>)[id] || categoryLabel(cats, id);
export const categoryEmoji = (cats: CategoryDef[], id: string) => cats.find((c) => c.id === id)?.emoji || '🍽️';

/**
 * Order flow (the owner moves it forward from the admin page):
 *   placed → accepted → preparing → almost_ready → ready (pickup)            → completed
 *                                               ↘ out_for_delivery (delivery) → completed
 * Card orders start as pending_payment and become "placed" when the payment is approved.
 */
export const ORDER_STATUSES = [
  'pending_payment',
  'placed',
  'accepted',
  'preparing',
  'almost_ready',
  'ready',
  'out_for_delivery',
  'completed',
  'cancelled',
] as const;
type Status = (typeof ORDER_STATUSES)[number];
export const ORDER_STATUS_LABELS: Record<Status, string> = {
  pending_payment: 'ממתינה לתשלום',
  placed: 'הזמנה חדשה',
  accepted: 'התקבלה',
  preparing: 'בהכנה',
  almost_ready: 'כמעט מוכנה',
  ready: 'מוכנה לאיסוף',
  out_for_delivery: 'בדרך אליך',
  completed: 'הושלמה',
  cancelled: 'בוטלה',
};

/** Labels the owner can put on a menu item (shown as badges, usable as menu filters). */
export const ITEM_TAGS = ['recommended', 'new', 'spicy', 'vegetarian', 'vegan'] as const;
export type ItemTag = (typeof ITEM_TAGS)[number];
export const ITEM_TAG_LABELS: Record<ItemTag, { label: string; icon: string }> = {
  recommended: { label: 'מומלץ', icon: '⭐' },
  new: { label: 'חדש', icon: '✨' },
  spicy: { label: 'חריף', icon: '🌶️' },
  vegetarian: { label: 'צמחוני', icon: '🌱' },
  vegan: { label: 'טבעוני', icon: '🥦' },
};

/** Statuses that can trigger a WhatsApp update to the customer (the owner picks which in the admin). */
export const NOTIFY_STATUSES = ['accepted', 'preparing', 'almost_ready', 'ready', 'out_for_delivery', 'cancelled'] as const;
export type NotifyStatus = (typeof NOTIFY_STATUSES)[number];

/** How a status reads in the "pressed by mistake" apology to the customer ("ההזמנה שלך כרגע: …"). */
export const CORRECTION_STATUS_TEXT: Partial<Record<Status, string>> = {
  placed: 'התקבלה ומחכה לאישור',
  accepted: 'אושרה',
  preparing: 'בהכנה',
  almost_ready: 'כמעט מוכנה',
  ready: 'מוכנה לאיסוף',
  out_for_delivery: 'בדרך אליך',
};

/** The steps a customer sees, by fulfillment. */
export const ORDER_STEPS: Record<'pickup' | 'delivery', readonly Status[]> = {
  pickup: ['placed', 'accepted', 'preparing', 'almost_ready', 'ready'],
  delivery: ['placed', 'accepted', 'preparing', 'almost_ready', 'out_for_delivery'],
};

/** Names of the callable functions – the API surface. */
export const API = {
  createOrder: 'createOrder',
  cancelOrder: 'cancelOrder',
  getOrderStatus: 'getOrderStatus',
  adminSetOrderStatus: 'adminSetOrderStatus',
  adminCorrectOrderStatus: 'adminCorrectOrderStatus',
  adminUpsertDeal: 'adminUpsertDeal',
  adminDeleteDeal: 'adminDeleteDeal',
  adminUpsertCoupon: 'adminUpsertCoupon',
  adminDeleteCoupon: 'adminDeleteCoupon',
  adminUpdateLoyalty: 'adminUpdateLoyalty',
  checkCoupon: 'checkCoupon',
  adminUpdatePayments: 'adminUpdatePayments',
  adminUpdateCourier: 'adminUpdateCourier',
  adminCallCourier: 'adminCallCourier',
  adminRefundOrder: 'adminRefundOrder',
  getLoyalty: 'getLoyalty',
  adminUpdateWheel: 'adminUpdateWheel',
  adminRebuildPublicMenu: 'adminRebuildPublicMenu',
  reportClientError: 'reportClientError',
  adminResolveClientError: 'adminResolveClientError',
  getWheel: 'getWheel',
  spinWheel: 'spinWheel',
  getWheelRewards: 'getWheelRewards',
  adminUpdateStoreSettings: 'adminUpdateStoreSettings',
  adminUpsertMenuItem: 'adminUpsertMenuItem',
  adminDeleteMenuItem: 'adminDeleteMenuItem',
  adminBulkUpdateOption: 'adminBulkUpdateOption',
  requestPasswordReset: 'requestPasswordReset',
  adminSetAvailability: 'adminSetAvailability',
} as const;

export const FUNCTIONS_REGION = 'europe-west1';

/** Where a topping goes. "right"/"left" are the halves as the customer looks at the pizza; both cost the half price. */
export const COVERAGES = ['whole', 'right', 'left'] as const;
export const COVERAGE_LABELS: Record<(typeof COVERAGES)[number], string> = {
  whole: 'כל הפיצה',
  right: 'חצי ימין',
  left: 'חצי שמאל',
};
