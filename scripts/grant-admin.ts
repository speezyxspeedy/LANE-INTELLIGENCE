import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const uid = process.argv[2];
const projectId = process.env.FIREBASE_PROJECT_ID;
if (!uid || !projectId) throw new Error('Provide FIREBASE_PROJECT_ID and an existing Firebase Auth UID.');
const app = initializeApp({ projectId, ...(process.env.FIREBASE_AUTH_EMULATOR_HOST ? {} : { credential: applicationDefault() }) });
const auth = getAuth(app);
const user = await auth.getUser(uid);
await auth.setCustomUserClaims(uid, { ...user.customClaims, admin: true });
console.log('Administrator claim assigned for the requested UID.');
