import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const GOOGLE_SHEETS_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
] as const;

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);

const provider = new GoogleAuthProvider();
for (const scope of GOOGLE_SHEETS_SCOPES) {
  provider.addScope(scope);
}
provider.setCustomParameters({
  prompt: 'select_account',
});

// Cache OAuth access token strictly in memory (never localStorage or sessionStorage)
let isSigningIn = false;
let cachedAccessToken: string | null = null;

export interface GoogleAuthUserSummary {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
}

function toUserSummary(user: User): GoogleAuthUserSummary {
  return {
    uid: user.uid,
    email: user.email || '',
    displayName: user.displayName || user.email || 'Akun Google',
    photoURL: user.photoURL || '',
  };
}

export function initGoogleAuth(
  onAuthSuccess?: (user: GoogleAuthUserSummary, token: string) => void,
  onAuthFailure?: (userWithoutToken?: GoogleAuthUserSummary | null) => void
): () => void {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        onAuthSuccess?.(toUserSummary(user), cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        onAuthFailure?.(toUserSummary(user));
      }
    } else {
      cachedAccessToken = null;
      onAuthFailure?.(null);
    }
  });
}

export async function googleSignIn(): Promise<{
  user: GoogleAuthUserSummary;
  accessToken: string;
}> {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error(
        'Gagal mendapatkan izin akses Google Sheets. Silakan coba masuk kembali.'
      );
    }
    cachedAccessToken = credential.accessToken;
    return {
      user: toUserSummary(result.user),
      accessToken: cachedAccessToken,
    };
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    const rawMsg = err instanceof Error ? err.message : String(err || '');
    if (
      code === 'auth/unauthorized-domain' ||
      rawMsg.includes('auth/unauthorized-domain')
    ) {
      throw new Error(
        'Domain ini belum didaftarkan di Firebase Auth. Jika Anda sudah menghubungkan Google Apps Script, Anda TIDAK perlu Sign in with Google — video Drive dan Google Sheet sudah tersinkron otomatis.'
      );
    }
    if (
      code === 'auth/popup-blocked' ||
      rawMsg.includes('auth/popup-blocked')
    ) {
      throw new Error(
        'Pop-up login Google diblokir oleh browser. Izinkan pop-up di pengaturan browser atau gunakan sinkronisasi otomatis via Google Apps Script.'
      );
    }
    if (
      code === 'auth/popup-closed-by-user' ||
      rawMsg.includes('auth/popup-closed-by-user')
    ) {
      throw new Error('Login Google dibatalkan sebelum selesai.');
    }
    throw err;
  } finally {
    isSigningIn = false;
  }
}

export function getGoogleAccessToken(): string | null {
  return cachedAccessToken;
}

export function clearCachedGoogleAccessToken(): void {
  cachedAccessToken = null;
}

export function getCurrentGoogleUser(): GoogleAuthUserSummary | null {
  const user = auth.currentUser;
  return user ? toUserSummary(user) : null;
}

export async function googleSignOut(): Promise<void> {
  cachedAccessToken = null;
  await auth.signOut();
}
