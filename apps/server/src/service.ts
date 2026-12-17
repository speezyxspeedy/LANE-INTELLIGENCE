import { createHash, randomUUID } from 'node:crypto';
import { active, assessParkingTrafficImpact, clamp, compareTrafficRoutes, confidence, defaultWeights, distance, estimateOccupancy, evaluateRerouteDecision, LocalGrid, MINUTE, nearZone, rank, roadStress, safety,
  type Candidate, type Demand, type Evidence, type InventoryPolicy, type OccupancyEvent, type ParkingSlot, type Point, type Snapshot, type VehicleType, type Weights, type Zone } from '@lane/core';
import { demoCandidates } from '@lane/simulator/scenarios/nagpur';
import { HttpError, RouteProvider, type RoutingPreference } from './routes';
import type { Reader, Store, Writer } from './store';
import { BookingService, type Reservation } from './bookings';

type ZoneRecord = Omit<Candidate, 'route'> & { id: string; snapshot: Snapshot; revision: number };
export type Session = { id: string; userId: string; zoneId: string; zoneName: string; saved: Point; checkedInAt: number; checkedOutAt: number | null; reservationId?: string };
type UserRecord = { id: string; activeIntent?: string; activeSession?: string };
type EventRecord = OccupancyEvent & { zoneId: string };
type Report = { id: string; userId: string; zoneId: string; at: number; kind: 'occupancy' | 'blocked' | 'potential_parking'; occupied?: number; note: string;
  nearby: boolean; status: 'pending' | 'reviewed' | 'dismissed'; point?: Point; suggestedName?: string; suggestedCapacity?: number };
type Audit = { id: string; at: number; action: string; userId: string; zoneId?: string };
type ForecastRecord = { id: string; zoneId: string; capacity: number; expectedFree: number; arrivalAt: number };
type Config = { id: string; values: Weights };
type Operation = { id: string; scope: string; result: unknown; at: number };
type Search = { origin: Point; destination: Point; radius: number; minutes?: number; vehicle?: VehicleType; routingPreference?: RoutingPreference; routeMode?: 'auto' | 'baseline' | 'google' };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const liveRecords = (records: ZoneRecord[]) => records.filter(record => record.zone.approved);
const initial = (id: string, zone: Zone): ZoneRecord => ({ id, zone,
  snapshot: { at: 0, occupied: 0 }, revision: 0, occupied: 0, history: [],
  evidence: { verifiedAt: 0, independent: 0, agreement: .5, gpsQuality: 0, reliability: .5, unknownRisk: .8 } });

