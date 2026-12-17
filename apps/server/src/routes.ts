import {
  analyzeTraffic,
  distance,
  type Point,
  type Route,
  type TrafficAnalysis,
  type TrafficSpeedCategory,
  type TrafficSpeedInterval,
} from '@lane/core';
import type { DailyQuotaLimiter } from './quota';

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export type RoutingPreference = 'TRAFFIC_AWARE' | 'TRAFFIC_AWARE_OPTIMAL';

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

type GoogleSpeedInterval = {
  startPolylinePointIndex?: number;
  endPolylinePointIndex?: number;
  speed?: string;
};

type GoogleRoute = {
  duration?: string;
  staticDuration?: string;
  distanceMeters?: number;
  polyline?: { encodedPolyline?: string };
  legs?: { steps?: { navInstruction?: string; distanceMeters?: number; navigationInstruction?: { instructions?: string } }[] }[];
  routeLabels?: string[];
  travelAdvisory?: { speedReadingIntervals?: GoogleSpeedInterval[] };
  fallbackInfo?: unknown;
};

const seconds = (value?: string) => value?.endsWith('s') ? Number(value.slice(0, -1)) : NaN;

const normalizeSpeed = (value?: string): TrafficSpeedCategory => {
  if (value === 'NORMAL' || value === 'SLOW' || value === 'TRAFFIC_JAM') return value;
  return 'UNKNOWN';
};

export function decodePolyline(encoded: string): Point[] {
  const path: Point[] = [];
  let cursor = 0, lat = 0, lng = 0;
  function value() {
    let shift = 0, result = 0, part: number;
    do {
      if (cursor >= encoded.length || shift > 30) throw new HttpError(502, 'Invalid route geometry');
      part = encoded.charCodeAt(cursor++) - 63;
      result |= (part & 31) << shift;
      shift += 5;
    } while (part >= 32);
    return result & 1 ? ~(result >> 1) : result >> 1;
  }
  while (cursor < encoded.length) {
    lat += value(); lng += value();
    path.push({ lat: lat / 100_000, lng: lng / 100_000 });
  }
  return path;
}

export class RouteProvider {
  private inflight = new Map<string, Promise<Geometry[]>>();
  private transientCache = new Map<string, { at: number; routes: Geometry[] }>();

  constructor(
    private key?: string,
    private request: typeof fetch = fetch,
    private clock = Date.now,
    readonly quota?: DailyQuotaLimiter,
    readonly allowSandboxGoogle = false,
  ) {}

  get hasGoogleKey() {
    return Boolean(this.key);
  }

  private cacheKey(from: Point, to: Point, mode: 'DRIVE' | 'WALK', details: boolean, preference: RoutingPreference) {
    const r = (n: number) => n.toFixed(5);
    return `${mode}:${preference}:${details ? 1 : 0}:${r(from.lat)},${r(from.lng)}->${r(to.lat)},${r(to.lng)}`;
  }

  baselineRoutes(from: Point, to: Point, mode: 'DRIVE' | 'WALK', fallbackReason?: string, quotaExhausted = false): Geometry[] {
    const now = this.clock();
    if (distance(from, to) < 3) {
      const analysis = analyzeTraffic({
        durationSeconds: 0, staticDurationSeconds: 0, distanceMeters: 0,
        trafficAware: false, provider: 'local', fetchedAt: now, isFallback: true,
      }, now);
      return [{
        path: [from, to], instructions: ['You are at the destination.'], meters: 0, minutes: 0, staticMinutes: 0,
        provider: 'local', trafficAware: false, isFallback: true, fetchedAt: now, trafficAnalysis: analysis,
      }];
    }
    const meters = Math.round(distance(from, to) * 1.23);
    const minutes = meters / (mode === 'DRIVE' ? 320 : 78);
    const durationSeconds = Math.round(minutes * 60);
    const path = [from, to];
    const provider = fallbackReason ? 'fallback' : 'sandbox';
    const analysis = analyzeTraffic({
      durationSeconds, staticDurationSeconds: durationSeconds, distanceMeters: meters,
      trafficAware: false, provider, fetchedAt: now, path, isFallback: true,
    }, now);
    return [{
      path,
      instructions: [fallbackReason ?? 'Follow the simulated baseline route to the destination (non-live, no traffic data).'],
      meters,
      minutes,
      staticMinutes: minutes,
      provider,
      trafficAware: false,
      isFallback: true,
      quotaExhausted,
      ...(fallbackReason ? { fallbackReason } : {}),
      fetchedAt: now,
      trafficAnalysis: analysis,
    }];
  }

