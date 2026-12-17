import { cityTime, distance, greedyBatch, MINUTE, optimalBatch, rank, type Ablations, type Candidate, type Demand, type Weights } from '@lane/core';
import { seeded } from '../generators/random';
import { demoCandidates, nagpur } from '../scenarios/nagpur';
import { baseline } from '../baselines';
import { temporalExperiment, type DurationProfile, type ScenarioPreset } from './temporal';
export { temporalExperiment, type DurationProfile, type ScenarioPreset } from './temporal';

export type Experiment = {
  count: number;
  seed: number;
  trials: number;
  external: number;
  traffic: number;
  staleness: number;
  capacityScale?: number;
  departures?: number;
  stressLimit?: number;
  zoneCount?: number;
  overstayProbability?: number;
  durationProfile?: DurationProfile;
  scenarioPreset?: ScenarioPreset;
  weights?: Weights;
};

export const defaults: Experiment = {
  count: 100,
  seed: 42,
  trials: 5,
  external: 0.3,
  traffic: 0.45,
  staleness: 60,
  capacityScale: 1,
  departures: 0.2,
  stressLimit: 1,
  zoneCount: 5,
  overstayProbability: 0.12,
  durationProfile: 'mixed',
  scenarioPreset: 'nagpur-peak',
};

export const methods = ['nearest', 'fastest', 'fcfs', 'lane-1', 'no-balancing', 'no-prediction', 'no-confidence', 'no-stress', 'lane'] as const;
const ablations: Record<string, Ablations> = {
  'lane-1': { balancing: false, prediction: false, stress: false, traffic: false },
  'no-balancing': { balancing: false },
  'no-prediction': { prediction: false },
  'no-confidence': { confidence: false },
  'no-stress': { stress: false },
};
const start = Date.UTC(2026, 4, 12, 5);
const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / (values.length || 1);
const percentile = (values: number[], p: number) => values[Math.max(0, Math.ceil(values.length * p) - 1)] ?? 0;

function scenario(config: Experiment, seed: number) {
  const rng = seeded(seed);
  const preset = config.scenarioPreset ?? 'nagpur-peak';
  const trafficBoost = preset === 'festival-surge' ? 1.3 : preset === 'balanced-morning' ? 0.65 : 1;
  const capacityMod = preset === 'festival-surge' ? 0.8 : preset === 'balanced-morning' ? 1.2 : 1;

  const base = demoCandidates(start).slice(0, config.zoneCount ?? 5).map((c, index) => {
    const capacity = Math.max(1, Math.round(c.zone.capacity * capacityMod * (config.capacityScale ?? 1)));
    c.zone.capacity = capacity;
    c.zone.incomingLimit = Math.max(1, Math.round(c.zone.incomingLimit * (config.stressLimit ?? 1)));
    c.zone.approved = true;
    if (preset === 'curb-closure' && index === 0) c.zone.access = 'blocked';
    c.occupied = Math.floor(rng() * capacity * 0.68);
    c.history = [{ hour: cityTime(start).getUTCHours(), external: 1 + config.external * (index + 1) * 2, departures: 1 + (config.departures ?? 0.2) * 4, minutes: 15 }];
    c.evidence.verifiedAt = start - config.staleness * index * MINUTE;
    return c;
  });

  const demand = Array.from({ length: config.count }, (_, index) => ({
    id: String(index),
    at: start + Math.floor(rng() * 50) * MINUTE / 5,
    routes: base.map((c, zone) => {
      const drivingMeters = 350 + 200 * zone + rng() * 700;
      const walkingMeters = distance(c.zone.center, nagpur);
      const traffic = Math.min(1, config.traffic * trafficBoost * (0.35 + rng()));
      return { drive: 1.5 + drivingMeters / 310 * (1 + traffic), walk: walkingMeters / 77, drivingMeters, walkingMeters, traffic, trafficAware: true };
    }),
  })).sort((a, b) => a.at - b.at);

  const external = base.flatMap((c, zone) => Array.from({ length: 46 }, (_, index) => ({
    zone,
    at: start + (index + rng()) * MINUTE,
    arrive: rng() < config.external,
    depart: rng() < (config.departures ?? 0.2),
    stay: (10 + rng() * 32) * MINUTE,
  }))).sort((a, b) => a.at - b.at);

  return { base, demand, external };
}

