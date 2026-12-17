import { describe, expect, it } from 'vitest';
import {
  analyzeTraffic,
  assessParkingTrafficImpact,
  compareTrafficRoutes,
  evaluateRerouteDecision,
  MINUTE,
  rank,
} from '../src';
import { demoCandidates } from '../../../simulator/scenarios/nagpur';

const now = Date.UTC(2026, 4, 12, 10);

describe('LANE-TRAFFIC and LANE 3.0 routing', () => {
  it('computes exact TrafficDelay, DelayIndex, and segment exposure', () => {
    const path = [
      { lat: 21.14, lng: 79.08 },
      { lat: 21.145, lng: 79.08 },
      { lat: 21.15, lng: 79.08 },
    ];
    const analysis = analyzeTraffic({
      durationSeconds: 600,
      staticDurationSeconds: 420,
      distanceMeters: 2000,
      trafficAware: true,
      provider: 'google',
      fetchedAt: now - 30_000,
      path,
      intervals: [
        { startIndex: 0, endIndex: 1, speed: 'NORMAL' },
        { startIndex: 1, endIndex: 2, speed: 'TRAFFIC_JAM' },
      ],
    }, now);

    expect(analysis.trafficDelaySeconds).toBe(180);
    expect(analysis.trafficDelayMinutes).toBe(3);
    expect(analysis.delayIndex).toBeCloseTo(180 / 600, 6);
    expect(analysis.condition).toBe('CONGESTED');
    expect(analysis.coverageStatus).toBe('LIVE');
    expect(analysis.fresh).toBe(true);
    expect(analysis.exposure.jamRatio).toBeCloseTo(0.5, 2);
    expect(analysis.exposure.normalRatio).toBeCloseTo(0.5, 2);
  });

  it('represents missing traffic data as UNKNOWN fallback without inventing congestion', () => {
    const analysis = analyzeTraffic({
      durationSeconds: 300,
      staticDurationSeconds: 300,
      distanceMeters: 1500,
      trafficAware: false,
      provider: 'sandbox',
      fetchedAt: now,
    }, now);

    expect(analysis.isFallback).toBe(true);
    expect(analysis.coverageStatus).toBe('UNAVAILABLE');
    expect(analysis.condition).toBe('UNKNOWN');
    expect(analysis.delayIndex).toBe(0);
    expect(analysis.exposure.unknownRatio).toBe(1);
  });

  it('applies route-switch hysteresis and compares alternatives accurately', () => {
    const current = analyzeTraffic({
      durationSeconds: 900,
      staticDurationSeconds: 600,
      distanceMeters: 4000,
      trafficAware: true,
      provider: 'google',
      fetchedAt: now - 10_000,
    }, now);
    const minorAlt = analyzeTraffic({
      durationSeconds: 850,
      staticDurationSeconds: 600,
      distanceMeters: 4100,
      trafficAware: true,
      provider: 'google',
      fetchedAt: now - 10_000,
    }, now);
    const majorAlt = analyzeTraffic({
      durationSeconds: 660,
      staticDurationSeconds: 600,
      distanceMeters: 4300,
      trafficAware: true,
      provider: 'google',
      fetchedAt: now - 10_000,
    }, now);

    const cmp = compareTrafficRoutes(current, [minorAlt, majorAlt]);
    expect(cmp.bestAlternativeIndex).toBe(1);
    expect(cmp.timeDifferenceSeconds).toBe(240);

    expect(evaluateRerouteDecision(current, minorAlt, now - 120_000, now).shouldSwitch).toBe(false);
    expect(evaluateRerouteDecision(current, majorAlt, now - 30_000, now).shouldSwitch).toBe(false);
    expect(evaluateRerouteDecision(current, majorAlt, now - 120_000, now).shouldSwitch).toBe(true);
    expect(evaluateRerouteDecision(current, { ...majorAlt, fetchedAt: now - 10 * MINUTE }, now - 120_000, now).shouldSwitch).toBe(false);
  });

  it('assesses parking access risk and generates explainable unified-objective rankings', () => {
    const candidate = demoCandidates(now)[0];
    candidate.route = { ...candidate.route, drive: 8, staticDrive: 5, delayMinutes: 3, traffic: 0.375, trafficAware: true };
    const traffic = analyzeTraffic({
      durationSeconds: 480,
      staticDurationSeconds: 300,
      distanceMeters: 2200,
      trafficAware: true,
      provider: 'google',
      fetchedAt: now,
    }, now);
    const impact = assessParkingTrafficImpact(candidate.zone, traffic, 2);
    expect(impact.congestedApproach).toBe(true);
    expect(impact.accessRisk).toBeGreaterThan(0);

    const ranked = rank([candidate], [], now);
    expect(ranked).toHaveLength(1);
    expect(ranked[0].parts.demand).toBeGreaterThan(0);
    expect(ranked[0].summary).toContain(candidate.zone.name);
    expect(ranked[0].reasons.length).toBeGreaterThanOrEqual(4);
  });
});
