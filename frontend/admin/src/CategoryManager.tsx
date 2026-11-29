import { useState } from 'react';
import { API, isBuiltInCategory, type CategoryDef } from '@pizza-sosi/contracts';
import { callAdmin } from './firebase';

/**
 * The owner's menu categories: add, rename, reorder, hide, delete (custom and empty only).
 * Works on a draft and saves the whole list at once – the list order is the order on the site.
 */
export function CategoryManager({ categories, counts, onClose }: { categories: CategoryDef[]; counts: Map<string, number>; onClose: (msg?: string) => void }) {
  const [draft, setDraft] = useState<CategoryDef[]>(categories);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState('');

  // A change saved elsewhere (another tab) replaces the draft; other store changes don't touch it.
  const key = JSON.stringify(categories);
  const [seen, setSeen] = useState(key);
  if (seen !== key) {
    setSeen(key);
    setDraft(categories);
  }

  const update = (i: number, patch: Partial<CategoryDef>) => setDraft((d) => d.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const move = (i: number, dir: -1 | 1) =>
    setDraft((d) => {
      const n = [...d];
      const [c] = n.splice(i, 1);
      n.splice(i + dir, 0, c!);
      return n;
    });

  function add() {
    const label = name.trim();
    if (!label) return;
    if (draft.some((c) => c.label === label)) return setErr('כבר יש קטגוריה בשם הזה');
    const id = `c_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    setDraft((d) => [...d, { id, label, singular: label, emoji: emoji.trim() || '🍽️', hidden: false }]);
    setName('');
    setEmoji('');
    setErr(null);
  }

  async function save() {
    const list = draft.map((c) => ({ ...c, label: c.label.trim(), singular: c.singular.trim() || c.label.trim(), emoji: c.emoji.trim() || '🍽️', hidden: !!c.hidden }));
    if (list.some((c) => !c.label)) return setErr('לכל קטגוריה צריך שם');
    setBusy(true);
    setErr(null);
    try {
      await callAdmin(API.adminUpdateStoreSettings, { categories: list });
      onClose('הקטגוריות נשמרו ✓');
    } catch (e) {
      setErr((e as Error).message || 'השמירה נכשלה');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card cat-manager" aria-labelledby="catm-h">
      <div className="page-head">
        <h2 id="catm-h">ניהול קטגוריות</h2>
        <button className="btn btn--sm btn--ghost" onClick={() => onClose()} disabled={busy}>
          סגירה
        </button>
      </div>
      <p className="muted small">הסדר כאן הוא הסדר באתר. "שם ליחידה" מופיע בהטבות (למשל "פיצה חינם"). קטגוריה מוסתרת – גם המנות שלה לא מוצגות באתר ובמסך.</p>

      <ul className="cat-list">
        {draft.map((c, i) => {
          const n = counts.get(c.id) ?? 0;
          const builtIn = isBuiltInCategory(c.id);
          return (
            <li key={c.id} className={`cat-row ${c.hidden ? 'is-hidden' : ''}`}>
              <input className="cat-row__emoji" value={c.emoji} onChange={(e) => update(i, { emoji: e.target.value })} maxLength={8} aria-label={`אימוג'י של ${c.label}`} />
              <label className="field">
                <span className="small">שם</span>
                <input value={c.label} onChange={(e) => update(i, { label: e.target.value })} maxLength={30} />
              </label>
              <label className="field">
                <span className="small">שם ליחידה</span>
                <input value={c.singular} onChange={(e) => update(i, { singular: e.target.value })} maxLength={30} />
              </label>
              <span className="muted small cat-row__count">{n} מנות</span>
              <div className="row-actions">
                <button className="icon-btn" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`הזזת ${c.label} למעלה`}>
                  ↑
                </button>
                <button className="icon-btn" disabled={i === draft.length - 1} onClick={() => move(i, 1)} aria-label={`הזזת ${c.label} למטה`}>
                  ↓
                </button>
                <label className="switch switch--sm">
                  <input type="checkbox" checked={!c.hidden} onChange={(e) => update(i, { hidden: !e.target.checked })} />
                  <span>{c.hidden ? 'מוסתרת' : 'מוצגת'}</span>
                </label>
                {!builtIn && (
                  <button
                    className="icon-btn icon-btn--danger"
                    disabled={n > 0}
                    title={n > 0 ? 'יש מנות בקטגוריה – קודם להעביר אותן' : 'מחיקה'}
                    onClick={() => setDraft((d) => d.filter((x) => x.id !== c.id))}
                    aria-label={`מחיקת ${c.label}`}
                  >
                    🗑
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <label className="field cat-add__emoji">
          <span className="small">אימוג'י</span>
          <input value={emoji} onChange={(e) => setEmoji(e.target.value)} maxLength={8} placeholder="🍟" />
        </label>
        <label className="field">
          <span className="small">קטגוריה חדשה</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={30} placeholder="למשל: תוספות בצד" />
        </label>
        <button className="btn btn--sm" type="submit" disabled={!name.trim()}>
          + הוספה
        </button>
      </form>

      {err && <p className="error" role="alert">{err}</p>}
      <div className="row-actions">
        <button className="btn" onClick={save} disabled={busy}>
          {busy ? 'שומר…' : 'שמירת הקטגוריות'}
        </button>
        <button className="btn btn--ghost" onClick={() => setDraft(categories)} disabled={busy}>
          ביטול שינויים
        </button>
      </div>
    </section>
  );
}
