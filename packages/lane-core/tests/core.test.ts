import { describe, expect, it } from 'vitest';
import { active, confidence, distance, estimateOccupancy, greedyBatch, LocalGrid, MINUTE, nearZone, optimalBatch, predict, rank, safety, type Demand } from '../src';
import { demoCandidates, nagpur } from '../../../simulator/scenarios/nagpur';

const now = Date.UTC(2026, 4, 12, 10);
describe('LANE mathematical invariants', () => {
  it('replays distinct events only after the correct survey', () => {
    const events = [
      { id: 'a', at: 1, kind: 'arrival' }, { id: 'b', at: 3, kind: 'departure' },
      { id: 'b', at: 3, kind: 'departure' }, { id: 'c', at: 20, kind: 'arrival' },
    ] as const;
    expect(estimateOccupancy(4, { occupied: 3, at: 2 }, events, 10)).toEqual({ occupied: 2, free: 2, applied: 1, observationAt: 2 });
    expect(estimateOccupancy(0, { occupied: 12, at: 0 }, events, 10).free).toBe(0);
    expect(estimateOccupancy(4, { occupied: -1, at: 2 }, events, 10).occupied).toBe(0);
    expect(estimateOccupancy(2, { occupied: 99, at: 0 }, [], 1).occupied).toBe(2);
  });
  it('handles cold start, very large demand and invalid evidence', () => {
    const input = { capacity: 6, occupied: 2, etaMinutes: 8, now, history: [], incoming: 0, confidence: 1 };
    expect(predict(input).expectedFree).toBe(4);
    expect(predict({ ...input, incoming: 1e9 }).expectedFree).toBe(0);
    expect(predict({ ...input, capacity: -1 }).risk).toBe(1);
    expect(predict({ ...input, confidence: NaN }).confidence).toBe(0);
    const evidence = confidence({ verifiedAt: -1, independent: 99, agreement: NaN, gpsQuality: Infinity, reliability: 2, unknownRisk: -2 }, now);
    expect(evidence.stale).toBe(true);
    expect(evidence.score).toBeGreaterThanOrEqual(0);
    expect(evidence.score).toBeLessThanOrEqual(1);
  });
  it('rejects unsafe, incomplete, blocked and out-of-hour parking', () => {
    const { zone } = demoCandidates(now)[0];
    expect(safety(zone, now).allowed).toBe(true);
    expect(safety({ ...zone, roadWidth: 5 }, now).allowed).toBe(false);
    expect(safety({ ...zone, minPassage: NaN }, now).allowed).toBe(false);
    expect(safety({ ...zone, access: 'emergency' }, now).allowed).toBe(false);
    expect(safety({ ...zone, windows: [{ days: [2], start: 900, end: 920 }] }, now).allowed).toBe(false);
    expect(safety({ ...zone, windows: [{ days: [1], start: 1300, end: 180 }] }, Date.UTC(2026, 4, 11, 20)).allowed).toBe(true);
  });
  it('accounts for incoming tokens and ignores expired demand', () => {
    const c = demoCandidates(now)[0];
    c.occupied = c.zone.capacity - 1;
    const token: Demand = { id: 'a', zoneId: c.zone.id, userId: 'u', status: 'NAVIGATING', createdAt: now, eta: now + MINUTE, expiresAt: now + 10 * MINUTE };
    expect(rank([c], [token], now)).toHaveLength(0);
    expect(active(token, token.expiresAt)).toBe(false);
    expect(rank([c], [token], token.expiresAt)).toHaveLength(1);
    expect(rank([{ ...c, occupied: c.zone.capacity }], [], now)).toHaveLength(0);
  });
  it('prunes spatial candidates and handles proximity uncertainty', () => {
    const places = demoCandidates(now).map(c => c.zone);
    const radius = 700;
    expect(new LocalGrid(places).within(nagpur, radius).map(x => x.id).sort()).toEqual(places.filter(x => distance(nagpur, x.center) <= radius).map(x => x.id).sort());
    expect(nearZone({ ...nagpur, accuracy: 25 }, nagpur)).toBe(true);
    expect(nearZone({ ...nagpur, accuracy: 100 }, nagpur)).toBe(false);
  });
  it('reroutes residual flow to avoid greedy rejection', () => {
    const requests = [{ id: 'first', options: [{ zoneId: 'A', cost: 1 }, { zoneId: 'B', cost: 3 }] },
      { id: 'second', options: [{ zoneId: 'A', cost: 2 }] }];
    expect(greedyBatch(requests, { A: 1, B: 1 })).toHaveLength(1);
    expect(optimalBatch(requests, { A: 1, B: 1 })).toEqual([
      { driverId: 'first', zoneId: 'B', cost: 3 }, { driverId: 'second', zoneId: 'A', cost: 2 },
    ]);
  });
});
