import { distance, type Point } from '@lane/core';
import { useEffect, useMemo, useState } from 'react';

export type LocationStatus =
  | 'REQUESTING_PERMISSION'
  | 'LOCATING'
  | 'LOCATION_ACQUIRED'
  | 'TRACKING_ACTIVE'
  | 'LOW_ACCURACY'
  | 'LOCATION_UNAVAILABLE'
  | 'SIGNAL_LOST'
  | 'PERMISSION_DENIED'
  | 'TRACKING_STOPPED';

export type PermissionStateName = 'granted' | 'prompt' | 'denied' | 'unknown';

export type Fix = Point & {
  accuracy: number;
  at: number;
  heading: number | null;
  speed: number | null;
};

export type LocationState = {
  status: LocationStatus;
  fix?: Fix;
  error?: string;
  permission?: PermissionStateName;
};

export type LocationOptions = {
  highAccuracy?: boolean;
  maxAccuracyMeters?: number;
  staleAfterMs?: number;
  minUpdateIntervalMs?: number;
  minUpdateDistanceMeters?: number;
  timeoutMs?: number;
  maximumAgeMs?: number;
};

const defaultAccuracyLimit = 65;
const defaultMaxAge = 25_000;

export const isStale = (fix: Fix, now: number, staleAfterMs = defaultMaxAge) => now - fix.at > staleAfterMs;

export const asFix = ({ coords, timestamp }: GeolocationPosition): Fix => ({
  lat: coords.latitude,
  lng: coords.longitude,
  accuracy: coords.accuracy,
  at: timestamp,
  heading: coords.heading,
  speed: coords.speed,
});

