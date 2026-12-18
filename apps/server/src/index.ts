import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import express from 'express';
import { applicationDefault, cert, initializeApp, type ServiceAccount } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { createApp, RouteProvider } from './app';
import { ParkingService } from './service';
import { FirestoreStore, MemoryStore } from './store';
import { readEnvironment } from './environment';
import { DailyQuotaLimiter } from './quota';

const env = process.env;
const config = readEnvironment(env);
const { projectId } = config;
const firebaseCredential = config.serviceAccount
  ? cert({
      projectId: config.serviceAccount.project_id,
      clientEmail: config.serviceAccount.client_email,
      privateKey: config.serviceAccount.private_key,
    } as ServiceAccount)
  : applicationDefault();
const firebase = projectId
  ? initializeApp({ projectId, ...(env.FIRESTORE_EMULATOR_HOST ? {} : { credential: firebaseCredential }) })
  : undefined;
const db = firebase ? getFirestore(firebase) : undefined;
const quota = new DailyQuotaLimiter(config.dailyQuota, resolve(process.cwd(), '.lane-quota.json'));
const effectiveGoogleKey = config.routesSandboxOnly ? undefined : config.googleKey;
const provider = new RouteProvider(effectiveGoogleKey, fetch, Date.now, quota, Boolean(effectiveGoogleKey));

const live = db && effectiveGoogleKey && !config.demoOnly
  ? new ParkingService(new FirestoreStore(db, false), provider, false, Date.now, config.maxRouteCandidates)
  : undefined;
const sandbox = new ParkingService(
  db ? new FirestoreStore(db, true) : new MemoryStore(),
  provider,
  true,
  Date.now,
  config.maxRouteCandidates,
);
await sandbox.seed();

const app = createApp({
  live,
  sandbox,
  allowedOrigins: config.origins,
  allowLocalSandboxAuth: !firebase,
  sandboxAdmin: config.localAdmin,
  missingLiveConfig: config.missingLiveConfig,
  maintenanceToken: config.maintenanceToken,
  providers: config.providers,
  quota,
  checkDatabase: db ? async () => {
    await db.collection('algorithmConfigurations').limit(1).get();
    return true;
  } : undefined,
  verify: firebase ? async token => {
    const claims = await getAuth(firebase).verifyIdToken(token);
    return { uid: claims.uid, admin: claims.admin === true, anonymous: claims.firebase.sign_in_provider === 'anonymous' };
  } : undefined,
});

const webDist = resolve(process.cwd(), 'apps/web/dist');
if (config.serveWeb && existsSync(resolve(webDist, 'index.html'))) {
  app.use(express.static(webDist, {
    setHeaders(response, filePath) {
      if (filePath.endsWith('sw.js')) response.setHeader('Cache-Control', 'no-cache');
    },
  }));
  app.get('/{*path}', (request, response, next) => {
    if (request.path.startsWith('/api')) { next(); return; }
    response.sendFile(resolve(webDist, 'index.html'));
  });
}

const { port } = config;
const server = app.listen(port, '0.0.0.0', () => console.log('LANE API listening on ' + port));

let running = false;
const reconciliation = setInterval(async () => {
  if (running) return;
  running = true;
  try { await Promise.all([sandbox.reconcile('system'), live?.reconcile('system'), sandbox.bookings.reconcile(), live?.bookings.reconcile()]); }
  catch (error) { console.error('Reconciliation failed', error instanceof Error ? error.name : 'Unknown error'); }
  finally { running = false; }
}, 120_000);
reconciliation.unref();

const shutdown = () => {
  clearInterval(reconciliation);
  server.close(() => process.exit(0));
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
