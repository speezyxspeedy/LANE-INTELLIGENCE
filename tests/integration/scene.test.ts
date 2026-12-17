import { describe, expect, it } from 'vitest';
import {
  CITY_BUILDINGS,
  CROSS_AVENUE_LOOP,
  HERO_DRIVE_SPLINE,
  MAIN_EASTBOUND_LOOP,
  SIDE_DISTRICT_LOOP,
  evaluateHeroCity,
  formatTimerSeconds,
  getStorySnapshot,
} from '../../apps/web/src/scene/city-data';

describe('LANE 3D city simulation & algorithm integration', () => {
  it('keeps all vehicle splines strictly clear of architectural building footprints', () => {
    const splines = [HERO_DRIVE_SPLINE, MAIN_EASTBOUND_LOOP, CROSS_AVENUE_LOOP, SIDE_DISTRICT_LOOP];
    for (const spline of splines) {
      const pts = spline.samplePoints(90);
      for (const [x, , z] of pts) {
        for (const b of CITY_BUILDINGS) {
          const halfW = b.w / 2 + 0.15;
          const halfD = b.d / 2 + 0.15;
          const inside = Math.abs(x - b.x) < halfW && Math.abs(z - b.z) < halfD;
          expect(inside, `Spline point (${x.toFixed(2)}, ${z.toFixed(2)}) overlaps ${b.id}`).toBe(false);
        }
      }
    }
  });

  it('uses @lane/core rank() to select Garden Side Lane dynamically under congestion', () => {
    const congested = evaluateHeroCity(0.85, false);
    expect(congested[0].id).toBe('garden-lane');
    expect(congested[0].isRecommended).toBe(true);
    expect(congested[0].available).toBe(10);
    expect(congested.find(z => z.id === 'market-avenue')!.driveMin).toBeGreaterThan(
      congested.find(z => z.id === 'garden-lane')!.driveMin,
    );
  });

  it('updates inventory from 10 to 9 when the hero vehicle parks and ticks countdown in Scene 06', () => {
    const nav = getStorySnapshot(14.0);
    expect(nav.stage.id).toBe('navigate');
    expect(nav.parkedComplete).toBe(false);
    expect(nav.recommendedZone.available).toBe(10);
    expect(nav.remainingMeters).toBeGreaterThan(0);

    const parked = getStorySnapshot(20.5);
    expect(parked.parkedComplete).toBe(true);
    expect(parked.recommendedZone.available).toBe(9);

    const s0 = getStorySnapshot(21.0);
    const s1 = getStorySnapshot(22.1);
    const s2 = getStorySnapshot(23.1);
    const s3 = getStorySnapshot(24.1);
    expect(s0.stage.id).toBe('session');
    expect(formatTimerSeconds(s0.sessionSecondsLeft)).toBe('60:00');
    expect(formatTimerSeconds(s1.sessionSecondsLeft)).toBe('59:59');
    expect(formatTimerSeconds(s2.sessionSecondsLeft)).toBe('59:58');
    expect(formatTimerSeconds(s3.sessionSecondsLeft)).toBe('59:57');
  });
});
