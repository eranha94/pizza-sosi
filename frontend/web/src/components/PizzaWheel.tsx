import { useId, type CSSProperties } from 'react';

/**
 * "גלגל סוסי" drawn as a whole pizza: every prize is a slice (cheese, sauce edge, its own toppings),
 * with a golden crust around it. Pure drawing – spinning and the draw live in SosiWheel.
 */
type Slice = { id: string; label: string; emoji: string };

const R_CRUST = 97;
const R_SAUCE = 87;
const R_CHEESE = 84;
const CHEESE = ['#f8d466', '#f3c650'];

/** Where slice i's middle sits, clockwise from the top, in degrees. */
export const sliceCenter = (i: number, n: number) => (i + 0.5) * (360 / n);

const rad = (deg: number) => (deg * Math.PI) / 180;
/** A point inside the slice: r from the centre, t degrees off the slice's middle (slice pointing up). */
const at = (r: number, t: number) => ({ x: r * Math.sin(rad(t)), y: -r * Math.cos(rad(t)) });

/** A slice name in at most two short lines (words kept whole when possible). */
function lines(label: string): string[] {
  if (label.length <= 9) return [label];
  const out = [''];
  for (const w of label.split(' ')) {
    const cur = out[out.length - 1]!;
    if (!cur || `${cur} ${w}`.length <= 10 || out.length === 2) out[out.length - 1] = cur ? `${cur} ${w}` : w;
    else out.push(w);
  }
  return out.map((t) => (t.length > 12 ? `${t.slice(0, 11)}…` : t));
}

function Topping({ kind, x, y, s = 1 }: { kind: number; x: number; y: number; s?: number }) {
  const t = `translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${s})`;
  switch (kind % 5) {
    case 0: // pepperoni
      return (
        <g transform={t}>
          <circle r="5.4" fill="#b7372a" />
          <circle r="5.4" fill="none" stroke="#8f2219" strokeWidth=".8" />
          <circle cx="-1.6" cy="-1.2" r=".8" fill="#e46b54" />
          <circle cx="1.8" cy="1.4" r=".7" fill="#e46b54" />
        </g>
      );
    case 1: // black olive
      return (
        <g transform={t}>
          <circle r="3.3" fill="none" stroke="#2b2422" strokeWidth="2.1" />
        </g>
      );
    case 2: // green pepper
      return (
        <g transform={t}>
          <path d="M-4 1.5 Q0 -4 4 1.5" fill="none" stroke="#3f8f3a" strokeWidth="2.2" strokeLinecap="round" />
        </g>
      );
    case 3: // mushroom
      return (
        <g transform={t}>
          <path d="M-4 0 A4 3.6 0 0 1 4 0 Z" fill="#e9dcc3" stroke="#b9a582" strokeWidth=".6" />
          <rect x="-1.3" y="0" width="2.6" height="3" rx=".8" fill="#e9dcc3" stroke="#b9a582" strokeWidth=".6" />
        </g>
      );
    default: // basil
      return (
        <g transform={t}>
          <ellipse rx="2.2" ry="4" fill="#2f7d3b" transform="rotate(35)" />
          <path d="M0 -3.4 L0 3.4" stroke="#5fae5c" strokeWidth=".5" transform="rotate(35)" />
        </g>
      );
  }
}

export function PizzaWheel({ slices, winner, className, style, label }: { slices: Slice[]; winner?: number; className?: string; style?: CSSProperties; label?: string }) {
  const n = slices.length;
  const seg = 360 / n;
  const uid = useId().replace(/:/g, '');
  const edge = (i: number) => ({ x: R_CHEESE * Math.sin(rad(i * seg)), y: -R_CHEESE * Math.cos(rad(i * seg)) });

  return (
    <svg
      className={className}
      style={style}
      viewBox="-100 -100 200 200"
      {...(label === '' ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label ?? `פיצה עם ${n} סלייסים: ${slices.map((s) => s.label).join(', ')}` })}
    >
      <defs>
        <radialGradient id={`${uid}c`} r="50%">
          <stop offset="86%" stopColor="#e7a646" />
          <stop offset="93%" stopColor="#c97a26" />
          <stop offset="100%" stopColor="#9c5718" />
        </radialGradient>
        <radialGradient id={`${uid}m`} r="50%">
          <stop offset="0%" stopColor="#fff3b8" stopOpacity=".55" />
          <stop offset="100%" stopColor="#fff3b8" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Crust and the sauce showing at the edge */}
      <circle r={R_CRUST} fill={`url(#${uid}c)`} />
      {Array.from({ length: 22 }, (_, k) => {
        const p = at(91.5, k * (360 / 22) + (k % 3) * 4);
        return <ellipse key={k} cx={p.x} cy={p.y} rx={2.4} ry={1.3} fill="#b8691d" opacity=".45" transform={`rotate(${k * (360 / 22)} ${p.x} ${p.y})`} />;
      })}
      <circle r={R_SAUCE} fill="#c4412b" />

      {slices.map((s, i) => {
        const a0 = rad(i * seg);
        const a1 = rad((i + 1) * seg);
        const large = seg > 180 ? 1 : 0;
        const mid = sliceCenter(i, n);
        const pop = winner === i ? 7 : 0;
        const dx = pop * Math.sin(rad(mid));
        const dy = -pop * Math.cos(rad(mid));
        const half = seg / 2;
        // Toppings near the middle of the slice, inside its edges (fewer when slices are thin).
        const spots = [
          { r: 24, t: 0 },
          { r: 36, t: -half * 0.45 },
          { r: 36, t: half * 0.45 },
          { r: 79, t: -half * 0.62 },
          { r: 79, t: half * 0.62 },
        ].filter((p) => (n <= 10 ? true : p.r !== 36));
        const lbl = lines(s.label);
        return (
          <g key={s.id} className={`pw-slice ${winner === i ? 'is-winner' : ''}`} style={{ transform: `translate(${dx}px, ${dy}px)` }}>
            <path
              d={`M0 0 L${R_CHEESE * Math.sin(a0)} ${-R_CHEESE * Math.cos(a0)} A${R_CHEESE} ${R_CHEESE} 0 ${large} 1 ${R_CHEESE * Math.sin(a1)} ${-R_CHEESE * Math.cos(a1)} Z`}
              fill={CHEESE[i % 2]}
            />
            <g transform={`rotate(${mid})`}>
              {spots.map((p, k) => {
                const q = at(p.r, p.t);
                return <Topping key={k} kind={i * 2 + k} x={q.x} y={q.y} s={p.r > 70 ? 0.8 : 1} />;
              })}
              <text className="pw-emoji" textAnchor="middle" y={-66} dominantBaseline="middle">{s.emoji}</text>
              {lbl.map((t, k) => (
                <text key={k} className="pw-label" textAnchor="middle" y={-50 + k * 10 - (lbl.length - 1) * 3} direction="rtl">
                  {t}
                </text>
              ))}
            </g>
          </g>
        );
      })}

      {/* Knife cuts between the slices */}
      {slices.map((_, i) => {
        const e = edge(i);
        return <line key={i} x1="0" y1="0" x2={e.x} y2={e.y} stroke="#d39a3a" strokeWidth="1.6" strokeLinecap="round" opacity=".85" />;
      })}
      <circle r={R_CHEESE} fill={`url(#${uid}m)`} pointerEvents="none" />
      <circle r="7" fill="#f8d466" stroke="#d39a3a" strokeWidth="1" />
      <Topping kind={4} x={-1.5} y={0} s={0.9} />
    </svg>
  );
}
