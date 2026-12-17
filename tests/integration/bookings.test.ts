import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { MINUTE, type InventoryPolicy } from '@lane/core';
import { createApp, RouteProvider } from '../../apps/server/src/app';
import { BookingService, bookingDefaults } from '../../apps/server/src/bookings';
import { ParkingService } from '../../apps/server/src/service';
import { MemoryStore } from '../../apps/server/src/store';
import { demoCandidates } from '@lane/simulator/scenarios/nagpur';

const garage = 'demo-garage';
const customer = randomUUID(), other = randomUUID();
const input = { zoneId: garage, minutes: 60, vehicle: 'car' as const };
let now: number;
let service: ParkingService;
let books: BookingService;
let api: ReturnType<typeof request>;
beforeEach(async () => {
  now = Date.UTC(2026, 4, 12, 5);
  service = new ParkingService(new MemoryStore(), new RouteProvider(), true, () => now);
  await service.seed();
  books = service.bookings;
  api = request(createApp({ sandbox: service, allowLocalSandboxAuth: true }));
});
const key = () => randomUUID();
async function hold(uid = customer, opts = input) { return books.hold(uid, key(), opts); }
async function confirmed(uid = customer, opts = input) {
  const reserved = await hold(uid, opts);
  return books.action(uid, key(), reserved.id, 'confirm', {});
}

describe('authoritative booking API', () => {
  it('holds, confirms, checks in, extends and completes with server timestamps', async () => {
    const booking = await confirmed();
    const arr = await books.action(customer, key(), booking.id, 'arrive', { notes: 'Near lift' });
    expect(arr.status).toBe('CHECKED_IN');
    expect(arr.checkedInAt).toBe(now);
    expect(arr.notes).toBe('Near lift');
    expect(await service.zones().then(items => items.find(zone => zone.id === garage)?.occupied)).toBe(1);
    await expect(service.checkOut(customer, key(), booking.id)).rejects.toMatchObject({ status: 409 });
    now += 12 * MINUTE;
    const extended = await books.action(customer, key(), booking.id, 'extend', { minutes: 30 });
    expect(extended.end - booking.end).toBe(30 * MINUTE);
    expect((await books.mine(customer, 10)).serverNow).toBe(now);
    await Promise.all([books.action(customer, key(), booking.id, 'depart', {}), books.action(customer, key(), booking.id, 'depart', {})]);
    expect((await books.mine(customer, 10)).history[0].status).toBe('COMPLETED');
    expect((await service.zones()).find(zone => zone.id === garage)?.occupied).toBe(0);
  });

  it('admits adjacent holds and serializes simultaneous requests for a specific slot', async () => {
    const slotId = garage + '-1';
    const results = await Promise.allSettled([books.hold(customer, key(), { ...input, slotId }), books.hold(other, key(), { ...input, slotId })]);
    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1);
    const winner = results[0].status === 'fulfilled' ? customer : other;
    const loser = winner === customer ? other : customer;
    const start = now + 60 * MINUTE;
    const adjacent = await books.hold(loser, key(), { ...input, startsAt: start, slotId });
    expect(adjacent.start).toBe(start);
    await expect(books.hold(loser, key(), { ...input, startsAt: start + MINUTE, slotId: garage + '-2' })).rejects.toMatchObject({ status: 409 });
  });

  it('ignores expired holds and no-shows before reconciliation, and releases cancellation immediately', async () => {
    const slotId = garage + '-1';
    const first = await books.hold(customer, key(), { ...input, slotId });
    now += 2 * MINUTE;
    const second = await books.hold(other, key(), { ...input, slotId });
    await expect(books.action(customer, key(), first.id, 'confirm', {})).rejects.toMatchObject({ status: 409 });
    await books.action(other, key(), second.id, 'confirm', {});
    now += 10 * MINUTE;
    const third = await books.hold(customer, key(), { ...input, slotId });
    await books.action(customer, key(), third.id, 'cancel', {});
    expect((await books.mine(other, 5)).history[0].status).toBe('NO_SHOW');
    expect((await books.hold(other, key(), { ...input, slotId })).slotId).toBe(slotId);
  });

  it('protects physical occupancy after expiration and rejects extension conflicts', async () => {
    const slotId = garage + '-1';
    const booking = await confirmed(customer, { ...input, slotId } as typeof input);
    await books.action(customer, key(), booking.id, 'arrive', {});
    await confirmed(other, { ...input, startsAt: booking.end, slotId } as typeof input);
    await expect(books.action(customer, key(), booking.id, 'extend', { minutes: 15 })).rejects.toMatchObject({ status: 409 });
    now = booking.end + MINUTE;
    await books.reconcile();
    expect((await books.mine(customer, 10)).active[0].status).toBe('OVERSTAY');
    expect((await service.zones()).find(zone => zone.id === garage)?.occupied).toBe(1);
    const quote = await books.quote(input);
    expect(quote.slots.map(slot => slot.id)).not.toContain(slotId);
    expect(quote.layout.find(slot => slot.id === slotId)?.status).toBe('OVERSTAY');
    await books.action(customer, key(), booking.id, 'depart', {});
    expect((await service.zones()).find(zone => zone.id === garage)?.occupied).toBe(0);
  });

  it('never reserves street parking and keeps booking actions owner-scoped', async () => {
    const token = randomUUID();
    await api.post('/api/sandbox/bookings').set('X-Lane-Demo', customer).send({ ...input, zoneId: 's1', key: token }).expect(404);
    const reply = await api.post('/api/sandbox/bookings').set('X-Lane-Demo', customer).send({ ...input, key: token }).expect(201);
    const retry = await api.post('/api/sandbox/bookings').set('X-Lane-Demo', customer).send({ ...input, key: token }).expect(201);
    expect(retry.body.id).toBe(reply.body.id);
    await api.post('/api/sandbox/bookings/' + reply.body.id).set('X-Lane-Demo', other).send({ action: 'cancel', key: key() }).expect(404);
    expect((await api.get('/api/sandbox/bookings').set('X-Lane-Demo', other)).body.history).toEqual([]);
    await api.get('/api/sandbox/admin/inventory').set('X-Lane-Demo', customer).expect(403);
    const live = request(createApp({ live: service, verify: async () => ({ uid: customer, admin: false, anonymous: true }) }));
    await live.post('/api/live/bookings').set('Authorization', 'Bearer fixture').send({ ...input, key: key() }).expect(401);
  });

  it('applies authorized zone capacity independent of legal road capacity', async () => {
    const { zone } = demoCandidates(now)[0];
    await service.saveZone('operator', { ...zone, id: 'managed-capacity', capacity: 4 });
    await service.survey('operator', 'managed-capacity', 0, now);
    const policy: InventoryPolicy = { ...bookingDefaults('managed-capacity'), enabled: true, authorizedCapacity: 1, authorizationRef: 'Emulated operator record' };
    await books.policy('operator', policy);
    const request = { ...input, zoneId: policy.id };
    const results = await Promise.allSettled([hold(customer, request), hold(other, request)]);
    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1);
  });
});