function computeBearing(from: Point, to: Point): number {
  const rad = Math.PI / 180;
  const lat1 = from.lat * rad;
  const lat2 = to.lat * rad;
  const dLng = (to.lng - from.lng) * rad;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export function smoothFix(
  previous: Fix | undefined,
  next: Fix,
  options: { maxAccuracyMeters?: number; staleAfterMs?: number; minDriftMeters?: number; now?: number } = {},
): Fix | undefined {
  const accuracyLimit = options.maxAccuracyMeters ?? defaultAccuracyLimit;
  const maxAge = options.staleAfterMs ?? defaultMaxAge;
  const minDrift = options.minDriftMeters ?? 2.5;

  if (![next.lat, next.lng, next.accuracy, next.at].every(Number.isFinite) || next.accuracy <= 0) return previous;
  if (next.lat < -90 || next.lat > 90 || next.lng < -180 || next.lng > 180) return previous;
  if (options.now !== undefined && next.at > options.now + 5_000) return previous;
  if (!previous || next.at - previous.at > maxAge) return next;
  if (next.at <= previous.at) return previous;

  const gap = distance(previous, next);
  const time = (next.at - previous.at) / 1000;
  // Outlier rejection: reject physically impossible jumps > 65 m/s plus combined GPS uncertainty.
  if (gap > 65 * time + previous.accuracy + next.accuracy) return previous;

  // Drift filtering: when nearly stationary within GPS noise floor, hold smoothed coordinate while refreshing timestamp.
  const lowSpeed = next.speed === null || !Number.isFinite(next.speed) || next.speed < 0.7;
  if (lowSpeed && gap < Math.min(minDrift, Math.max(2, next.accuracy * 0.25))) {
    return {
      ...previous,
      at: next.at,
      accuracy: Math.min(previous.accuracy, next.accuracy),
      speed: next.speed,
      heading: next.heading ?? previous.heading,
    };
  }

  const alpha = next.accuracy > accuracyLimit ? 0.22 : 0.72;
  const lat = previous.lat + alpha * (next.lat - previous.lat);
  const lng = previous.lng + alpha * (next.lng - previous.lng);
  const heading = next.heading !== null && Number.isFinite(next.heading)
    ? next.heading
    : gap >= 6 ? computeBearing(previous, { lat, lng }) : previous.heading;
  const speed = next.speed !== null && Number.isFinite(next.speed)
    ? next.speed
    : time > 0 ? gap / time : previous.speed;

  return { ...next, lat, lng, heading, speed };
}

export function routeProgress(point: Point, path: readonly Point[]) {
  if (path.length < 2) return { remaining: 0, deviation: Infinity, travelled: 0 };
  const lngScale = Math.cos(point.lat * Math.PI / 180);
  let nearest = Infinity, travelled = 0, total = 0;
  for (let index = 1; index < path.length; index++) {
    const from = path[index - 1], to = path[index];
    const x = (to.lng - from.lng) * lngScale, y = to.lat - from.lat;
    const length = distance(from, to);
    const fraction = x || y ? Math.max(0, Math.min(1,
      (((point.lng - from.lng) * lngScale * x) + ((point.lat - from.lat) * y)) / (x * x + y * y))) : 0;
    const projection = { lat: from.lat + (to.lat - from.lat) * fraction, lng: from.lng + (to.lng - from.lng) * fraction };
    const gap = distance(point, projection);
    if (gap < nearest) { nearest = gap; travelled = total + length * fraction; }
    total += length;
  }
  return { deviation: nearest, remaining: Math.max(0, total - travelled), travelled };
}

export function shouldReroute(fix: Fix, path: readonly Point[], previous: { point: Point; at: number }, now: number) {
  return !isStale(fix, now) && fix.accuracy <= defaultAccuracyLimit && now - previous.at >= 45_000
    && distance(fix, previous.point) >= 175 && routeProgress(fix, path).deviation >= 65 + fix.accuracy;
}

export class LocationEngine {
  private state: LocationState = { status: 'TRACKING_STOPPED', permission: 'unknown' };
  private watchId: number | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private consent = false;
  private disposed = false;
  private lastPublishedAt = 0;
  private config: Required<LocationOptions>;

  constructor(
    private publish: (state: LocationState) => void,
    private geo?: Geolocation,
    private page?: Document,
    private now = Date.now,
    options: LocationOptions = {},
  ) {
    this.config = {
      highAccuracy: options.highAccuracy ?? true,
      maxAccuracyMeters: options.maxAccuracyMeters ?? defaultAccuracyLimit,
      staleAfterMs: options.staleAfterMs ?? defaultMaxAge,
      minUpdateIntervalMs: options.minUpdateIntervalMs ?? 1200,
      minUpdateDistanceMeters: options.minUpdateDistanceMeters ?? 2.5,
      timeoutMs: options.timeoutMs ?? 12_000,
      maximumAgeMs: options.maximumAgeMs ?? 5_000,
    };
  }

  private get positionOptions(): PositionOptions {
    return {
      enableHighAccuracy: this.config.highAccuracy,
      maximumAge: this.config.maximumAgeMs,
      timeout: this.config.timeoutMs,
    };
  }

  private emit(state: LocationState) {
    if (this.disposed) return;
    this.state = state;
    this.publish(state);
  }

  async checkPermission(): Promise<PermissionStateName> {
    try {
      if (typeof navigator === 'undefined' || !navigator.permissions?.query) return 'unknown';
      const status = await navigator.permissions.query({ name: 'geolocation' });
      const permission = (status.state === 'granted' || status.state === 'prompt' || status.state === 'denied')
        ? status.state : 'unknown';
      this.emit({ ...this.state, permission });
      return permission;
    } catch {
      return 'unknown';
    }
  }

  async locate() {
    if (!this.geo) {
      this.emit({ status: 'LOCATION_UNAVAILABLE', permission: 'unknown', error: 'Location is unavailable on this browser. Choose a starting point on the map.' });
      return undefined;
    }
    this.emit({ ...this.state, status: 'REQUESTING_PERMISSION', error: undefined });
    return new Promise<Fix | undefined>(resolve => {
      this.geo!.getCurrentPosition(position => {
        const fix = asFix(position);
        const current = this.now();
        if (isStale(fix, current, this.config.staleAfterMs) || fix.at > current + 5000) {
          this.emit({ ...this.state, status: 'SIGNAL_LOST', error: 'The location fix is stale. Try again or choose a point on the map.' });
          resolve(undefined);
          return;
        }
        this.accept(fix, this.watchId !== undefined, true);
        resolve(this.state.fix ?? fix);
      }, error => { this.failure(error); resolve(undefined); }, this.positionOptions);
    });
  }

  private accept(next: Fix, tracking: boolean, forceEmit = false) {
    const currentNow = this.now();
    const fix = smoothFix(this.state.fix, next, {
      maxAccuracyMeters: this.config.maxAccuracyMeters,
      staleAfterMs: this.config.staleAfterMs,
      minDriftMeters: this.config.minUpdateDistanceMeters,
      now: currentNow,
    });
    if (!fix || isStale(fix, currentNow, this.config.staleAfterMs)) return;

    const nextStatus: LocationStatus = fix.accuracy > this.config.maxAccuracyMeters
      ? 'LOW_ACCURACY'
      : tracking ? 'TRACKING_ACTIVE' : 'LOCATION_ACQUIRED';

    const elapsed = currentNow - this.lastPublishedAt;
    const moved = this.state.fix ? distance(this.state.fix, fix) : Infinity;
    if (!forceEmit && this.state.status === nextStatus && elapsed < this.config.minUpdateIntervalMs && moved < this.config.minUpdateDistanceMeters) {
      return;
    }
    this.lastPublishedAt = currentNow;
    this.emit({ fix, status: nextStatus, permission: 'granted', error: undefined });
  }

  private failure(error: GeolocationPositionError) {
    if (error.code === 1) {
      this.stop(false);
      this.emit({
        ...this.state,
        status: 'PERMISSION_DENIED',
        permission: 'denied',
        error: 'Location access was denied. Choose a starting point on the map or update browser permissions.',
      });
      return;
    }
    if (error.code === 2) {
      this.emit({
        ...this.state,
        status: 'LOCATION_UNAVAILABLE',
        error: 'Device location is currently unavailable. Choose an origin on the map.',
      });
      return;
    }
    this.emit({
      ...this.state,
      status: 'SIGNAL_LOST',
      error: 'Location signal timed out. Waiting for GPS recovery or choose a manual origin.',
    });
  }

  private stopWatch() {
    if (this.watchId !== undefined) this.geo?.clearWatch(this.watchId);
    this.watchId = undefined;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private visibility = () => {
    if (!this.consent || this.page?.hidden || !this.geo) { this.stopWatch(); return; }
    if (this.watchId !== undefined) return;
    this.emit({ ...this.state, status: 'LOCATING', error: undefined });
    this.watchId = this.geo.watchPosition(
      position => this.accept(asFix(position), true),
      error => this.failure(error),
      this.positionOptions,
    );
    this.timer = setInterval(() => {
      if (this.state.fix && isStale(this.state.fix, this.now(), this.config.staleAfterMs) && this.state.status !== 'SIGNAL_LOST') {
        this.emit({ ...this.state, status: 'SIGNAL_LOST', error: 'Waiting for an updated foreground location.' });
      }
    }, 4000);
  };

  start() {
    if (!this.geo) { void this.locate(); return; }
    this.consent = true;
    this.page?.addEventListener('visibilitychange', this.visibility);
    this.visibility();
  }

  stop(report = true) {
    this.consent = false;
    this.page?.removeEventListener('visibilitychange', this.visibility);
    this.stopWatch();
    if (report) this.emit({ ...this.state, status: 'TRACKING_STOPPED', error: undefined });
  }

  dispose() { this.disposed = true; this.stop(false); }
}

export const LocationService = LocationEngine;

export function useLocation(options?: LocationOptions) {
  const [state, update] = useState<LocationState>({ status: 'TRACKING_STOPPED', permission: 'unknown' });
  const service = useMemo(() => new LocationEngine(
    update,
    typeof navigator !== 'undefined' ? navigator.geolocation : undefined,
    typeof document !== 'undefined' ? document : undefined,
    Date.now,
    options,
  ), []);
  useEffect(() => () => service.dispose(), [service]);
  return [state, service] as const;
}
