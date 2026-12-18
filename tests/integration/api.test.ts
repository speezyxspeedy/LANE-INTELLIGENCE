import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { demoCandidates, landmarks, nagpur } from '@lane/simulator/scenarios/nagpur';
import { MINUTE } from '@lane/core';
import { createApp, RouteProvider } from '../../apps/server/src/app';
import { readEnvironment } from '../../apps/server/src/environment';
import { DailyQuotaLimiter } from '../../apps/server/src/quota';
import { ParkingService } from '../../apps/server/src/service';
import { BrowserQuotaLimiter } from '../../apps/web/src/quota';
import { decodePolyline } from '../../apps/server/src/routes';
import { MemoryStore } from '../../apps/server/src/store';

const administrator = randomUUID(), viewer = randomUUID();
const input = { origin: nagpur, destination: landmarks[0].point, radius: 1800 };
let service: ParkingService;
let client: ReturnType<typeof request>;
let now: number;
const userHeader = (uid: string) => ({ 'X-Lane-Demo': uid });

beforeEach(async () => {
  now = 1_800_000_000_000;
  service = new ParkingService(new MemoryStore(), new RouteProvider(), true, () => now);
  await service.seed();
  client = request(createApp({ sandbox: service, allowLocalSandboxAuth: true, verify: async token => {
    if (token !== 'admin') throw new Error('invalid token');
    return { uid: administrator, admin: true };
  } }));
});
describe('parking API', () => {
  it('validates inputs and protects admin endpoints', async () => {
    await client.get('/api/sandbox/admin').set(userHeader(viewer)).expect(403);
    await client.get('/api/sandbox/admin').set('Authorization', 'Bearer bad').expect(401);
    await client.get('/api/sandbox/admin').set('Authorization', 'Bearer admin').expect(200);
    await client.post('/api/sandbox/allocate').set(userHeader(viewer)).send({ key: 'bad' }).expect(400);
    await client.get('/api/live/zones').expect(503);
  });
  it('serializes simultaneous last-space allocations and deduplicates concurrent lifecycle requests', async () => {
    for (const { zone } of demoCandidates(now)) await service.saveZone(administrator, { ...zone, approved: zone.id === 's1', capacity: 9 });
    now++;
    const contenders = [randomUUID(), randomUUID(), randomUUID()];
    const responses = await Promise.all(contenders.map(uid => client.post('/api/sandbox/allocate').set(userHeader(uid))
      .send({ ...input, key: randomUUID() })));
    expect(responses.map(res => res.status).sort()).toEqual([200, 409, 409]);
    const index = responses.findIndex(res => res.status === 200);
    const token = responses[index].body;
    const header = userHeader(contenders[index]);
    const repeated = await Promise.all(Array.from({ length: 4 }, () => client.post('/api/sandbox/check-in').set(header)
      .send({ key: randomUUID(), intentId: token.id }).expect(200)));
    expect(repeated.every(res => res.body.id === token.id)).toBe(true);
    const zone = () => service.zones().then(zones => zones.find(z => z.id === 's1')!);
    expect((await zone()).occupied).toBe(9);
    const state = await client.get('/api/sandbox/state').set(header).expect(200);
    expect(state.body.session.id).toBe(token.id);
    expect((await client.get('/api/sandbox/state').set(userHeader(viewer))).body.session).toBeNull();
    now++;
    await Promise.all(Array.from({ length: 4 }, () => client.post('/api/sandbox/check-out').set(header)
      .send({ key: randomUUID(), sessionId: token.id }).expect(200)));
    expect((await zone()).occupied).toBe(8);
  });
  it('expires demand and allows independent replacement', async () => {
    const token = await service.allocate(viewer, randomUUID(), input);
    now = token.expiresAt;
    expect((await service.reconcile(administrator)).expired).toBe(1);
    const next = await service.allocate(viewer, randomUUID(), input);
    expect(next.id).not.toBe(token.id);
    const swap = await service.allocate(viewer, randomUUID(), { ...input, replacing: next.id, preferred: 's2' });
    expect(swap.zoneId).toBe('s2');
    expect((await service.state(viewer)).intent?.id).toBe(swap.id);
  });
  it('applies a dated survey and replays only subsequent events', async () => {
    const token = await service.allocate(viewer, randomUUID(), { ...input, preferred: 's1' });
    now += MINUTE;
    await service.checkIn(viewer, randomUUID(), { intentId: token.id });
    const result = await service.survey(administrator, 's1', 3, now - 1);
    expect(result.occupied).toBe(4);
    now += MINUTE;
    const next = await service.survey(administrator, 's1', 5, now);
    expect(next.occupied).toBe(5);
    expect((await service.reconcile(administrator)).corrected).toBe(0);
  });
  it('exposes canonical Phase 12 REST endpoints and profile PATCH', async () => {
    const health = await client.get('/api/health').expect(200);
    expect(health.body.ok).toBe(true);
    const config = await client.get('/api/config/status').expect(200);
    expect(config.body.sandbox).toBe(true);
    expect(config.body.capabilities.managedReservations).toBe(true);

    const zones = await client.get('/api/parking/zones?mode=sandbox').expect(200);
    expect(zones.body.length).toBeGreaterThan(0);
    const zoneDetail = await client.get('/api/parking/zones/demo-garage?mode=sandbox').expect(200);
    expect(zoneDetail.body.slots).toHaveLength(3);

    const recs = await client.post('/api/parking/recommendations?mode=sandbox').set(userHeader(viewer))
      .send({ ...input, minutes: 60 }).expect(200);
    expect(recs.body.recommendations.some((item: { zone: { id: string } }) => item.zone.id === 'demo-garage')).toBe(true);

    const traffic = await client.post('/api/traffic/analyze?mode=sandbox').set(userHeader(viewer))
      .send({ origin: nagpur, destination: landmarks[0].point, zoneId: 's1' }).expect(200);
    expect(traffic.body.primary.isFallback).toBe(true);
    expect(traffic.body.primary.condition).toBe('UNKNOWN');
    expect(traffic.body.parkingImpact.accessRisk).toBeGreaterThan(0);

    const nav = await client.post('/api/navigation/route?mode=sandbox').set(userHeader(viewer))
      .send({ origin: nagpur, destination: landmarks[0].point, travel: 'DRIVE' }).expect(200);
    expect(nav.body[0].trafficAnalysis.coverageStatus).toBe('UNAVAILABLE');

    const hold = await client.post('/api/bookings/hold?mode=sandbox').set(userHeader(viewer))
      .send({ key: randomUUID(), zoneId: 'demo-garage', minutes: 60, vehicle: 'car' }).expect(201);
    await client.post('/api/bookings/confirm?mode=sandbox').set(userHeader(viewer))
      .send({ key: randomUUID(), bookingId: hold.body.id }).expect(200);
    const mine = await client.get('/api/bookings/me?mode=sandbox').set(userHeader(viewer)).expect(200);
    expect(mine.body.active).toHaveLength(1);

    await client.post('/api/sessions/check-in?mode=sandbox').set(userHeader(viewer))
      .send({ key: randomUUID(), bookingId: hold.body.id }).expect(200);
    const activeSessions = await client.get('/api/sessions/active?mode=sandbox').set(userHeader(viewer)).expect(200);
    expect(activeSessions.body.activeBookings[0].status).toBe('CHECKED_IN');

    await client.post('/api/bookings/' + hold.body.id + '/extend?mode=sandbox').set(userHeader(viewer))
      .send({ key: randomUUID(), minutes: 30 }).expect(200);
    await client.post('/api/sessions/' + hold.body.id + '/check-out?mode=sandbox').set(userHeader(viewer))
      .send({ key: randomUUID() }).expect(200);
    const history = await client.get('/api/sessions/history?mode=sandbox').set(userHeader(viewer)).expect(200);
    expect(history.body.bookings[0].status).toBe('COMPLETED');

    const patched = await client.patch('/api/profile?mode=sandbox').set(userHeader(viewer))
      .send({ name: 'Asha', language: 'mr' }).expect(200);
    expect(patched.body.name).toBe('Asha');
    expect(patched.body.language).toBe('mr');
  });

  it('supports unverified community parking suggestions and enforces rate limits & prod config guards', async () => {
    const submitted = await client.post('/api/sandbox/reports').set(userHeader(viewer)).send({
      kind: 'potential_parking',
      point: landmarks[0].point,
      suggestedName: 'Sitabuldi East Lot',
      suggestedCapacity: 12,
      note: 'Wide curb shoulder near gate 2',
    }).expect(201);
    expect(submitted.body.verified).toBe(false);

    const community = await client.get('/api/sandbox/parking/community').expect(200);
    expect(community.body.some((item: { suggestedName?: string }) => item.suggestedName === 'Sitabuldi East Lot')).toBe(true);
    const dashboard = await client.get('/api/sandbox/admin').set('Authorization', 'Bearer admin').expect(200);
    expect(dashboard.body.audits.length).toBeGreaterThan(0);

    expect(() => readEnvironment({ NODE_ENV: 'production' })).toThrow(/FIREBASE_PROJECT_ID/);
    expect(() => readEnvironment({
      NODE_ENV: 'production', FIREBASE_PROJECT_ID: 'p', GOOGLE_ROUTES_API_KEY: 'k', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
    })).toThrow(/emulators/);
    expect(() => readEnvironment({
      NODE_ENV: 'production', LANE_DEMO_ONLY: '1', ALLOWED_ORIGINS: 'http://example.com',
    })).toThrow(/HTTPS/);

    const liveApp = request(createApp({
      live: service,
      verify: async () => ({ uid: viewer, admin: false }),
    }));
    const codes: number[] = [];
    for (let i = 0; i < 31; i++) {
      const res = await liveApp.post('/api/live/navigation').set('Authorization', 'Bearer ok')
        .send({ origin: nagpur, destination: landmarks[0].point, travel: 'WALK' });
      codes.push(res.status);
    }
    expect(codes).toContain(429);
  });
});
describe('Routes provider boundary', () => {
  it('uses walking and driving field masks, TRAFFIC_ON_POLYLINE, and parses returned geometry', async () => {
    const fetchRoute = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ routes: [{
      duration: '180s', staticDuration: '120s', distanceMeters: 500,
      polyline: { encodedPolyline: '_p~iF~ps|U_ulLnnqC_mqNvxq' + String.fromCharCode(96) + '@' },
      travelAdvisory: { speedReadingIntervals: [{ startPolylinePointIndex: 0, endPolylinePointIndex: 2, speed: 'SLOW' }] },
      legs: [{ steps: [{ navigationInstruction: { instructions: 'Turn left' } }] }],
    }] })));
    const routes = await new RouteProvider('fixture', fetchRoute).routes(nagpur, landmarks[0].point, 'DRIVE', undefined, true, false, 'TRAFFIC_AWARE_OPTIMAL');
    expect(routes[0].instructions).toEqual(['Turn left']);
    expect(routes[0].traffic).toBeGreaterThan(0);
    expect(routes[0].trafficAnalysis?.condition).toBe('CONGESTED');
    expect(routes[0].trafficAnalysis?.exposure.slowRatio).toBeCloseTo(1, 2);
    expect(routes[0].path).toHaveLength(3);
    const body = JSON.parse(String(fetchRoute.mock.calls[0][1]?.body));
    expect(body.routingPreference).toBe('TRAFFIC_AWARE_OPTIMAL');
    expect(body.extraComputations).toEqual(['TRAFFIC_ON_POLYLINE']);
    expect(decodePolyline('').length).toBe(0);
  });
  it('surfaces a quota error without inventing a live route', async () => {
    const provider = new RouteProvider('fixture', vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 429 })));
    await expect(provider.routes(nagpur, landmarks[0].point, 'WALK')).rejects.toMatchObject({ status: 503 });
    await expect(new RouteProvider().routes(nagpur, landmarks[0].point, 'DRIVE')).rejects.toMatchObject({ status: 503 });
  });

  it('enforces 100/day quota, caches deduplicated routes, and decouples Google Routes from Firebase', async () => {
    let clock = Date.UTC(2026, 4, 12, 10);
    const limiter = new DailyQuotaLimiter(2, undefined, () => clock);
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({
      routes: [{
        duration: '240s',
        staticDuration: '180s',
        distanceMeters: 1200,
        polyline: { encodedPolyline: '_p~iF~ps|U_ulLnnqC_mqNvxq' + String.fromCharCode(96) + '@' },
        travelAdvisory: { speedReadingIntervals: [{ startPolylinePointIndex: 0, endPolylinePointIndex: 2, speed: 'NORMAL' }] },
      }],
    })));
    const provider = new RouteProvider('demo-key', fetchMock, () => clock, limiter, true);

    // Same route requested concurrently & repeatedly uses deduplication + transient cache (consumes 1 quota unit).
    const [a, b] = await Promise.all([
      provider.routes(nagpur, landmarks[0].point, 'DRIVE', undefined, true, true),
      provider.routes(nagpur, landmarks[0].point, 'DRIVE', undefined, true, true),
    ]);
    expect(a[0].provider).toBe('google');
    expect(b[0].delayMinutes).toBeCloseTo(1, 2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(limiter.status().apis.routes_drive.used).toBe(1);

    // Different destination consumes second unit; third unique destination exhausts daily quota and falls back cleanly in decoupled sandbox.
    await provider.routes(nagpur, landmarks[1].point, 'DRIVE', undefined, true, true);
    expect(limiter.status().apis.routes_drive.remaining).toBe(0);
    const fallback = await provider.routes(nagpur, landmarks[2].point, 'DRIVE', undefined, true, true);
    expect(fallback[0].isFallback).toBe(true);
    expect(fallback[0].quotaExhausted).toBe(true);
    expect(fallback[0].trafficAware).toBe(false);
    // Strict live mode rejects with 429 when daily quota is exhausted.
    await expect(provider.routes(nagpur, landmarks[2].point, 'DRIVE', undefined, true, false)).rejects.toMatchObject({ status: 429 });

    // Next IST day resets quota cleanly.
    clock += 24 * 60 * 60_000;
    expect(limiter.status().apis.routes_drive.used).toBe(0);

    // Browser quota limiter enforces strict ceiling.
    const browserLimiter = new BrowserQuotaLimiter();
    expect(browserLimiter.limit).toBe(100);

    // Environment decoupling: Google Maps & Routes active without Firebase.
    const decoupled = readEnvironment({
      GOOGLE_ROUTES_API_KEY: 'demo-key',
      VITE_GOOGLE_MAPS_BROWSER_KEY: 'demo-key',
    });
    expect(decoupled.providers.googleRoutes).toBe(true);
    expect(decoupled.providers.googleMapsBrowser).toBe(true);
    expect(decoupled.providers.trafficLayer).toBe(true);
    expect(decoupled.providers.firestore).toBe(false);

    // Inline/base64 FIREBASE_SERVICE_ACCOUNT_JSON sets projectId cleanly without requiring a file on Render.
    const rawSa = JSON.stringify({
      project_id: 'lane-test-spark',
      client_email: 'firebase-admin@lane-test-spark.iam.gserviceaccount.com',
      private_key: '-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----\n',
    });
    const renderEnv = readEnvironment({
      NODE_ENV: 'production',
      GOOGLE_ROUTES_API_KEY: 'demo-key',
      FIREBASE_SERVICE_ACCOUNT_JSON: Buffer.from(rawSa).toString('base64'),
      ALLOWED_ORIGINS: 'https://lane-test-spark.web.app,https://lane-test-spark.firebaseapp.com',
    });
    expect(renderEnv.projectId).toBe('lane-test-spark');
    expect(renderEnv.serviceAccount?.client_email).toContain('firebase-admin@');
    expect(renderEnv.origins).toEqual(['https://lane-test-spark.web.app', 'https://lane-test-spark.firebaseapp.com']);
  });
});
