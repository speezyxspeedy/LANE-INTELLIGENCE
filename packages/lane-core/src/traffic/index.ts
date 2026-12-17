import { clamp, MINUTE, nonnegative } from '../mathematics';
import { distance } from '../spatial';
import type { Point, TrafficAnalysis, TrafficExposure, TrafficSpeedCategory, TrafficSpeedInterval, Zone } from '../types';

export type TrafficRouteInput = {
  durationSeconds: number;
  staticDurationSeconds?: number;
  distanceMeters: number;
  trafficAware: boolean;
  provider: string;
  fetchedAt: number;
  path?: readonly Point[];
  intervals?: readonly TrafficSpeedInterval[];
  isFallback?: boolean;
};

export type RerouteHysteresisOptions = {
  minSavingsSeconds?: number;
  minSavingsRatio?: number;
  cooldownMs?: number;
  freshnessLimitMs?: number;
};

export const DEFAULT_TRAFFIC_FRESHNESS_MS = 5 * MINUTE;

function cumulativeDistances(path: readonly Point[]) {
  const cumulative = [0];
  for (let i = 1; i < path.length; i++) {
    cumulative.push(cumulative[i - 1] + distance(path[i - 1], path[i]));
  }
  return cumulative;
}

function emptyExposure(totalMeters: number): TrafficExposure {
  return {
    normalMeters: 0,
    slowMeters: 0,
    jamMeters: 0,
    unknownMeters: totalMeters,
    normalRatio: 0,
    slowRatio: 0,
    jamRatio: 0,
    unknownRatio: totalMeters > 0 ? 1 : 0,
  };
}

/**
 * LANE-TRAFFIC: Analyzes normalized route traffic metrics without depending on any map renderer or HTTP client.
 * DelayIndex is a delay-based indicator (not a physical vehicle density measurement).
 */
export function analyzeTraffic(input: TrafficRouteInput, now: number, freshnessLimitMs = DEFAULT_TRAFFIC_FRESHNESS_MS): TrafficAnalysis {
  const durationSeconds = nonnegative(input.durationSeconds);
  const rawStatic = input.staticDurationSeconds !== undefined && Number.isFinite(input.staticDurationSeconds) && input.staticDurationSeconds > 0
    ? input.staticDurationSeconds
    : durationSeconds;
  const staticDurationSeconds = nonnegative(rawStatic);
  const totalMeters = nonnegative(input.distanceMeters);
  const fetchedAt = Number.isFinite(input.fetchedAt) ? input.fetchedAt : now;
  const ageMs = Math.max(0, now - fetchedAt);
  const trafficAware = Boolean(input.trafficAware) && durationSeconds > 0;
  const isFallback = Boolean(input.isFallback) || !trafficAware;
  const fresh = trafficAware && ageMs <= Math.max(1000, freshnessLimitMs);

  const trafficDelaySeconds = trafficAware ? Math.max(0, durationSeconds - staticDurationSeconds) : 0;
  const trafficDelayMinutes = trafficDelaySeconds / 60;
  const delayIndex = trafficAware ? clamp(trafficDelaySeconds / Math.max(durationSeconds, 1), 0, 1) : 0;

  const path = input.path ?? [];
  const cumulative = path.length >= 2 ? cumulativeDistances(path) : [];
  const pathTotal = cumulative.at(-1) ?? 0;
  const scale = pathTotal > 0 && totalMeters > 0 ? totalMeters / pathTotal : 1;

  const segments: { startIndex: number; endIndex: number; speed: TrafficSpeedCategory; meters: number }[] = [];
  let normalMeters = 0;
  let slowMeters = 0;
  let jamMeters = 0;
  let knownMeters = 0;
  let explicitUnknownMeters = 0;

  if (trafficAware && input.intervals?.length) {
    const pointSpan = Math.max(1, path.length - 1);
    for (const interval of input.intervals) {
      const startIndex = Math.max(0, Math.floor(interval.startIndex));
      const endIndex = Math.max(startIndex, Math.floor(interval.endIndex));
      let segMeters = 0;
      if (interval.meters !== undefined && Number.isFinite(interval.meters) && interval.meters >= 0) {
        segMeters = interval.meters;
      } else if (cumulative.length > endIndex) {
        segMeters = Math.max(0, (cumulative[endIndex] - cumulative[startIndex]) * scale);
      } else if (totalMeters > 0) {
        segMeters = totalMeters * clamp((endIndex - startIndex) / pointSpan, 0, 1);
      }
      const speed: TrafficSpeedCategory = interval.speed === 'NORMAL' || interval.speed === 'SLOW' || interval.speed === 'TRAFFIC_JAM'
        ? interval.speed
        : 'UNKNOWN';
      segments.push({ startIndex, endIndex, speed, meters: segMeters });
      if (speed === 'NORMAL') { normalMeters += segMeters; knownMeters += segMeters; }
      else if (speed === 'SLOW') { slowMeters += segMeters; knownMeters += segMeters; }
      else if (speed === 'TRAFFIC_JAM') { jamMeters += segMeters; knownMeters += segMeters; }
      else explicitUnknownMeters += segMeters;
    }
  }

  const denominator = Math.max(totalMeters, knownMeters + explicitUnknownMeters);
  const unknownMeters = trafficAware
    ? Math.max(explicitUnknownMeters, Math.max(0, denominator - knownMeters))
    : totalMeters;

  const exposure: TrafficExposure = denominator > 0 ? {
    normalMeters,
    slowMeters,
    jamMeters,
    unknownMeters,
    normalRatio: clamp(normalMeters / denominator),
    slowRatio: clamp(slowMeters / denominator),
    jamRatio: clamp(jamMeters / denominator),
    unknownRatio: clamp(unknownMeters / denominator),
  } : emptyExposure(0);

  const coverageStatus: TrafficAnalysis['coverageStatus'] = !trafficAware
    ? 'UNAVAILABLE'
    : knownMeters > 0
      ? (exposure.unknownRatio > 0.35 ? 'PARTIAL' : 'LIVE')
      : 'PARTIAL';

  let condition: TrafficAnalysis['condition'] = 'UNKNOWN';
  if (trafficAware) {
    if (delayIndex >= 0.25 || exposure.jamRatio >= 0.2) condition = 'CONGESTED';
    else if (delayIndex >= 0.08 || exposure.slowRatio >= 0.25 || exposure.jamRatio > 0) condition = 'SLOW';
    else condition = 'NORMAL';
  }

  return {
    trafficAware,
    provider: input.provider,
    isFallback,
    fetchedAt,
    ageMs,
    fresh,
    coverageStatus,
    durationSeconds,
    staticDurationSeconds,
    trafficDelaySeconds,
    trafficDelayMinutes,
    delayIndex,
    condition,
    exposure,
    segments,
  };
}

