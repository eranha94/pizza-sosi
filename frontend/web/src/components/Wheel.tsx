import { useEffect, useRef, useState } from 'react';
import type { WheelView } from '@pizza-sosi/contracts';
import { formatAgorot } from '@pizza-sosi/contracts/constants';
import { getWheel, spinWheel, errorMessage } from '../lib/api';

const COLORS = ['#feb800', '#e63b2e', '#fff4d1', '#1e1a1b'];
const INK = ['#1e1a1b', '#ffffff', '#1e1a1b', '#feb800'];
const SPIN_MS = 5200;

/** A slice name in at most two lines of ~9 characters (words kept whole when possible). */
function lines(label: string): string[] {
  if (label.length <= 9) return [label];
  const words = label.split(' ');
  const out = [''];
  for (const w of words) {
    const cur = out[out.length - 1]!;
    if (!cur || (cur + ' ' + w).length <= 10 || out.length === 2) out[out.length - 1] = cur ? `${cur} ${w}` : w;
    else out.push(w);
  }
  return out.map((t) => (t.length > 12 ? `${t.slice(0, 11)}…` : t));
}

/** Where slice i's middle sits, clockwise from the top (the pointer), in degrees. */
const centerOf = (i: number, n: number) => (i + 0.5) * (360 / n);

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
        return base - centerOf(i, n) + jitter;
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
      {!shown && <p className="wheel__lead">{view.canSpin ? 'תודה שהזמנתם! סובבו את הגלגל – הפרס מחכה לכם בהזמנה הבאה.' : view.reason}</p>}

      {(!shown || phase === 'done') && (
        <div className="wheel__stage">
          <span className="wheel__pointer" aria-hidden="true" />
          <svg
            className={`wheel__disc ${phase === 'spinning' ? 'is-spinning' : ''}`}
            viewBox="-100 -100 200 200"
            style={{ transform: `rotate(${angle}deg)` }}
            role="img"
            aria-label={`גלגל עם ${n} פרסים: ${view.slices.map((s) => s.label).join(', ')}`}
          >
            {view.slices.map((s, i) => {
              const a0 = ((i * seg - 90) * Math.PI) / 180;
              const a1 = (((i + 1) * seg - 90) * Math.PI) / 180;
              const large = seg > 180 ? 1 : 0;
              // The last slice never repeats the first one's colour.
              const c = i === n - 1 && n > 1 && i % COLORS.length === 0 ? 2 : i % COLORS.length;
              const mid = centerOf(i, n);
              return (
                <g key={s.id}>
                  <path d={`M0 0 L${96 * Math.cos(a0)} ${96 * Math.sin(a0)} A96 96 0 ${large} 1 ${96 * Math.cos(a1)} ${96 * Math.sin(a1)} Z`} fill={COLORS[c]} stroke="#1e1a1b" strokeWidth="1.2" />
                  {/* Upright toward the rim: emoji outside, the name in up to two short lines under it */}
                  <g transform={`rotate(${mid})`}>
                    <text className="wheel__emoji" textAnchor="middle" y="-70" dominantBaseline="middle">{s.emoji}</text>
                    {lines(s.label).map((t, k, all) => (
                      <text key={k} className="wheel__label" textAnchor="middle" y={-50 + k * 10 - (all.length - 1) * 2} fill={INK[c]} direction="rtl">
                        {t}
                      </text>
                    ))}
                  </g>
                </g>
              );
            })}
            <circle r="96" fill="none" stroke="#1e1a1b" strokeWidth="4" />
            <circle r="15" fill="#1e1a1b" />
            <circle r="9" fill="#feb800" />
          </svg>
        </div>
      )}

      {!shown && view.canSpin && (
        <button type="button" className="button button--primary button--block wheel__go" onClick={spin} disabled={phase !== 'idle'}>
          {phase === 'spinning' ? 'מסתובב…' : 'סובבו את הגלגל!'}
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
