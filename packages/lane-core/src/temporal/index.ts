import { cityTime, MINUTE } from '../mathematics';
import type { Point, Window } from '../types';

export const vehicleTypes = ['car', 'motorcycle', 'van'] as const;
export type VehicleType = typeof vehicleTypes[number];
export type Interval = { start: number; end: number };
export type BookingStatus = 'HOLD' | 'CONFIRMED' | 'CHECKED_IN' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW' | 'EXPIRED' | 'OVERSTAY';
export type OccupancyEvidence = 'AVAILABLE' | 'OCCUPIED' | 'UNAVAILABLE' | 'OUT_OF_SERVICE' | 'UNKNOWN';
export type ParkingSlot = {
  id: string; zoneId: string; number: string; point: Point; vehicles: VehicleType[]; windows: Window[];
  accessible: boolean; reservable: boolean; evidence: OccupancyEvidence; observedAt: number;
};
export type InventoryPolicy = {
  id: string; kind: 'individual' | 'capacity'; enabled: boolean; authorizedCapacity: number;
  authorizationRef: string; vehicles: VehicleType[]; minMinutes: number; maxMinutes: number; defaultMinutes: number;
  advanceMinutes: number; holdMinutes: number; graceMinutes: number;
};
export type Commitment = Interval & {
  id: string; status: BookingStatus; holdUntil: number; graceUntil: number; slotId?: string;
};
export const overlaps = (a: Interval, b: Interval) => a.start < b.end && b.start < a.end;
export const validInterval = (interval: Interval) => Number.isSafeInteger(interval.start) && Number.isSafeInteger(interval.end) && interval.start < interval.end;

export function bookingStatus(booking: Commitment, now: number): BookingStatus {
  if (booking.status === 'HOLD' && (now >= booking.holdUntil || now >= booking.end)) return 'EXPIRED';
  if (booking.status === 'CONFIRMED' && now >= Math.min(booking.graceUntil, booking.end)) return 'NO_SHOW';
  if (booking.status === 'CHECKED_IN' && now >= booking.end) return 'OVERSTAY';
  return booking.status;
}

export function isPhysical(status: BookingStatus) {
  return status === 'CHECKED_IN' || status === 'OVERSTAY';
}

export function blockingInterval(booking: Commitment, now: number): Interval | undefined {
  const status = bookingStatus(booking, now);
  if (status === 'OVERSTAY') return { start: booking.start, end: Infinity };
  if (status === 'HOLD' || status === 'CONFIRMED' || status === 'CHECKED_IN') return { start: booking.start, end: booking.end };
  return undefined;
}

// Covers the entire interval and permits adjacent windows to form continuous coverage.
export function operatingThrough(windows: readonly Window[], interval: Interval) {
  if (!validInterval(interval) || !windows.length) return false;
  const localStart = cityTime(interval.start).getTime();
  const localEnd = cityTime(interval.end).getTime();
  const day = 1440 * MINUTE;
  if (localEnd - localStart > 14 * day) return false;
  const ranges: Interval[] = [];
  for (let midnight = Math.floor(localStart / day) * day - day; midnight < localEnd; midnight += day) {
    const weekday = new Date(midnight).getUTCDay();
    for (const w of windows) {
      if (!w.days.includes(weekday) || ![w.start, w.end].every(n => Number.isInteger(n) && n >= 0 && n < 1440)) continue;
      const start = w.start === w.end ? midnight : midnight + w.start * MINUTE;
      const end = midnight + (w.start === w.end ? 1440 : w.end + (w.end < w.start ? 1440 : 0)) * MINUTE;
      ranges.push({ start, end });
    }
  }
  let covered = localStart;
  for (const range of ranges.sort((a, b) => a.start - b.start)) {
    if (range.start > covered) break;
    covered = Math.max(covered, range.end);
    if (covered >= localEnd) return true;
  }
  return false;
}

export function temporalCapacity(input: {
  interval: Interval; now: number; capacity: number; observedOccupied: number | null;
  commitments: readonly Commitment[]; excluding?: string;
}) {
  const { interval, now, commitments } = input;
  const capacity = Number.isFinite(input.capacity) ? Math.max(0, Math.floor(input.capacity)) : 0;
  const observed = input.observedOccupied !== null && Number.isFinite(input.observedOccupied)
    ? Math.max(0, Math.ceil(input.observedOccupied)) : null;
  const physical = commitments.filter(item => isPhysical(bookingStatus(item, now))).length;
  const untracked = observed === null ? capacity : Math.max(0, observed - physical);
  const points: { at: number; delta: number }[] = [];
  if (validInterval(interval)) {
    for (const item of commitments) {
      if (item.id === input.excluding) continue;
      const blocking = blockingInterval(item, now);
      if (!blocking || !overlaps(interval, blocking)) continue;
      points.push({ at: Math.max(blocking.start, interval.start), delta: 1 },
        { at: Math.min(blocking.end, interval.end), delta: -1 });
    }
  }
  let reservedPeak = 0, concurrent = 0;
  for (const point of points.sort((a, b) => a.at - b.at || a.delta - b.delta)) {
    concurrent += point.delta;
    reservedPeak = Math.max(reservedPeak, concurrent);
  }
  const available = validInterval(interval) ? Math.max(0, capacity - untracked - reservedPeak) : 0;
  return {
    physicalFree: observed === null ? null : Math.max(0, capacity - Math.max(observed, physical)),
    reservedPeak, untracked, available, predictedFuture: available,
    risk: capacity ? Math.min(1, (untracked + reservedPeak) / capacity) : 1,
  };
}

export function availableSlots(input: {
  slots: readonly ParkingSlot[]; interval: Interval; now: number; vehicle: VehicleType;
  commitments: readonly Commitment[]; excluding?: string;
}) {
  if (!validInterval(input.interval)) return [];
  const blocked = new Set<string>();
  for (const item of input.commitments) {
    const interval = blockingInterval(item, input.now);
    if (item.id !== input.excluding && item.slotId && interval && overlaps(input.interval, interval)) blocked.add(item.slotId);
  }
  return input.slots.filter(slot => slot.reservable && slot.evidence === 'AVAILABLE' && slot.observedAt > 0
    && slot.vehicles.includes(input.vehicle) && operatingThrough(slot.windows, input.interval) && !blocked.has(slot.id));
}

export function slotStatus(slot: ParkingSlot, commitments: readonly Commitment[], now: number) {
  const statuses = commitments.filter(item => item.slotId === slot.id && item.start <= now)
    .filter(item => {
      const interval = blockingInterval(item, now);
      return interval && interval.end > now;
    }).map(item => bookingStatus(item, now));
  if (statuses.includes('OVERSTAY')) return 'OVERSTAY';
  if (statuses.includes('CHECKED_IN')) return 'OCCUPIED';
  if (slot.evidence !== 'AVAILABLE') return slot.evidence;
  if (statuses.includes('CONFIRMED')) return 'RESERVED';
  if (statuses.includes('HOLD')) return 'TEMPORARILY_HELD';
  return 'AVAILABLE';
}
