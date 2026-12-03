import { useEffect, useMemo, useState } from 'react';
import { WheelBanner } from '../components/WheelBanner';
import { categoryLabel, ITEM_TAGS, ITEM_TAG_LABELS, formatAgorot, type ItemTag } from '@pizza-sosi/contracts/constants';
import type { CategoryId, MenuItem } from '@pizza-sosi/contracts';
import { useMenu, useBucket, useCategories } from '../lib/menu';
import { imageUrl, thumbSrcSet, prefetchOrdering } from '../lib/firebase';
import { ItemDialog } from '../components/ItemDialog';
import { OpeningHoursSchema } from '../components/OpeningHoursSchema';
import { StoreStatusCard } from '../components/StoreStatus';
import { useActiveCategory } from '../store/ui';
import { scrollToCategory } from '../components/Layout';
import { useLocation } from 'react-router';
import { usePageTitle } from '../lib/a11y';
import { useLiveDeals } from '../lib/promos';
import { DealsSection, useAddDeal } from '../components/Deals';
import { HeroSlides } from '../components/HeroSlides';

export function HomePage() {
  const menu = useMenu();
  const cats = useCategories();
  const bucket = useBucket();
  const [selected, setSelected] = useState<MenuItem | null>(null);
  // Home: title only – the page keeps its scroll position / category jump.
  usePageTitle('', { focus: false });
  useReveal();
  const [search, setSearch] = useState('');
  const [tag, setTag] = useState<ItemTag | null>(null);
  const q = search.trim();
  const filtering = q !== '' || tag !== null;
  // Tags that actually appear on the menu (no empty filters).
  const tagsInMenu = useMemo(() => ITEM_TAGS.filter((t) => (menu.data ?? []).some((m) => m.tags.includes(t))), [menu.data]);

  // Load the ordering code in idle time so checkout opens instantly.
  useEffect(() => prefetchOrdering(), []);



  const byCategory = useMemo(() => {
    const map = new Map<CategoryId, MenuItem[]>();
    const match = (m: MenuItem) =>
      (!tag || m.tags.includes(tag)) &&
      (!q || m.name.includes(q) || m.description.includes(q) || m.addOnGroups.some((g) => g.options.some((o) => o.active && o.name.includes(q))));
    for (const item of menu.data ?? []) if (match(item)) map.set(item.category, [...(map.get(item.category) ?? []), item]);
    return cats.filter((c) => !c.hidden && map.has(c.id)).map((c) => ({ id: c.id, items: map.get(c.id)! }));
  }, [menu.data, q, tag, cats]);
  const found = byCategory.reduce((n, c) => n + c.items.length, 0);
  // Deals row: only when there is a deal on today, and not while searching/filtering.
  const liveDeals = useLiveDeals();
  const showDeals = !filtering && liveDeals.length > 0;
  const addDeal = useAddDeal();

  // Header underline follows the category on screen.
  const setActive = useActiveCategory((s) => s.set);
  const location = useLocation();
  const ids = [...(showDeals ? ['deals'] : []), ...byCategory.map((c) => c.id)].join(',');
  useEffect(() => {
    const sections = ids ? ids.split(',').map((id) => document.getElementById(`cat-${id}`)).filter((el): el is HTMLElement => el !== null) : [];
    if (sections.length === 0) return;
    // Active = the last category whose heading has passed just under the header.
    let frame = 0;
    const update = () => {
      frame = 0;
      const line = (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--header-h')) || 112) + 60;
      let current: string | null = null;
      for (const s of sections) if (s.getBoundingClientRect().top <= line) current = s.id.slice(4);
      setActive(current);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      setActive(null);
    };
  }, [ids, setActive]);

  // Arriving with #cat-… (from another page): scroll there once the menu is on screen.
  useEffect(() => {
    const m = /^#cat-(\w+)$/.exec(location.hash);
    if (m && ids.includes(m[1]!)) requestAnimationFrame(() => scrollToCategory(m[1]!));
  }, [location.hash, ids]);

  return (
    <>
      <HeroSlides
        deals={liveDeals}
        onAddDeal={addDeal.start}
        first={
          <>
        <picture>
          <source media="(min-width: 768px)" srcSet="/brand/hero-desktop.webp" />
          <img className="hero__photo" src="/brand/hero-mobile-sm.webp" srcSet="/brand/hero-mobile-sm.webp 540w, /brand/hero-mobile-md.webp 810w, /brand/hero-mobile.webp 1080w" sizes="100vw" alt="פיצה עם ירקות טריים, זיתים וגבינה" width="1080" height="1350" fetchPriority="high" />
        </picture>
        <div className="hero__badge">
          <h1 id="hero-title" className="visually-hidden">פיצה סוסי – רק הטעם ידבר</h1>
          <img src="/brand/pizza-sosi-badge.svg" alt="" width="470" height="300" />
        </div>
        <a className="button button--primary hero__cta" href="#menu">לתפריט ולהזמנה</a>
          </>
        }
      />

      <StoreStatusCard />
      <WheelBanner />

      <section id="menu" className="menu" aria-label="התפריט">
        {!filtering && byCategory.length > 1 && <CategoryTiles cats={byCategory} bucket={bucket.data ?? ''} label={(id) => categoryLabel(cats, id)} />}
        {(menu.data?.length ?? 0) > 0 && (
          <div className="menu-tools" role="search">
            <label className="menu-search">
              <span className="sr-only">חיפוש בתפריט</span>
              <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
              <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="חיפוש: טונה, פטריות, טוסט…" enterKeyHint="search" />
            </label>
            {tagsInMenu.length > 0 && (
              <div className="tag-filter" role="group" aria-label="סינון לפי תגית">
                {tagsInMenu.map((t) => (
                  <button key={t} type="button" className={`tag-chip ${tag === t ? 'is-on' : ''}`} aria-pressed={tag === t} onClick={() => setTag(tag === t ? null : t)}>
                    {ITEM_TAG_LABELS[t].icon} {ITEM_TAG_LABELS[t].label}
                  </button>
                ))}
              </div>
            )}
            {filtering && (
              <p className="menu-tools__result" role="status" aria-live="polite">
                {found === 0 ? 'לא מצאנו מנה מתאימה' : found === 1 ? 'מנה אחת' : `${found} מנות`} ·{' '}
                <button type="button" className="link-button" onClick={() => { setSearch(''); setTag(null); }}>ניקוי</button>
              </p>
            )}
          </div>
        )}
        {showDeals && <DealsSection deals={liveDeals} onAdd={addDeal.start} />}
        {menu.isPending && <MenuSkeleton />}
        {menu.isError && !menu.data?.length && <p className="notice notice--error">לא הצלחנו לטעון את התפריט. רעננו את הדף.</p>}
        {byCategory.map((c) => (
          <section key={c.id} id={`cat-${c.id}`} className="menu__category" aria-labelledby={`h-${c.id}`}>
            <h2 id={`h-${c.id}`}>{categoryLabel(cats, c.id)}</h2>
            <ul className="menu__grid">
              {c.items.map((item, i) => {
                const src = imageUrl(bucket.data ?? '', item.imagePath);
                const srcSet = thumbSrcSet(bucket.data ?? '', item.imagePath);
                return (
                  <li key={item.id} className="reveal" style={{ '--i': Math.min(i, 6) } as React.CSSProperties}>
                    <button type="button" className="item-card" data-item-id={item.id} onClick={() => setSelected(item)}>
                      {src ? (
                        <MenuImage src={src} srcSet={srcSet} />
                      ) : (
                        <span className="item-card__img item-card__img--empty" aria-hidden="true" />
                      )}
                      <span className="item-card__body">
                        <span className="item-card__name">{item.name}</span>
                        {item.tags.length > 0 && (
                          <span className="item-card__tags">
                            {item.tags.map((t) => (
                              <span key={t} className={`badge badge--${t}`}>{ITEM_TAG_LABELS[t].icon} {ITEM_TAG_LABELS[t].label}</span>
                            ))}
                          </span>
                        )}
                        {item.description && <span className="item-card__desc">{item.description}</span>}
                        <span className="item-card__price">{formatAgorot(item.priceAgorot)}</span>
                      </span>
                      <span className="item-card__add" aria-hidden="true">+</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </section>
      <ItemDialog item={selected} onClose={() => setSelected(null)} />
      {/* Adding a deal: its pizzas (items with choices) open here one after another. */}
      <ItemDialog key={addDeal.step ? `deal-${addDeal.step.left}` : 'deal'} item={addDeal.current} onClose={addDeal.onDialogClose} />
      <OpeningHoursSchema />
    </>
  );
}

/** Small WebP thumbnail (112px shown → 320/640 for retina); falls back to the original if missing. */
function MenuImage({ src, srcSet }: { src: string; srcSet: string | null }) {
  const [useOriginal, setUseOriginal] = useState(!srcSet);
  return (
    <img
      className="item-card__img"
      src={useOriginal ? src : srcSet!.split(' ')[0]}
      srcSet={useOriginal ? undefined : srcSet!}
      sizes="112px"
      alt=""
      width="112"
      height="112"
      loading="lazy"
      decoding="async"
      onError={() => setUseOriginal(true)}
    />
  );
}

/** Placeholder cards while the menu loads (shapes only; the text is for screen readers). */
function MenuSkeleton() {
  return (
    <div role="status">
      <span className="sr-only">טוען את התפריט…</span>
      <ul className="skeleton-grid" aria-hidden="true">
        {Array.from({ length: 6 }, (_, i) => (
          <li key={i} className="skeleton-card">
            <span />
            <div><i /><i /><i /></div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Dish cards fade up as they scroll into view (a few at a time, slightly staggered). */
function useReveal() {
  // Runs after every render: cards that appear later (search, tag filter) get picked up too.
  useEffect(() => {
    const items = [...document.querySelectorAll<HTMLElement>('.reveal:not(.is-in)')];
    if (typeof IntersectionObserver === 'undefined' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      items.forEach((el) => el.classList.add('is-in'));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          e.target.classList.add('is-in');
          io.unobserve(e.target);
        }
      },
      { rootMargin: '0px 0px -8% 0px' },
    );
    items.forEach((el) => io.observe(el));
    return () => io.disconnect();
  });
}

/**
 * Big picture tiles, one per category, above the menu: you see at a glance what there is and jump in.
 * The picture is the category's first dish that has a photo (the owner's menu order decides).
 */
function CategoryTiles({ cats, bucket, label }: { cats: { id: CategoryId; items: MenuItem[] }[]; bucket: string; label: (id: CategoryId) => string }) {
  return (
    <nav className="cat-tiles" aria-label="קטגוריות">
      <ul>
        {cats.map((c) => {
          const pic = c.items.find((m) => m.imagePath);
          return (
            <li key={c.id}>
              <a
                href={`#cat-${c.id}`}
                className="cat-tile"
                onClick={(e) => {
                  e.preventDefault();
                  scrollToCategory(c.id);
                }}
              >
                {pic ? (
                  <img src={imageUrl(bucket, pic.imagePath) ?? undefined} srcSet={thumbSrcSet(bucket, pic.imagePath) ?? undefined} sizes="(min-width: 900px) 180px, 42vw" alt="" loading="lazy" decoding="async" />
                ) : (
                  <span className="cat-tile__blank" aria-hidden="true">🍕</span>
                )}
                <span className="cat-tile__name">{label(c.id)}</span>
                <span className="cat-tile__count">{c.items.length} מנות</span>
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
