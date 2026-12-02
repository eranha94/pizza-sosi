import { useEffect, useMemo, useState } from 'react';
import { collection, doc, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import { API, DEFAULT_WHEEL, localParts, categorySingular, type WheelSettings, type WheelPrize } from '@pizza-sosi/contracts';
import { wheelRewardText, type WheelReward } from '@pizza-sosi/contracts/pricing';
import { useCategories } from './categories';
import { db, callAdmin } from './firebase';

const shekel = (a: number) => (a % 100 === 0 ? String(a / 100) : (a / 100).toFixed(2));
const toAgorot = (s: string) => Math.max(0, Math.round(Number(s.replace(',', '.')) * 100) || 0);
const newId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

type Winner = { id: string; customerName?: string; orderNumber?: number; prize: { label: string; emoji: string }; status: 'active' | 'used'; expiresAt: number; usedOrderId?: string; createdAt?: { toMillis(): number } };

/** "גלגל סוסי": prizes, chances (must add up to 100%), monthly limits, and who won. Owner only. */
export function WheelAdmin() {
  const cats = useCategories();
  const [s, setS] = useState<WheelSettings | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [given, setGiven] = useState<{ spins: number; given: Record<string, number> }>({ spins: 0, given: {} });
  const [winners, setWinners] = useState<Winner[]>([]);
  const [now] = useState(() => Date.now());

  useEffect(
    () =>
      onSnapshot(
        doc(db, 'settings', 'wheel'),
        (snap) => {
          const { updatedAt: _u, ...saved } = (snap.data() ?? {}) as Partial<WheelSettings> & { updatedAt?: unknown };
          setS((cur) => cur ?? ({ ...DEFAULT_WHEEL, ...saved } as WheelSettings));
        },
        () => setS((cur) => cur ?? DEFAULT_WHEEL),
      ),
    [],
  );
  useEffect(() => {
    const month = localParts(new Date()).date.slice(0, 7);
    return onSnapshot(doc(db, 'wheelStats', month), (snap) => setGiven({ spins: Number(snap.data()?.spins ?? 0), given: (snap.data()?.given ?? {}) as Record<string, number> }), () => {});
  }, []);
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, 'wheelRewards'), orderBy('createdAt', 'desc'), limit(30)),
        (snap) => setWinners(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as Winner)),
        () => {},
      ),
    [],
  );

  const total = useMemo(() => (s ? s.prizes.filter((p) => p.active).reduce((a, p) => a + p.chance, 0) : 0), [s]);
  if (!s) return <p className="muted">טוען…</p>;
  const set = (patch: Partial<WheelSettings>) => setS({ ...s, ...patch });
  const setPrize = (i: number, patch: Partial<WheelPrize>) => set({ prizes: s.prizes.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  const move = (i: number, dir: -1 | 1) => {
    const n = [...s.prizes];
    const [p] = n.splice(i, 1);
    n.splice(i + dir, 0, p!);
    set({ prizes: n });
  };
  const ok = Math.abs(total - 100) < 0.01;
  const cat = (id: string) => categorySingular(cats, id);

  async function save() {
    if (!s) return;
    setBusy(true);
    setMsg(null);
    try {
      await callAdmin(API.adminUpdateWheel, s);
      setMsg({ ok: true, text: 'נשמר ✓' });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  /** Spreads what is missing to 100% over the active prizes, by their current share. */
  function balance() {
    if (!s) return;
    const act = s.prizes.filter((p) => p.active);
    const sum = act.reduce((a, p) => a + p.chance, 0) || act.length;
    let left = 100;
    const scaled = s.prizes.map((p) => (p.active ? Math.round(((sum ? p.chance : 1) / sum) * 1000) / 10 : p.chance));
    // Rounding: the remainder goes to the biggest active prize.
    act.forEach((p) => (left -= scaled[s.prizes.indexOf(p)]!));
    const big = s.prizes.indexOf(act.reduce((a, b) => (scaled[s.prizes.indexOf(b)]! > scaled[s.prizes.indexOf(a)]! ? b : a)));
    scaled[big] = Math.round((scaled[big]! + left) * 10) / 10;
    set({ prizes: s.prizes.map((p, i) => ({ ...p, chance: scaled[i]! })) });
  }

  return (
    <div className="store-grid">
      <section className="card">
        <h2>🎡 גלגל סוסי</h2>
        <label className="check check--big"><input type="checkbox" checked={s.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> הגלגל פעיל</label>
        <p className="muted small">
          אחרי שהזמנה הסתיימה (נאספה / נמסרה), הלקוח מסובב פעם אחת בעמוד ההזמנה. הפרס נשמר לפי מספר הטלפון ומופעל בהזמנה הבאה. הסיכויים נשארים אצלנו – בגלגל כל הפלחים נראים שווים.
        </p>
        <div className="row">
          <label className="field"><span>הזמנה מינימלית לסיבוב (₪)</span><input inputMode="decimal" value={shekel(s.minOrderAgorot)} onChange={(e) => set({ minOrderAgorot: toAgorot(e.target.value || '0') })} /></label>
          <label className="field"><span>הזמנה מינימלית למימוש (₪)</span><input inputMode="decimal" value={shekel(s.redeemMinOrderAgorot)} onChange={(e) => set({ redeemMinOrderAgorot: toAgorot(e.target.value || '0') })} /></label>
          <label className="field"><span>הפרס בתוקף (ימים)</span><input type="number" min={1} max={90} value={s.validDays} onChange={(e) => set({ validDays: Math.max(1, Math.min(90, Number(e.target.value) || 1)) })} /></label>
        </div>
      </section>

      <section className="card wheel-admin">
        <div className="page-head">
          <h2>פרסים</h2>
          <span className={`wheel-total ${ok ? 'is-ok' : 'is-bad'}`} role="status">
            סה״כ סיכויים: {Math.round(total * 10) / 10}% {ok ? '✓' : '– חייב להיות 100%'}
          </span>
        </div>
        {!ok && (
          <button type="button" className="btn btn--sm" onClick={balance}>
            לאזן ל-100% אוטומטית
          </button>
        )}
        <ul className="wheel-prizes">
          {s.prizes.map((p, i) => (
            <li key={p.id} className={`wheel-prize ${p.active ? '' : 'is-off'}`}>
              <div className="wheel-prize__top">
                <input className="cat-row__emoji" value={p.emoji} maxLength={8} onChange={(e) => setPrize(i, { emoji: e.target.value })} aria-label="אימוג'י" />
                <label className="field"><span className="small">שם בגלגל</span><input value={p.label} maxLength={30} onChange={(e) => setPrize(i, { label: e.target.value })} /></label>
                <label className="field wheel-prize__chance"><span className="small">סיכוי %</span><input inputMode="decimal" value={p.chance} onChange={(e) => setPrize(i, { chance: Math.max(0, Math.min(100, Number(e.target.value.replace(',', '.')) || 0)) })} /></label>
                <label className="field wheel-prize__limit"><span className="small">עד בחודש (ריק = בלי)</span><input inputMode="numeric" value={p.monthlyLimit ?? ''} onChange={(e) => setPrize(i, { monthlyLimit: e.target.value.trim() ? Math.max(1, Math.round(Number(e.target.value)) || 1) : null })} /></label>
              </div>
              <RewardEditor reward={p.reward} cats={cats} onChange={(reward) => setPrize(i, { reward })} />
              <div className="wheel-prize__foot">
                <span className="muted small">
                  {wheelRewardText(p.reward, cat)} · החודש: {given.given[p.id] ?? 0}
                  {p.monthlyLimit !== null && ` / ${p.monthlyLimit}`}
                </span>
                <div className="row-actions">
                  <label className="switch switch--sm"><input type="checkbox" checked={p.active} onChange={(e) => setPrize(i, { active: e.target.checked })} /><span>{p.active ? 'פעיל' : 'כבוי'}</span></label>
                  <button type="button" className="icon-btn" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`הזזת ${p.label} למעלה`}>↑</button>
                  <button type="button" className="icon-btn" disabled={i === s.prizes.length - 1} onClick={() => move(i, 1)} aria-label={`הזזת ${p.label} למטה`}>↓</button>
                  <button type="button" className="icon-btn icon-btn--danger" disabled={s.prizes.length <= 2} onClick={() => set({ prizes: s.prizes.filter((_, j) => j !== i) })} aria-label={`מחיקת ${p.label}`}>🗑</button>
                </div>
              </div>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="btn btn--sm btn--ghost"
          disabled={s.prizes.length >= 20}
          onClick={() => set({ prizes: [...s.prizes, { id: newId(), label: 'פרס חדש', emoji: '🎁', chance: 0, monthlyLimit: null, active: true, reward: { type: 'amount', amountAgorot: 1000 } }] })}
        >
          + הוספת פרס
        </button>
        {msg && <p className={msg.ok ? 'ok' : 'error'} role="status">{msg.text}</p>}
        <div className="row-actions">
          <button className="btn" onClick={save} disabled={busy || !ok}>{busy ? 'שומר…' : 'שמירה'}</button>
        </div>
        {!ok && <p className="muted small">אי אפשר לשמור עד שסך הסיכויים של הפרסים הפעילים יהיה 100% (עכשיו {Math.round(total * 10) / 10}%).</p>}
      </section>

      <section className="card">
        <h2>מי זכה</h2>
        <p className="muted small">החודש: {given.spins} סיבובים. 30 האחרונים:</p>
        {winners.length === 0 ? (
          <p className="muted">עוד אין זוכים</p>
        ) : (
          <table className="history wheel-winners">
            <thead><tr><th>מתי</th><th>לקוח</th><th>פרס</th><th>מצב</th></tr></thead>
            <tbody>
              {winners.map((w) => {
                const expired = w.status === 'active' && w.expiresAt < now;
                return (
                  <tr key={w.id}>
                    <td>{w.createdAt ? new Date(w.createdAt.toMillis()).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}</td>
                    <td>{w.customerName} {w.orderNumber ? <span className="muted small">#{w.orderNumber}</span> : null}</td>
                    <td>{w.prize.emoji} {w.prize.label}</td>
                    <td>{w.status === 'used' ? '✓ מומש' : expired ? 'פג תוקף' : `מחכה (עד ${new Date(w.expiresAt).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' })})`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function RewardEditor({ reward: r, cats, onChange }: { reward: WheelReward; cats: { id: string; label: string }[]; onChange: (r: WheelReward) => void }) {
  return (
    <div className="wheel-prize__reward">
      <div className="chips" role="group" aria-label="מה הפרס נותן">
        <button type="button" className={`chip ${r.type === 'item' ? 'chip--on' : ''}`} aria-pressed={r.type === 'item'} onClick={() => onChange({ type: 'item', category: cats[0]?.id ?? 'pizzas', maxAgorot: 0 })}>פריט חינם</button>
        <button type="button" className={`chip ${r.type === 'amount' ? 'chip--on' : ''}`} aria-pressed={r.type === 'amount'} onClick={() => onChange({ type: 'amount', amountAgorot: 1000 })}>הנחה בשקלים</button>
        <button type="button" className={`chip ${r.type === 'percent' ? 'chip--on' : ''}`} aria-pressed={r.type === 'percent'} onClick={() => onChange({ type: 'percent', percent: 10, maxAgorot: 0 })}>הנחה באחוזים</button>
      </div>
      <div className="row">
        {r.type === 'item' && (
          <>
            <label className="field">
              <span className="small">מאיזו קטגוריה</span>
              <select value={r.category} onChange={(e) => onChange({ ...r, category: e.target.value })}>
                {cats.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
            </label>
            <label className="field"><span className="small">עד ₪ (ריק = בלי)</span><input inputMode="decimal" value={r.maxAgorot ? shekel(r.maxAgorot) : ''} onChange={(e) => onChange({ ...r, maxAgorot: toAgorot(e.target.value || '0') })} /></label>
          </>
        )}
        {r.type === 'amount' && (
          <label className="field"><span className="small">הנחה (₪)</span><input inputMode="decimal" value={shekel(r.amountAgorot)} onChange={(e) => onChange({ type: 'amount', amountAgorot: Math.max(100, toAgorot(e.target.value || '1')) })} /></label>
        )}
        {r.type === 'percent' && (
          <>
            <label className="field"><span className="small">אחוז</span><input type="number" min={1} max={100} value={r.percent} onChange={(e) => onChange({ ...r, percent: Math.max(1, Math.min(100, Number(e.target.value) || 1)) })} /></label>
            <label className="field"><span className="small">עד ₪ (ריק = בלי)</span><input inputMode="decimal" value={r.maxAgorot ? shekel(r.maxAgorot) : ''} onChange={(e) => onChange({ ...r, maxAgorot: toAgorot(e.target.value || '0') })} /></label>
          </>
        )}
      </div>
    </div>
  );
}
