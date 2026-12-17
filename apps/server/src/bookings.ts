import { createHash, randomUUID } from 'node:crypto';
import { availableSlots, blockingInterval, bookingStatus, distance, isPhysical, MINUTE, nearZone, operatingThrough, overlaps, safety, slotStatus, temporalCapacity,
  type BookingStatus, type Commitment, type Interval, type InventoryPolicy, type ParkingSlot, type Point, type VehicleType, type Zone } from '@lane/core';
import { HttpError } from './routes';
import type { Reader, Store, Writer } from './store';

export type InventoryZone = { id: string; zone: Zone; occupied: number; snapshot: { at: number; occupied: number }; revision: number };
export type BookingInput = { zoneId: string; startsAt?: number; minutes: number; vehicle: VehicleType; slotId?: string };
export type Reservation = Commitment & {
  zoneId: string; zoneName: string; userId: string; vehicle: VehicleType; confirmation: string;
  createdAt: number; updatedAt: number; location: Point; slotNumber?: string;
  checkedInAt: number | null; checkedOutAt: number | null; notes: string; open: boolean;
};
type User = { id: string; activeSession?: string };
type Locks = { id: string; revision: number };
type Action = 'confirm' | 'cancel' | 'arrive' | 'extend' | 'depart' | 'verify-arrival' | 'verify-departure';
type Operation = { id: string; scope: string; bookingId: string; outcome: Reservation; at: number };
type GeoFix = Point & { accuracy: number };
type Inventory = { record: InventoryZone; policy: InventoryPolicy; slots: ParkingSlot[]; bookings: Reservation[] };

export function bookingDefaults(id: string): InventoryPolicy {
  return { id, kind: 'capacity', enabled: false, authorizedCapacity: 0, authorizationRef: '', vehicles: ['car'],
    minMinutes: 15, maxMinutes: 240, defaultMinutes: 60, advanceMinutes: 0, holdMinutes: 2, graceMinutes: 10 };
}
const activeStatus = (state: BookingStatus) => ['HOLD', 'CONFIRMED', 'CHECKED_IN', 'OVERSTAY'].includes(state);
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const publicPolicy = ({ authorizationRef: _authority, ...policy }: InventoryPolicy) => policy;
const publicView = (booking: Reservation, now: number) => {
  const { userId: _uid, open: _open, ...data } = booking;
  return { ...data, status: bookingStatus(booking, now) };
};

export class BookingService {
  constructor(private store: Store, private sandbox: boolean, private clock = Date.now) {}

  async seed(record: InventoryZone) {
    if (!this.sandbox) return;
    await this.store.atomic(async tx => {
      if (await tx.get('inventoryPolicies', record.id)) return;
      tx.put('parkingZones', record);
      const policy: InventoryPolicy = { ...bookingDefaults(record.id), enabled: true, kind: 'individual',
        authorizedCapacity: 3, authorizationRef: 'Synthetic inventory for the isolated demonstration',
        vehicles: ['car', 'motorcycle'], advanceMinutes: 7 * 1440 };
      tx.put('inventoryPolicies', policy);
      for (let index = 1; index <= 3; index++) {
        tx.put<ParkingSlot>('parkingSlots', { id: record.id + '-' + index, zoneId: record.id, number: String(index),
          point: { lat: record.zone.center.lat, lng: record.zone.center.lng + (index - 2) * .00005 },
          vehicles: policy.vehicles, windows: record.zone.windows, accessible: index === 1, reservable: true,
          evidence: 'AVAILABLE', observedAt: this.clock() });
      }
      tx.put<Locks>('inventoryLocks', { id: record.id, revision: 1 });
    });
  }

  async publicCatalog() {
    const all = await this.store.list<InventoryPolicy>('inventoryPolicies', ['enabled', true]);
    return new Map(all.map(item => [item.id, publicPolicy(item)]));
  }

