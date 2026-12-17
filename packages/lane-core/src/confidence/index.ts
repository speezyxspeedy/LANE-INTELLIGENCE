import { clamp, MINUTE } from '../mathematics';
import { distance } from '../spatial';
import type { Evidence, Point } from '../types';

export function confidence(e: Evidence, now: number) {
  const age = e.verifiedAt > 0 ? Math.max(0, now - e.verifiedAt) / MINUTE : Infinity;
  const freshness = Math.exp(-Math.LN2 * age / 120);
  const score = (0.45 * freshness + 0.15 * clamp(e.independent / 4) + 0.15 * clamp(e.agreement)
    + 0.10 * clamp(e.gpsQuality) + 0.15 * clamp(e.reliability)) * (1 - 0.45 * clamp(e.unknownRisk));
  return { score: clamp(score), freshness, stale: age > 240 };
}

export function nearZone(location: Point & { accuracy: number }, center: Point, limit = 150) {
  return Number.isFinite(location.accuracy) && location.accuracy > 0 && location.accuracy <= 80
    && distance(location, center) + location.accuracy <= limit;
}
