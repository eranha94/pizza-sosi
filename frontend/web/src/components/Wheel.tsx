import { useEffect, useRef, useState } from 'react';
import type { WheelView } from '@pizza-sosi/contracts';
import { formatAgorot } from '@pizza-sosi/contracts/constants';
import { getWheel, spinWheel, errorMessage } from '../lib/api';
import { PizzaWheel, sliceCenter } from './PizzaWheel';

const SPIN_MS = 5200;

/**
 * "גלגל סוסי": after a completed order the customer spins once; the server draws the prize
 * (chances stay on the server – the slices on screen are equal) and it waits for the next order.
 */
export function SosiWheel({ orderId, status }: { orderId: string; status: string }) {
  const [view, setView] = useState<WheelView | null>(null);
  const [angle, setAngle] = useState(0);
  const [phase, setPhase] = useState<'idle' | 'spinning' | 'done'>('idle');
  const [error, setError] = useState<string | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (status !== 'completed') return;
    let live = true;
    getWheel(orderId).then((v) => live && setView(v), () => {});
    return () => {
      live = false;
    };
  }, [orderId, status]);

  if (!view || !view.enabled || view.slices.length < 2) return null;
  const n = view.slices.length;
  const seg = 360 / n;
  const shown = phase === 'spinning' ? null : view.result;

  async function spin() {
    if (phase !== 'idle') return;
    setError(null);
    setPhase('spinning');
    // Keep turning while the server draws, then land on the prize's slice.
    setAngle((a) => a + 720);
    try {
      const v = await spinWheel(orderId);
      const i = Math.max(0, v.slices.findIndex((s) => s.id === v.result?.prizeId));
      const jitter = (Math.random() - 0.5) * seg * 0.6;
      setAngle((a) => {
        const base = Math.ceil(a / 360) * 360 + 360 * 5;
        return base - sliceCenter(i, n) + jitter;
      });
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      window.setTimeout(() => {
        setView(v);
        setPhase('done');
        resultRef.current?.focus();
      }, reduced ? 50 : SPIN_MS);
    } catch (e) {
      setError(errorMessage(e));
      setPhase('idle');
    }
  }

  const share = shown
    ? `https://wa.me/?text=${encodeURIComponent(`זכיתי ב${shown.label} ${shown.emoji} בגלגל סוסי של פיצה סוסי! 🍕 https://pizza-sosi.co.il`)}`
    : '';

  return (
    <section className="wheel" aria-labelledby="wheel-h">
      <h2 id="wheel-h">🎡 גלגל סוסי</h2>
      {!shown && <p className="wheel__lead">{view.canSpin ? 'תודה שהזמנתם! כאן כל סלייס זוכה – סובבו וגלו מה מחכה לכם בהזמנה הבאה 🍕' : view.reason}</p>}

      {(!shown || phase === 'done') && (
        <div className="wheel__stage">
          <span className="wheel__pointer" aria-hidden="true" />
          <PizzaWheel
            className={`wheel__disc ${phase === 'spinning' ? 'is-spinning' : ''}`}
            style={{ transform: `rotate(${angle}deg)` }}
            slices={view.slices}
            winner={phase === 'done' && view.result ? view.slices.findIndex((x) => x.id === view.result!.prizeId) : undefined}
            label={`פיצת הגלגל עם ${n} סלייסים של פרסים: ${view.slices.map((x) => x.label).join(', ')}`}
          />
        </div>
      )}

      {!shown && view.canSpin && (
        <button type="button" className="button button--primary button--block wheel__go" onClick={spin} disabled={phase !== 'idle'}>
          {phase === 'spinning' ? 'הפיצה מסתובבת…' : 'סובבו – כל סלייס זוכה!'}
        </button>
      )}
      {error && <p className="notice notice--error" role="alert">{error}</p>}

      {shown && (
        <div className="wheel__won" ref={resultRef} tabIndex={-1} role="status">
          <span className="wheel__won-emoji" aria-hidden="true">{shown.emoji}</span>
          <p className="wheel__won-title">זכיתם: {shown.label}!</p>
          <p className="muted">
            {shown.text}. מחכה לכם אוטומטית בהזמנה הבאה מאותו מספר טלפון, עד {new Date(shown.expiresAt).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' })}
            {shown.redeemMinOrderAgorot > 0 && ` (מהזמנה של ${formatAgorot(shown.redeemMinOrderAgorot)})`}.
          </p>
          <a className="button button--ghost" href={share} target="_blank" rel="noopener noreferrer">
            שיתוף בוואטסאפ
          </a>
        </div>
      )}
    </section>
  );
}
