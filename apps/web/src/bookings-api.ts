import type { BookingStatus, InventoryPolicy, ParkingSlot, Point, VehicleType } from '@lane/core';
import { api, firebaseConfigured, type Mode } from './api';
import type { Language } from './i18n';

export type PublicInventory = Omit<InventoryPolicy, 'authorizationRef'>;
export type Booking = {
  id: string; zoneId: string; zoneName: string; vehicle: VehicleType; status: BookingStatus;
  confirmation: string; createdAt: number; start: number; end: number; holdUntil: number; graceUntil: number;
  location: Point; slotId?: string; slotNumber?: string; checkedInAt: number | null; checkedOutAt: number | null; notes: string;
};
export type BookingInput = { zoneId: string; vehicle: VehicleType; minutes: number; startsAt?: number; slotId?: string };
export type Quote = {
  available: number;
  physicalFree: number | null;
  reservedPeak: number;
  risk: number;
  interval: { start: number; end: number };
  inventory: PublicInventory;
  serverNow: number;
  slots: ParkingSlot[];
  layout: (ParkingSlot & { status: string })[];
};
export type BookingPage = { active: Booking[]; history: Booking[]; next: number | null; serverNow: number };
export type BookingAction = 'confirm' | 'cancel' | 'arrive' | 'extend' | 'depart';
export type Profile = {
  name: string;
  vehicle: VehicleType;
  reminders: boolean;
  trackLocation: boolean;
  voice: boolean;
  language?: Language;
  privacy?: { saveSearchHistory: boolean; foregroundOnlyAck: boolean };
  saved: { name: string; point: Point; shortcut?: 'home' | 'work' }[];
};
export const defaultProfile: Profile = {
  name: '',
  vehicle: 'car',
  reminders: true,
  trackLocation: false,
  voice: false,
  language: 'en',
  privacy: { saveSearchHistory: true, foregroundOnlyAck: true },
  saved: [],
};

export async function listenBookings(mode: Mode, update: () => void) {
  if (!firebaseConfigured) return undefined;
  return (await import('./firebase-client')).listenBookings(mode, update);
}
export const getBookings = (mode: Mode, before?: number) => api<BookingPage>(mode, '/bookings' + (before ? '?before=' + before : ''));
export const bookingActive = (item: Booking) => ['HOLD', 'CONFIRMED', 'CHECKED_IN', 'OVERSTAY'].includes(item.status);
export const physical = (item: Booking) => item.status === 'CHECKED_IN' || item.status === 'OVERSTAY';
export const bookingStateLabel = (status: BookingStatus) => ({
  HOLD: 'Held for checkout',
  CONFIRMED: 'Confirmed',
  CHECKED_IN: 'Parked',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
  NO_SHOW: 'Arrival window missed',
  EXPIRED: 'Hold expired',
  OVERSTAY: 'Overstay',
})[status];

export function countdown(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0'))
    .join(':');
}

export function readProfile(): Profile {
  try {
    const parsed = JSON.parse(localStorage.getItem('lane-profile') ?? '{}') as Partial<Profile>;
    return {
      ...defaultProfile,
      ...parsed,
      privacy: { ...defaultProfile.privacy!, ...parsed.privacy },
    };
  } catch {
    return defaultProfile;
  }
}
