import { describe, expect, it } from 'vitest';
import { availableSlots, blockingInterval, bookingStatus, MINUTE, operatingThrough, overlaps, temporalCapacity, type Commitment, type ParkingSlot } from '../src';
const now = Date.UTC(2026, 4, 12, 5);
const booking = (id: string, start: number, end: number, status: Commitment['status'] = 'CONFIRMED'): Commitment =>
  ({ id, start: now + start * MINUTE, end: now + end * MINUTE, status, holdUntil: now + 2 * MINUTE, graceUntil: now + (start + 10) * MINUTE });
const interval = { start: now + MINUTE * 20, end: now + MINUTE * 80 };

describe('temporal allocation', () => {
  it('uses half-open overlap and peak concurrency through the whole interval', () => {
    const left = booking('a', 0, 45), right = booking('b', 45, 100);
    expect(overlaps(left, right)).toBe(false);
    expect(overlaps(left, interval)).toBe(true);
    const result = temporalCapacity({ interval, now, capacity: 2, observedOccupied: 0, commitments: [left, right] });
    expect(result.reservedPeak).toBe(1);
    expect(result.available).toBe(1);
  });
  it('separates physical occupancy and reserved capacity without double counting', () => {
    const checkout = booking('a', -10, 30, 'CHECKED_IN');
    const result = temporalCapacity({ interval, now, capacity: 3, observedOccupied: 2, commitments: [checkout] });
    expect(result.physicalFree).toBe(1);
    expect(result.untracked).toBe(1);
    expect(result.available).toBe(1);
    expect(temporalCapacity({ interval, now, capacity: 3, observedOccupied: null, commitments: [] }).available).toBe(0);
  });
  it('expires holds and no-shows but keeps overstaying vehicles physically committed', () => {
    expect(bookingStatus(booking('a', 0, 60, 'HOLD'), now + 2 * MINUTE)).toBe('EXPIRED');
    expect(bookingStatus(booking('b', 0, 60), now + 10 * MINUTE)).toBe('NO_SHOW');
    expect(blockingInterval(booking('c', -30, 0, 'CHECKED_IN'), now)?.end).toBe(Infinity);
  });
  it('requires continuous operating hours including across midnight', () => {
    const night = { start: Date.UTC(2026, 4, 12, 18, 15), end: Date.UTC(2026, 4, 12, 19, 30) };
    expect(operatingThrough([{ days: [2], start: 1320, end: 120 }], night)).toBe(true);
    expect(operatingThrough([{ days: [2], start: 1320, end: 0 }, { days: [3], start: 15, end: 120 }], night)).toBe(false);
    expect(operatingThrough([{ days: [2], start: 1320, end: 0 }, { days: [3], start: 0, end: 120 }], night)).toBe(true);
  });
  it('excludes unknown, incompatible, unobserved and occupied spaces', () => {
    const slot: ParkingSlot = { id: 's', zoneId: 'z', number: '1', point: { lat: 21, lng: 79 }, vehicles: ['car'],
      accessible: false, windows: [{ days: [2], start: 0, end: 0 }], reservable: true, observedAt: now, evidence: 'AVAILABLE' };
    const blocked = { ...booking('a', -30, 0, 'CHECKED_IN'), slotId: slot.id };
    const common = { now, interval, vehicle: 'car' as const, commitments: [blocked] };
    expect(availableSlots({ ...common, slots: [slot] })).toHaveLength(0);
    expect(availableSlots({ ...common, slots: [slot], excluding: blocked.id })).toHaveLength(1);
    expect(availableSlots({ ...common, slots: [{ ...slot, evidence: 'UNKNOWN' }], excluding: blocked.id })).toHaveLength(0);
    expect(availableSlots({ ...common, slots: [slot], vehicle: 'van', excluding: blocked.id })).toHaveLength(0);
  });
});
