import { useEffect, useState } from 'react';
import { collection, onSnapshot, orderBy, query, where, limit } from 'firebase/firestore';
import { API, ORDER_STATUS_LABELS, ORDER_STEPS, COVERAGE_LABELS, formatAgorot, formatTime, type OrderStatus } from '@pizza-sosi/contracts';
import { db, callAdmin } from './firebase';
import { isNew, isLate, dueAt, shouldStart, startAt, cancelInfo, type AdminOrder, type ActiveOrders } from './orders';
import { CancelDialog } from './CancelDialog';
import { ensurePublicMenu, startHourlyMenuCheck } from './publicMenu';
import { useKitchenMode } from './kitchen';
import { SoldOut } from './SoldOut';
import { BusyMode } from './BusyMode';

/** The main forward step for each status (one big button), plus cancel where allowed. */
function nextStep(o: AdminOrder): { to: OrderStatus; label: string } | null {
  switch (o.status) {
    case 'placed':
      return { to: 'accepted', label: '✓ התקבלה' };
    case 'accepted':
      return { to: 'preparing', label: 'התחלת הכנה' };
    case 'preparing':
      return { to: 'almost_ready', label: 'כמעט מוכנה' };
    case 'almost_ready':
      return o.fulfillment === 'delivery' ? { to: 'out_for_delivery', label: '🛵 נאספה ע״י השליח' } : { to: 'ready', label: 'מוכנה לאיסוף' };
    case 'ready':
      return { to: 'completed', label: 'נאספה ע״י הלקוח' };
    case 'out_for_delivery':
      return { to: 'completed', label: 'נמסרה ללקוח' };
    default:
      return null;
  }
}
/** Skip "almost ready" when it's already done. */
function shortcut(o: AdminOrder): { to: OrderStatus; label: string } | null {
  if (o.status !== 'preparing') return null;
  return o.fulfillment === 'delivery' ? { to: 'out_for_delivery', label: 'ישר לשליח' } : { to: 'ready', label: 'ישר למוכנה' };
}
/**
 * "Pressed by mistake": the earlier steps the order can go back to (the server checks the same rule).
 * Not for orders the customer cancelled themselves, nor older than a day.
 */
function correctionTargets(o: AdminOrder): OrderStatus[] {
  const created = o.createdAt?.toMillis?.() ?? 0;
  if (Date.now() - created > 24 * 60 * 60_000) return [];
  const steps = ORDER_STEPS[o.fulfillment] as readonly OrderStatus[];
  if (o.status === 'cancelled') {
    const byCustomer = (o.statusHistory ?? []).some((h) => h.status === 'cancelled' && h.by === 'customer');
    // …unless the card payment went through anyway: then the order is real and can be brought back.
    const paid = ['approved', 'review'].includes(o.payment?.status ?? '') && o.payment?.paidAgorot === o.totalAgorot;
    return byCustomer && !paid ? [] : [...steps];
  }
  if (o.status === 'completed') return [...steps];
  const i = steps.indexOf(o.status);
  return i > 0 ? steps.slice(0, i) : [];
}

const PAYMENT_LABEL: Record<string, string> = {
  pending: 'לא שולם',
  approved: 'שולם',
  declined: 'נדחה',
  review: 'לבדיקה',
  refunding: 'מזכה…',
  refunded: 'זוכה',
};

