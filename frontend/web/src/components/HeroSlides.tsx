import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { formatAgorot } from '@pizza-sosi/contracts/constants';
import { imageUrl } from '../lib/firebase';
import { useBucket } from '../lib/menu';
import { useWheelPublic, type LiveDeal } from '../lib/promos';
import { PizzaWheel } from './PizzaWheel';

const SLIDE_MS = 6500;

/**
 * Top of the home page. The first slide is the pizza photo (painted at once – it is what the page is
 * measured on); today's deals and the wheel slide in after it. Swipe on phones, dots everywhere,
 * turns by itself only while on screen and not being touched, never with reduced motion.
 */
export function HeroSlides({ first, deals, onAddDeal }: { first: ReactNode; deals: LiveDeal[]; onAddDeal: (d: LiveDeal) => void }) {
  const wheel = useWheelPublic().data;
  const bucket = useBucket().data ?? '';
  const slides: { key: string; label: string; node: ReactNode }[] = [{ key: 'hero', label: 'פיצה סוסי', node: first }];
  for (const d of deals.slice(0, 3)) slides.push({ key: `deal-${d.deal.id}`, label: d.deal.title, node: <DealSlide d={d} bucket={bucket} onAdd={() => onAddDeal(d)} /> });
  if (wheel) slides.push({ key: 'wheel', label: 'גלגל סוסי', node: <WheelSlide slices={wheel.slices} minOrderAgorot={wheel.minOrderAgorot} /> });
  const n = slides.length;

  const track = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(true);
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  const go = useCallback((i: number) => {
    const el = track.current;
    if (!el) return;
    const dir = getComputedStyle(el).direction === 'rtl' ? -1 : 1;
    el.scrollTo({ left: dir * i * el.clientWidth, behavior: reduced ? 'auto' : 'smooth' });
  }, [reduced]);

  // Which slide is showing (swipe or dots).
  useEffect(() => {
    const el = track.current;
    if (!el || n < 2) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setAt(Math.min(n - 1, Math.round(Math.abs(el.scrollLeft) / Math.max(1, el.clientWidth)))));
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('scroll', onScroll);
    };
  }, [n]);

  // Only turn while the hero is on screen.
  useEffect(() => {
    const el = track.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setVisible(!!e && e.intersectionRatio > 0.5), { threshold: [0, 0.5, 1] });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const running = n > 1 && !paused && visible && !reduced;
  useEffect(() => {
    if (!running) return;
    const t = setTimeout(() => go((at + 1) % n), SLIDE_MS);
    return () => clearTimeout(t);
  }, [running, at, n, go]);

  return (
    <section
      className="hero"
      aria-roledescription={n > 1 ? 'קרוסלה' : undefined}
      aria-label="פיצה סוסי"
      onPointerEnter={(e) => e.pointerType === 'mouse' && setPaused(true)}
      onPointerLeave={(e) => e.pointerType === 'mouse' && setPaused(false)}
      onTouchStart={() => setPaused(true)}
      onFocus={() => setPaused(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setPaused(false)}
    >
      <div className="hero__track" ref={track}>
        {slides.map((s, i) => (
          <div key={s.key} className={`hero__slide ${i === at ? 'is-on' : ''}`} role={n > 1 ? 'group' : undefined} aria-roledescription={n > 1 ? 'שקופית' : undefined} aria-label={n > 1 ? `${i + 1} מתוך ${n}: ${s.label}` : undefined} inert={n > 1 && i !== at ? true : undefined}>
            {s.node}
          </div>
        ))}
      </div>
      {n > 1 && (
        <div className="hero__dots">
          {slides.map((s, i) => (
            <button key={s.key} type="button" className={`hero__dot ${i === at ? 'is-on' : ''} ${i === at && running ? 'is-running' : ''}`} style={{ '--slide-ms': `${SLIDE_MS}ms` } as React.CSSProperties} aria-label={`שקופית ${i + 1}: ${s.label}`} aria-current={i === at ? 'true' : undefined} onClick={() => go(i)}>
              <span />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function DealSlide({ d, bucket, onAdd }: { d: LiveDeal; bucket: string; onAdd: () => void }) {
  const photos = d.items.map((x) => x.item).filter((m) => m.imagePath).slice(0, 3);
  const what = d.deal.description || d.items.map((x) => (x.quantity > 1 ? `${x.quantity} × ${x.item.name}` : x.item.name)).join(' + ');
  const save = d.regularAgorot - d.deal.priceAgorot;
  return (
    <div className={`hero-deal hero-deal--${d.deal.theme}`}>
      <div className={`hero-deal__art hero-deal__art--${photos.length}`} aria-hidden="true">
        {photos.length === 0 ? <span className="hero-deal__emoji">🍕</span> : photos.map((m) => <img key={m.id} src={imageUrl(bucket, m.imagePath) ?? undefined} alt="" loading="lazy" decoding="async" />)}
      </div>
      <div className="hero-deal__copy">
        <h2>{d.deal.title}</h2>
        <p className="hero-deal__what">{what}</p>
        <p className="hero-deal__price">
          <strong>{formatAgorot(d.deal.priceAgorot)}</strong>
          <s aria-label={`במקום ${formatAgorot(d.regularAgorot)}`}>{formatAgorot(d.regularAgorot)}</s>
        </p>
        <p className="hero-deal__save">חוסכים {formatAgorot(save)}</p>
        <button type="button" className="button button--primary" onClick={onAdd}>להוספה לסל</button>
      </div>
    </div>
  );
}

function WheelSlide({ slices, minOrderAgorot }: { slices: { id: string; label: string; emoji: string }[]; minOrderAgorot: number }) {
  return (
    <div className="hero-wheel">
      <div className="hero-wheel__art" aria-hidden="true">
        <PizzaWheel className="hero-wheel__pizza" slices={slices} label="" />
      </div>
      <div className="hero-deal__copy">
        <h2>כל סיבוב זוכה</h2>
        <p className="hero-deal__what">
          מזמינים באתר{minOrderAgorot > 0 ? ` מ-${formatAgorot(minOrderAgorot)}` : ''} ומסובבים את גלגל סוסי. אין פה סלייס ריק – כל אחד הוא הטבה להזמנה הבאה.
        </p>
        <a className="button button--primary" href="#menu">להזמין ולסובב</a>
      </div>
    </div>
  );
}