  private async inventory(reader: Reader, zoneId: string): Promise<Inventory> {
    const [record, policy, slots, bookings] = await Promise.all([
      reader.get<InventoryZone>('parkingZones', zoneId),
      reader.get<InventoryPolicy>('inventoryPolicies', zoneId),
      reader.list<ParkingSlot>('parkingSlots', ['zoneId', zoneId]),
      reader.activeReservations<Reservation>(zoneId),
    ]);
    if (!record || !policy) throw new HttpError(404, 'This parking zone offers street guidance only.');
    return { record, policy, slots, bookings };
  }

  private window(input: BookingInput, now: number, policy: InventoryPolicy): Interval {
    const start = Math.round(input.startsAt ?? now);
    if (input.minutes < policy.minMinutes || input.minutes > policy.maxMinutes) {
      throw new HttpError(400, 'Choose between ' + policy.minMinutes + ' and ' + policy.maxMinutes + ' minutes.');
    }
    if (start < now || start > now + policy.advanceMinutes * MINUTE) {
      throw new HttpError(400, policy.advanceMinutes ? 'Choose an arrival within the operator booking window.' : 'This facility accepts bookings starting now.');
    }
    return { start, end: start + Math.round(input.minutes) * MINUTE };
  }

  private evaluate(inv: Inventory, interval: Interval, vehicle: VehicleType, now: number, existing?: Reservation) {
    const { record, policy, slots, bookings } = inv;
    if (!policy.enabled || !policy.authorizationRef || policy.authorizedCapacity > record.zone.capacity
        || !policy.vehicles.includes(vehicle) || !safety(record.zone, interval.start).allowed
        || !operatingThrough(record.zone.windows, interval)) {
      return { available: 0, physicalFree: null, reservedPeak: 0, predictedFuture: 0, risk: 1, incoming: 0, slots: [] as ParkingSlot[] };
    }
    const unknownIndividual = slots.filter(slot => slot.evidence === 'OCCUPIED' || slot.evidence === 'UNKNOWN').length;
    const tracked = bookings.filter(item => isPhysical(bookingStatus(item, now))).length;
    const observed = record.snapshot.at > 0
      ? Math.max(record.occupied, policy.kind === 'individual' ? tracked + unknownIndividual : 0) : null;
    const capacity = temporalCapacity({ interval, now, capacity: policy.authorizedCapacity, observedOccupied: observed,
      commitments: bookings, excluding: existing?.id });
    const eligible = policy.kind === 'individual' ? availableSlots({ slots, interval, now, vehicle, commitments: bookings, excluding: existing?.id }) : [];
    const incoming = bookings.filter(item => item.id !== existing?.id
      && Math.abs((existing?.start ?? interval.start) - item.start) < 5 * MINUTE
      && ['HOLD', 'CONFIRMED'].includes(bookingStatus(item, now))).length;
    const headroom = policy.kind === 'individual' ? Math.min(capacity.available, eligible.length) : capacity.available;
    const available = incoming >= record.zone.incomingLimit && !(existing && isPhysical(bookingStatus(existing, now))) ? 0 : headroom;
    return { ...capacity, available, incoming, risk: Math.max(capacity.risk, available ? 1 / (1 + available) : 1), slots: eligible };
  }

  async quote(input: BookingInput) {
    const now = this.clock();
    const inv = await this.inventory(this.store, input.zoneId);
    const interval = this.window(input, now, inv.policy);
    const result = this.evaluate(inv, interval, input.vehicle, now);
    return { ...result, inventory: publicPolicy(inv.policy), interval, serverNow: now,
      layout: inv.policy.kind === 'individual' ? inv.slots.map(slot => ({ ...slot, status: slotStatus(slot, inv.bookings, now) })) : [] };
  }