export function runTrial(config: Experiment, seed: number, method: typeof methods[number]) {
  const { base, demand, external } = scenario(config, seed);
  const physical = base.map(c => c.occupied);
  const observed = base.map(c => c.occupied);
  const arrivals: { zone: number; at: number; driver: string; estimate?: number; route: Candidate['route']; extra: number }[] = [];
  const exits: { zone: number; at: number; platform: boolean }[] = [];
  const intents: Demand[] = [];
  const trace: { driver: string; zone: string | null; at: number; outcome: string }[] = [];
  const times: number[] = [], errors: number[] = [];
  let success = 0, failed = 0, overload = 0, violations = 0, walked = 0, extra = 0, latency = 0, externalIndex = 0;

  function resolve(until: number) {
    for (;;) {
      arrivals.sort((a, b) => a.at - b.at);
      exits.sort((a, b) => a.at - b.at);
      const arrival = arrivals[0]?.at ?? Infinity;
      const exit = exits[0]?.at ?? Infinity;
      const other = external[externalIndex]?.at ?? Infinity;
      const next = Math.min(arrival, exit, other);
      if (!Number.isFinite(next) || next > until) break;
      if (next === exit) {
        const item = exits.shift()!;
        physical[item.zone] = Math.max(0, physical[item.zone] - 1);
        if (item.platform) observed[item.zone] = Math.max(0, observed[item.zone] - 1);
      } else if (next === other) {
        const item = external[externalIndex++];
        if (item.arrive && physical[item.zone] < base[item.zone].zone.capacity) {
          physical[item.zone]++;
          exits.push({ zone: item.zone, at: item.at + item.stay, platform: false });
        }
        if (item.depart && physical[item.zone] > observed[item.zone]) {
          const index = exits.findIndex(e => e.zone === item.zone && !e.platform);
          if (index !== -1) { exits.splice(index, 1); physical[item.zone]--; }
        }
      } else {
        const item = arrivals.shift()!;
        const { zone } = item;
        const available = base[zone].zone.capacity - physical[zone];
        const intent = intents.find(i => i.id === item.driver);
        if (intent) intent.status = available ? 'PARKED' : 'CANCELLED';
        if (item.estimate !== undefined) errors.push(Math.abs(item.estimate - available));
        extra += item.extra;
        if (available > 0) {
          success++;
          physical[zone]++;
          observed[zone] = Math.min(base[zone].zone.capacity, observed[zone] + 1);
          walked += item.route.walkingMeters;
          exits.push({ zone, at: item.at + (8 + Number(item.driver) % 24) * MINUTE, platform: true });
        } else failed++;
        times.push(item.route.drive + (available ? 0 : 8));
        trace.push({ driver: item.driver, zone: base[zone].zone.id, at: item.at, outcome: available ? 'parked' : 'full' });
      }
    }
  }

  const allocations = Object.fromEntries(base.map(c => [c.zone.id, 0]));
  for (const driver of demand) {
    resolve(driver.at);
    const candidates = base.map((c, index) => ({ ...c, occupied: observed[index], route: driver.routes[index] }));
    const before = performance.now();
    const isLaneVariant = method === 'lane' || method === 'lane-1' || method.startsWith('no-');
    const choices = isLaneVariant ? rank(candidates, intents, driver.at, config.weights, ablations[method]) : [];
    const recommendation = choices[0];
    const fallback = isLaneVariant ? undefined :
      baseline(method, method === 'fcfs' ? candidates.map(c => ({ ...c, occupied: c.occupied + arrivals.filter(a => base[a.zone].zone.id === c.zone.id).length })) : candidates, nagpur, driver.at)[0];
    latency += performance.now() - before;
    const selected = recommendation ?? fallback;
    if (!selected) {
      failed++;
      times.push(8);
      trace.push({ driver: driver.id, zone: null, at: driver.at, outcome: 'unassigned' });
      continue;
    }
    const zone = base.findIndex(c => c.zone.id === selected.zone.id);
    const inbound = arrivals.filter(a => a.zone === zone).length;
    if (inbound >= selected.zone.capacity - observed[zone]) overload++;
    if (inbound >= selected.zone.incomingLimit) violations++;
    allocations[selected.zone.id]++;
    const at = driver.at + selected.route.drive * MINUTE;
    intents.push({ id: driver.id, userId: driver.id, zoneId: selected.zone.id, eta: at, status: 'NAVIGATING',
      createdAt: driver.at, expiresAt: at + 5 * MINUTE });
    arrivals.push({ zone, at, driver: driver.id, estimate: recommendation?.prediction.expectedFree, route: selected.route,
      extra: selected.route.drivingMeters - Math.min(...driver.routes.map(route => route.drivingMeters)) });
  }
  const allArrived = Math.max(start, ...arrivals.map(a => a.at));
  resolve(allArrived);
  times.sort((a, b) => a - b);
  return {
    seed, method, success, failed, meanSearch: average(times), medianSearch: percentile(times, 0.5), p95Search: percentile(times, 0.95),
    extraDrivingMeters: extra, meanWalkingMeters: walked / (success || 1),
    utilization: physical.reduce((a, b) => a + b, 0) / base.reduce((sum, c) => sum + c.zone.capacity, 0),
    predictionMae: errors.length ? average(errors) : null, latencyMs: latency, overload, violations, allocations, trace,
  };
}

