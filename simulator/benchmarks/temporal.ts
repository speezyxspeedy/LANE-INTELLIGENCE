import { blockingInterval, distance, MINUTE, overlaps, rank, safety, temporalCapacity, type Candidate, type Commitment } from '@lane/core';
import { seeded } from '../generators/random';
import { demoCandidates, nagpur } from '../scenarios/nagpur';

export type DurationProfile = 'short' | 'mixed' | 'long';
export type ScenarioPreset = 'nagpur-peak' | 'festival-surge' | 'curb-closure' | 'balanced-morning';
export type TemporalScenario = {
  count: number;
  seed: number;
  trials: number;
  external: number;
  traffic: number;
  staleness: number;
  capacityScale?: number;
  zoneCount?: number;
  overstayProbability?: number;
  durationProfile?: DurationProfile;
  scenarioPreset?: ScenarioPreset;
};

const start = Date.UTC(2026, 4, 12, 5);
const strategies = ['Nearest', 'Shortest time', 'First come, first served', 'LANE 1.0', 'LANE 3.0'] as const;

type Event = Commitment & {
  zone: string;
  requestedAt: number;
  arrival: number;
  departure: number;
  cancelled: boolean;
  succeeded: boolean;
  reassigned: boolean;
  wait: number;
  walking: number;
  traffic: number;
};

type Driver = {
  id: string;
  requestedAt: number;
  arrival: number;
  duration: number;
  departureDelta: number;
  cancelled: boolean;
  routes: Candidate['route'][];
};

type Inputs = { zones: Candidate[]; requests: Driver[]; external: { zone: string; start: number; end: number }[] };

function durationsFor(profile: DurationProfile = 'mixed') {
  if (profile === 'short') return [15, 15, 30, 30, 45];
  if (profile === 'long') return [60, 120, 120, 180, 240];
  return [15, 30, 45, 60, 120];
}

function scenario(config: TemporalScenario, seed: number): Inputs {
  const rng = seeded(seed);
  const preset = config.scenarioPreset ?? 'nagpur-peak';
  const capacityMod = preset === 'festival-surge' ? 0.45 : preset === 'balanced-morning' ? 0.75 : 0.55;
  const zones = demoCandidates(start).filter(item => item.zone.approved).slice(0, config.zoneCount ?? 4);
  zones.forEach((item, index) => {
    item.zone.capacity = Math.max(1, Math.round(item.zone.capacity * capacityMod * (config.capacityScale ?? 1)));
    item.zone.incomingLimit = Math.min(item.zone.capacity, item.zone.incomingLimit);
    if (preset === 'curb-closure' && index === 0) {
      item.zone.access = 'blocked';
    }
    item.occupied = 0;
  });

  const overstayProb = Math.max(0, Math.min(0.8, config.overstayProbability ?? 0.12));
  const durationPool = durationsFor(config.durationProfile);

  const requests = Array.from({ length: config.count }, (_, index) => {
    const requestedAt = start + Math.floor(rng() * 90) * MINUTE;
    const arrival = requestedAt + (rng() < 0.6 ? 15 : 15 + Math.floor(rng() * 6) * 15) * MINUTE;
    const duration = durationPool[Math.floor(rng() * durationPool.length)] * MINUTE;
    const behavior = rng();
    const departureDelta = behavior < overstayProb ? 25 * MINUTE : behavior > 0.84 ? -10 * MINUTE : 0;
    const cancelled = rng() < 0.06;
    const routes = zones.map((item, order) => {
      const trafficBoost = preset === 'festival-surge' ? 1.25 : preset === 'balanced-morning' ? 0.65 : 1;
      const traffic = Math.min(1, config.traffic * trafficBoost * (0.2 + rng()));
      const drivingMeters = 550 + 180 * order + rng() * 450;
      const walkingMeters = distance(item.zone.center, nagpur);
      return { drive: drivingMeters / 270 * (1 + traffic), walk: walkingMeters / 78, traffic, drivingMeters, walkingMeters };
    });
    return { id: String(index), requestedAt, arrival, duration, departureDelta, cancelled, routes };
  }).sort((a, b) => a.requestedAt - b.requestedAt || Number(a.id) - Number(b.id));

  const external = zones.flatMap(item => Array.from({ length: 12 }, () => {
    const begins = start + Math.floor(rng() * 140) * MINUTE;
    return { zone: item.zone.id, start: begins, end: begins + (12 + Math.floor(rng() * 40)) * MINUTE, occurs: rng() < config.external };
  }).filter(item => item.occurs));

  return { zones, requests, external };
}