  async recommendation(zoneId: string, vehicle: VehicleType, minutes: number, arrival: number) {
    try {
      const inv = await this.inventory(this.store, zoneId);
      const now = this.clock();
      const arrivalMs = Math.round(arrival);
      if (!inv.policy.enabled) return undefined;
      if (!inv.policy.advanceMinutes && arrivalMs - now >= inv.policy.graceMinutes * MINUTE) {
        return { interval: { start: now, end: arrivalMs + Math.round(minutes) * MINUTE }, available: 0, risk: 1, kind: inv.policy.kind };
      }
      // An immediate booking consumes inventory from now, including the drive.
      const startsAt = inv.policy.advanceMinutes ? Math.max(now, arrivalMs) : now;
      const travel = inv.policy.advanceMinutes ? 0 : Math.ceil(Math.max(0, arrivalMs - now) / MINUTE);
      const interval = this.window({ zoneId, startsAt, vehicle, minutes: minutes + travel }, now, inv.policy);
      const result = this.evaluate(inv, interval, vehicle, now);
      return { interval, available: result.available, risk: result.risk, kind: inv.policy.kind, incoming: result.incoming };
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      const arrivalMs = Math.round(arrival);
      return { interval: { start: arrivalMs, end: arrivalMs + Math.round(minutes) * MINUTE }, available: 0, risk: 1, kind: 'unavailable' as const };
    }
  }

  private async locked(tx: Writer, zoneId: string, uid: string) {
    const [inventory, lock, user] = await Promise.all([
      this.inventory(tx, zoneId), tx.get<Locks>('inventoryLocks', zoneId), tx.get<User>('users', uid),
    ]);
    return { inventory, lock: lock ?? { id: zoneId, revision: 0 }, user: user ?? { id: uid } };
  }

  private async once(uid: string, key: string, scope: string, run: (tx: Writer, now: number) => Promise<Reservation>) {
    const operationId = digest(uid + ':' + key);
    return this.store.atomic(async tx => {
      const saved = await tx.get<Operation>('reservationOperations', operationId);
      if (saved) {
        if (saved.scope !== scope) throw new HttpError(409, 'That request key was used for another booking action.');
        return publicView(saved.outcome, this.clock());
      }
      const now = this.clock();
      const record = await run(tx, now);
      tx.put<Operation>('reservationOperations', { id: operationId, scope, bookingId: record.id, outcome: record, at: now });
      return publicView(record, now);
    });
  }

  private persist(tx: Writer, record: Reservation, lock: Locks, now: number, action: string, actor: string) {
    const id = record.id;
    tx.put('parkingReservations', record);
    tx.put<Locks>('inventoryLocks', { ...lock, revision: lock.revision + 1 });
    tx.put('reservationUpdates', { id: record.userId, at: now, revision: lock.revision + 1, reservationId: id });
    tx.put('auditLogs', { id: randomUUID(), at: now, action: 'reservation-' + action, userId: actor, zoneId: record.zoneId, reservationId: id });
  }

  async hold(uid: string, key: string, input: BookingInput) {
    return this.once(uid, key, 'hold:' + input.zoneId, async (tx, now) => {
      const [{ inventory, lock, user }, mine] = await Promise.all([
        this.locked(tx, input.zoneId, uid), tx.activeReservations<Reservation>(undefined, uid),
      ]);
      const { record, policy } = inventory;
      const interval = this.window(input, now, policy);
      const ownsHold = mine.find(item => bookingStatus(item, now) === 'HOLD' && item.zoneId === input.zoneId
        && item.vehicle === input.vehicle && item.end - item.start === input.minutes * MINUTE
        && (input.startsAt === undefined || input.startsAt === item.start) && (!input.slotId || item.slotId === input.slotId));
      if (ownsHold) return ownsHold;
      if (mine.some(item => isPhysical(bookingStatus(item, now))
        || (blockingInterval(item, now) && overlaps(item, interval)))) {
        throw new HttpError(409, 'An existing booking overlaps this window.');
      }
      if (user.activeSession && interval.start <= now) throw new HttpError(409, 'End your active parking session before booking now.');
      const offer = this.evaluate(inventory, interval, input.vehicle, now);
      const slot = input.slotId ? offer.slots.find(item => item.id === input.slotId) : offer.slots[0];
      if (!offer.available || (policy.kind === 'individual' && !slot)) throw new HttpError(409, 'There is no compatible inventory left for the full booking window.');
      if (input.slotId && policy.kind !== 'individual') throw new HttpError(400, 'This facility books by capacity.');
      const id = randomUUID();
      const result: Reservation = {
        ...interval, id, zoneId: record.id, zoneName: record.zone.name, userId: uid, vehicle: input.vehicle,
        confirmation: id.replace(/-/g, '').slice(0, 12).toUpperCase(), status: 'HOLD', createdAt: now, updatedAt: now,
        holdUntil: Math.min(now + policy.holdMinutes * MINUTE, interval.end),
        graceUntil: Math.min(interval.start + policy.graceMinutes * MINUTE, interval.end),
        location: slot?.point ?? record.zone.center, checkedInAt: null, checkedOutAt: null, notes: '', open: true,
        ...(slot ? { slotId: slot.id, slotNumber: slot.number } : {}),
      };
      // The user write fences overlapping requests made across different facilities.
      tx.put('users', user);
      this.persist(tx, result, lock, now, 'hold', uid);
      return result;
    });
  }

