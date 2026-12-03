/**
 * Load test: many different customers ordering at the same moment, against the real Cloud Functions
 * in the emulator. Checks that every order goes through, order numbers are unique and consecutive,
 * and how long an order takes. Run by .github/workflows/load-test.yml (never against production).
 *
 *   npx tsx load.ts [burst=60] [waves=3]   (inside `firebase emulators:exec`)
 */
import seed from './seed';
import { db, PROJECT } from './admin';

const BURST = Number(process.argv[2] ?? 60);
const WAVES = Number(process.argv[3] ?? 3);
const FN = `http://127.0.0.1:5001/${PROJECT}/europe-west1`;
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key';

async function customer(): Promise<string> {
  const r = await fetch(AUTH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true }) });
  return ((await r.json()) as { idToken: string }).idToken;
}

async function call<T>(name: string, token: string, data: unknown): Promise<{ ok: boolean; ms: number; result?: T; error?: string }> {
  const t0 = performance.now();
  try {
    const r = await fetch(`${FN}/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ data }) });
    const body = (await r.json()) as { result?: T; error?: { message: string; status: string } };
    const ms = performance.now() - t0;
    return body.error ? { ok: false, ms, error: `${body.error.status}: ${body.error.message}` } : { ok: true, ms, result: body.result };
  } catch (e) {
    return { ok: false, ms: performance.now() - t0, error: String(e) };
  }
}

const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))] ?? 0;

async function main() {
  await seed();
  // Warm-up order (first call starts the function, like the first order of the morning).
  const warm = await call('createOrder', await customer(), order(0));
  console.log(`warm-up: ${warm.ok ? 'ok' : warm.error} in ${Math.round(warm.ms)}ms`);

  let failures = 0;
  const all: number[] = [];
  const numbers: number[] = [];
  for (let w = 1; w <= WAVES; w++) {
    const tokens = await Promise.all(Array.from({ length: BURST }, customer));
    const t0 = performance.now();
    const res = await Promise.all(tokens.map((t, i) => call<{ number?: number; status: string }>('createOrder', t, order(w * 1000 + i))));
    const wall = performance.now() - t0;
    const ok = res.filter((r) => r.ok);
    failures += res.length - ok.length;
    ok.forEach((r) => r.result?.number && numbers.push(r.result.number));
    const ms = res.map((r) => r.ms);
    all.push(...ms);
    console.log(`wave ${w}: ${ok.length}/${res.length} ok in ${Math.round(wall)}ms (p50 ${Math.round(pct(ms, 50))}ms, p95 ${Math.round(pct(ms, 95))}ms, max ${Math.round(Math.max(...ms))}ms)`);
    for (const r of res.filter((x) => !x.ok).slice(0, 5)) console.log(`   ✗ ${r.error}`);
  }

  // Tracking: every customer polling their order at once (what the order page does).
  const snap = await db().collection('orders').limit(BURST).get();
  const tokens = await Promise.all(snap.docs.map(() => customer()));
  const track = await Promise.all(snap.docs.map((d, i) => call('getOrderStatus', tokens[i]!, { orderId: d.id })));
  console.log(`tracking: ${track.filter((r) => r.ok).length}/${track.length} ok, p95 ${Math.round(pct(track.map((r) => r.ms), 95))}ms`);

  const unique = new Set(numbers).size === numbers.length;
  const sorted = [...numbers].sort((a, b) => a - b);
  const gapless = sorted.every((n, i) => i === 0 || n === sorted[i - 1]! + 1); // gaps only if an order is refused
  console.log(`\norders: ${numbers.length} ok, ${failures} failed | numbers unique: ${unique} | consecutive: ${gapless} | overall p95 ${Math.round(pct(all, 95))}ms`);
  if (failures || !unique) process.exit(1);
}

function order(i: number) {
  const phone = `05${String(10_000_000 + i).slice(-8)}`;
  return {
    idempotencyKey: crypto.randomUUID(),
    lines: [
      { itemId: 'e2e-pizza', quantity: 1, addOns: [{ id: 'olives', coverage: 'whole' }] },
      { itemId: 'e2e-cola', quantity: 2, addOns: [] },
    ],
    fulfillment: i % 2 ? 'delivery' : 'pickup',
    paymentMethod: 'on_site',
    customer: { name: `לקוח ${i}`, phone, email: `load${i}@example.com` },
    address: i % 2 ? { street: 'הרצל', houseNumber: '5', apartment: '', notes: '' } : null,
    when: 'asap',
    note: '',
    notifyWhatsapp: false,
  };
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
