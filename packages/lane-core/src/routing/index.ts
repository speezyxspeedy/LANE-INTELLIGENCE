import type { Ablations, Candidate, Demand, Weights } from '../types';
import { compareId, MINUTE, clamp } from '../mathematics';
import { safety, roadStress } from '../congestion';
import { confidence } from '../confidence';
import { predict } from '../prediction';

export const defaultWeights: Weights = { walk: 1.25, risk: 8, stress: 5, uncertainty: 4, fee: 2, temporal: 5, demand: 2 };
export const active = (intent: Demand, now: number) =>
  (intent.status === 'CREATED' || intent.status === 'NAVIGATING') && intent.expiresAt > now;

function buildExplanation(params: {
  zoneName: string;
  temporalAvailable?: number;
  temporalMinutes?: number;
  expectedFree: number;
  incomingLoad: number;
  stress: number;
  trafficAware?: boolean;
  delayMinutes?: number;
  walkMinutes: number;
  confidenceScore: number;
}) {
  const reasons: string[] = [];
  if (params.temporalAvailable !== undefined && params.temporalMinutes !== undefined) {
    reasons.push(`Supports your ${params.temporalMinutes}-minute window (${params.temporalAvailable} bookable)`);
  } else {
    reasons.push(`Est. ${params.expectedFree.toFixed(1)} spaces free at arrival`);
  }
  if (params.trafficAware) {
    reasons.push(params.delayMinutes && params.delayMinutes >= 1
      ? `Includes ${Math.round(params.delayMinutes)} min live traffic delay`
      : 'Clear live traffic approach');
  } else {
    reasons.push('Non-live baseline route time');
  }
  if (params.incomingLoad === 0) reasons.push('no competing platform arrivals');
  else reasons.push(`${params.incomingLoad} incoming platform ${params.incomingLoad === 1 ? 'driver' : 'drivers'}`);
  if (params.stress <= 0.35) reasons.push('low side-lane stress');
  else if (params.stress >= 0.7) reasons.push('higher road stress');
  if (params.walkMinutes <= 4) reasons.push(`${Math.max(1, Math.round(params.walkMinutes))} min walk`);
  if (params.confidenceScore >= 0.75) reasons.push('fresh evidence');
  return {
    reasons,
    summary: `LANE recommends ${params.zoneName} because it ${reasons[0].toLowerCase()}, has ${reasons[2]} and ${reasons[3]}.`,
  };
}

export function rank(candidates: readonly Candidate[], intents: readonly Demand[], now: number,
  weights: Weights = defaultWeights, options: Ablations = {}) {
  const byZone = new Map<string, Demand[]>();
  for (const intent of intents) {
    if (!active(intent, now)) continue;
    const group = byZone.get(intent.zoneId) ?? [];
    group.push(intent);
    byZone.set(intent.zoneId, group);
  }
  const demandWeight = weights.demand ?? defaultWeights.demand ?? 2;
  return candidates.flatMap(candidate => {
    const { zone, route, occupied, temporal } = candidate;
    if (![route.drive, route.walk, route.drivingMeters, route.walkingMeters].every(value => Number.isFinite(value) && value >= 0)) return [];
    const eta = now + route.drive * MINUTE;
    if (!safety(zone, temporal?.interval.start ?? eta).allowed || (temporal && temporal.available < 1)) return [];
    const assigned = byZone.get(zone.id) ?? [];
    const incomingLoad = assigned.length + (temporal?.incoming ?? 0);
    const free = zone.capacity - clamp(occupied, 0, zone.capacity);
    const balanced = options.balancing !== false;
    if (incomingLoad >= zone.incomingLimit || (!temporal && balanced && assigned.length >= free)) return [];
    const incoming = balanced ? assigned.filter(intent => intent.eta <= eta && intent.expiresAt > eta).length : 0;
    const evidence = confidence(candidate.evidence, now);
    const prediction = predict({ capacity: zone.capacity, occupied, etaMinutes: route.drive, now, incoming,
      history: options.prediction === false ? [] : candidate.history,
      meanStayMinutes: options.prediction === false ? undefined : candidate.meanStayMinutes,
      confidence: options.confidence === false ? 1 : evidence.score });
    if (!temporal && prediction.expectedFree < 1) return [];
    const trafficFactor = options.traffic === false ? undefined : route.traffic;
    const stress = roadStress(zone, occupied, incomingLoad + 1, trafficFactor);
    const demandPressure = balanced ? clamp((incomingLoad + 1) / Math.max(1, zone.incomingLimit)) : 0;
    // Traffic delay is already inside route.drive when trafficAware is true; do not add delay minutes again.
    const parts = {
      driving: route.drive,
      walking: weights.walk * route.walk,
      risk: weights.risk * prediction.risk,
      stress: options.stress === false ? 0 : weights.stress * stress,
      uncertainty: options.confidence === false ? 0 : weights.uncertainty * (1 - evidence.score),
      price: weights.fee * clamp(zone.fee / 100),
      temporal: temporal ? (weights.temporal ?? 5) * clamp(temporal.risk) : 0,
      demand: demandWeight * demandPressure,
    };
    const cost = Object.values(parts).reduce((sum, value) => sum + value, 0);
    const temporalMinutes = temporal ? Math.max(1, Math.round((temporal.interval.end - temporal.interval.start) / MINUTE)) : undefined;
    const explanation = buildExplanation({
      zoneName: zone.name,
      temporalAvailable: temporal?.available,
      temporalMinutes,
      expectedFree: prediction.expectedFree,
      incomingLoad,
      stress,
      trafficAware: route.trafficAware,
      delayMinutes: route.delayMinutes,
      walkMinutes: route.walk,
      confidenceScore: evidence.score,
    });
    return [{ zone, route, prediction, evidence, stress, parts, cost, assigned: incomingLoad, temporal,
      reasons: explanation.reasons, summary: explanation.summary }];
  }).sort((a, b) => a.cost - b.cost || compareId(a.zone.id, b.zone.id));
}
export type Recommendation = ReturnType<typeof rank>[number];
