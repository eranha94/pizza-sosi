import { useEffect, useState } from 'react';
import { collection, getDocs, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import { getDownloadURL, ref } from 'firebase/storage';
import { API } from '@pizza-sosi/contracts';
import { db, storage, callAdmin } from './firebase';

type Ts = { toMillis(): number } | undefined;
interface Issue { id: string; kind: string; message: string; page: string; count: number; firstAt?: Ts; lastAt?: Ts; status: 'open' | 'resolved'; lastDevice?: string; version?: string }
interface Event { id: string; at?: Ts; message: string; stack: string; page: string; breadcrumbs: { t: number; type: string; label: string }[]; device: { ua: string; w: number; h: number; lang: string }; version: string; shotPath: string | null }

const KIND: Record<string, string> = { crash: 'דף קרס', error: 'שגיאת קוד', promise: 'שגיאת קוד', server: 'תקלה מול השרת', image: 'תמונה לא נטענה' };
const when = (t: Ts) => (t ? new Date(t.toMillis()).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const secs = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)} ש׳` : `${Math.floor(ms / 60_000)} ד׳ ${Math.round((ms % 60_000) / 1000)} ש׳`);
function device(ua: string) {
  const os = /iPhone|iPad/.test(ua) ? 'אייפון' : /Android/.test(ua) ? 'אנדרואיד' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'מק' : 'אחר';
  const br = /SamsungBrowser/.test(ua) ? 'Samsung' : /Edg\//.test(ua) ? 'Edge' : /CriOS|Chrome/.test(ua) ? 'Chrome' : /FxiOS|Firefox/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : /FBAN|FBAV|Instagram/.test(ua) ? 'אפליקציה' : '';
  return `${os}${br ? ' · ' + br : ''}`;
}

/** "תקלות": problems the site reported by itself, grouped (same problem = one row with a count). Owner only. */
export function IssuesPage() {
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [err, setErr] = useState('');

  useEffect(
    () =>
      onSnapshot(
        query(collection(db, 'clientErrors'), orderBy('lastAt', 'desc'), limit(100)),
        (snap) => setIssues(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Issue, 'id'>) }))),
        () => setErr('לא הצלחנו לטעון את התקלות'),
      ),
    [],
  );

  const list = (issues ?? []).filter((i) => showResolved || i.status !== 'resolved');
  const openCount = (issues ?? []).filter((i) => i.status !== 'resolved').length;

  return (
    <section className="card card--wide">
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ margin: 0 }}>תקלות באתר</h2>
          <p className="muted" style={{ margin: 0 }}>האתר מדווח לבד כשמשהו נשבר אצל לקוח – כולל הצעדים שעשה רגע לפני וצילום מסך (שדות שהקליד מוסתרים). תקלה חדשה נשלחת גם למייל התמיכה.</p>
        </div>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> להציג גם תקלות שטופלו
        </label>
      </header>
      {err && <p role="alert">{err}</p>}
      {issues === null && !err && <p className="muted">טוען…</p>}
      {issues && list.length === 0 && <p>{openCount === 0 ? '✅ אין תקלות פתוחות.' : 'אין תקלות להצגה.'}</p>}
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
        {list.map((i) => (
          <li key={i.id} id={i.id} style={{ border: '1px solid #0002', borderRadius: 10, padding: 12, opacity: i.status === 'resolved' ? 0.6 : 1 }}>
            <button type="button" onClick={() => setOpen(open === i.id ? null : i.id)} aria-expanded={open === i.id} style={{ all: 'unset', cursor: 'pointer', display: 'grid', gap: 4, width: '100%' }}>
              <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <span className="pill">{KIND[i.kind] ?? i.kind}</span>
                <b>×{i.count}</b>
                {i.status === 'resolved' && <span className="muted">טופל</span>}
                <span className="muted">עמוד {i.page}</span>
              </span>
              <span style={{ direction: 'ltr', textAlign: 'right', wordBreak: 'break-word' }}>{i.message}</span>
              <span className="muted" style={{ fontSize: '.85rem' }}>לראשונה {when(i.firstAt)} · לאחרונה {when(i.lastAt)}{i.lastDevice ? ` · ${device(i.lastDevice)}` : ''}</span>
            </button>
            {open === i.id && <IssueDetails issue={i} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

function IssueDetails({ issue }: { issue: Issue }) {
  const [events, setEvents] = useState<Event[] | null>(null);
  const [shots, setShots] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    let live = true;
    getDocs(query(collection(db, 'clientErrors', issue.id, 'events'), orderBy('at', 'desc'), limit(5)))
      .then(async (snap) => {
        const ev = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Event, 'id'>) }));
        if (!live) return;
        setEvents(ev);
        for (const e of ev) {
          if (!e.shotPath) continue;
          const url = await getDownloadURL(ref(storage, e.shotPath)).catch(() => '');
          if (live && url) setShots((s) => ({ ...s, [e.id]: url }));
        }
      })
      .catch(() => live && setEvents([]));
    return () => {
      live = false;
    };
  }, [issue.id]);

  async function toggle() {
    setBusy(true);
    setMsg('');
    try {
      await callAdmin(API.adminResolveClientError, { id: issue.id, resolved: issue.status !== 'resolved' });
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: 'grid', gap: 12, marginTop: 12 }}>
      <p style={{ margin: 0, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" className="btn btn--sm" disabled={busy} onClick={toggle}>
          {issue.status === 'resolved' ? 'לפתוח מחדש' : '✓ סומן כטופל'}
        </button>
        <span className="muted" style={{ fontSize: '.85rem' }}>אם התקלה תחזור אחרי שסומנה כטופלה – היא תיפתח שוב ותישלח הודעה.</span>
        {msg && <span role="alert">{msg}</span>}
      </p>
      {events === null && <p className="muted">טוען פרטים…</p>}
      {events?.length === 0 && <p className="muted">אין פרטים נוספים.</p>}
      {events?.map((e, n) => (
        <details key={e.id} open={n === 0} style={{ borderTop: '1px dashed #0003', paddingTop: 8 }}>
          <summary>
            {when(e.at)} · {device(e.device.ua)} · מסך {e.device.w}×{e.device.h}
            {e.version ? ` · גרסה ${e.version}` : ''}
          </summary>
          <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', marginTop: 8 }}>
            <div>
              <h4 style={{ margin: '0 0 4px' }}>מה הלקוח עשה רגע לפני</h4>
              {e.breadcrumbs.length === 0 ? (
                <p className="muted">—</p>
              ) : (
                <ol style={{ margin: 0, paddingInlineStart: 20, fontSize: '.9rem' }}>
                  {e.breadcrumbs.map((b, k) => (
                    <li key={k}>
                      <span className="muted">{secs(b.t)}</span> {b.label}
                    </li>
                  ))}
                </ol>
              )}
              <p className="muted" style={{ fontSize: '.8rem', wordBreak: 'break-all' }}>{e.page} · {e.device.ua}</p>
            </div>
            <div>
              <h4 style={{ margin: '0 0 4px' }}>צילום מסך</h4>
              {e.shotPath ? (
                shots[e.id] ? (
                  <a href={shots[e.id]} target="_blank" rel="noreferrer">
                    <img src={shots[e.id]} alt="צילום המסך של הלקוח ברגע התקלה" style={{ maxWidth: '100%', border: '1px solid #0002', borderRadius: 8 }} />
                  </a>
                ) : (
                  <p className="muted">טוען…</p>
                )
              ) : (
                <p className="muted">אין צילום לאירוע הזה</p>
              )}
            </div>
          </div>
          {e.stack && (
            <details style={{ marginTop: 8 }}>
              <summary className="muted">פרטים טכניים (למפתח)</summary>
              <pre style={{ direction: 'ltr', textAlign: 'left', whiteSpace: 'pre-wrap', fontSize: '.75rem', maxHeight: 240, overflow: 'auto' }}>{e.stack}</pre>
            </details>
          )}
        </details>
      ))}
    </div>
  );
}
