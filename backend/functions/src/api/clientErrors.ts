import { createHash, randomUUID } from 'node:crypto';
import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { FieldValue } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { ClientErrorReport, ResolveClientErrorRequest } from '@pizza-sosi/contracts';
import { db, COL } from '../firebase.js';
import { secureCall } from '../security/callable.js';
import { requireStaff } from '../security/auth.js';
import { validate } from '../security/errors.js';
import { rateLimit } from '../security/rateLimit.js';
import { loadEmailConfig, sendEmail } from '../email/mailer.js';

/**
 * Errors the customer site reports by itself (no customer action). The same problem from many
 * customers becomes ONE issue with a counter (clientErrors/{fingerprint}); a few examples of it are
 * kept with their steps and a screenshot; a new (or come-back) issue emails support.
 */
const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL ?? 'support@pizza-sosi.co.il';
/** Examples kept per issue (each with its steps; screenshots for the first few). */
const MAX_EVENTS = 20;
const MAX_SHOTS = 3;

/** Same problem → same id: numbers, ids and addresses are stripped so details don't split it. */
export function fingerprint(r: Pick<ClientErrorReport, 'kind' | 'message' | 'stack' | 'page'>): string {
  const norm = (s: string) =>
    s
      .replace(/https?:\/\/\S+/g, '<url>')
      .replace(/[A-Za-z0-9_-]{16,}/g, '<id>')
      .replace(/\d+/g, '#')
      .trim()
      .slice(0, 200);
  const page = r.page.replace(/\/order\/[^/]+/, '/order/:id');
  const frame = (r.stack.split('\n').find((l) => /at |@/.test(l)) ?? '').replace(/:\d+:\d+/g, '').replace(/\?.*$/, '').trim().slice(0, 160);
  return createHash('sha1').update(`${r.kind}|${norm(r.message)}|${page}|${norm(frame)}`).digest('hex').slice(0, 24);
}

export const reportClientError = secureCall<{ ok: true }>(async (req) => {
  const r = validate(ClientErrorReport, req.data);
  // A broken page must not be able to flood us: a few reports per visitor, then quiet.
  await rateLimit(`clienterr:ip:${req.rawRequest.ip ?? 'unknown'}`, 20, 10 * 60);
  const id = fingerprint(r);
  const ref = db.collection(COL.clientErrors).doc(id);
  const eventId = randomUUID();

  const { isNew, reopened, events, shots } = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.data();
    const events = Number(d?.events ?? 0);
    const shots = Number(d?.shots ?? 0);
    const reopened = d?.status === 'resolved';
    tx.set(
      ref,
      {
        kind: r.kind,
        message: r.message,
        page: r.page.replace(/\/order\/[^/]+/, '/order/:id'),
        count: FieldValue.increment(1),
        lastAt: FieldValue.serverTimestamp(),
        lastDevice: r.device.ua,
        version: r.version,
        status: 'open',
        ...(snap.exists ? {} : { firstAt: FieldValue.serverTimestamp() }),
        ...(reopened ? { reopenedAt: FieldValue.serverTimestamp() } : {}),
        ...(events < MAX_EVENTS ? { events: FieldValue.increment(1) } : {}),
        ...(events < MAX_EVENTS && r.screenshot && shots < MAX_SHOTS ? { shots: FieldValue.increment(1) } : {}),
      },
      { merge: true },
    );
    return { isNew: !snap.exists, reopened, events, shots };
  });

  if (events < MAX_EVENTS) {
    let shotPath: string | null = null;
    if (r.screenshot && shots < MAX_SHOTS) {
      try {
        shotPath = `error_shots/${id}/${eventId}.jpg`;
        const buf = Buffer.from(r.screenshot.slice(r.screenshot.indexOf(',') + 1), 'base64');
        await getStorage().bucket().file(shotPath).save(buf, { contentType: 'image/jpeg', resumable: false, metadata: { cacheControl: 'private, max-age=3600' } });
      } catch (e) {
        shotPath = null;
        logger.warn('error screenshot not saved', { id, error: (e as Error).message });
      }
    }
    await ref.collection('events').doc(eventId).set({
      at: FieldValue.serverTimestamp(),
      message: r.message,
      stack: r.stack,
      page: r.page,
      breadcrumbs: r.breadcrumbs,
      device: r.device,
      version: r.version,
      shotPath,
    });
  }

  // A warning, not an error: it is a problem in a customer's browser, not in our server. The issue already
  // reaches support by email (alertSupport) – it must not also fire the "backend errors" alert.
  logger.warn('client error', { id, kind: r.kind, message: r.message, page: r.page, isNew, reopened });
  if (isNew || reopened) await alertSupport(id, r, reopened).catch((e) => logger.warn('client error email failed', { id, error: (e as Error).message }));
  return { ok: true };
});

async function alertSupport(id: string, r: ClientErrorReport, reopened: boolean) {
  const cfg = await loadEmailConfig();
  if (!cfg) return;
  const link = `${cfg.adminUrl}/#issues`;
  const steps = r.breadcrumbs.slice(-8).map((b) => `• ${b.label}`).join('\n');
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  await sendEmail(
    cfg,
    SUPPORT_EMAIL,
    {
      subject: `${reopened ? '🔁 תקלה חזרה' : '⚠️ תקלה חדשה'} באתר: ${r.message.slice(0, 70)}`,
      text: `${r.message}\nעמוד: ${r.page}\nמכשיר: ${r.device.ua}\n\nמה הלקוח עשה רגע לפני:\n${steps || '—'}\n\nכל הפרטים: ${link}`,
      html: `<div dir="rtl" style="font-family:system-ui,sans-serif"><h2>${reopened ? '🔁 תקלה חזרה' : '⚠️ תקלה חדשה'} באתר</h2><p><b>${esc(r.message)}</b></p><p>עמוד: ${esc(r.page)}<br>מכשיר: ${esc(r.device.ua)}</p><p>מה הלקוח עשה רגע לפני:</p><pre style="white-space:pre-wrap">${esc(steps || '—')}</pre><p><a href="${link}">לכל הפרטים וצילום המסך באדמין</a></p></div>`,
    },
    `clienterr-${id}-${reopened ? Date.now() : 'new'}`,
  );
}

export const adminResolveClientError = secureCall<{ ok: true }>(async (req) => {
  requireStaff(req, ['owner']);
  const { id, resolved } = validate(ResolveClientErrorRequest, req.data);
  const ref = db.collection(COL.clientErrors).doc(id);
  if (!(await ref.get()).exists) throw new HttpsError('not-found', 'התקלה לא נמצאה');
  await ref.update({ status: resolved ? 'resolved' : 'open', resolvedAt: resolved ? FieldValue.serverTimestamp() : FieldValue.delete() });
  return { ok: true };
});
