import { capacityOf, clamp, compareId } from '../mathematics';
import type { OccupancyEvent, Snapshot } from '../types';

export function estimateOccupancy(capacity: number, snapshot: Snapshot, events: readonly OccupancyEvent[], now: number) {
  const total = capacityOf(capacity);
  const seen = new Set<string>();
  let occupied = clamp(Math.round(snapshot.occupied), 0, total);
  const ordered = events.filter(event => event.at > snapshot.at && event.at <= now)
    .slice().sort((a, b) => a.at - b.at || (a.order ?? 0) - (b.order ?? 0) || compareId(a.id, b.id) || compareId(a.kind, b.kind));
  for (const event of ordered) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    occupied = clamp(occupied + (event.kind === 'arrival' ? 1 : -1), 0, total);
  }
  return { occupied, free: total - occupied, applied: seen.size, observationAt: snapshot.at };
}
