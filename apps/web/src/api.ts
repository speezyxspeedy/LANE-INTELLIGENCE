import type { Candidate, Demand, ParkingSlot, Point, Recommendation, TrafficAnalysis, TrafficSpeedInterval, VehicleType, Weights, Zone } from '@lane/core';
import type { PublicInventory } from './bookings-api';

export type Mode = 'sandbox' | 'live';
export type RoutingPreference = 'TRAFFIC_AWARE' | 'TRAFFIC_AWARE_OPTIMAL';
export type ZoneView = {
  id: string;
  zone: Zone;
  occupied: number;
  evidence: Candidate['evidence'];
  evidenceScore: { score: number; stale: boolean };
  stress: number;
  safety: { allowed: boolean; reason: string; remaining: number };
  inventory?: PublicInventory | null;
  slots?: ParkingSlot[];
};
export type CommunityReportView = {
  id: string;
  kind: 'potential_parking';
  zoneId: string;
  at: number;
  note: string;
  nearby: boolean;
  status: 'pending' | 'reviewed' | 'dismissed';
  point: Point;
  suggestedName?: string;
  suggestedCapacity?: number;
  verified: false;
};
export type Session = { id: string; zoneId: string; zoneName: string; saved: Point; checkedInAt: number; checkedOutAt: number | null; reservationId?: string };
export type ParkingState = { intent: Demand | null; session: Session | null; history: Session[] };
export type Geometry = {
  path: Point[];
  instructions: string[];
  meters: number;
  minutes: number;
  staticMinutes?: number;
  traffic?: number;
  trafficAware?: boolean;
  isFallback?: boolean;
  quotaExhausted?: boolean;
  fallbackReason?: string;
  provider?: 'google' | 'sandbox' | 'local' | 'fallback';
  delayMinutes?: number;
  fetchedAt?: number;
  routingPreference?: RoutingPreference;
  steps?: { text: string; meters: number }[];
  intervals?: TrafficSpeedInterval[];
  trafficAnalysis?: TrafficAnalysis;
};
export type Search = {
  origin: Point;
  destination: Point;
  radius: number;
  minutes?: number;
  vehicle?: VehicleType;
  routingPreference?: RoutingPreference;
  routeMode?: 'auto' | 'baseline' | 'google';
};
export type QuotaBucket = { used: number; remaining: number; limit: number };
export type QuotaStatus = { date: string; limit: number; apis: Record<string, QuotaBucket> };
export type RecommendationResponse = { recommendations: Recommendation[]; skipped: number };
export type TrafficAnalyzeResponse = {
  routes: Geometry[];
  primary: TrafficAnalysis;
  alternatives: TrafficAnalysis[];
  comparison: {
    bestAlternativeIndex: number | null;
    bestAlternative: TrafficAnalysis | null;
    timeDifferenceSeconds: number;
    timeDifferenceMinutes: number;
    delayDifferenceSeconds: number;
  };
  reroute: { shouldSwitch: boolean; savingsSeconds: number; savingsRatio: number; reason: string } | null;
  parkingImpact: { accessRisk: number; incomingPressure: number; delayIndex: number; congestedApproach: boolean } | null;
  serverNow: number;
};
export type ConfigStatus = {
  sandbox: boolean;
  live: boolean;
  defaultMode: Mode;
  providers: {
    firebaseAuth: boolean;
    firestore: boolean;
    googleRoutes: boolean;
    googleMapsBrowser: boolean;
    placesApi: boolean;
    trafficLayer?: boolean;
    fcm: boolean;
  };
  quota?: QuotaStatus | null;
  missingLiveConfig: string[];
  capabilities: {
    trafficAwareRouting: boolean;
    trafficLayer: boolean;
    placesAutocomplete: boolean;
    managedReservations: boolean;
    guestExploration: boolean;
    pushNotifications: boolean;
  };
};
export type Dashboard = {
  zones: (Omit<Candidate, 'route'> & { id: string; confidence: { score: number; stale: boolean }; stress: number })[];
  sessions: Omit<Session, 'saved'>[];
  intents: Demand[];
  failed: number;
  weights: Weights;
  forecastAccuracy: { count: number; mae: number | null };
  reports: { id: string; kind: string; zoneId: string; at: number; note: string; nearby: boolean; status: string; occupied?: number; point?: Point; suggestedName?: string; suggestedCapacity?: number }[];
  events: { id: string; zoneId: string; at: number; kind: string }[];
  observations: { id: string; zoneId: string; at: number; occupied: number; priorEstimate: number; groundTruth: boolean }[];
  audits?: { id: string; at: number; action: string; userId: string; zoneId?: string }[];
};

