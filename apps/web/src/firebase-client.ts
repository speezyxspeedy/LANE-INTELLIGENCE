import { initializeApp } from 'firebase/app';
import { connectAuthEmulator, createUserWithEmailAndPassword, EmailAuthProvider, getAuth, GoogleAuthProvider, linkWithCredential,
  onAuthStateChanged, sendPasswordResetEmail, signInAnonymously, signInWithEmailAndPassword, signInWithPopup, signOut } from 'firebase/auth';
import { collection, connectFirestoreEmulator, doc, getFirestore, onSnapshot, query, where } from 'firebase/firestore';

const env = import.meta.env;
const firebase = initializeApp({
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  appId: env.VITE_FIREBASE_APP_ID,
});
const auth = getAuth(firebase);
const db = getFirestore(firebase);
if (env.VITE_FIREBASE_EMULATOR === '1') {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
}
let signingIn: Promise<unknown> | undefined;
export async function identityToken() {
  await auth.authStateReady();
  if (!auth.currentUser) {
    signingIn ??= signInAnonymously(auth).finally(() => { signingIn = undefined; });
    await signingIn;
  }
  return auth.currentUser!.getIdToken();
}
export async function signInWithGoogle() {
  await signInWithPopup(auth, new GoogleAuthProvider());
}
export const signInAdmin = signInWithGoogle;
export function observeAccount(update: (user: { uid: string; email: string | null; displayName: string | null; guest: boolean; provider: string } | null) => void) {
  return onAuthStateChanged(auth, user => update(user ? {
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
    guest: user.isAnonymous,
    provider: user.isAnonymous ? 'guest' : (user.providerData[0]?.providerId ?? 'firebase'),
  } : null));
}
export async function authenticate(email: string, password: string, action: 'login' | 'register' | 'reset') {
  await auth.authStateReady();
  if (action === 'reset') { await sendPasswordResetEmail(auth, email); return; }
  if (action === 'login') { await signInWithEmailAndPassword(auth, email, password); return; }
  if (auth.currentUser?.isAnonymous) {
    await linkWithCredential(auth.currentUser, EmailAuthProvider.credential(email, password));
    await auth.currentUser.getIdToken(true);
    return;
  }
  await createUserWithEmailAndPassword(auth, email, password);
}
export async function logout() { await signOut(auth); }
export async function listenZones(mode: 'sandbox' | 'live', update: () => void) {
  await identityToken();
  const ref = mode === 'sandbox' ? collection(db, 'environments/sandbox/parkingZoneUpdates') : collection(db, 'parkingZoneUpdates');
  return onSnapshot(mode === 'live' ? query(ref, where('approved', '==', true)) : ref, update, () => {});
}
export async function listenBookings(mode: 'sandbox' | 'live', update: () => void) {
  await identityToken();
  const user = auth.currentUser;
  if (!user || (mode === 'live' && user.isAnonymous)) return undefined;
  const path = mode === 'sandbox' ? 'environments/sandbox/reservationUpdates' : 'reservationUpdates';
  return onSnapshot(doc(db, path, user.uid), update, () => {});
}
