import {
  clamp,
  defaultWeights,
  rank,
  type Candidate,
  type Demand,
  type Recommendation,
  type Zone,
} from '@lane/core';

export type Vec3 = [number, number, number];

export type HeroSceneId =
  | 'explore'
  | 'analyze'
  | 'recommend'
  | 'navigate'
  | 'park'
  | 'session';

export interface StoryStage {
  id: HeroSceneId;
  index: number;
  label: string;
  start: number;
  end: number;
  caption: string;
}

export const STORY_DURATION = 25; // seconds per complete loop

export const STORY_STAGES: StoryStage[] = [
  { id: 'explore', index: 1, label: 'Explore', start: 0, end: 4, caption: 'Explore city parking' },
  { id: 'analyze', index: 2, label: 'Analyze', start: 4, end: 8, caption: 'Traffic analysis' },
  { id: 'recommend', index: 3, label: 'Recommend', start: 8, end: 11, caption: 'Smart side-lane match' },
  { id: 'navigate', index: 4, label: 'Navigate', start: 11, end: 17, caption: 'Turn-by-turn guidance' },
  { id: 'park', index: 5, label: 'Park', start: 17, end: 21, caption: 'Slot allocation' },
  { id: 'session', index: 6, label: 'Session', start: 21, end: 25, caption: 'Active parking timer' },
];

export type CityZoneId = 'garden-lane' | 'market-avenue' | 'central-plaza';

export interface ParkingSlotSpec {
  id: string;
  label: string;
  position: Vec3;
  yaw: number;
  defaultOccupied: boolean;
  isHeroTarget?: boolean;
}

export interface CityZoneSpec {
  id: CityZoneId;
  name: string;
  shortType: 'Lot' | 'Garage' | 'Street';
  center3D: Vec3;
  lotSize: [number, number];
  markerPos: Vec3;
  capacity: number;
  baseOccupied: number;
  baseDriveMin: number;
  walkMin: number;
  walkMeters: number;
  fee: number;
  roadWidth: number;
  incomingLimit: number;
  segments: string[];
  slots: ParkingSlotSpec[];
  routePoints: Vec3[];
  upcomingTurn: string;
}

export interface EvaluatedCityZone extends CityZoneSpec {
  available: number;
  recommendation?: Recommendation;
  isRecommended: boolean;
  driveMin: number;
}

export interface SplinePose {
  position: Vec3;
  yaw: number;
  speed: number;
}

export const HERO_SEARCH_QUERY = 'Sitabuldi Market';

// Closed and open piecewise Catmull-Rom spline sampler (deterministic, pure TS).
export class RoadSpline {
  readonly points: readonly Vec3[];
  readonly closed: boolean;
  private table: { t: number; s: number; p: Vec3 }[] = [];
  readonly totalLength: number;

  constructor(points: readonly Vec3[], closed = false) {
    this.points = points;
    this.closed = closed;
    const samples = Math.max(40, points.length * 24);
    let length = 0;
    let prev = this.rawAt(0);
    this.table.push({ t: 0, s: 0, p: prev });
    for (let i = 1; i <= samples; i++) {
      const t = i / samples;
      const p = this.rawAt(t);
      const dx = p[0] - prev[0];
      const dz = p[2] - prev[2];
      length += Math.hypot(dx, dz);
      this.table.push({ t, s: length, p });
      prev = p;
    }
    this.totalLength = Math.max(0.001, length);
  }

  private atIndex(idx: number): Vec3 {
    const n = this.points.length;
    if (this.closed) return this.points[((idx % n) + n) % n];
    return this.points[Math.max(0, Math.min(n - 1, idx))];
  }

