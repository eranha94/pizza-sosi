import { useEffect, useRef, useState } from 'react';
import { CANCEL_REASONS, type AdminOrder } from './orders';

/** Asks why before cancelling an order. The reason shows in the history and reports. */
export function CancelDialog({ order, onConfirm, onClose }: { order: AdminOrder; onConfirm: (reason: string) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [pick, setPick] = useState<string>('');
  const [other, setOther] = useState('');
  useEffect(() => dialog.current?.showModal(), []);
  const reason = pick === 'other' ? other.trim() : pick;
  const paid = order.paymentMethod === 'card' && order.payment?.status === 'approved';

  return (
    <dialog ref={dialog} className="editor cancel-dlg" aria-labelledby="cx-h" onClose={onClose}>
      <form
        className="editor__form"
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (!reason) return;
          onConfirm(reason);
          dialog.current?.close();
        }}
      >
        <header className="editor__head">
          <h2 id="cx-h">ביטול הזמנה #{order.number}</h2>
          <button type="button" className="icon-btn" onClick={() => dialog.current?.close()} aria-label="סגירה">✕</button>
        </header>
        <div className="editor__body">
          <p>
            {order.customerName} · {order.contact?.phone} — הלקוח יראה שההזמנה בוטלה.
          </p>
          {paid && <p className="note--warn">💳 ההזמנה שולמה בכרטיס – אחרי הביטול צריך ללחוץ "זיכוי".</p>}
          <fieldset className="cancel-dlg__reasons">
            <legend>למה מבטלים?</legend>
            {CANCEL_REASONS.map((r) => (
              <label key={r} className={`chip ${pick === r ? 'chip--on' : ''}`}>
                <input type="radio" name="reason" className="sr-only" checked={pick === r} onChange={() => setPick(r)} />
                {r}
              </label>
            ))}
            <label className={`chip ${pick === 'other' ? 'chip--on' : ''}`}>
              <input type="radio" name="reason" className="sr-only" checked={pick === 'other'} onChange={() => setPick('other')} />
              אחר…
            </label>
          </fieldset>
          {pick === 'other' && (
            <label className="field">
              <span>סיבה</span>
              <input autoFocus value={other} onChange={(e) => setOther(e.target.value)} maxLength={120} placeholder="כמה מילים" />
            </label>
          )}
          <div className="row-actions">
            <button type="submit" className="btn btn--danger" disabled={!reason}>
              ביטול ההזמנה
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => dialog.current?.close()}>
              חזרה
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
}