const env = import.meta.env;
export const firebaseConfigured = Boolean(env.VITE_FIREBASE_API_KEY && env.VITE_FIREBASE_PROJECT_ID);
export const hasRemoteBackend = Boolean(env.VITE_API_ORIGIN);
const healthTimeoutMs = hasRemoteBackend ? 25_000 : 8_000;
const apiTimeoutMs = hasRemoteBackend ? 20_000 : 15_000;
type HealthPayload = { ok: boolean; sandbox: boolean; live: boolean; database?: { connected: boolean; kind: string }; quota?: QuotaStatus | null; liveRequirements: string[]; providers?: ConfigStatus['providers'] };
let inflightHealth: Promise<HealthPayload> | undefined;

async function fetchWithWakeRetry(url: string, init: RequestInit, timeoutMs: number, delayMs = 2000): Promise<Response> {
  const signal = init.signal;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        ...init,
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
      });
      if (attempt === 0 && hasRemoteBackend && [502, 503, 504].includes(response.status) && !signal?.aborted) {
        await new Promise(resolve => setTimeout(resolve, delayMs));
        continue;
      }
      return response;
    } catch (error) {
      if (attempt === 0 && hasRemoteBackend && !signal?.aborted) {
        await new Promise(resolve => setTimeout(resolve, delayMs));
        continue;
      }
      throw error;
    }
  }
  throw new Error('Parking service unavailable.');
}

export async function health(): Promise<HealthPayload> {
  if (inflightHealth) return inflightHealth;
  const endpoint = (env.VITE_API_ORIGIN || '') + '/api/health';
  inflightHealth = (async () => {
    const response = await fetchWithWakeRetry(endpoint, {}, healthTimeoutMs, 2500);
    if (!response.ok) throw new Error('Parking service unavailable.');
    return response.json() as Promise<HealthPayload>;
  })().finally(() => { inflightHealth = undefined; });
  return inflightHealth;
}

export async function configStatus() {
  const response = await fetchWithWakeRetry((env.VITE_API_ORIGIN || '') + '/api/config/status', {}, apiTimeoutMs);
  if (!response.ok) throw new Error('Configuration status unavailable.');
  return response.json() as Promise<ConfigStatus>;
}

export async function quotaStatus() {
  const response = await fetchWithWakeRetry((env.VITE_API_ORIGIN || '') + '/api/quota', {}, apiTimeoutMs);
  if (!response.ok) throw new Error('Quota status unavailable.');
  return response.json() as Promise<QuotaStatus>;
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function headers() {
  const result: Record<string, string> = { 'Content-Type': 'application/json' };
  if (firebaseConfigured) {
    result.Authorization = 'Bearer ' + await (await import('./firebase-client')).identityToken();
  } else {
    let id = localStorage.getItem('lane-demo-id');
    if (!id) { id = crypto.randomUUID(); localStorage.setItem('lane-demo-id', id); }
    result['X-Lane-Demo'] = id;
  }
  return result;
}

export async function api<T>(mode: Mode, path: string, body?: unknown, signal?: AbortSignal, method?: string): Promise<T> {
  const verb = method ?? (body === undefined ? 'GET' : 'POST');
  const publicGet = verb === 'GET'
    && (path === '/zones' || path === '/parking/zones' || path.startsWith('/parking/zones/') || path === '/parking/community');
  const init: RequestInit = {
    method: verb,
    headers: publicGet ? {} : path === '/booking-quote' ? { 'Content-Type': 'application/json' } : await headers(),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
  const url = (env.VITE_API_ORIGIN || '') + '/api/' + mode + path;
  const response = verb === 'GET'
    ? await fetchWithWakeRetry(url, { ...init, signal }, apiTimeoutMs)
    : await fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(apiTimeoutMs)]) : AbortSignal.timeout(apiTimeoutMs) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(data.message ?? 'The parking service is unavailable.', response.status);
  return data as T;
}

export async function signInAdmin() {
  if (!firebaseConfigured) throw new Error('Firebase sign-in is unavailable in this environment.');
  await (await import('./firebase-client')).signInAdmin();
}

export async function listenZones(mode: Mode, update: () => void) {
  if (!firebaseConfigured) return undefined;
  return (await import('./firebase-client')).listenZones(mode, update);
}

export function gps() {
  return new Promise<Point & { accuracy: number }>((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('Location is unavailable on this device.')); return; }
    navigator.geolocation.getCurrentPosition(({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy }),
      () => reject(new Error('Location could not be read. Allow location access or set an origin on the map.')),
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 5_000 });
  });
}

export const dateText = (timestamp: number) => new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata',
}).format(timestamp);
