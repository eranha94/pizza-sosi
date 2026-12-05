import { httpsCallable } from 'firebase/functions';
import { API, type ClientErrorReport } from '@pizza-sosi/contracts';
import { services, ensureSignedIn } from './firebase';

/**
 * Automatic problem reports: the customer never has to do anything. When something breaks we
 * send what happened, the last few steps (never what they typed), the device, and a screenshot
 * with every input field blanked out.
 */
type Crumb = ClientErrorReport['breadcrumbs'][number];
const started = Date.now();
const crumbs: Crumb[] = [];
const sentThisVisit = new Set<string>();
let sentCount = 0;

const pagePath = () => location.pathname.slice(0, 200);
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

export function crumb(type: Crumb['type'], label: string) {
  crumbs.push({ t: Math.min(Date.now() - started, 86_400_000), type, label: cut(label.replace(/\s+/g, ' ').trim(), 160) });
  if (crumbs.length > 30) crumbs.shift();
}

/** Name of what was clicked: a button's text or a link's target – never field contents. */
function clickLabel(el: Element | null): string | null {
  const t = el?.closest('button, a, [role="button"], summary, label');
  if (!t) return null;
  if (t instanceof HTMLAnchorElement) return `קישור: ${cut(t.textContent?.trim() || t.getAttribute('aria-label') || '', 60)} → ${t.pathname}`;
  const name = t.getAttribute('aria-label') || t.textContent?.trim() || '';
  return name ? `לחיצה: ${cut(name, 80)}` : null;
}

async function screenshot(hide: Set<Element>): Promise<string | undefined> {
  try {
    const { toJpeg } = await import('html-to-image');
    const scale = Math.min(1, 800 / window.innerWidth);
    const shot = await toJpeg(document.body, {
      quality: 0.6,
      pixelRatio: scale,
      width: window.innerWidth,
      height: window.innerHeight,
      backgroundColor: '#fff',
      style: { transform: `translateY(-${window.scrollY}px)` },
      // Pictures from other sites can't be copied; leaving them out keeps the shot working.
      filter: (n) => !hide.has(n) && !(n instanceof HTMLImageElement && n.src && !n.src.startsWith(location.origin) && !n.src.startsWith('data:')),
    });
    return shot.length < 450_000 ? shot : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Blank every field in the screenshot only. The screenshot library copies each field's `.value`,
 * so for that moment `.value` answers "•••" – the customer's screen itself doesn't change.
 */
async function maskedScreenshot(): Promise<string | undefined> {
  const fields = Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')).filter(
    (f) => !(f instanceof HTMLInputElement && ['checkbox', 'radio', 'hidden', 'button', 'submit'].includes(f.type)),
  );
  const restore: Array<() => void> = [];
  const unmasked = new Set<Element>();
  for (const f of fields) {
    try {
      const own = Object.getOwnPropertyDescriptor(f, 'value');
      const masked = f.value ? '•••' : '';
      Object.defineProperty(f, 'value', { configurable: true, get: () => masked, set: () => {} });
      restore.push(() => {
        if (own) Object.defineProperty(f, 'value', own);
        else delete (f as { value?: string }).value;
      });
    } catch {
      unmasked.add(f); // a field we can't blank is left out of the picture altogether
    }
  }
  try {
    return await screenshot(unmasked);
  } finally {
    for (const r of restore) r();
  }
}

export async function reportError(kind: ClientErrorReport['kind'], err: unknown, extra?: string) {
  try {
    const e = err instanceof Error ? err : new Error(typeof err === 'string' ? err : JSON.stringify(err) ?? 'unknown');
    const message = cut(`${extra ? extra + ': ' : ''}${e.message || e.name || 'שגיאה'}`, 500);
    const key = `${kind}|${message}|${pagePath()}`;
    if (sentThisVisit.has(key) || sentCount >= 5) return;
    sentThisVisit.add(key);
    sentCount++;
    const report: ClientErrorReport = {
      kind,
      message,
      stack: cut(e.stack ?? '', 4000),
      page: pagePath(),
      breadcrumbs: [...crumbs],
      device: { ua: cut(navigator.userAgent, 300), w: window.innerWidth, h: window.innerHeight, lang: cut(navigator.language || '', 20) },
      version: cut(String(import.meta.env.VITE_PUBLIC_VERSION ?? ''), 40),
      screenshot: kind === 'image' ? undefined : await maskedScreenshot(),
    };
    if (!report.screenshot) delete report.screenshot;
    await ensureSignedIn();
    const { functions } = await services();
    await httpsCallable(functions, API.reportClientError, { limitedUseAppCheckTokens: true })(report);
  } catch {
    // Reporting must never cause a second problem.
  }
}

let installed = false;
/** Start listening (once, at app start). */
export function installErrorReporting() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  crumb('nav', `נכנס: ${pagePath()}`);
  window.addEventListener('click', (ev) => {
    const l = clickLabel(ev.target as Element | null);
    if (l) crumb('click', l);
  }, { capture: true, passive: true });
  window.addEventListener('error', (ev) => {
    // Broken pictures/scripts arrive here too (no ev.error).
    const t = ev.target;
    if (t && t !== window && (t instanceof HTMLImageElement || t instanceof HTMLScriptElement)) {
      // A picture that tries a smaller copy by itself when the big one is missing (TV screen) is not a problem.
      if (t instanceof HTMLImageElement && t.hasAttribute('data-has-fallback')) return;
      const src = (t as HTMLImageElement).src || (t as HTMLScriptElement).src;
      if (src) void reportError(t instanceof HTMLImageElement ? 'image' : 'error', new Error(`לא נטען: ${src.split('?')[0]}`));
      return;
    }
    if (/ResizeObserver loop/.test(ev.message)) return; // harmless browser noise
    void reportError('error', ev.error ?? new Error(ev.message || 'script error'));
  }, true);
  window.addEventListener('unhandledrejection', (ev) => {
    void reportError('promise', ev.reason);
  });
}