/** Card refund for a finished or cancelled order paid by card (or a payment that needs review). */
function RefundButton({ order }: { order: AdminOrder }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const st = order.payment?.status;
  if (order.paymentMethod !== 'card') return null;
  if (st === 'refunded') return <span className="tag">↩ זוכה</span>;
  // Cancelled, or finished and the customer should get the money back (e.g. a complaint).
  if (!((['cancelled', 'completed'].includes(order.status) && st === 'approved') || st === 'review')) return null;
  async function refund() {
    if (!window.confirm(`לזכות את הלקוח ב-${formatAgorot(order.payment?.paidAgorot ?? order.totalAgorot)} על הזמנה #${order.number}?`)) return;
    setBusy(true);
    setErr(null);
    try {
      await callAdmin(API.adminRefundOrder, { orderId: order.id });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <span>
      <button className="btn btn--danger btn--sm" disabled={busy} onClick={() => void refund()}>{busy ? 'מזכה…' : '💳 זיכוי'}</button>
      {err && <span className="error small" role="alert"> {err}</span>}
    </span>
  );
}

const COURIER_STATUSES = new Set(['accepted', 'preparing', 'almost_ready', 'ready', 'out_for_delivery']);
const hhmmOf = (ms: number) => new Date(ms).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' });

/** Delivery orders: one press sends the courier a WhatsApp – "ready for pickup, please come" with the address. */
function CourierButton({ order, big }: { order: AdminOrder; big?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (order.fulfillment !== 'delivery' || !COURIER_STATUSES.has(order.status)) return null;
  const called = order.courierCalledAt;
  async function call() {
    if (called && !window.confirm(`כבר נשלחה הודעה לשליח ב-${hhmmOf(called)}. לשלוח שוב?`)) return;
    setBusy(true);
    setErr(null);
    try {
      await callAdmin(API.adminCallCourier, { orderId: order.id });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="courier">
      <button type="button" className={`btn ${big ? 'kbtn-courier' : 'btn--sm btn--courier'} ${called ? 'is-called' : ''}`} disabled={busy} onClick={call}>
        {busy ? 'שולח…' : called ? `✓ שליח נקרא ${hhmmOf(called)}` : '🛵 קריאה לשליח'}
      </button>
      {err && <span className="error small" role="alert">{err}</span>}
    </span>
  );
}

/** The "pressed by mistake" button: opens the earlier steps, one tap puts the order back there. */
function MistakeButton({ order }: { order: AdminOrder }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const targets = correctionTargets(order);
  if (targets.length === 0) return null;
  async function back(to: OrderStatus) {
    setBusy(true);
    setErr(null);
    try {
      await callAdmin(API.adminCorrectOrderStatus, { orderId: order.id, status: to });
      setOpen(false);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mistake">
      <button className="btn btn--ghost btn--sm" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        ↩ נלחץ בטעות
      </button>
      {open && (
        <div className="mistake__menu" role="group" aria-label={`להחזיר את הזמנה #${order.number} ל…`}>
          <p className="small">
            להחזיר את #{order.number} ל:
            <span className="muted"> (הלקוח יקבל הודעת התנצלות)</span>
          </p>
          <div className="mistake__options">
            {targets.map((s) => (
              <button key={s} className="btn btn--sm" disabled={busy} onClick={() => void back(s)}>
                {ORDER_STATUS_LABELS[s]}
              </button>
            ))}
            <button className="btn btn--ghost btn--sm" disabled={busy} onClick={() => setOpen(false)}>
              סגירה
            </button>
          </div>
          {err && <p className="error small" role="alert">{err}</p>}
        </div>
      )}
    </div>
  );
}

const canCancel = (s: OrderStatus) => s === 'placed' || s === 'accepted' || s === 'preparing' || s === 'almost_ready';

const COLUMNS: { id: string; title: string; match: (o: AdminOrder) => boolean }[] = [
  { id: 'new', title: 'חדשות', match: isNew },
  { id: 'accepted', title: 'התקבלו', match: (o) => o.status === 'accepted' },
  { id: 'preparing', title: 'בהכנה', match: (o) => o.status === 'preparing' },
  { id: 'almost', title: 'כמעט מוכנות', match: (o) => o.status === 'almost_ready' },
  { id: 'ready', title: 'מוכנות לאיסוף / בדרך', match: (o) => o.status === 'ready' || o.status === 'out_for_delivery' },
];

/** Kitchen mode: three columns – waiting to be confirmed, in the kitchen, out of the kitchen. */
const KITCHEN_COLUMNS: typeof COLUMNS = [
  { id: 'new', title: 'חדשות', match: isNew },
  { id: 'preparing', title: 'בהכנה', match: (o) => o.status === 'accepted' || o.status === 'preparing' || o.status === 'almost_ready' },
  { id: 'ready', title: 'מוכנות / בדרך', match: (o) => o.status === 'ready' || o.status === 'out_for_delivery' },
];

/** Minutes left until the order should be ready (negative = late), and how urgent that is. */
function timer(o: AdminOrder, prepMinutes: number, now: number): { text: string; tone: 'ok' | 'soon' | 'late' | 'done' } {
  if (o.status === 'ready' || o.status === 'out_for_delivery') return { text: o.status === 'ready' ? 'מוכנה' : 'בדרך', tone: 'done' };
  const due = dueAt(o, prepMinutes);
  if (due === null) return { text: '', tone: 'ok' };
  const left = Math.ceil((due - now) / 60000);
  if (left > 90) return { text: `ל־${formatTime(due)}`, tone: 'ok' };
  return { text: `${left}′`, tone: left < 0 ? 'late' : left <= 10 ? 'soon' : 'ok' };
}

/** Kitchen card: what to make, how long is left, one big button. Everything else hides behind "⋯". */
function KitchenCard({ order: o, now, prepMinutes, kitchenPrep, busy, onMove }: { order: AdminOrder; now: number; prepMinutes: number; kitchenPrep: number; busy: boolean; onMove: (s: OrderStatus) => void }) {
  const [more, setMore] = useState(false);
  const step = nextStep(o);
  const t = timer(o, prepMinutes, now);
  const start = !isLate(o, prepMinutes, now) && shouldStart(o, kitchenPrep, now);
  return (
    <li className={`kcard kcard--${o.fulfillment} ${o.status === 'placed' ? 'order--placed' : ''} ${start ? 'kcard--start' : ''}`}>
      <div className="kcard__head">
        <strong className="kcard__num">#{o.number}</strong>
        {start && <span className="tag tag--start">🔔 להתחיל עכשיו</span>}
        {t.text && <span className={`ktimer ktimer--${t.tone}`} dir="ltr">{t.text}</span>}
      </div>
      <PricedLines lines={o.lines} />
      {o.note && <p className="knote">הערה: {o.note}</p>}
      {o.paidAfterCancel && <p className="note--warn">⚠️ הלקוח יצא מדף התשלום ואז התשלום עבר – ההזמנה חזרה. כדאי לוודא שאין הזמנה כפולה.</p>}
      <MoneySummary o={o} />
      <p className="kcard__meta">
        {o.fulfillment === 'delivery' ? '🛵 משלוח' : '🛍️ איסוף'}
        {o.scheduled && o.readyAt && <span className="tag tag--scheduled">מתוזמנת ל־{formatTime(o.readyAt)}</span>}
      </p>
      <div className="kcard__actions">
        {step && (
          <button className={`btn kbtn kbtn--${o.status}`} disabled={busy} onClick={() => onMove(step.to)}>
            {busy ? '…' : step.label}
          </button>
        )}
        <button className="btn kmore" onClick={() => setMore((v) => !v)} aria-expanded={more} aria-label={`עוד פעולות להזמנה #${o.number}`}>⋯</button>
      </div>
      {more && (
        <div className="kcard__more">
          {shortcut(o) && (
            <button className="btn btn--ghost btn--sm" disabled={busy} onClick={() => onMove(shortcut(o)!.to)}>{shortcut(o)!.label}</button>
          )}
          {canCancel(o.status) && (
            <button className="btn btn--danger btn--sm" disabled={busy} onClick={() => onMove('cancelled')}>ביטול</button>
          )}
          <a className="btn btn--ghost btn--sm" href={`tel:${o.contact?.phone ?? ''}`}>📞 {o.customerName}</a>
          <MistakeButton order={o} />
        </div>
      )}
      <CourierButton order={o} big />
    </li>
  );
}

function useNow(ms = 15_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}

export function OrdersBoard({ orders, error, late, toStart, kitchenPrep, prepMinutes, store, soundOn, audioReady, toggleSound, testSound }: ActiveOrders) {
  useEffect(() => ensurePublicMenu(), []);
  useEffect(() => startHourlyMenuCheck(), []);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const now = useNow();
  const kitchen = useKitchenMode();
  const [soldOut, setSoldOut] = useState(false);

  const [cancelling, setCancelling] = useState<AdminOrder | null>(null);

  async function move(order: AdminOrder, status: OrderStatus, reason?: string) {
    // Cancelling asks why first (the dialog calls back here with the reason).
    if (status === 'cancelled' && reason === undefined) return setCancelling(order);
    setBusy(order.id);
    setActionError(null);
    try {
      await callAdmin(API.adminSetOrderStatus, { orderId: order.id, status, ...(reason ? { reason } : {}) });
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="orders-page" aria-labelledby="orders-h">
      <div className="page-head">
        <h1 id="orders-h">הזמנות פעילות <span className="count">{orders.length}</span></h1>
        <div className="page-head__actions">
          {kitchen.on && <span className="clock" aria-label="שעה">{new Date(now).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}</span>}
          <BusyMode store={store} prepMinutes={prepMinutes} />
          <button className="chip" onClick={() => setSoldOut(true)}>🚫 נגמר</button>
          <button className={`chip ${kitchen.on ? 'chip--on' : ''}`} onClick={() => void kitchen.toggle()} aria-pressed={kitchen.on}>
            {kitchen.on ? '✕ יציאה ממצב מטבח' : '🍳 מצב מטבח'}
          </button>
          <button className={`chip ${soundOn ? 'chip--on' : ''}`} onClick={toggleSound} aria-pressed={soundOn}>
            {soundOn ? '🔔 צליל פעיל' : '🔕 צליל כבוי'}
          </button>
          {soundOn && <button className="chip" onClick={testSound}>בדיקת צליל</button>}
        </div>
      </div>
      {soundOn && !audioReady && <p className="notice">לחץ בכל מקום בדף כדי לאפשר צליל להזמנות חדשות.</p>}
      {late.length > 0 && (
        <div className="late-alert" role="alert">
          <strong>⏰ {late.length === 1 ? 'הזמנה עברה את זמן ההכנה' : `${late.length} הזמנות עברו את זמן ההכנה`}</strong>
          <span>
            {late.map((o) => `#${o.number}`).join(' · ')} — מוגדר {prepMinutes} דק׳ בדף ״החנות״
          </span>
        </div>
      )}
      {toStart.length > 0 && (
        <div className="start-alert" role="alert">
          <strong>🔔 {toStart.length === 1 ? 'הגיע הזמן להתחיל הזמנה מתוזמנת' : `${toStart.length} הזמנות מתוזמנות – הגיע הזמן להתחיל`}</strong>
          <span>{toStart.map((o) => `#${o.number} ל־${formatTime(o.readyAt!)}`).join(' · ')}</span>
        </div>
      )}
      {(error || actionError) && <p className="error" role="alert">{error ?? actionError}</p>}
      {cancelling && <CancelDialog order={cancelling} onConfirm={(r) => void move(cancelling, 'cancelled', r)} onClose={() => setCancelling(null)} />}

      <div className="board">
        {(kitchen.on ? KITCHEN_COLUMNS : COLUMNS).map((col) => {
          const list = orders.filter(col.match).sort((a, b) => (a.readyAt ?? 0) - (b.readyAt ?? 0));
          return (
            <section key={col.id} className={`board__col board__col--${col.id}`} aria-label={col.title}>
              <h2>
                {col.title} <span className="count">{list.length}</span>
              </h2>
              {list.length === 0 && <p className="muted empty">אין כרגע</p>}
              <ul className="orders">
                {list.map((o) =>
                  kitchen.on ? (
                    <KitchenCard key={o.id} order={o} now={now} prepMinutes={prepMinutes} kitchenPrep={kitchenPrep} busy={busy === o.id} onMove={(s) => move(o, s)} />
                  ) : (
                  <OrderCard key={o.id} order={o} now={now} prepMinutes={prepMinutes} kitchenPrep={kitchenPrep} busy={busy === o.id} onMove={(s) => move(o, s)} />
                  ),
                )}
              </ul>
            </section>
          );
        })}
      </div>

      <button className="link-btn" onClick={() => setShowHistory((v) => !v)} aria-expanded={showHistory}>
        {showHistory ? 'הסתרת הזמנות שהסתיימו' : 'הזמנות שהסתיימו לאחרונה'}
      </button>
      {showHistory && <History />}
      {soldOut && <SoldOut onClose={() => setSoldOut(false)} />}
    </section>
  );
}

function minutesAgo(o: AdminOrder, now: number) {
  const created = o.createdAt?.toMillis?.();
  return created ? Math.max(0, Math.round((now - created) / 60000)) : null;
}

function OrderCard({ order: o, now, prepMinutes, kitchenPrep, busy, onMove }: { order: AdminOrder; now: number; prepMinutes: number; kitchenPrep: number; busy: boolean; onMove: (s: OrderStatus) => void }) {
  const step = nextStep(o);
  const ago = minutesAgo(o, now);
  const late = isLate(o, prepMinutes, now);
  const due = dueAt(o, prepMinutes);
  const over = late && due !== null ? Math.floor((now - due) / 60000) : 0;
  const start = !late && shouldStart(o, kitchenPrep, now);
  const startTime = startAt(o, kitchenPrep);
  return (
    <li className={`order order--${o.status} ${late ? 'order--late' : ''} ${start ? 'order--start' : ''}`}>
      <div className="order__head">
        <strong className="order__num">#{o.number}</strong>
        <span className="pill">{ORDER_STATUS_LABELS[o.status]}</span>
        {ago !== null && <span className="muted small">לפני {ago} דק׳</span>}
        {late && <span className="tag tag--late">⏰ {over > 0 ? `באיחור ${over} דק׳` : 'הגיע הזמן'}</span>}
        {start && <span className="tag tag--start">🔔 להתחיל להכין עכשיו</span>}
        <strong className="order__total">{formatAgorot(o.totalAgorot)}</strong>
      </div>
      <div className="order__meta">
        <span className={`tag ${o.fulfillment === 'delivery' ? 'tag--delivery' : ''}`}>{o.fulfillment === 'pickup' ? '🛍️ איסוף' : '🛵 משלוח'}</span>
        <span className="tag">{o.paymentMethod === 'on_site' ? '💵 תשלום במקום' : `💳 שולם אונליין${o.payment?.cardSuffix ? ` (${o.payment.cardSuffix})` : ''}`}</span>
        {o.payment?.status === 'review' && <span className="tag tag--warn">⚠️ תשלום לבדיקה</span>}
        {o.readyAt && (
          <span className={`tag ${o.scheduled ? 'tag--scheduled' : ''} ${late ? 'tag--late' : ''}`}>
            {o.scheduled ? '⏰ מתוזמנת ל־' : 'מוכן עד '}
            {formatTime(o.readyAt)}
          </span>
        )}
        {o.scheduled && !start && !late && startTime !== null && ['placed', 'accepted'].includes(o.status) && (
          <span className="tag">להתחיל ב־{formatTime(startTime)}</span>
        )}
      </div>
      <p className="order__customer">
        {o.customerName} ·{' '}
        <a href={`tel:${o.contact?.phone ?? ''}`} dir="ltr">
          {o.contact?.phone}
        </a>
      </p>
      {o.address && (
        <p className="order__address">
          📍 {o.address.zoneName && <strong>{o.address.zoneName} · </strong>}{o.address.street} {o.address.houseNumber}
          {o.address.apartment && `, דירה ${o.address.apartment}`}
          {o.address.notes && ` · ${o.address.notes}`}
        </p>
      )}
      <PricedLines lines={o.lines} />
      {o.note && <p className="order__note">הערה להזמנה: {o.note}</p>}
      {o.paidAfterCancel && <p className="note--warn">⚠️ הלקוח יצא מדף התשלום ואז התשלום עבר – ההזמנה חזרה. כדאי לוודא שאין הזמנה כפולה.</p>}
      <MoneySummary o={o} />
      <div className="order__actions">
        {step && (
          <button className="btn btn--grow" disabled={busy} onClick={() => onMove(step.to)}>
            {busy ? '…' : step.label}
          </button>
        )}
        {shortcut(o) && (
          <button className="btn btn--ghost btn--sm" disabled={busy} onClick={() => onMove(shortcut(o)!.to)} title="לדלג על כמעט מוכנה">
            {shortcut(o)!.label}
          </button>
        )}
        {canCancel(o.status) && (
          <button className="btn btn--danger" disabled={busy} onClick={() => onMove('cancelled')}>
            ביטול
          </button>
        )}
      </div>
      <CourierButton order={o} />
      <MistakeButton order={o} />
    </li>
  );
}

/** "Who cancelled and how" under a cancelled order. */
export function CancelNote({ order }: { order: AdminOrder }) {
  const c = cancelInfo(order);
  if (!c) return null;
  return (
    <span className="cancel-note">
      ביטל: <strong>{c.who}</strong>
      {c.how && ` · ${c.how}`}
      {c.at && ` · ${new Date(c.at).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}`}
    </span>
  );
}

function History() {
  const [list, setList] = useState<AdminOrder[] | null>(null);
  useEffect(() => {
    const q = query(collection(db, 'orders'), where('status', 'in', ['completed', 'cancelled']), orderBy('createdAt', 'desc'), limit(40));
    return onSnapshot(
      q,
      (snap) => setList(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AdminOrder, 'id'>) }))),
      () => setList([]),
    );
  }, []);
  if (!list) return <p className="muted">טוען…</p>;
  if (!list.length) return <p className="muted">אין עדיין הזמנות שהסתיימו.</p>;
  return (
    <table className="history">
      <thead>
        <tr>
          <th>#</th>
          <th>תאריך</th>
          <th>לקוח</th>
          <th>סוג</th>
          <th>סכום</th>
          <th>סטטוס</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {list.map((o) => (
          <tr key={o.id} className={o.status === 'cancelled' ? 'is-cancelled' : ''}>
            <td>{o.number}</td>
            <td>{o.createdAt ? new Date(o.createdAt.toMillis()).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}</td>
            <td>{o.customerName}</td>
            <td>{o.fulfillment === 'pickup' ? 'איסוף' : 'משלוח'}</td>
            <td>{formatAgorot(o.totalAgorot)}</td>
            <td>
              {ORDER_STATUS_LABELS[o.status]}
              {o.paymentMethod === 'card' && <span className="muted small"> · 💳 {PAYMENT_LABEL[o.payment?.status ?? ''] ?? o.payment?.status ?? ''}</span>}
              <CancelNote order={o} />
            </td>
            <td>
              <div className="row-actions">
                <MistakeButton order={o} />
                <RefundButton order={o} />
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * The money of an order at a glance, for whoever hands it over: what the food cost, delivery, discounts,
 * and – in big letters – whether to collect money and how much.
 */
function MoneySummary({ o }: { o: AdminOrder }) {
  const discount = (o.discounts ?? []).reduce((s, d) => s + d.amountAgorot, 0);
  const subtotal = o.subtotalAgorot ?? o.totalAgorot - (o.deliveryFeeAgorot ?? 0) + discount;
  const paid = o.paymentMethod === 'card' && o.payment?.status === 'approved';
  const due = o.paymentMethod === 'on_site';
  return (
    <dl className="kmoney">
      <div>
        <dt>עלות הזמנה</dt>
        <dd>{formatAgorot(subtotal)}</dd>
      </div>
      {(o.discounts ?? []).map((d) => (
        <div key={d.kind + d.label}>
          <dt>{d.kind === 'loyalty' ? '🎁' : d.kind === 'coupon' ? '🏷️' : d.kind === 'wheel' ? '🎡' : '🔥'} {d.label}</dt>
          <dd dir="ltr">−{formatAgorot(d.amountAgorot)}</dd>
        </div>
      ))}
      {o.fulfillment === 'delivery' && (
        <div>
          <dt>עלות משלוח</dt>
          <dd>{o.deliveryFeeAgorot ? formatAgorot(o.deliveryFeeAgorot) : 'חינם'}</dd>
        </div>
      )}
      <div className="kmoney__sum">
        <dt>סה״כ</dt>
        <dd>{formatAgorot(o.totalAgorot)}</dd>
      </div>
      <div className={`kmoney__total ${paid ? 'is-paid' : due ? 'is-due' : 'is-check'}`}>
        <dt>{paid ? '✓ שולם באשראי' : due ? '💵 לתשלום במקום' : '⚠️ אשראי – לבדוק'}</dt>
        <dd>{paid ? formatAgorot(o.payment?.paidAgorot ?? o.totalAgorot) : formatAgorot(o.totalAgorot)}</dd>
      </div>
    </dl>
  );
}

/**
 * What was ordered with the price of each dish and each add-on (like the order slip): the dish and its
 * base price, then every add-on on its own line (paid ones with their price), then the line's total.
 */
const COVER_ORDER: Record<string, number> = { right: 0, left: 1, whole: 2 };
function PricedLines({ lines }: { lines: AdminOrder['lines'] }) {
  return (
    <ul className="plines">
      {lines.map((l, i) => {
        const extras = l.addOns.reduce((s, a) => s + (a.priceAgorot ?? 0), 0);
        const unit = l.unitPriceAgorot;
        const base = unit !== undefined ? unit - extras : undefined;
        const total = l.lineTotalAgorot ?? (unit !== undefined ? unit * l.quantity : undefined);
        return (
          <li key={i} className="pline">
            <p className="pline__head">
              <span className="pline__name">
                <b>{l.quantity}×</b> {l.name}
              </span>
              {base !== undefined && <span className="pline__price">{formatAgorot(base)}</span>}
            </p>
            {l.addOns.length > 0 && (
              <ul className="pline__addons">
                {/* right half, then left half, then whole pizza – the kitchen reads each half together */}
                {[...l.addOns].sort((x, y) => COVER_ORDER[x.coverage ?? 'whole'] - COVER_ORDER[y.coverage ?? 'whole']).map((a, j) => (
                  <li key={j} className={a.priceAgorot ? 'is-paid' : ''}>
                    <span>
                      {a.name}
                      {a.coverage && a.coverage !== 'whole' && <span className={`half-tag half-tag--${a.coverage}`}>{COVERAGE_LABELS[a.coverage]}</span>}
                    </span>
                    {a.priceAgorot ? <span className="pline__price">+{formatAgorot(a.priceAgorot)}</span> : null}
                  </li>
                ))}
              </ul>
            )}
            {l.note && <p className="knote">{l.note}</p>}
            {extras > 0 && (
              <p className="pline__sub">
                <span>סה״כ תוספות</span>
                <span>{formatAgorot(extras * l.quantity)}</span>
              </p>
            )}
            {total !== undefined && (extras > 0 || l.quantity > 1) && (
              <p className="pline__sub pline__sub--total">
                <span>סיכום {l.quantity > 1 ? `(${l.quantity} יח׳)` : 'למנה'}</span>
                <span>{formatAgorot(total)}</span>
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