export type Trial = ReturnType<typeof runTrial>;
export const metrics = ['success', 'failed', 'meanSearch', 'medianSearch', 'p95Search', 'extraDrivingMeters', 'meanWalkingMeters', 'utilization', 'predictionMae', 'latencyMs', 'overload', 'violations'] as const;

export function experiment(config: Experiment) {
  const results = Array.from({ length: config.trials }, (_, index) => methods.map(method => runTrial(config, config.seed + index, method))).flat();
  const summary = methods.map(method => {
    const runs = results.filter(row => row.method === method);
    const stats = Object.fromEntries(metrics.map(metric => {
      const values = runs.flatMap(run => run[metric] === null ? [] : [run[metric]]);
      const mean = average(values);
      return [metric, { mean: values.length ? mean : null, sd: values.length ? Math.sqrt(average(values.map(value => (value - mean) ** 2))) : null }];
    })) as Record<typeof metrics[number], { mean: number | null; sd: number | null }>;
    return { method, stats };
  });
  const { base, demand } = scenario(config, config.seed);
  const requests = demand.slice(0, 100).map(driver => ({
    id: driver.id,
    options: rank(base.map((candidate, index) => ({ ...candidate, route: driver.routes[index] })), [], driver.at, config.weights)
      .map(recommendation => ({ zoneId: recommendation.zone.id, cost: recommendation.cost })),
  }));
  const capacities = Object.fromEntries(base.map(c => [c.zone.id, Math.min(c.zone.incomingLimit, c.zone.capacity - c.occupied)]));
  const batch = [greedyBatch, optimalBatch].map((allocate, index) => {
    const before = performance.now();
    const assigned = allocate(requests, capacities);
    return { method: index ? 'Min-cost flow' : 'Greedy', assigned: assigned.length, totalCost: assigned.reduce((sum, assignment) => sum + assignment.cost, 0), latencyMs: performance.now() - before };
  });
  return { config, results, summary, batch, temporal: temporalExperiment(config) };
}

export function toCsv(results: Trial[]) {
  return [['seed', 'method', ...metrics].join(','), ...results.map(run => [run.seed, run.method, ...metrics.map(metric => run[metric] ?? '')].join(','))].join('\n');
}
