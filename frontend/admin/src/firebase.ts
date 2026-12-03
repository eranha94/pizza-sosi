import { initializeApp, type FirebaseOptions } from 'firebase/app';
import { initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence, connectAuthEmulator } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import { getFunctions, connectFunctionsEmulator, httpsCallable } from 'firebase/functions';
import { getStorage, connectStorageEmulator } from 'firebase/storage';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { FUNCTIONS_REGION } from '@pizza-sosi/contracts';

const env = import.meta.env;
const useEmulators = env.VITE_PUBLIC_USE_EMULATORS === 'true';

async function loadConfig(): Promise<FirebaseOptions> {
  if (env.VITE_PUBLIC_FIREBASE_PROJECT_ID) {
    return {
      apiKey: env.VITE_PUBLIC_FIREBASE_API_KEY,
      authDomain: env.VITE_PUBLIC_FIREBASE_AUTH_DOMAIN,
      projectId: env.VITE_PUBLIC_FIREBASE_PROJECT_ID,
      storageBucket: env.VITE_PUBLIC_FIREBASE_STORAGE_BUCKET,
      appId: env.VITE_PUBLIC_FIREBASE_APP_ID,
    };
  }
  const res = await fetch('/__/firebase/init.json', { cache: 'no-cache' });
  return (await res.json()) as FirebaseOptions;
}

const config = await loadConfig();
export const app = initializeApp(config);
if (!useEmulators && env.VITE_PUBLIC_RECAPTCHA_ENTERPRISE_KEY) {
  initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(env.VITE_PUBLIC_RECAPTCHA_ENTERPRISE_KEY), isTokenAutoRefreshEnabled: true });
}
// Same sign-in storage as getAuth(), but without the Google pop-up/redirect helper: the admin signs in
// with email + password only, and that helper loaded an extra ~95 KB frame before the login screen showed.
export const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence] });
auth.languageCode = 'he';
export const db = getFirestore(app);
export const functions = getFunctions(app, FUNCTIONS_REGION);
export const storage = getStorage(app);
export const bucket = config.storageBucket ?? '';
if (useEmulators) {
  connectAuthEmulator(auth, 'http://localhost:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, 'localhost', 8080);
  connectFunctionsEmulator(functions, 'localhost', 5001);
  connectStorageEmulator(storage, 'localhost', 9199);
}

/** Admin actions go only through server functions, which re-check role and MFA. */
/**
 * Calls a server action. Never hangs: gives up after 30s with a clear message. A sign-in that went
 * stale (a tab left open for days) is renewed and the call retried once; so is a call that never
 * reached the server (network blip). Server errors come back with their Hebrew message.
 */
export async function callAdmin<Req, Res = unknown>(name: string, data: Req): Promise<Res> {
  const run = () => httpsCallable<Req, Res>(functions, name, { timeout: 30_000 })(data).then((r) => r.data);
  try {
    return await run();
  } catch (e) {
    const code = (e as { code?: string }).code ?? '';
    if (code === 'functions/unauthenticated' && auth.currentUser) {
      await auth.currentUser.getIdToken(true);
      return run();
    }
    if (code === 'functions/unavailable') return run().catch((e2: unknown) => Promise.reject(friendly(e2)));
    throw friendly(e);
  }
}

function friendly(e: unknown): Error {
  const code = (e as { code?: string }).code ?? '';
  if (code === 'functions/deadline-exceeded') return new Error('השמירה לא הסתיימה בזמן – בדקו את החיבור לאינטרנט ונסו שוב');
  if (code === 'functions/unavailable') return new Error('אין חיבור לשרת כרגע – נסו שוב בעוד רגע');
  if (code === 'functions/internal' && /internal/i.test((e as Error).message ?? '')) return new Error('תקלה זמנית בשרת – נסו שוב');
  return e instanceof Error ? new Error(e.message.replace(/\s*\[\d{3}\]\s*$/, '')) : new Error(String(e));
}