  rawAt(u: number): Vec3 {
    const n = this.points.length;
    const segCount = this.closed ? n : n - 1;
    const clampedU = this.closed ? ((u % 1) + 1) % 1 : clamp(u, 0, 1);
    const scaled = clampedU * segCount;
    const seg = Math.min(segCount - 1, Math.floor(scaled));
    const t = scaled - seg;
    const p0 = this.atIndex(seg - 1);
    const p1 = this.atIndex(seg);
    const p2 = this.atIndex(seg + 1);
    const p3 = this.atIndex(seg + 2);
    const t2 = t * t;
    const t3 = t2 * t;
    const interp = (a: number, b: number, c: number, d: number) =>
      0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
    return [interp(p0[0], p1[0], p2[0], p3[0]), interp(p0[1], p1[1], p2[1], p3[1]), interp(p0[2], p1[2], p2[2], p3[2])];
  }

  sampleByArc(fraction: number): { position: Vec3; yaw: number } {
    const targetDist = clamp(fraction, 0, 1) * this.totalLength;
    let lo = 0;
    let hi = this.table.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.table[mid].s < targetDist) lo = mid + 1;
      else hi = mid;
    }
    const idx = Math.max(1, lo);
    const a = this.table[idx - 1];
    const b = this.table[idx];
    const span = Math.max(1e-5, b.s - a.s);
    const alpha = clamp((targetDist - a.s) / span, 0, 1);
    const position: Vec3 = [
      a.p[0] + (b.p[0] - a.p[0]) * alpha,
      a.p[1] + (b.p[1] - a.p[1]) * alpha,
      a.p[2] + (b.p[2] - a.p[2]) * alpha,
    ];
    const ahead = this.rawAt(Math.min(1, b.t + 0.004));
    const behind = this.rawAt(Math.max(0, a.t - 0.004));
    const dx = ahead[0] - behind[0];
    const dz = ahead[2] - behind[2];
    const yaw = Math.atan2(dx, dz);
    return { position, yaw };
  }

  samplePoints(count: number): Vec3[] {
    const out: Vec3[] = [];
    for (let i = 0; i < count; i++) {
      out.push(this.sampleByArc(i / Math.max(1, count - 1)).position);
    }
    return out;
  }
}

export const CITY_ZONES: CityZoneSpec[] = [
  {
    id: 'garden-lane',
    name: 'Garden Side Lane',
    shortType: 'Lot',
    center3D: [14, 0.04, -12.5],
    lotSize: [11, 6.2],
    markerPos: [14, 3.3, -12.5],
    capacity: 14,
    baseOccupied: 4, // 10 available spaces initially
    baseDriveMin: 3,
    walkMin: 2,
    walkMeters: 160,
    fee: 20,
    roadWidth: 10.5,
    incomingLimit: 10,
    segments: ['side-lane-north'],
    upcomingTurn: 'Turn left onto Garden Side Lane',
    routePoints: [
      [-19, 0.16, 3.8],
      [-13.5, 0.16, 3.8],
      [-13.5, 0.16, -2.5],
      [-13.5, 0.16, -9.2],
      [-4, 0.16, -9.2],
      [6.5, 0.16, -9.2],
      [10.8, 0.16, -9.6],
      [10.8, 0.16, -12.2],
    ],
    slots: [
      { id: 'gl-1', label: 'Slot 01', position: [10.8, 0.06, -12.5], yaw: Math.PI, defaultOccupied: false, isHeroTarget: true },
      { id: 'gl-2', label: 'Slot 02', position: [13.0, 0.06, -12.5], yaw: Math.PI, defaultOccupied: false },
      { id: 'gl-3', label: 'Slot 03', position: [15.2, 0.06, -12.5], yaw: Math.PI, defaultOccupied: true },
      { id: 'gl-4', label: 'Slot 04', position: [17.4, 0.06, -12.5], yaw: Math.PI, defaultOccupied: false },
    ],
  },
  {
    id: 'market-avenue',
    name: 'Market Avenue Bay',
    shortType: 'Street',
    center3D: [11.5, 0.04, 10.6],
    lotSize: [9.5, 5.0],
    markerPos: [11.5, 3.1, 10.6],
    capacity: 12,
    baseOccupied: 7, // 5 available spaces
    baseDriveMin: 3,
    walkMin: 2,
    walkMeters: 150,
    fee: 0,
    roadWidth: 7.4,
    incomingLimit: 6,
    segments: ['main-corridor'],
    upcomingTurn: 'Continue straight on Main Avenue',
    routePoints: [
      [-23, 0.16, 3.8],
      [-12, 0.16, 3.8],
      [-1.5, 0.16, 3.8],
      [11.5, 0.16, 3.8],
      [11.5, 0.16, 10.0],
    ],
    slots: [
      { id: 'ma-1', label: 'Slot 01', position: [9.2, 0.06, 10.8], yaw: 0, defaultOccupied: true },
      { id: 'ma-2', label: 'Slot 02', position: [11.5, 0.06, 10.8], yaw: 0, defaultOccupied: false },
      { id: 'ma-3', label: 'Slot 03', position: [13.8, 0.06, 10.8], yaw: 0, defaultOccupied: true },
    ],
  },
  {
    id: 'central-plaza',
    name: 'Central Plaza Garage',
    shortType: 'Garage',
    center3D: [-8.5, 0.04, 10.6],
    lotSize: [8.8, 5.0],
    markerPos: [-8.5, 3.3, 10.6],
    capacity: 16,
    baseOccupied: 8, // 8 available spaces
    baseDriveMin: 5,
    walkMin: 4,
    walkMeters: 310,
    fee: 40,
    roadWidth: 9.0,
    incomingLimit: 8,
    segments: ['south-connector'],
    upcomingTurn: 'Turn right at Central Plaza',
    routePoints: [
      [-23, 0.16, 3.8],
      [-16.5, 0.16, 3.8],
      [-13.5, 0.16, 7.2],
      [-13.5, 0.16, 14.8],
      [-8.5, 0.16, 14.8],
      [-8.5, 0.16, 11.2],
    ],
    slots: [
      { id: 'cp-1', label: 'Slot A1', position: [-10.7, 0.06, 10.5], yaw: 0, defaultOccupied: false },
      { id: 'cp-2', label: 'Slot A2', position: [-8.5, 0.06, 10.5], yaw: 0, defaultOccupied: true },
      { id: 'cp-3', label: 'Slot A3', position: [-6.3, 0.06, 10.5], yaw: 0, defaultOccupied: false },
    ],
  },
];