/**
 * Compares the primary route against candidate alternatives and computes travel-time differences.
 */
export function compareTrafficRoutes(primary: TrafficAnalysis, alternatives: readonly TrafficAnalysis[]) {
  if (!alternatives.length) {
    return {
      bestAlternativeIndex: null as number | null,
      bestAlternative: null as TrafficAnalysis | null,
      timeDifferenceSeconds: 0,
      timeDifferenceMinutes: 0,
      delayDifferenceSeconds: 0,
    };
  }
  let bestIndex = 0;
  for (let i = 1; i < alternatives.length; i++) {
    if (alternatives[i].durationSeconds < alternatives[bestIndex].durationSeconds) bestIndex = i;
  }
  const best = alternatives[bestIndex];
  const timeDifferenceSeconds = primary.durationSeconds - best.durationSeconds;
  return {
    bestAlternativeIndex: bestIndex,
    bestAlternative: best,
    timeDifferenceSeconds,
    timeDifferenceMinutes: timeDifferenceSeconds / 60,
    delayDifferenceSeconds: primary.trafficDelaySeconds - best.trafficDelaySeconds,
  };
}

/**
 * Evaluates whether switching from the current active route to an alternative exceeds hysteresis thresholds.
 */
export function evaluateRerouteDecision(
  currentRoute: TrafficAnalysis,
  candidateRoute: TrafficAnalysis,
  lastSwitchAt: number,
  now: number,
  options: RerouteHysteresisOptions = {},
) {
  const minSavingsSeconds = options.minSavingsSeconds ?? 120;
  const minSavingsRatio = options.minSavingsRatio ?? 0.10;
  const cooldownMs = options.cooldownMs ?? 90_000;
  const freshnessLimitMs = options.freshnessLimitMs ?? DEFAULT_TRAFFIC_FRESHNESS_MS;

  if (!candidateRoute.trafficAware || now - candidateRoute.fetchedAt > freshnessLimitMs) {
    return { shouldSwitch: false, savingsSeconds: 0, savingsRatio: 0, reason: 'Candidate traffic data is unavailable or stale.' };
  }
  if (now - lastSwitchAt < cooldownMs) {
    return { shouldSwitch: false, savingsSeconds: 0, savingsRatio: 0, reason: 'Route-switch cooldown active to prevent oscillation.' };
  }
  const savingsSeconds = currentRoute.durationSeconds - candidateRoute.durationSeconds;
  const savingsRatio = currentRoute.durationSeconds > 0 ? savingsSeconds / currentRoute.durationSeconds : 0;
  if (savingsSeconds < minSavingsSeconds || savingsRatio < minSavingsRatio) {
    return {
      shouldSwitch: false,
      savingsSeconds,
      savingsRatio,
      reason: 'Time savings below hysteresis threshold.',
    };
  }
  return {
    shouldSwitch: true,
    savingsSeconds,
    savingsRatio,
    reason: `Alternative saves ${Math.round(savingsSeconds / 60)} min (${Math.round(savingsRatio * 100)}%) with live traffic.`,
  };
}

/**
 * Combines route traffic pressure with local zone access and incoming platform vehicle load.
 */
export function assessParkingTrafficImpact(zone: Zone, routeTraffic: TrafficAnalysis, incomingVehicles: number) {
  const incomingPressure = zone.incomingLimit > 0 ? clamp(incomingVehicles / zone.incomingLimit) : 1;
  const delayFactor = routeTraffic.trafficAware ? routeTraffic.delayIndex : 0;
  const passageRatio = zone.roadWidth > zone.parkedWidth
    ? clamp(zone.minPassage / (zone.roadWidth - zone.parkedWidth))
    : 1;
  const accessRisk = clamp(0.45 * delayFactor + 0.35 * incomingPressure + 0.2 * passageRatio);
  return {
    accessRisk,
    incomingPressure,
    delayIndex: delayFactor,
    congestedApproach: routeTraffic.condition === 'CONGESTED' || delayFactor >= 0.25,
  };
}
