import { randomUUID } from 'node:crypto';
import { initializeApp as initializeClient, deleteApp as deleteClient } from 'firebase/app';
import { connectAuthEmulator, getAuth as getClientAuth, signInAnonymously } from 'firebase/auth';
import { collection, connectFirestoreEmulator, doc, getDoc, getFirestore as getClientFirestore, onSnapshot, setDoc } from 'firebase/firestore';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import request from 'supertest';
import { expect, it } from 'vitest';
import { demoCandidates, landmarks, nagpur } from '@lane/simulator/scenarios/nagpur';
import { createApp, RouteProvider } from '../../apps/server/src/app';
import { ParkingService } from '../../apps/server/src/service';
import { FirestoreStore } from '../../apps/server/src/store';
import { bookingDefaults } from '../../apps/server/src/bookings';

it.skipIf(process.env.LANE_EMULATOR_TEST !== '1')('verifies Emulator Auth, Firestore transactions and client notifications', async () => {
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
  process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
  const projectId = 'demo-lane';
  const admin = initializeApp({ projectId }, randomUUID());
  const client = initializeClient({ projectId, apiKey: 'demo-key' }, randomUUID());
  const auth = getClientAuth(client);
  const db = getClientFirestore(client);
  const adminDb = getFirestore(admin);
  const zoneId = 'test-' + randomUUID();
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  let unsubscribe = () => {};
  try {
    const { user } = await signInAnonymously(auth);
    const token = await user.getIdToken();
    const service = new ParkingService(new FirestoreStore(adminDb, true), new RouteProvider(), true);
    await service.seed();
    const { zone } = demoCandidates(Date.now())[0];
    await service.saveZone('test-admin', { ...zone, id: zoneId, capacity: 1, incomingLimit: 1 });
    await service.survey('test-admin', zoneId, 0, Date.now());
    let changes = 0;
    let observed = false;
    let listenerError: Error | undefined;
    unsubscribe = onSnapshot(collection(db, 'environments/sandbox/parkingZoneUpdates'), snapshot => {
      if (snapshot.docs.some(doc => doc.id === zoneId)) { observed = true; changes++; }
    }, error => { listenerError = error; });
    await expect.poll(() => {
      if (listenerError) throw listenerError;
      return observed;
    }, { timeout: 15_000 }).toBe(true);
    await expect(getDoc(doc(db, 'environments/sandbox/parkingZones', zoneId))).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(setDoc(doc(db, 'environments/sandbox/parkingZoneUpdates', zoneId), { approved: false })).rejects.toMatchObject({ code: 'permission-denied' });
    const api = request(createApp({ sandbox: service, verify: async bearer => {
      const verified = await getAuth(admin).verifyIdToken(bearer);
      return { uid: verified.uid, admin: verified.admin === true };
    } }));
    await api.get('/api/sandbox/admin').set('Authorization', 'Bearer ' + token).expect(403);
    const input = { origin: nagpur, destination: landmarks[0].point, radius: 1800, preferred: zoneId };
    const other = await getAuth(admin).createUser({});
    const results = await Promise.all([user.uid, other.uid].map(uid => service.allocate(uid, randomUUID(), input)));
    expect(results.filter(result => result.zoneId === zoneId)).toHaveLength(1);
    const owner = results.find(result => result.zoneId === zoneId)!;
    const before = changes;
    await Promise.all([0, 1].map(() => service.checkIn(owner.userId, randomUUID(), { intentId: owner.id })));
    expect((await service.state(owner.userId)).session?.id).toBe(owner.id);
    await expect.poll(() => changes, { timeout: 15_000 }).toBeGreaterThan(before);
    expect((await service.zones()).find(row => row.id === zoneId)?.occupied).toBe(1);
    await service.checkOut(owner.userId, randomUUID(), owner.id);
    const future = Date.now() + 40 * 60_000;
    await api.get('/api/sandbox/bookings').set('Authorization', 'Bearer ' + token).expect(200);
    await service.saveZone('operator', { ...zone, id: zoneId, capacity: 1, incomingLimit: 1 });
    // Existing street intent holders must be cleared before an operator enables bookings.
    const state = await service.state(user.uid);
    if (state.intent?.zoneId === zoneId) await service.intent(user.uid, state.intent.id, 'cancel');
    const otherState = await service.state(other.uid);
    if (otherState.intent?.zoneId === zoneId) await service.intent(other.uid, otherState.intent.id, 'cancel');
    await service.bookings.policy('operator', { ...bookingDefaults(zoneId), enabled: true, authorizedCapacity: 1,
      advanceMinutes: 60, authorizationRef: 'Emulator authorization fixture' });
    const competing = await Promise.allSettled([user.uid, other.uid].map(uid =>
      service.bookings.hold(uid, randomUUID(), { zoneId, minutes: 60, vehicle: 'car', startsAt: future })));
    expect(competing.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const winner = competing.find(result => result.status === 'fulfilled')!;
    const stored = adminDb.doc('environments/sandbox/parkingReservations/' + winner.value.id);
    expect((await stored.get()).exists).toBe(true);
    await expect(getDoc(doc(db, 'environments/sandbox/parkingReservations', winner.value.id))).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(setDoc(doc(db, 'environments/sandbox/inventoryLocks', zoneId), { revision: 999 })).rejects.toMatchObject({ code: 'permission-denied' });
  } finally {
    unsubscribe();
    const environment = adminDb.collection('environments').doc('sandbox');
    await Promise.allSettled(['parkingZones', 'parkingZoneUpdates', 'inventoryPolicies', 'inventoryLocks'].map(name => environment.collection(name).doc(zoneId).delete()));
    await deleteClient(client);
    await deleteApp(admin);
  }
}, 60_000);
