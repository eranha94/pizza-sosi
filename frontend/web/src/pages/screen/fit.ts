import { useLayoutEffect, useRef, type DependencyList } from 'react';

/**
 * Shrinks a block's text (CSS var --fit, 1 → 0.6) until it fits its box, so long names and
 * descriptions show in full instead of being cut with "…". Re-measures once the fonts load.
 */
export function useFit<T extends HTMLElement>(deps: DependencyList) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let live = true;
    const fit = () => {
      if (!live) return;
      let f = 1;
      el.style.setProperty('--fit', '1');
      while (el.scrollHeight > el.clientHeight + 2 && f > 0.62) {
        f = Math.round((f - 0.04) * 100) / 100;
        el.style.setProperty('--fit', String(f));
      }
    };
    fit();
    document.fonts?.ready.then(fit, () => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return ref;
}
