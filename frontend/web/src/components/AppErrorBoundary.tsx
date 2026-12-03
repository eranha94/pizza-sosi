import { Component, useEffect, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { crumb, reportError } from '../lib/errorReport';
import { CONTACT } from '../config/contact';

/** Records page changes as steps for error reports (path only – no query, no typed data). */
export function RouteCrumbs() {
  const { pathname } = useLocation();
  useEffect(() => crumb('nav', `עמוד: ${pathname}`), [pathname]);
  return null;
}

/**
 * If a page crashes, the customer sees a calm message with a way forward instead of a blank screen,
 * and we get the report by ourselves (with steps and a screenshot) – nothing for them to send.
 */
export class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    // A new version was deployed while the page was open: just load it.
    if (/dynamically imported module|Importing a module script failed|Loading chunk/i.test(error.message)) {
      try {
        if (!sessionStorage.getItem('reloadedForUpdate')) {
          sessionStorage.setItem('reloadedForUpdate', '1');
          location.reload();
          return;
        }
      } catch {
        /* storage blocked – fall through to the message */
      }
    }
    const e = new Error(error.message);
    e.stack = `${error.stack ?? ''}\n--- component ---${(info.componentStack ?? '').slice(0, 1500)}`;
    void reportError('crash', e);
  }
  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="page" style={{ textAlign: 'center', padding: '48px 16px' }}>
        <p style={{ fontSize: 56, margin: 0 }} aria-hidden="true">🍕</p>
        <h1>אופס, משהו נתקע בדף הזה</h1>
        <p>כבר קיבלנו דיווח על התקלה ואנחנו מטפלים בה. ההזמנה והעגלה שלכם שמורות.</p>
        <p style={{ display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap' }}>
          <button type="button" className="button button--primary" onClick={() => location.reload()}>לנסות שוב</button>
          <a className="button button--ghost" href="/">לדף הבית</a>
          <a className="button button--ghost" href={`tel:${CONTACT.phoneTel}`}>להתקשר אלינו</a>
        </p>
      </main>
    );
  }
}
