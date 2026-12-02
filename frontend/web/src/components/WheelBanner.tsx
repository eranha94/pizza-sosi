import { formatAgorot } from '@pizza-sosi/contracts/constants';
import { useWheelPublic } from '../lib/promos';
import { PizzaWheel } from './PizzaWheel';

/** Home page: tells customers about "גלגל סוסי" (only while it is on). */
export function WheelBanner() {
  const wheel = useWheelPublic().data;
  if (!wheel) return null;
  const top = wheel.slices.slice(0, 4).map((s) => `${s.emoji} ${s.label}`).join(' · ');
  return (
    <aside className="wheel-banner" aria-labelledby="wheel-banner-h">
      <PizzaWheel className="wheel-banner__pizza" slices={wheel.slices} label="" />
      <div className="wheel-banner__text">
        <h2 id="wheel-banner-h">גלגל סוסי 🍕</h2>
        <p>
          כל הזמנה באתר{wheel.minOrderAgorot > 0 ? ` מ-${formatAgorot(wheel.minOrderAgorot)}` : ''} = סיבוב בפיצה של הפרסים. כל סלייס – הטבה להזמנה הבאה!
        </p>
        <p className="wheel-banner__prizes">{top} ועוד…</p>
        <a className="button button--primary" href="#menu">להזמנה</a>
      </div>
    </aside>
  );
}
