import { z } from 'zod';
import { vehicleTypes } from '@lane/core';

export const id = z.string().regex(/^[A-Za-z0-9_-]{1,96}$/);
export const point = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
export const location = point.extend({ accuracy: z.number().positive().max(10000) });
export const requestKey = z.uuid();
export const vehicle = z.enum(vehicleTypes);
export const routingPreference = z.enum(['TRAFFIC_AWARE', 'TRAFFIC_AWARE_OPTIMAL']).default('TRAFFIC_AWARE');
export const routeMode = z.enum(['auto', 'baseline', 'google']).default('auto');
export const search = z.object({ origin: point, destination: point, radius: z.number().min(100).max(3500).default(1800),
  vehicle: vehicle.optional(), minutes: z.number().int().min(15).max(1440).optional(), routingPreference: routingPreference.optional(),
  routeMode: routeMode.optional() });
export const booking = z.object({ zoneId: id, vehicle, startsAt: z.number().int().positive().optional(),
  minutes: z.number().int().min(1).max(1440), slotId: id.optional() });
export const bookingAction = z.object({ key: requestKey, action: z.enum(['confirm', 'cancel', 'arrive', 'extend', 'depart']),
  minutes: z.number().int().min(1).max(240).optional(), location: location.optional(), notes: z.string().trim().max(280).optional() });
export const profile = z.object({
  name: z.string().trim().max(80),
  vehicle,
  reminders: z.boolean(),
  trackLocation: z.boolean(),
  voice: z.boolean(),
  language: z.enum(['en', 'hi', 'mr']).default('en'),
  privacy: z.object({ saveSearchHistory: z.boolean().default(true), foregroundOnlyAck: z.boolean().default(true) }).optional(),
  saved: z.array(z.object({
    name: z.string().trim().min(1).max(80),
    point,
    shortcut: z.enum(['home', 'work']).optional(),
  })).max(20),
});
export const profilePatch = profile.partial();
export const trafficAnalyze = z.object({
  origin: point,
  destination: point,
  routingPreference: routingPreference.optional(),
  zoneId: id.optional(),
  currentRoute: z.object({
    durationSeconds: z.number().nonnegative(),
    staticDurationSeconds: z.number().nonnegative().optional(),
    distanceMeters: z.number().nonnegative(),
    trafficAware: z.boolean(),
    fetchedAt: z.number().int().positive(),
    lastSwitchAt: z.number().int().nonnegative().optional(),
  }).optional(),
});
export const policy = z.object({ id, kind: z.enum(['individual', 'capacity']), enabled: z.boolean(),
  authorizedCapacity: z.number().int().min(0).max(500), authorizationRef: z.string().trim().max(300),
  vehicles: z.array(vehicle).min(1).max(3), minMinutes: z.number().int().min(1).max(1440),
  maxMinutes: z.number().int().min(1).max(1440), defaultMinutes: z.number().int().min(1).max(1440),
  advanceMinutes: z.number().int().min(0).max(30 * 1440), holdMinutes: z.number().int().min(1).max(15),
  graceMinutes: z.number().int().min(1).max(60),
}).refine(x => x.minMinutes <= x.defaultMinutes && x.defaultMinutes <= x.maxMinutes, { message: 'The default duration must be within the permitted range.' });
const windows = z.array(z.object({ days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  start: z.number().int().min(0).max(1439), end: z.number().int().min(0).max(1439) })).max(30);
export const slot = z.object({ id, zoneId: id, number: z.string().trim().min(1).max(24), point, vehicles: z.array(vehicle).min(1).max(3),
  windows: windows.min(1), accessible: z.boolean(), reservable: z.boolean(),
  evidence: z.enum(['AVAILABLE','OCCUPIED','UNAVAILABLE','OUT_OF_SERVICE','UNKNOWN']), observedAt: z.number().int().nonnegative().default(0) });
export const zoneSchema = z.object({
  id, name: z.string().trim().min(2).max(100), center: point, polygon: z.array(point).min(3).max(80), capacity: z.number().int().min(0).max(500),
  approved: z.boolean(), verifiedAt: z.number().int().nonnegative(), roadWidth: z.number().nonnegative().max(100),
  parkedWidth: z.number().nonnegative().max(100), minPassage: z.number().nonnegative().max(100),
  incomingLimit: z.number().int().min(0).max(500), side: z.enum(['left', 'right', 'both']), direction: z.enum(['one-way', 'two-way']),
  access: z.enum(['clear', 'blocked', 'emergency', 'unsafe', 'prohibited']),
  windows,
  segments: z.array(id).max(20), fee: z.number().nonnegative().max(10000),
  restrictions: z.string().max(500), verifiedNotes: z.string().max(1000),
});
export const rates = z.array(z.object({ hour: z.number().int().min(0).max(23), external: z.number().int().nonnegative(),
  departures: z.number().int().nonnegative(), minutes: z.number().positive().max(1440) })).max(168);
export const weightsSchema = z.object({ walk: z.number().min(0).max(20), risk: z.number().min(0).max(60),
  stress: z.number().min(0).max(60), uncertainty: z.number().min(0).max(60), fee: z.number().min(0).max(60),
  temporal: z.number().min(0).max(60).optional(), demand: z.number().min(0).max(60).optional() });
