import { distance, safety, type Candidate, type Point } from '@lane/core';
export function baseline(method: string, candidates: Candidate[], destination: Point, now: number) {
  const available = candidates.filter(c => c.occupied < c.zone.capacity && safety(c.zone, now + c.route.drive * 60_000).allowed);
  if (method === 'nearest') available.sort((a, b) => distance(a.zone.center, destination) - distance(b.zone.center, destination));
  if (method === 'fastest') available.sort((a, b) => a.route.drive - b.route.drive);
  return available;
}