// Evaluates city zones using the real @lane/core rank() optimization objective.
export function evaluateHeroCity(congestion: number, parkedInGarden: boolean, now = 1_700_000_000_000): EvaluatedCityZone[] {
  const congestionFactor = clamp(congestion, 0, 1);
  const candidates: Candidate[] = CITY_ZONES.map((spec, idx) => {
    const isMainCorridor = spec.segments.includes('main-corridor');
    const occupied = spec.id === 'garden-lane' && parkedInGarden ? spec.baseOccupied + 1 : spec.baseOccupied;
    const driveDelay = isMainCorridor ? congestionFactor * 4.2 : congestionFactor * 0.25;
    const trafficMultiplier = isMainCorridor ? 1 + congestionFactor * 1.9 : 1 + congestionFactor * 0.1;

    const zone: Zone = {
      id: spec.id,
      name: spec.name,
      center: { lat: 21.145 + idx * 0.002, lng: 79.080 + idx * 0.002 },
      capacity: spec.capacity,
      approved: true,
      verifiedAt: now - 4 * 60_000,
      polygon: [],
      roadWidth: spec.roadWidth,
      parkedWidth: 2.0,
      minPassage: 4.5,
      incomingLimit: spec.incomingLimit,
      side: 'left',
      direction: 'two-way',
      access: 'clear',
      windows: [{ days: [0, 1, 2, 3, 4, 5, 6], start: 0, end: 0 }],
      segments: spec.segments,
      fee: spec.fee,
      restrictions: 'Illustrative simulation zone',
      verifiedNotes: 'Hero city simulation',
    };

    return {
      zone,
      occupied,
      history: [{ hour: 17, external: isMainCorridor ? 3 : 1, departures: 2, minutes: 60 }],
      meanStayMinutes: 60,
      evidence: {
        verifiedAt: zone.verifiedAt,
        independent: 5,
        agreement: 0.96,
        gpsQuality: 0.92,
        reliability: 0.95,
        unknownRisk: 0.1,
      },
      route: {
        drive: spec.baseDriveMin + driveDelay,
        walk: spec.walkMin,
        drivingMeters: 850 + idx * 140,
        walkingMeters: spec.walkMeters,
        traffic: trafficMultiplier,
        trafficAware: true,
        delayMinutes: driveDelay,
      },
    };
  });

  // Simulate competing drivers heading toward the congested Main Avenue bay during traffic surge.
  const intents: Demand[] = congestionFactor > 0.35
    ? [
        { id: 'sim-1', userId: 'sim-d1', zoneId: 'market-avenue', createdAt: now - 60_000, eta: now + 3 * 60_000, expiresAt: now + 12 * 60_000, status: 'NAVIGATING' },
        { id: 'sim-2', userId: 'sim-d2', zoneId: 'market-avenue', createdAt: now - 45_000, eta: now + 4 * 60_000, expiresAt: now + 12 * 60_000, status: 'NAVIGATING' },
      ]
    : [];

  const ranked = rank(candidates, intents, now, defaultWeights);
  const topId = ranked[0]?.zone.id ?? 'garden-lane';

  return CITY_ZONES.map((spec, idx) => {
    const rec = ranked.find(r => r.zone.id === spec.id);
    const cand = candidates[idx];
    const occupied = spec.id === 'garden-lane' && parkedInGarden ? spec.baseOccupied + 1 : spec.baseOccupied;
    const available = Math.max(0, spec.capacity - occupied);
    const driveMin = Math.max(1, Math.round(rec?.route.drive ?? cand.route.drive));
    return {
      ...spec,
      available,
      recommendation: rec,
      isRecommended: spec.id === topId,
      driveMin,
    };
  }).sort((a, b) => (a.isRecommended ? -1 : b.isRecommended ? 1 : (a.recommendation?.cost ?? 99) - (b.recommendation?.cost ?? 99)));
}