function run(model: Inputs, name: typeof strategies[number], staleness: number) {
  const events: Event[] = [];
  const visits: Event[] = [];
  let latency = 0, rejected = 0, conflicts = 0, stressViolations = 0;

  const occupiedAt = (zone: string, at: number) =>
    visits.filter(item => item.zone === zone && item.arrival <= at && at < item.departure).length
    + model.external.filter(item => item.zone === zone && item.start <= at && at < item.end).length;

  function resolve(at: number) {
    for (const item of events.filter(item => item.status === 'CONFIRMED' && item.arrival <= at).sort((a, b) => a.arrival - b.arrival)) {
      if (item.cancelled) { item.status = 'CANCELLED'; continue; }
      const zone = model.zones.find(candidate => candidate.zone.id === item.zone)!.zone;
      item.succeeded = occupiedAt(item.zone, item.arrival) < zone.capacity;
      item.status = item.succeeded ? 'CHECKED_IN' : 'NO_SHOW';
      if (item.succeeded) visits.push(item);
      else item.wait += 8;
    }
  }

  for (const driver of model.requests) {
    const now = driver.requestedAt;
    resolve(now);
    const interval = { start: driver.arrival, end: driver.arrival + driver.duration };
    const before = performance.now();

    const candidates = model.zones.map((item, index) => {
      const observed = occupiedAt(item.zone.id, now - staleness * MINUTE);
      const windows = events.filter(event => event.zone === item.zone.id).flatMap(event => {
        if (event.cancelled && now >= event.arrival - 5 * MINUTE) return [];
        if (event.status === 'CHECKED_IN' && event.departure <= now) return [];
        return [{ ...event, status: event.status === 'CHECKED_IN' && event.end <= now ? 'OVERSTAY' as const : event.status }];
      });
      const capModel = temporalCapacity({ interval, now, capacity: item.zone.capacity, observedOccupied: observed, commitments: windows });
      return { ...item, route: driver.routes[index], occupied: observed, windows, model: capModel };
    });

    let zoneId: string | undefined;
    const legal = candidates.filter(item => safety(item.zone, interval.start).allowed);
    if (name === 'LANE 3.0') {
      zoneId = rank(legal.map(item => ({
        ...item,
        temporal: { interval, available: item.model.available, risk: item.model.risk, kind: 'capacity' as const },
      })), [], now)[0]?.zone.id;
    } else if (name === 'LANE 1.0') {
      zoneId = rank(legal, [], now, undefined, { balancing: false, prediction: false, stress: false, traffic: false })[0]?.zone.id;
    } else {
      const choices = legal.filter(item => name === 'First come, first served' ? item.model.available > 0 : item.occupied < item.zone.capacity);
      if (name === 'Nearest') choices.sort((a, b) => a.route.walkingMeters - b.route.walkingMeters);
      if (name === 'Shortest time') choices.sort((a, b) => a.route.drive - b.route.drive);
      zoneId = choices[0]?.zone.id;
    }

    latency += performance.now() - before;
    const zone = candidates.find(item => item.zone.id === zoneId);
    if (!zone) { rejected++; continue; }

    const nearestWalkId = legal.slice().sort((a, b) => a.route.walkingMeters - b.route.walkingMeters)[0]?.zone.id;
    const reassigned = Boolean(nearestWalkId && nearestWalkId !== zone.zone.id);

    const overlapping = zone.windows.filter(item => {
      const booking = blockingInterval(item, now);
      return booking && overlaps(booking, interval);
    });
    if (!zone.model.available) conflicts++;
    if (overlapping.length >= zone.zone.incomingLimit) stressViolations++;

    events.push({
      ...interval,
      id: driver.id,
      zone: zone.zone.id,
      requestedAt: now,
      arrival: driver.arrival,
      departure: interval.end + driver.departureDelta,
      cancelled: driver.cancelled,
      succeeded: false,
      reassigned,
      status: 'CONFIRMED',
      holdUntil: now,
      graceUntil: interval.start + 10 * MINUTE,
      wait: zone.route.drive,
      walking: zone.route.walkingMeters,
      traffic: zone.route.traffic ?? 0,
    });
  }

  resolve(Infinity);
  const overstays = visits.filter(item => item.departure > item.end);
  const overstayMinutes = overstays.reduce((sum, item) => sum + (item.departure - item.end) / MINUTE, 0);
  const noSpace = events.filter(item => item.status === 'NO_SHOW').length;
  const simulationEnd = Math.max(start + MINUTE, ...visits.map(item => item.departure));
  const utilization = visits.reduce((sum, item) => sum + item.departure - item.arrival, 0)
    / ((simulationEnd - start) * model.zones.reduce((sum, item) => sum + item.zone.capacity, 0));

  return {
    name,
    parked: visits.length,
    rejected,
    conflicts,
    noSpace,
    stressViolations,
    overstayMinutes,
    utilization,
    latency,
    meanSearch: events.length ? events.reduce((sum, item) => sum + item.wait, 0) / events.length : 0,
    walking: visits.length ? visits.reduce((sum, item) => sum + item.walking, 0) / visits.length : 0,
    events,
  };
}

export function temporalExperiment(config: TemporalScenario) {
  const runs = Array.from({ length: config.trials }, (_, index) => {
    const input = scenario(config, config.seed + index);
    return strategies.map(strategy => run(input, strategy, config.staleness));
  });
  const replay = runs[0]?.find(result => result.name === 'LANE 3.0');
  return { runs, replay, zones: scenario(config, config.seed).zones.map(item => item.zone), start };
}
