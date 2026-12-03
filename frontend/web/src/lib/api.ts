import { httpsCallable, FunctionsError } from 'firebase/functions';
import {
  API,
  CreateOrderRequest,
  type CreateOrderInput,
  type CreateOrderResponse,
  type CancelOrderRequest,
  type OrderView,
  type CheckCouponResponse,
  type LoyaltyCardView,
  type WheelView,
  type WheelRewardView,
} from '@pizza-sosi/contracts';
import { services, ensureSignedIn } from './firebase';
import { crumb, reportError } from './errorReport';

/** Failures that are our fault (not "the coupon expired"): server crashed, timed out, refused us. */
function unexpected(e: unknown): boolean {
  if (!(e instanceof FunctionsError)) return false; // offline etc. – the customer's network
  if (['functions/internal', 'functions/unknown', 'functions/deadline-exceeded', 'functions/unauthenticated', 'functions/permission-denied'].includes(e.code)) return true;
  // Our own business answers are in Hebrew; anything else is a real problem.
  return !/[\u0590-\u05FF]/.test(e.message);
}

/** The only door from the browser to the backend. */
async function call<Req, Res>(name: string, data: Req): Promise<Res> {
  try {
    await ensureSignedIn();
    const { functions } = await services();
    const fn = httpsCallable<Req, Res>(functions, name, { limitedUseAppCheckTokens: true });
    const res = await fn(data);
    crumb('api', `${name} ✓`);
    return res.data;
  } catch (e) {
    const code = e instanceof FunctionsError ? e.code.replace('functions/', '') : 'network';
    crumb('api', `${name} ✗ ${code}${e instanceof FunctionsError && /[\u0590-\u05FF]/.test(e.message) ? ': ' + e.message : ''}`);
    if (unexpected(e)) void reportError('server', e, `${name} (${code})`);
    throw e;
  }
}

export async function createOrder(input: CreateOrderInput): Promise<CreateOrderResponse> {
  // Validate locally only for quick feedback; the server validates again and decides.
  const parsed = CreateOrderRequest.parse(input);
  return call(API.createOrder, parsed);
}

export function cancelOrder(input: CancelOrderRequest) {
  return call<CancelOrderRequest, { status: string }>(API.cancelOrder, input);
}

export function errorMessage(e: unknown): string {
  if (e instanceof FunctionsError) {
    // Our server sends Hebrew messages; anything else (internal, network, timeout) gets a friendly text.
    if (e.code === 'functions/internal' || e.code === 'functions/unavailable' || e.code === 'functions/deadline-exceeded' || !/[\u0590-\u05FF]/.test(e.message))
      return 'משהו השתבש ולא הצלחנו לשלוח. נסו שוב בעוד רגע, או התקשרו אלינו';
    // The SDK may append the HTTP status ("… [400]") – not for customers' eyes.
    return e.message.replace(/\s*\[\d{3}\]\s*$/, '');
  }
  return 'אין חיבור. בדקו את האינטרנט ונסו שוב';
}

/** Read-only tracking for links opened on another device (e.g. from WhatsApp). */
export function getOrderStatus(orderId: string) {
  return call<{ orderId: string }, OrderView & { mine: boolean; loyalty?: LoyaltyCardView | null }>(API.getOrderStatus, { orderId });
}

/** Is this coupon code valid (for this phone)? Throws with a Hebrew reason when not. */
export function checkCoupon(code: string, phone?: string) {
  return call<{ code: string; phone?: string }, CheckCouponResponse>(API.checkCoupon, { code, ...(phone ? { phone } : {}) });
}

/** The loyalty card for the phone typed at checkout (counts only). */
export function getLoyalty(phone: string) {
  return call<{ phone: string }, LoyaltyCardView | null>(API.getLoyalty, { phone });
}

/** "גלגל סוסי" on the order page: can this order spin, and the result once it did. */
export function getWheel(orderId: string) {
  return call<{ orderId: string }, WheelView>(API.getWheel, { orderId });
}
export function spinWheel(orderId: string) {
  return call<{ orderId: string }, WheelView>(API.spinWheel, { orderId });
}
/** Prizes waiting for this phone (checkout). */
export function getWheelRewards(phone: string) {
  return call<{ phone: string }, WheelRewardView[]>(API.getWheelRewards, { phone });
}
