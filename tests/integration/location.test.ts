import { describe, expect, it, vi } from 'vitest';
import { isStale, LocationEngine, LocationService, routeProgress, shouldReroute, smoothFix, type Fix, type LocationState } from '../../apps/web/src/location';

const now = 1_800_000_000_000;
const fix: Fix = { lat: 21.14, lng: 79.08, at: now, accuracy: 20, speed: null, heading: null };
function position(accuracy = 20, at = now, lat = fix.lat, lng = fix.lng) {
  return { timestamp: at, coords: { latitude: lat, longitude: lng, accuracy, heading: null, speed: null } } as GeolocationPosition;
}
describe('foreground location', () => {
  it('rejects outliers, future timestamps, and stale fixes and applies deviation thresholds', () => {
    expect(smoothFix(fix, { ...fix, lat: 23, at: now + 1000 })).toEqual(fix);
    expect(smoothFix(fix, { ...fix, at: now + 10_000 }, { now })).toEqual(fix);
    expect(isStale(fix, now + 26000)).toBe(true);
    const path = [fix, { ...fix, lat: 21.16 }];
    expect(routeProgress(fix, path).deviation).toBe(0);
    const off = { ...fix, lng: 79.1 };
    expect(shouldReroute(off, path, { point: fix, at: now - 50000 }, now)).toBe(true);
    expect(shouldReroute(off, path, { point: fix, at: now - 2000 }, now)).toBe(false);
  });
  it('filters tiny stationary drift and derives bearing when moving without sensor heading', () => {
    const drifted = smoothFix(fix, { ...fix, lat: fix.lat + 0.000005, at: now + 2000, speed: 0.1 }, { now: now + 2000 });
    expect(drifted?.lat).toBe(fix.lat);
    expect(drifted?.at).toBe(now + 2000);
    const moved = smoothFix(fix, { ...fix, lat: fix.lat + 0.0003, at: now + 3000, speed: 5 }, { now: now + 3000 });
    expect(moved?.heading).not.toBeNull();
  });
  it('handles permission denial, unavailable signal, low accuracy, recovery, and cleanup', async () => {
    const states: LocationState[] = [];
    const clear = vi.fn();
    let watchSuccess: ((pos: GeolocationPosition) => void) | undefined;
    let watchFail: ((err: GeolocationPositionError) => void) | undefined;
    let currentNow = now;
    const geo = {
      getCurrentPosition: vi.fn((_success, failure) => failure({ code: 1 })),
      watchPosition: vi.fn((success, failure) => {
        watchSuccess = success;
        watchFail = failure;
        queueMicrotask(() => success(position(85, currentNow)));
        return 9;
      }),
      clearWatch: clear,
    } as unknown as Geolocation;
    const service = new LocationEngine(state => states.push(state), geo, undefined, () => currentNow);
    expect(LocationService).toBe(LocationEngine);
    await service.locate();
    expect(states.at(-1)?.status).toBe('PERMISSION_DENIED');
    service.start();
    await Promise.resolve();
    expect(states.at(-1)?.status).toBe('LOW_ACCURACY');
    watchFail?.({ code: 2 } as GeolocationPositionError);
    expect(states.at(-1)?.status).toBe('LOCATION_UNAVAILABLE');
    currentNow += 2000;
    watchSuccess?.(position(15, currentNow, 21.1402, 79.0802));
    expect(states.at(-1)?.status).toBe('TRACKING_ACTIVE');
    service.dispose();
    expect(clear).toHaveBeenCalledWith(9);
  });
  it('acquires a consented foreground fix', async () => {
    const states: LocationState[] = [];
    const geo = { getCurrentPosition: vi.fn(success => success(position())) } as unknown as Geolocation;
    const service = new LocationService(state => states.push(state), geo, undefined, () => now);
    expect((await service.locate())?.accuracy).toBe(20);
    expect(states.map(item => item.status)).toEqual(['REQUESTING_PERMISSION', 'LOCATION_ACQUIRED']);
  });
});