  baselineEstimate(origin: Point, parking: Point, destination: Point, fallbackReason?: string): Route {
    const [drive] = this.baselineRoutes(origin, parking, 'DRIVE', fallbackReason);
    const [walk] = this.baselineRoutes(parking, destination, 'WALK', fallbackReason);
    return {
      drive: drive.minutes,
      walk: walk.minutes,
      drivingMeters: drive.meters,
      walkingMeters: walk.meters,
      traffic: drive.traffic,
      trafficAware: false,
      staticDrive: drive.staticMinutes,
      provider: drive.provider,
    };
  }

  private async fetchWithRetry(url: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
    let attempt = 0;
    let lastError: unknown;
    while (attempt < 2) {
      if (signal?.aborted) throw new HttpError(499, 'Request cancelled.');
      try {
        const timeoutSignal = AbortSignal.timeout(7000);
        const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
        const response = await this.request(url, { ...init, signal: combined });
        if (response.status >= 500 && attempt === 0) {
          attempt++;
          await new Promise(resolve => setTimeout(resolve, 180));
          continue;
        }
        return response;
      } catch (error) {
        lastError = error;
        if (signal?.aborted || attempt > 0) break;
        attempt++;
        await new Promise(resolve => setTimeout(resolve, 180));
      }
    }
    throw lastError instanceof HttpError ? lastError : new HttpError(502, 'Google Routes is temporarily unreachable.');
  }

  async routes(
    from: Point,
    to: Point,
    mode: 'DRIVE' | 'WALK',
    signal?: AbortSignal,
    details = false,
    sandbox = false,
    preference: RoutingPreference = 'TRAFFIC_AWARE',
  ): Promise<Geometry[]> {
    const now = this.clock();
    if (distance(from, to) < 3) {
      return this.baselineRoutes(from, to, mode);
    }
    const useGoogle = Boolean(this.key) && (!sandbox || this.allowSandboxGoogle);
    if (!useGoogle) {
      if (!sandbox) throw new HttpError(503, 'Live routes require a configured Google Routes service.');
      return this.baselineRoutes(from, to, mode);
    }

    const key = this.cacheKey(from, to, mode, details, preference);
    const cacheTtl = details ? 60_000 : 120_000;
    const cached = this.transientCache.get(key);
    if (cached && now - cached.at < cacheTtl) {
      return structuredClone(cached.routes);
    }
    const existing = this.inflight.get(key);
    if (existing) return structuredClone(await existing);

    const quotaApi = mode === 'DRIVE' ? 'routes_drive' : 'routes_walk';
    if (this.quota && !this.quota.tryConsume(quotaApi)) {
      if (sandbox) {
        return this.baselineRoutes(
          from, to, mode,
          `Daily Google Routes ${mode.toLowerCase()} quota (${this.quota.limit}/day) reached. Using non-live baseline estimate.`,
          true,
        );
      }
      throw new HttpError(429, `Daily Google Routes ${mode.toLowerCase()} quota (${this.quota.limit}/day) reached. Resets at midnight IST.`);
    }

    const task = this.fetchGoogleRoutes(from, to, mode, signal, details, preference)
      .then(result => {
        if (this.transientCache.size > 200) {
          const first = this.transientCache.keys().next().value;
          if (first) this.transientCache.delete(first);
        }
        this.transientCache.set(key, { at: this.clock(), routes: result });
        return result;
      })
      .catch(error => {
        if (sandbox && error instanceof HttpError && error.status !== 499) {
          return this.baselineRoutes(from, to, mode, error.message + ' Using non-live baseline.', error.status === 429 || error.status === 503);
        }
        throw error;
      })
      .finally(() => {
        this.inflight.delete(key);
      });

    this.inflight.set(key, task);
    return structuredClone(await task);
  }