  async action(uid: string, key: string, id: string, action: Action,
    body: { minutes?: number; location?: GeoFix; notes?: string }, operator = false) {
    return this.once(uid, key, action + ':' + id, async (tx, now) => {
      const previous = await tx.get<Reservation>('parkingReservations', id);
      if (!previous || (!operator && previous.userId !== uid)) throw new HttpError(404, 'Booking was not found.');
      const { inventory, lock, user } = await this.locked(tx, previous.zoneId, previous.userId);
      const { record, policy, bookings } = inventory;
      const status = bookingStatus(previous, now);
      const updated: Reservation = { ...previous, status, updatedAt: now };

      switch (action) {
        case 'confirm': {
          if (status === 'CONFIRMED' || isPhysical(status)) return previous;
          if (status !== 'HOLD' || now >= previous.graceUntil) throw new HttpError(409, 'The checkout hold has expired. Check availability again.');
          const interval = { start: Math.max(now, previous.start), end: previous.end };
          const offer = this.evaluate(inventory, interval, previous.vehicle, now, previous);
          if (!offer.available || (previous.slotId && !offer.slots.some(slot => slot.id === previous.slotId))) {
            throw new HttpError(409, 'The facility can no longer honor this booking window.');
          }
          updated.status = 'CONFIRMED';
          break;
        }
        case 'cancel':
          if (status === 'CANCELLED') return previous;
          if (status !== 'HOLD' && status !== 'CONFIRMED') throw new HttpError(409, 'Only a hold or unstarted booking can be cancelled.');
          updated.status = 'CANCELLED';
          break;
        case 'arrive':
        case 'verify-arrival': {
          if (isPhysical(status)) return previous;
          if (status !== 'CONFIRMED' || now < previous.start) throw new HttpError(409, 'Check in during your confirmed arrival window.');
          if (user.activeSession && user.activeSession !== id) throw new HttpError(409, 'End your active parking session first.');
          const slot = inventory.slots.find(item => item.id === previous.slotId);
          const location = body.location;
          if (!this.sandbox && !operator && (!location || !nearZone(location, previous.location))) {
            throw new HttpError(400, 'Confirm parking near your booked location with an accurate GPS fix, or ask the operator to verify arrival.');
          }
          if (!safety(record.zone, now).allowed || record.occupied >= record.zone.capacity
              || record.occupied >= policy.authorizedCapacity
              || (previous.slotId && slot?.evidence !== 'AVAILABLE')
              || bookings.some(item => item.id !== id && previous.slotId && item.slotId === previous.slotId && isPhysical(bookingStatus(item, now)))) {
            throw new HttpError(409, 'The booked inventory cannot be confirmed clear. Ask the parking operator for help.');
          }
          updated.status = 'CHECKED_IN';
          updated.checkedInAt = now;
          updated.notes = body.notes ?? '';
          const saved = location && distance(location, previous.location) <= 150 ? { lat: location.lat, lng: location.lng } : previous.location;
          updated.location = saved;
          this.occupancy(tx, record, previous.id, 'arrival', now);
          tx.put('parkingSessions', { id, userId: previous.userId, zoneId: previous.zoneId, zoneName: previous.zoneName,
            saved, checkedInAt: now, checkedOutAt: null, reservationId: id });
          tx.put('users', { ...user, activeSession: id });
          break;
        }
        case 'depart':
        case 'verify-departure': {
          if (status === 'COMPLETED') return previous;
          if (!isPhysical(status) || user.activeSession !== id || previous.checkedInAt === null) {
            throw new HttpError(409, 'An active parking session is required.');
          }
          updated.status = 'COMPLETED';
          updated.checkedOutAt = now;
          this.occupancy(tx, record, previous.id, 'departure', now);
          tx.put('parkingSessions', { id, userId: previous.userId, zoneId: previous.zoneId, zoneName: previous.zoneName,
            saved: previous.location, checkedInAt: previous.checkedInAt, checkedOutAt: now, reservationId: id });
          tx.put('users', { ...user, activeSession: '' });
          break;
        }
        case 'extend': {
          if (!isPhysical(status)) throw new HttpError(409, 'Only active parking can be extended.');
          const interval = { start: previous.end, end: previous.end + (body.minutes ?? 0) * MINUTE };
          if (interval.end <= now || interval.end - previous.start > policy.maxMinutes * MINUTE) {
            throw new HttpError(409, 'The requested extension exceeds the permitted parking window.');
          }
          const mine = await tx.activeReservations<Reservation>(undefined, previous.userId);
          if (mine.some(item => item.id !== id && blockingInterval(item, now) && overlaps(item, interval))) {
            throw new HttpError(409, 'You have another booking in the extension window.');
          }
          const inspected = { start: Math.max(now, interval.start), end: interval.end };
          const offer = this.evaluate(inventory, inspected, previous.vehicle, now, previous);
          if (!offer.available || (previous.slotId && !offer.slots.some(slot => slot.id === previous.slotId))) {
            throw new HttpError(409, 'This extension would conflict with another booking or parking restriction.');
          }
          updated.end = interval.end;
          updated.status = 'CHECKED_IN';
          break;
        }
      }
      updated.open = activeStatus(updated.status);
      this.persist(tx, updated, lock, now, action, uid);
      return updated;
    });
  }