export class ParkingService {
  readonly bookings: BookingService;
  constructor(
    readonly store: Store,
    readonly routes: RouteProvider,
    readonly sandbox: boolean,
    private clock = Date.now,
    private maxCandidates = 3,
  ) {
    this.bookings = new BookingService(store, sandbox, clock);
  }
  async seed() {
    if (!this.sandbox) return;
    await this.store.atomic(async tx => {
      if (await tx.get('algorithmConfigurations', 'sandboxSeed')) return;
      for (const { route: _route, ...candidate } of demoCandidates(this.clock())) {
        tx.put('parkingZones', { ...candidate, id: candidate.zone.id, revision: 0,
          snapshot: { occupied: candidate.occupied, at: candidate.evidence.verifiedAt } });
      }
      tx.put('algorithmConfigurations', { id: 'sandboxSeed' });
    });
    const sample = demoCandidates(this.clock())[0];
    const center = { lat: 21.14165, lng: 79.08252 };
    const { lat, lng } = center;
    const polygon = [{ lat: lat - .0003, lng: lng - .0003 }, { lat: lat - .0003, lng: lng + .0003 },
      { lat: lat + .0003, lng: lng + .0003 }, { lat: lat + .0003, lng: lng - .0003 }];
    await this.bookings.seed({ id: 'demo-garage', zone: { ...sample.zone, id: 'demo-garage', name: 'Central Court · demo garage',
      center, polygon, capacity: 3, segments: ['demo-garage-lane'], restrictions: 'Synthetic operator inventory for the sandbox.' },
      occupied: 0, snapshot: { at: this.clock(), occupied: 0 }, revision: 0, history: [], evidence: sample.evidence } as ZoneRecord);
  }
  async zones() {
    const [records, catalog] = await Promise.all([this.store.list<ZoneRecord>('parkingZones'), this.bookings.publicCatalog()]);
    return (this.sandbox ? records : liveRecords(records)).map(record => ({
      id: record.id, zone: { ...record.zone, verifiedNotes: '' }, occupied: record.occupied,
      evidence: record.evidence, evidenceScore: confidence(record.evidence, this.clock()),
      stress: roadStress(record.zone, record.occupied, 0), safety: safety(record.zone, this.clock()), inventory: catalog.get(record.id) ?? null,
    }));
  }
  async zone(zoneId: string) {
    const [record, catalog, slots] = await Promise.all([
      this.store.get<ZoneRecord>('parkingZones', zoneId),
      this.bookings.publicCatalog(),
      this.store.list<ParkingSlot>('parkingSlots', ['zoneId', zoneId]),
    ]);
    if (!record || (!this.sandbox && !record.zone.approved)) {
      throw new HttpError(404, 'Parking zone was not found.');
    }
    const inventory = catalog.get(record.id) ?? null;
    return {
      id: record.id,
      zone: { ...record.zone, verifiedNotes: '' },
      occupied: record.occupied,
      evidence: record.evidence,
      evidenceScore: confidence(record.evidence, this.clock()),
      stress: roadStress(record.zone, record.occupied, 0),
      safety: safety(record.zone, this.clock()),
      inventory,
      slots: inventory?.kind === 'individual' ? slots : [],
    };
  }
  async communityReports() {
    const reports = await this.store.list<Report>('parkingReports', ['kind', 'potential_parking']);
    return reports
      .filter(item => item.status === 'pending' && item.point)
      .map(({ userId: _uid, ...item }) => ({ ...item, verified: false as const }));
  }
  private async weights(reader: Reader) {
    return (await reader.get<Config>('algorithmConfigurations', 'weights'))?.values ?? defaultWeights;
  }
  private async shortlist(input: Search, signal?: AbortSignal, advisoryOnly = false) {
    const now = this.clock();
    const [records, policies] = await Promise.all([this.store.list<ZoneRecord>('parkingZones'), this.store.list<InventoryPolicy>('inventoryPolicies')]);
    const managed = new Map(policies.map(policy => [policy.id, policy]));
    const zones = liveRecords(records).filter(record => record.snapshot.at > 0 && (!managed.has(record.id) || (!advisoryOnly && managed.get(record.id)?.enabled)));
    const grid = new LocalGrid(zones.map(record => ({ ...record, center: record.zone.center })));
    const useGoogle = input.routeMode !== 'baseline' && this.routes.hasGoogleKey && (!this.sandbox || this.routes.allowSandboxGoogle);
    const limit = useGoogle ? Math.max(1, Math.min(5, this.maxCandidates)) : 5;
    const nearest = grid.within(input.destination, input.radius).filter(record => {
      const gate = safety(record.zone, now);
      return gate.allowed || gate.reason === 'Outside permitted hours';
    })
      .sort((a, b) => distance(a.center, input.destination) - distance(b.center, input.destination) || a.id.localeCompare(b.id)).slice(0, limit);
    const estimates = await Promise.allSettled(nearest.map(async record => ({
      ...record,
      route: input.routeMode === 'baseline'
        ? this.routes.baselineEstimate(input.origin, record.center, input.destination)
        : await this.routes.estimate(input.origin, record.center, input.destination, this.sandbox, signal, input.routingPreference),
    })));
    const results = estimates.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    const failures = estimates.filter(result => result.status === 'rejected');
    if (!results.length && failures.length) throw failures[0].reason;
    return { results, skipped: failures.length, managed };
  }
  private async incoming(reader: Reader, zoneIds: string[], now: number, excludeUser?: string) {
    const lists = await Promise.all(zoneIds.map(zone => reader.list<Demand>('parkingIntents', ['zoneId', zone])));
    return lists.flat().filter(token => token.userId !== excludeUser && active(token, now));
  }
  private publicRank(results: ReturnType<typeof rank>) {
    return results.map(item => ({ ...item, zone: { ...item.zone, verifiedNotes: '' } }));
  }
  async recommendations(userId: string, input: Search, signal?: AbortSignal) {
    const { results, skipped, managed } = await this.shortlist(input, signal);
    const now = this.clock();
    const [intents, weights] = await Promise.all([
      this.incoming(this.store, results.map(c => c.id), now, userId), this.weights(this.store),
    ]);
    const candidates = await Promise.all(results.map(async result => {
      const policy = managed.get(result.id);
      return policy ? { ...result, temporal: await this.bookings.recommendation(result.id, input.vehicle ?? 'car',
        input.minutes ?? policy.defaultMinutes, Math.round(now + result.route.drive * MINUTE)) } : result;
    }));
    const recommendations = this.publicRank(rank(candidates, intents, now, weights));
    if (!recommendations.length) await this.store.atomic(async tx => this.audit(tx, userId, 'no-recommendation', now));
    return { recommendations, skipped };
  }
  private audit(tx: Writer, userId: string, action: string, at: number, zoneId?: string) {
    tx.put('auditLogs', { id: randomUUID(), at, action, userId, ...(zoneId ? { zoneId } : {}) });
  }
  private async operation<T>(userId: string, key: string, scope: string, callback: (tx: Writer, now: number) => Promise<T>) {
    const id = hash(userId + ':' + key);
    return this.store.atomic(async tx => {
      const saved = await tx.get<Operation>('operationKeys', id);
      if (saved) {
        if (saved.scope !== scope) throw new HttpError(409, 'This operation key was already used for another action.');
        return saved.result as T;
      }
      const now = this.clock();
      const result = await callback(tx, now);
      tx.put('operationKeys', { id, scope, result, at: now });
      return result;
    });
  }
  async allocate(userId: string, key: string, input: Search & { preferred?: string; replacing?: string }, signal?: AbortSignal) {
    const scope = 'intent:' + (input.replacing ?? 'new');
    const saved = await this.store.get<Operation>('operationKeys', hash(userId + ':' + key));
    if (saved?.scope === scope) return saved.result as Demand;
    const { results } = await this.shortlist(input, signal, true);
    return this.operation(userId, key, scope, async (tx, now) => {
      const user = await tx.get<UserRecord>('users', userId) ?? { id: userId };
      if (user.activeSession) throw new HttpError(409, 'Check out of your current parking session first.');
      const old = user.activeIntent ? await tx.get<Demand>('parkingIntents', user.activeIntent) : undefined;
      if (old && active(old, now) && !input.replacing) return old;
      if (input.replacing && old?.id !== input.replacing) throw new HttpError(409, 'The active intent has changed.');
      const [fresh, intents, weights, policies] = await Promise.all([
        Promise.all(results.map(candidate => tx.get<ZoneRecord>('parkingZones', candidate.id))),
        this.incoming(tx, results.map(candidate => candidate.id), now, userId), this.weights(tx),
        Promise.all(results.map(candidate => tx.get<InventoryPolicy>('inventoryPolicies', candidate.id))),
      ]);
      const candidates = fresh.flatMap((record, index) => record && !policies[index] && record.snapshot.at > 0
        && distance(record.zone.center, results[index].zone.center) < 1
        ? [{ ...record, route: results[index].route }] : []);
      const ranked = rank(candidates, intents, now, weights);
      const eligible = ranked.filter(item => !input.replacing || item.zone.id !== old?.zoneId);
      const next = eligible.find(item => item.zone.id === input.preferred) ?? eligible[0];
      if (!next) throw new HttpError(409, 'No eligible parking signal remains. Refresh alternatives.');
      const eta = now + next.route.drive * MINUTE;
      const token: Demand = { id: randomUUID(), userId, zoneId: next.zone.id, createdAt: now, eta,
        expiresAt: Math.max(now + 8 * MINUTE, eta + 8 * MINUTE), status: 'CREATED' };
      if (old) tx.put('parkingIntents', { ...old, status: active(old, now) ? 'REASSIGNED' : 'EXPIRED' });
      // The zone write serializes assignments even when the incoming-intent query is empty.
      const record = candidates.find(item => item.id === next.zone.id)!;
      const { route: _route, ...zoneRecord } = record;
      tx.put('parkingZones', { ...zoneRecord, revision: zoneRecord.revision + 1 });
      tx.put('parkingIntents', token);
      tx.put<ForecastRecord>('parkingForecasts', { id: token.id, zoneId: token.zoneId, capacity: next.zone.capacity,
        expectedFree: next.prediction.expectedFree, arrivalAt: eta });
      tx.put('users', { ...user, activeIntent: token.id });
      this.audit(tx, userId, 'allocated', now, token.zoneId);
      return token;
    });
  }
  async intent(userId: string, id: string, action: 'navigate' | 'cancel') {
    return this.store.atomic(async tx => {
      const [user, intent] = await Promise.all([tx.get<UserRecord>('users', userId), tx.get<Demand>('parkingIntents', id)]);
      if (!intent || intent.userId !== userId) throw new HttpError(404, 'Intent was not found.');
      if (action === 'cancel' && intent.status === 'CANCELLED') return intent;
      if (!user || user.activeIntent !== id || !active(intent, this.clock())) throw new HttpError(409, 'This intent is no longer active.');
      const next: Demand = { ...intent, status: action === 'navigate' ? 'NAVIGATING' : 'CANCELLED' };
      tx.put('parkingIntents', next);
      if (action === 'cancel') tx.put('users', { ...user, activeIntent: '' });
      return next;
    });
  }
  async state(userId: string) {
    const user = await this.store.get<UserRecord>('users', userId);
    const [intent, sessions] = await Promise.all([
      user?.activeIntent ? this.store.get<Demand>('parkingIntents', user.activeIntent) : undefined,
      this.store.list<Session>('parkingSessions', ['userId', userId]),
    ]);
    const now = this.clock();
    return { intent: intent ? { ...intent, status: active(intent, now) ? intent.status : 'EXPIRED' } : null,
      session: sessions.find(item => item.id === user?.activeSession) ?? null,
      history: sessions.filter(item => item.checkedOutAt !== null).sort((a, b) => b.checkedInAt - a.checkedInAt).slice(0, 50) };
  }
  private occupancy(tx: Writer, record: ZoneRecord, event: EventRecord) {
    event = { ...event, at: Math.max(event.at, record.snapshot.at + 1), order: record.revision + 1 };
    const occupied = estimateOccupancy(record.zone.capacity, { occupied: record.occupied, at: event.at - 1 }, [event], event.at).occupied;
    tx.put('occupancyEvents', event);
    tx.put('parkingZones', { ...record, occupied, revision: record.revision + 1 });
  }
  async checkIn(userId: string, key: string, input: { intentId: string; location?: Point & { accuracy: number } }) {
    return this.operation(userId, key, 'check-in:' + input.intentId, async (tx, now) => {
      const [user, intent] = await Promise.all([tx.get<UserRecord>('users', userId), tx.get<Demand>('parkingIntents', input.intentId)]);
      if (!intent || intent.userId !== userId) throw new HttpError(404, 'Intent was not found.');
      if (user?.activeSession === intent.id) return (await tx.get<Session>('parkingSessions', intent.id))!;
      if (!user || user.activeSession || user.activeIntent !== intent.id || !active(intent, now)) throw new HttpError(409, 'An active parking intent is required.');
      const record = await tx.get<ZoneRecord>('parkingZones', intent.zoneId);
      if (!record || !safety(record.zone, now).allowed) throw new HttpError(409, 'The zone is no longer eligible for parking.');
      if (await tx.get('inventoryPolicies', intent.zoneId)) throw new HttpError(409, 'This facility requires a confirmed reservation.');
      if (!this.sandbox && (!input.location || !nearZone(input.location, record.zone.center))) {
        throw new HttpError(400, 'Check in while stationary near the zone with an accurate location fix.');
      }
      const saved = input.location && nearZone(input.location, record.zone.center) ? { lat: input.location.lat, lng: input.location.lng } : record.zone.center;
      const session: Session = { id: intent.id, userId, zoneId: record.id, zoneName: record.zone.name, saved, checkedInAt: now, checkedOutAt: null };
      this.occupancy(tx, record, { id: intent.id + '-in', zoneId: record.id, kind: 'arrival', at: now });
      tx.put('parkingSessions', session);
      tx.put('parkingIntents', { ...intent, status: 'PARKED' });
      tx.put('users', { ...user, activeIntent: '', activeSession: session.id });
      return session;
    });
  }
  async checkOut(userId: string, key: string, sessionId: string) {
    return this.operation(userId, key, 'check-out:' + sessionId, async (tx, now) => {
      const [session, user] = await Promise.all([tx.get<Session>('parkingSessions', sessionId), tx.get<UserRecord>('users', userId)]);
      if (!session || session.userId !== userId || !user) throw new HttpError(404, 'Session was not found.');
      if (session.reservationId) throw new HttpError(409, 'End this session through your booking.');
      if (session.checkedOutAt !== null) return session;
      const record = await tx.get<ZoneRecord>('parkingZones', session.zoneId);
      if (!record || user.activeSession !== sessionId) throw new HttpError(409, 'Session cannot be closed.');
      const duration = Math.max(1, (now - session.checkedInAt) / MINUTE);
      const meanStayMinutes = record.meanStayMinutes === undefined ? duration : .35 * duration + .65 * record.meanStayMinutes;
      this.occupancy(tx, { ...record, meanStayMinutes }, { id: session.id + '-out', zoneId: record.id, kind: 'departure', at: now });
      const next = { ...session, checkedOutAt: now };
      tx.put('parkingSessions', next);
      tx.put('users', { ...user, activeSession: '' });
      return next;
    });
  }
  async report(userId: string, input: { zoneId?: string; kind: Report['kind']; occupied?: number; note: string; location?: Point & { accuracy: number }; point?: Point; suggestedName?: string; suggestedCapacity?: number }) {
    return this.store.atomic(async tx => {
      const now = this.clock();
      if (input.kind === 'potential_parking') {
        if (!input.point) throw new HttpError(400, 'Select coordinates on the map for the suggested parking location.');
        const previous = await tx.list<Report>('parkingReports', ['userId', userId]);
        if (previous.some(report => report.kind === 'potential_parking' && now - report.at < 10 * MINUTE)) {
          throw new HttpError(429, 'Please wait before submitting another potential parking suggestion.');
        }
        const report: Report = {
          id: randomUUID(), at: now, userId, zoneId: input.zoneId ?? 'community-proposed', kind: 'potential_parking',
          note: input.note, nearby: !!input.location && nearZone(input.location, input.point), status: 'pending',
          point: input.point, suggestedName: input.suggestedName, suggestedCapacity: input.suggestedCapacity,
        };
        tx.put('parkingReports', report);
        this.audit(tx, userId, 'community-parking-suggested', now);
        return { id: report.id, conflict: false, verified: false };
      }
      if (!input.zoneId) throw new HttpError(400, 'Zone identifier is required.');
      const [record, previous, reports] = await Promise.all([
        tx.get<ZoneRecord>('parkingZones', input.zoneId),
        tx.list<Report>('parkingReports', ['userId', userId]), tx.list<Report>('parkingReports', ['zoneId', input.zoneId]),
      ]);
      if (!record || !record.zone.approved) throw new HttpError(404, 'The zone was not found.');
      if (previous.some(report => report.zoneId === input.zoneId && report.kind === input.kind && now - report.at < 10 * MINUTE)) {
        throw new HttpError(429, 'A recent report for this zone already exists.');
      }
      if (input.kind === 'occupancy' && (input.occupied === undefined || input.occupied > record.zone.capacity)) {
        throw new HttpError(400, 'Enter an occupancy count within the legal capacity.');
      }
      const nearby = !!input.location && nearZone(input.location, record.zone.center);
      const report: Report = { id: randomUUID(), at: now, userId, zoneId: input.zoneId, kind: input.kind, note: input.note, nearby,
        status: 'pending', ...(input.occupied === undefined ? {} : { occupied: input.occupied }) };
      tx.put('parkingReports', report);
      const recent = [...reports, report].filter(row => row.nearby && row.status !== 'dismissed' && now - row.at < 120 * MINUTE);
      const byUser = new Map<string, Report>();
      recent.sort((a,b) => a.at - b.at).forEach(row => byUser.set(row.userId, row));
      const values = [...byUser.values()].flatMap(row => row.occupied === undefined ? [] : [row.occupied]);
      const conflict = values.length > 1 && Math.max(...values) - Math.min(...values) > Math.max(2, record.zone.capacity * .25);
      tx.put('parkingZones', { ...record, evidence: { ...record.evidence, independent: byUser.size,
        agreement: conflict ? .2 : values.length > 1 ? .9 : .5, gpsQuality: byUser.size ? .8 : record.evidence.gpsQuality } });
      return { id: report.id, conflict };
    });
  }
  async saveZone(userId: string, zone: Zone) {
    return this.store.atomic(async tx => {
      const previous = await tx.get<ZoneRecord>('parkingZones', zone.id) ?? initial(zone.id, zone);
      const policy = await tx.get<InventoryPolicy>('inventoryPolicies', zone.id);
      const activeBookings = policy ? await tx.activeReservations<Reservation>(zone.id) : [];
      if (policy && zone.capacity < policy.authorizedCapacity && activeBookings.length) {
        throw new HttpError(409, 'Resolve active reservations before reducing legal capacity.');
      }
      const now = this.clock();
      if (zone.verifiedAt > now + MINUTE) throw new HttpError(400, 'Verification timestamp is in the future.');
      if (zone.approved && (!zone.verifiedNotes.trim() || safety(zone, now).reason === 'Verification incomplete')) {
        throw new HttpError(400, 'Complete the safety fields and verification notes before approving.');
      }
      tx.put('parkingZones', { ...previous, zone, occupied: clamp(previous.occupied, 0, zone.capacity), revision: previous.revision + 1 });
      for (const segment of zone.segments) tx.put('roadSegments', { id: segment, roadWidth: zone.roadWidth, direction: zone.direction });
      tx.put('verificationRecords', { id: randomUUID(), zoneId: zone.id, verifiedAt: zone.verifiedAt, notes: zone.verifiedNotes });
      this.audit(tx, userId, 'zone-edited', now, zone.id);
      return { id: zone.id };
    });
  }
  async survey(userId: string, zoneId: string, occupied: number, at: number, history?: Candidate['history'], truth = false) {
    return this.store.atomic(async tx => {
      const now = this.clock();
      const [record, events] = await Promise.all([tx.get<ZoneRecord>('parkingZones', zoneId),
        tx.list<EventRecord>('occupancyEvents', ['zoneId', zoneId])]);
      if (!record) throw new HttpError(404, 'Zone was not found.');
      if (occupied > record.zone.capacity || at > now || at <= record.snapshot.at) throw new HttpError(400, 'The survey must be newer and within capacity.');
      const prior = estimateOccupancy(record.zone.capacity, record.snapshot, events, at).occupied;
      const snapshot = { occupied, at };
      const estimate = estimateOccupancy(record.zone.capacity, snapshot, events, now);
      tx.put('occupancyObservations', { id: randomUUID(), zoneId, ...snapshot, priorEstimate: prior, groundTruth: truth });
      tx.put('parkingZones', { ...record, snapshot, occupied: estimate.occupied, history: history ?? record.history,
        evidence: { ...record.evidence, verifiedAt: at, reliability: .9 }, revision: record.revision + 1 });
      this.audit(tx, userId, 'survey', now, zoneId);
      return estimate;
    });
  }
  async review(userId: string, reportId: string, status: 'reviewed' | 'dismissed') {
    return this.store.atomic(async tx => {
      const report = await tx.get<Report>('parkingReports', reportId);
      if (!report) throw new HttpError(404, 'Report was not found.');
      tx.put('parkingReports', { ...report, status });
      this.audit(tx, userId, 'report-' + status, this.clock(), report.zoneId);
      return { id: reportId };
    });
  }
  async setWeights(userId: string, values: Weights) {
    return this.store.atomic(async tx => {
      tx.put('algorithmConfigurations', { id: 'weights', values });
      this.audit(tx, userId, 'weights-edited', this.clock());
      return { values };
    });
  }
  async reconcile(userId: string) {
    return this.store.atomic(async tx => {
      const now = this.clock();
      const [zones, events, tokens] = await Promise.all([tx.list<ZoneRecord>('parkingZones'), tx.list<EventRecord>('occupancyEvents'), tx.list<Demand>('parkingIntents')]);
      let expired = 0, corrected = 0;
      for (const token of tokens) {
        if ((token.status === 'CREATED' || token.status === 'NAVIGATING') && !active(token, now)) {
          tx.put('parkingIntents', { ...token, status: 'EXPIRED' });
          expired++;
        }
      }
      const byZone = new Map<string, EventRecord[]>();
      for (const event of events) {
        const group = byZone.get(event.zoneId) ?? [];
        group.push(event);
        byZone.set(event.zoneId, group);
      }
      for (const record of zones) {
        const estimate = estimateOccupancy(record.zone.capacity, record.snapshot, byZone.get(record.id) ?? [], now);
        if (estimate.occupied === record.occupied) continue;
        tx.put('parkingZones', { ...record, occupied: estimate.occupied, revision: record.revision + 1 });
        corrected++;
      }
      if (corrected || expired) this.audit(tx, userId, 'reconciled', now);
      return { corrected, expired };
    });
  }
  async dashboard() {
    const [zones, intents, sessions, reports, events, audits, observations, weights, forecasts] = await Promise.all([
      this.store.list<ZoneRecord>('parkingZones'), this.store.list<Demand>('parkingIntents'), this.store.list<Session>('parkingSessions'),
      this.store.list<Report>('parkingReports'), this.store.list<EventRecord>('occupancyEvents'), this.store.list<Audit>('auditLogs'),
      this.store.list<{ id: string; zoneId: string; at: number; occupied: number; priorEstimate: number; groundTruth: boolean }>('occupancyObservations'),
      this.weights(this.store), this.store.list<ForecastRecord>('parkingForecasts'),
    ]);
    const now = this.clock();
    const groundTruth = observations.filter(row => row.groundTruth);
    const forecastErrors = forecasts.flatMap(forecast => {
      const match = groundTruth.filter(row => row.zoneId === forecast.zoneId && Math.abs(row.at - forecast.arrivalAt) <= 5 * MINUTE)
        .sort((a, b) => Math.abs(a.at - forecast.arrivalAt) - Math.abs(b.at - forecast.arrivalAt))[0];
      return match && match.occupied <= forecast.capacity ? [Math.abs(forecast.expectedFree - (forecast.capacity - match.occupied))] : [];
    });
    return { zones: zones.map(record => ({ ...record, confidence: confidence(record.evidence, now), stress: roadStress(record.zone, record.occupied, intents.filter(token => token.zoneId === record.id && active(token, now)).length) })),
      intents: intents.filter(token => active(token, now)).map(({ userId: _uid, ...token }) => token),
      sessions: sessions.filter(session => session.checkedOutAt === null).map(({ userId: _uid, saved: _saved, ...session }) => session),
      reports: reports.map(({ userId: _uid, ...report }) => report), events, observations,
      audits: audits.sort((a, b) => b.at - a.at).slice(0, 120),
      failed: audits.filter(log => log.action === 'no-recommendation').length, weights,
      forecastAccuracy: { count: forecastErrors.length,
        mae: forecastErrors.length ? forecastErrors.reduce((sum, error) => sum + error, 0) / forecastErrors.length : null } };
  }
  async navigation(
    origin: Point,
    destination: Point,
    mode: 'DRIVE' | 'WALK',
    signal?: AbortSignal,
    preference: RoutingPreference = 'TRAFFIC_AWARE',
    routeMode: 'auto' | 'baseline' | 'google' = 'auto',
  ) {
    if (routeMode === 'baseline') return this.routes.baselineRoutes(origin, destination, mode);
    return this.routes.routes(origin, destination, mode, signal, true, this.sandbox, preference);
  }
  async analyzeTraffic(input: {
    origin: Point;
    destination: Point;
    routingPreference?: RoutingPreference;
    zoneId?: string;
    currentRoute?: { durationSeconds: number; staticDurationSeconds?: number; distanceMeters: number; trafficAware: boolean; fetchedAt: number; lastSwitchAt?: number };
  }, signal?: AbortSignal) {
    const routes = await this.routes.routes(
      input.origin,
      input.destination,
      'DRIVE',
      signal,
      true,
      this.sandbox,
      input.routingPreference ?? 'TRAFFIC_AWARE',
    );
    const primary = routes[0];
    const alternatives = routes.slice(1);
    const primaryAnalysis = primary.trafficAnalysis!;
    const alternativeAnalyses = alternatives.map(item => item.trafficAnalysis!);
    const comparison = compareTrafficRoutes(primaryAnalysis, alternativeAnalyses);
    const now = this.clock();
    const reroute = input.currentRoute ? evaluateRerouteDecision(
      {
        ...primaryAnalysis,
        durationSeconds: input.currentRoute.durationSeconds,
        staticDurationSeconds: input.currentRoute.staticDurationSeconds ?? input.currentRoute.durationSeconds,
        trafficDelaySeconds: Math.max(0, input.currentRoute.durationSeconds - (input.currentRoute.staticDurationSeconds ?? input.currentRoute.durationSeconds)),
        trafficDelayMinutes: Math.max(0, input.currentRoute.durationSeconds - (input.currentRoute.staticDurationSeconds ?? input.currentRoute.durationSeconds)) / 60,
        delayIndex: input.currentRoute.trafficAware
          ? clamp(Math.max(0, input.currentRoute.durationSeconds - (input.currentRoute.staticDurationSeconds ?? input.currentRoute.durationSeconds)) / Math.max(input.currentRoute.durationSeconds, 1))
          : 0,
        trafficAware: input.currentRoute.trafficAware,
        fetchedAt: input.currentRoute.fetchedAt,
      },
      comparison.bestAlternative && comparison.bestAlternative.durationSeconds < primaryAnalysis.durationSeconds
        ? comparison.bestAlternative
        : primaryAnalysis,
      input.currentRoute.lastSwitchAt ?? 0,
      now,
    ) : null;
    let parkingImpact = null;
    if (input.zoneId) {
      const [zoneRecord, incoming] = await Promise.all([
        this.store.get<ZoneRecord>('parkingZones', input.zoneId),
        this.incoming(this.store, [input.zoneId], now),
      ]);
      if (zoneRecord) parkingImpact = assessParkingTrafficImpact(zoneRecord.zone, primaryAnalysis, incoming.length);
    }
    return {
      routes,
      primary: primaryAnalysis,
      alternatives: alternativeAnalyses,
      comparison,
      reroute,
      parkingImpact,
      serverNow: now,
    };
  }
}