// Smoothstep helper for kinematic deceleration & blending.
export const smoothstep = (edge0: number, edge1: number, x: number) => {
  const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

// Hero vehicle route spline leading into Garden Side Lane -> Slot 01.
export const HERO_DRIVE_SPLINE = new RoadSpline(CITY_ZONES[0].routePoints, false);
export const MARKET_ROUTE_SPLINE = new RoadSpline(CITY_ZONES[1].routePoints, false);
export const PLAZA_ROUTE_SPLINE = new RoadSpline(CITY_ZONES[2].routePoints, false);

export function zoneRouteSpline(zoneId: CityZoneId): RoadSpline {
  if (zoneId === 'market-avenue') return MARKET_ROUTE_SPLINE;
  if (zoneId === 'central-plaza') return PLAZA_ROUTE_SPLINE;
  return HERO_DRIVE_SPLINE;
}

// Background urban traffic loops strictly aligned to carriageways (never crossing buildings).
export const MAIN_EASTBOUND_LOOP = new RoadSpline([
  [-26, 0.16, 3.8],
  [-8, 0.16, 3.8],
  [12, 0.16, 3.8],
  [26, 0.16, 3.8],
  [26, 0.16, -2.2],
  [10, 0.16, -2.2],
  [-10, 0.16, -2.2],
  [-26, 0.16, -2.2],
], true);

export const CROSS_AVENUE_LOOP = new RoadSpline([
  [-2.6, 0.16, -21],
  [-2.6, 0.16, -9],
  [-2.6, 0.16, 12],
  [-2.6, 0.16, 20],
  [2.2, 0.16, 20],
  [2.2, 0.16, 10],
  [2.2, 0.16, -12],
  [2.2, 0.16, -21],
], true);

export const SIDE_DISTRICT_LOOP = new RoadSpline([
  [-13.5, 0.16, -9.2],
  [-2, 0.16, -9.2],
  [19.5, 0.16, -9.2],
  [19.5, 0.16, 15.2],
  [2.2, 0.16, 15.2],
  [-13.5, 0.16, 15.2],
], true);

export interface BuildingSpec {
  id: string;
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  style: 'commercial' | 'modern' | 'civic' | 'shopfront';
  tone: string;
  accent: string;
  awning?: string;
}

// Architectural buildings placed cleanly inside blocks clear of every carriageway and parking bay.
export const CITY_BUILDINGS: BuildingSpec[] = [
  // North-West residential & modern block (x < -16.5, z < -5)
  { id: 'b-nw-1', x: -22.5, z: -14.5, w: 6.4, d: 5.2, h: 7.4, style: 'modern', tone: '#e7ece8', accent: '#284a3a' },
  { id: 'b-nw-2', x: -22.2, z: -7.6, w: 5.6, d: 4.2, h: 4.4, style: 'shopfront', tone: '#ebe3d5', accent: '#365847', awning: '#2a6b4e' },
  // North-Center commercial corridor (between x=-10.5..-5.2, z=-18..-12)
  { id: 'b-nc-1', x: -7.9, z: -15.4, w: 4.6, d: 4.6, h: 6.8, style: 'modern', tone: '#dce4df', accent: '#1f3e31' },
  // North-East hub & destination market block (x=5..17, z=-21..-16)
  { id: 'b-ne-1', x: 7.5, z: -18.5, w: 5.8, d: 4.6, h: 8.6, style: 'civic', tone: '#e9ede9', accent: '#18382b' },
  { id: 'b-ne-2', x: 14.5, z: -19.0, w: 6.0, d: 4.4, h: 5.4, style: 'commercial', tone: '#e3ded2', accent: '#2c5140', awning: '#c87f47' },
  { id: 'b-ne-3', x: 25.5, z: -14.5, w: 6.2, d: 5.4, h: 9.2, style: 'modern', tone: '#dfe6e2', accent: '#224637' },
  // Mid-West & Mid-Center shopfront pavilions safely set back between Main Ave and North Side Lane (low height keeps side-lane route visible)
  { id: 'b-mw-1', x: -8.0, z: -5.7, w: 4.4, d: 2.2, h: 2.1, style: 'shopfront', tone: '#ede6d8', accent: '#2f5343', awning: '#2c6b4d' },
  { id: 'b-mc-1', x: 7.8, z: -5.7, w: 4.6, d: 2.2, h: 2.2, style: 'shopfront', tone: '#e7e4db', accent: '#284a3b', awning: '#4d7c58' },
  { id: 'b-mc-2', x: 14.2, z: -5.7, w: 4.2, d: 2.2, h: 2.4, style: 'commercial', tone: '#e1e8e3', accent: '#1f3f31' },
  // East skyline towers outside eastern loop (x >= 23)
  { id: 'b-me-1', x: 25.6, z: -6.8, w: 5.4, d: 4.6, h: 6.6, style: 'commercial', tone: '#e5eae6', accent: '#244537' },
  { id: 'b-se-1', x: 25.4, z: 9.5, w: 5.6, d: 5.8, h: 8.0, style: 'modern', tone: '#dce3de', accent: '#1c392d' },
  // South-West commercial district (x < -16.8, z > 7)
  { id: 'b-sw-1', x: -22.2, z: 10.6, w: 6.2, d: 5.4, h: 7.2, style: 'modern', tone: '#e4ebe6', accent: '#214133' },
  { id: 'b-sw-2', x: -21.8, z: 19.6, w: 5.6, d: 4.4, h: 4.8, style: 'shopfront', tone: '#eae2d4', accent: '#365646', awning: '#bd6d3d' },
  // South outer row (z > 18.5)
  { id: 'b-so-1', x: -8.5, z: 20.0, w: 6.6, d: 4.4, h: 5.6, style: 'commercial', tone: '#e5e9e5', accent: '#254838' },
  { id: 'b-so-2', x: 8.5, z: 20.0, w: 6.8, d: 4.4, h: 6.2, style: 'modern', tone: '#dde5e0', accent: '#1d3c2f' },
];

export interface StorySnapshot {
  time: number;
  stage: StoryStage;
  congestionLevel: number; // 0..1 on main corridor
  routeReveal: number; // 0..1 lime ribbon progress
  heroPose: SplinePose;
  heroBrakeLights: boolean;
  parkedComplete: boolean;
  remainingMeters: number;
  etaMinutes: number;
  sessionSecondsLeft: number;
  zones: EvaluatedCityZone[];
  recommendedZone: EvaluatedCityZone;
}

export function getStorySnapshot(storyTime: number, extraExtendSeconds = 0): StorySnapshot {
  const t = ((storyTime % STORY_DURATION) + STORY_DURATION) % STORY_DURATION;
  const stage = STORY_STAGES.find(s => t >= s.start && t < s.end) ?? STORY_STAGES[0];

  // Traffic wave rises during Scene 02 (4-8s) and remains congested while LANE bypasses it, then clears at loop reset.
  const rise = smoothstep(4.0, 7.6, t);
  const fadeEnd = 1 - smoothstep(23.8, 25.0, t);
  const congestionLevel = rise * fadeEnd;

  // Route reveal animates cleanly during Scene 03 (8-11s) and stays visible through arrival.
  const routeReveal = t >= 8.0 && t < 21.8 ? smoothstep(8.0, 10.6, t) : 0;

  // Hero driving fraction along HERO_DRIVE_SPLINE:
  // Idle near start during Scenes 01-03 (0-11s), drives cleanly during Scene 04 (11-17s -> frac 0.05..0.84),
  // decelerates smoothly & turns into parking slot during Scene 05 (17-20.5s -> frac 0.84..1.0).
  let driveFrac = 0.04;
  let speedFactor = 0;
  let heroBrakeLights = false;

  if (t < 11.0) {
    // Gentle creep onto approach before left turn
    driveFrac = 0.02 + smoothstep(0, 11.0, t) * 0.06;
    speedFactor = t < 10.5 ? 0.12 : 0;
  } else if (t < 17.0) {
    const p = smoothstep(11.0, 17.0, t);
    driveFrac = 0.08 + p * 0.76; // 0.08 -> 0.84
    speedFactor = 1.0 - 0.25 * smoothstep(15.5, 17.0, t);
  } else if (t < 20.4) {
    const p = smoothstep(17.0, 20.4, t);
    driveFrac = 0.84 + p * 0.16; // 0.84 -> 1.0 (inside Slot 01)
    speedFactor = Math.max(0, 0.75 * (1 - p));
    heroBrakeLights = p > 0.25;
  } else {
    driveFrac = 1.0;
    speedFactor = 0;
    heroBrakeLights = t < 21.2;
  }

  const sampled = HERO_DRIVE_SPLINE.sampleByArc(driveFrac);
  const parkedComplete = t >= 20.1;

  // Remaining distance in scaled urban meters (maps spline remaining fraction to 460 m approach).
  const remainingMeters = parkedComplete ? 0 : Math.max(15, Math.round((1 - driveFrac) * 460));
  const etaMinutes = Math.max(1, Math.ceil((remainingMeters / 460) * 3));

  // Real ticking 1-hour session countdown during Scene 06 (21s -> 25s: 60:00 -> 59:59 -> 59:58 -> 59:57 -> 59:56).
  const elapsedSessionSec = t >= 21.0 ? Math.floor(t - 21.0) : 0;
  const sessionSecondsLeft = Math.max(0, 3600 + extraExtendSeconds - elapsedSessionSec);

  const zones = evaluateHeroCity(congestionLevel, parkedComplete);
  const recommendedZone = zones[0];

  return {
    time: t,
    stage,
    congestionLevel,
    routeReveal,
    heroPose: {
      position: sampled.position,
      yaw: sampled.yaw,
      speed: speedFactor * 9.0,
    },
    heroBrakeLights,
    parkedComplete,
    remainingMeters,
    etaMinutes,
    sessionSecondsLeft,
    zones,
    recommendedZone,
  };
}

export function formatTimerSeconds(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