  private occupancy(tx: Writer, record: InventoryZone, reservationId: string, kind: 'arrival' | 'departure', now: number) {
    const order = record.revision + 1;
    const delta = kind === 'arrival' ? 1 : -1;
    tx.put('parkingZones', { ...record, occupied: Math.min(record.zone.capacity, Math.max(0, record.occupied + delta)), revision: order });
    tx.put('occupancyEvents', { id: reservationId + '-' + kind, at: Math.max(now, record.snapshot.at + 1), zoneId: record.id, kind, order });
  }

  async mine(uid: string, limit: number, before?: number) {
    const now = this.clock();
    const [active, page] = await Promise.all([
      this.store.activeReservations<Reservation>(undefined, uid),
      this.store.reservationHistory<Reservation>(uid, limit + 1, before),
    ]);
    return { serverNow: now, active: active.filter(item => activeStatus(bookingStatus(item, now))).map(item => publicView(item, now)),
      history: page.slice(0, limit).map(item => publicView(item, now)), next: page.length > limit ? page[limit - 1]?.createdAt : null };
  }

  async reconcile() {
    const now = this.clock();
    const records = await this.store.activeReservations<Reservation>();
    const due = records.filter(item => bookingStatus(item, now) !== item.status);
    for (const list of Array.from({ length: Math.ceil(due.length / 20) }, (_, index) => due.slice(index * 20, index * 20 + 20))) {
      await Promise.all(list.map(item => this.store.atomic(async tx => {
        const [record, lock] = await Promise.all([tx.get<Reservation>('parkingReservations', item.id), tx.get<Locks>('inventoryLocks', item.zoneId)]);
        if (!record) return;
        const status = bookingStatus(record, now);
        if (record.status === status) return;
        this.persist(tx, { ...record, status, updatedAt: now, open: activeStatus(status) }, lock ?? { id: record.zoneId, revision: 0 }, now, status.toLowerCase(), 'system');
      })));
    }
    return due.length;
  }