  private async fetchGoogleRoutes(
    from: Point,
    to: Point,
    mode: 'DRIVE' | 'WALK',
    signal: AbortSignal | undefined,
    details: boolean,
    preference: RoutingPreference,
  ): Promise<Geometry[]> {
    const waypoint = (point: Point) => ({ location: { latLng: { latitude: point.lat, longitude: point.lng } } });
    const fieldMask = [
      'routes.duration',
      'routes.staticDuration',
      'routes.distanceMeters',
      'fallbackInfo',
      ...(details ? [
        'routes.polyline.encodedPolyline',
        'routes.legs.steps.navigationInstruction.instructions',
        'routes.legs.steps.distanceMeters',
        ...(mode === 'DRIVE' ? ['routes.travelAdvisory.speedReadingIntervals'] : []),
      ] : []),
    ].join(',');

    const response = await this.fetchWithRetry('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': this.key!,
        'X-Goog-FieldMask': fieldMask,
      },
      body: JSON.stringify({
        origin: waypoint(from),
        destination: waypoint(to),
        travelMode: mode,
        ...(mode === 'DRIVE' ? {
          routingPreference: preference,
          computeAlternativeRoutes: details,
          ...(details ? { extraComputations: ['TRAFFIC_ON_POLYLINE'] } : {}),
        } : {}),
      }),
    }, signal);

    if (response.status === 429) throw new HttpError(503, 'Google Routes quota is temporarily unavailable.');
    if (response.status === 503) throw new HttpError(503, 'Google Routes is temporarily unavailable.');
    if (!response.ok) throw new HttpError(502, 'Google Routes could not compute this route.');

    const fetchedAt = this.clock();
    const body = await response.json() as { routes?: GoogleRoute[]; fallbackInfo?: unknown };
    const routes = (body.routes ?? []).flatMap((route): Geometry[] => {
      const duration = seconds(route.duration);
      const staticTime = seconds(route.staticDuration);
      if (!Number.isFinite(duration)) return [];
      const fallbackActive = Boolean(body.fallbackInfo || route.fallbackInfo);
      const trafficAware = mode === 'DRIVE' && !fallbackActive;
      const path = route.polyline?.encodedPolyline ? decodePolyline(route.polyline.encodedPolyline) : [];
      const intervals: TrafficSpeedInterval[] = (route.travelAdvisory?.speedReadingIntervals ?? []).map(item => ({
        startIndex: Math.max(0, item.startPolylinePointIndex ?? 0),
        endIndex: Math.max(0, item.endPolylinePointIndex ?? 0),
        speed: normalizeSpeed(item.speed),
      }));
      const distanceMeters = route.distanceMeters ?? 0;
      const analysis = analyzeTraffic({
        durationSeconds: duration,
        staticDurationSeconds: Number.isFinite(staticTime) ? staticTime : duration,
        distanceMeters,
        trafficAware,
        provider: 'google',
        fetchedAt,
        path,
        intervals,
        isFallback: fallbackActive,
      }, fetchedAt);

      const steps = route.legs?.flatMap(leg => leg.steps?.map(step => ({
        text: step.navigationInstruction?.instructions ?? 'Continue along the route.',
        meters: step.distanceMeters ?? 0,
      })) ?? []) ?? [];

      return [{
        path,
        instructions: steps.map(step => step.text),
        steps,
        provider: 'google',
        meters: distanceMeters,
        minutes: duration / 60,
        staticMinutes: Number.isFinite(staticTime) ? staticTime / 60 : duration / 60,
        trafficAware,
        isFallback: fallbackActive,
        fetchedAt,
        routingPreference: mode === 'DRIVE' ? preference : undefined,
        ...(intervals.length ? { intervals } : {}),
        trafficAnalysis: analysis,
        ...(trafficAware ? {
          traffic: analysis.delayIndex,
          delayMinutes: analysis.trafficDelayMinutes,
        } : {}),
      }];
    });
    if (!routes.length) throw new HttpError(404, 'No route was found for this travel mode.');
    return routes;
  }

  async estimate(
    origin: Point,
    parking: Point,
    destination: Point,
    sandbox: boolean,
    signal?: AbortSignal,
    preference: RoutingPreference = 'TRAFFIC_AWARE',
  ): Promise<Route> {
    const [[drive], [walk]] = await Promise.all([
      this.routes(origin, parking, 'DRIVE', signal, false, sandbox, preference),
      this.routes(parking, destination, 'WALK', signal, false, sandbox),
    ]);
    return {
      drive: drive.minutes,
      walk: walk.minutes,
      drivingMeters: drive.meters,
      walkingMeters: walk.meters,
      traffic: drive.traffic,
      trafficAware: drive.trafficAware,
      staticDrive: drive.staticMinutes,
      delayMinutes: drive.delayMinutes,
      provider: drive.provider,
    };
  }
}
