import { formatAgorot } from '@pizza-sosi/contracts/constants';
import { useWheelPublic } from '../lib/promos';
import { PizzaWheel } from './PizzaWheel';

/** Home page: tells customers about "גלגל סוסי" (only while it is on). */
export function WheelBanner() {
  const q = useWheelPublic();
  // First visit, still loading: hold the banner's place so the menu below doesn't jump when it arrives.
  if (q.isPending) return <div className="wheel-banner wheel-banner--holder" aria-hidden="true" />;
  const wheel = q.data;
  if (!wheel) return null;
  // A taste of the slices, ending with the last one (the owner keeps the big prize last).
  const first = wheel.slices.slice(0, Math.min(3, wheel.slices.length - 1)).map((s) => s.label).join(', ');
  const last = wheel.slices[wheel.slices.length - 1]!;
  return (
    <aside className="wheel-banner" aria-labelledby="wheel-banner-h">
      <PizzaWheel className="wheel-banner__pizza" slices={wheel.slices} label="" />
      <div className="wheel-banner__text">
        <h2 id="wheel-banner-h">גלגל סוסי – כל סיבוב זוכה! 🍕</h2>
        <p>
          מזמינים באתר{wheel.minOrderAgorot > 0 ? ` מ-${formatAgorot(wheel.minOrderAgorot)}` : ''}, מסובבים את פיצת הפרסים – ואין פה סלייס ריק. כל סלייס הוא הטבה להזמנה הבאה.
        </p>
        <p className="wheel-banner__prizes">
          {first} ועד {last.emoji} <strong>{last.label}</strong>
        </p>
        <a className="button button--primary" href="#menu">להזמין ולסובב</a>
      </div>
    </aside>
  );
}