  async operatorOverview() {
    const now = this.clock();
    const [policies, slots, reservations] = await Promise.all([
      this.store.list<InventoryPolicy>('inventoryPolicies'), this.store.list<ParkingSlot>('parkingSlots'),
      this.store.reservationHistory<Reservation>(undefined, 200),
    ]);
    return { policies, slots, serverNow: now,
      reservations: reservations.map(({ location: _point, notes: _notes, ...item }) => ({ ...item, status: bookingStatus(item, now) })) };
  }

  async policy(actor: string, policy: InventoryPolicy) {
    return this.store.atomic(async tx => {
      const [record, lock, bookings, previous, sessions, intents] = await Promise.all([
        tx.get<InventoryZone>('parkingZones', policy.id), tx.get<Locks>('inventoryLocks', policy.id),
        tx.activeReservations<Reservation>(policy.id), tx.get<InventoryPolicy>('inventoryPolicies', policy.id),
        tx.list<{ id: string; checkedOutAt: number | null }>('parkingSessions', ['zoneId', policy.id]),
        tx.list<{ id: string; status: string; expiresAt: number }>('parkingIntents', ['zoneId', policy.id]),
      ]);
      if (!record) throw new HttpError(404, 'Save the parking zone first.');
      if (policy.enabled && (!record.zone.approved || !policy.authorizationRef.trim() || !policy.authorizedCapacity
          || policy.authorizedCapacity > record.zone.capacity || !record.snapshot.at)) {
        throw new HttpError(400, 'An approved zone, physical survey and documented authorization within legal capacity are required.');
      }
      const now = this.clock();
      if (!previous && (sessions.some(item => item.checkedOutAt === null)
          || intents.some(item => ['CREATED','NAVIGATING'].includes(item.status) && item.expiresAt > now))) {
        throw new HttpError(409, 'Finish existing street sessions and navigation before enabling reservations.');
      }
      if (bookings.some(item => activeStatus(bookingStatus(item, now)))
          && (!policy.enabled || previous?.kind !== policy.kind || (previous?.authorizedCapacity ?? 0) > policy.authorizedCapacity
            || previous?.vehicles.some(vehicle => !policy.vehicles.includes(vehicle)))) {
        throw new HttpError(409, 'Resolve active reservations before reducing inventory permissions.');
      }
      tx.put('inventoryPolicies', policy);
      tx.put('inventoryLocks', { id: policy.id, revision: (lock?.revision ?? 0) + 1 });
      tx.put('parkingZones', { ...record, revision: record.revision + 1 });
      tx.put('auditLogs', { id: randomUUID(), at: now, userId: actor, action: 'inventory-policy', zoneId: policy.id });
      return publicPolicy(policy);
    });
  }

  async slot(actor: string, slot: ParkingSlot) {
    return this.store.atomic(async tx => {
      const [{ record, policy, slots, bookings }, lock, existing] = await Promise.all([
        this.inventory(tx, slot.zoneId), tx.get<Locks>('inventoryLocks', slot.zoneId), tx.get<ParkingSlot>('parkingSlots', slot.id),
      ]);
      if (policy.kind !== 'individual' || existing?.zoneId && existing.zoneId !== slot.zoneId
          || slots.some(item => item.id !== slot.id && item.number === slot.number) || distance(record.zone.center, slot.point) > 500) {
        throw new HttpError(400, 'Choose a unique slot within the authorized managed facility.');
      }
      const now = this.clock();
      if (bookings.some(item => item.slotId === slot.id && isPhysical(bookingStatus(item, now)))) {
        throw new HttpError(409, 'Reconcile the vehicle departure before changing an occupied slot.');
      }
      tx.put('parkingSlots', { ...slot, observedAt: now });
      tx.put('inventoryLocks', { id: slot.zoneId, revision: (lock?.revision ?? 0) + 1 });
      tx.put('parkingZones', { ...record, revision: record.revision + 1 });
      tx.put('auditLogs', { id: randomUUID(), at: now, userId: actor, action: 'parking-slot', zoneId: slot.zoneId });
      return { id: slot.id };
    });
  }
}
