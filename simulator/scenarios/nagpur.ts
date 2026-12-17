import type { Candidate, Point, Zone } from '@lane/core';
export const nagpur: Point = { lat: 21.146, lng: 79.083 };
export const landmarks = [
  { name: 'Sitabuldi Interchange', point: { lat: 21.14349, lng: 79.08047 } },
  { name: 'Zero Mile Stone', point: { lat: 21.14979, lng: 79.08059 } },
  { name: 'Maharajbagh', point: { lat: 21.14426, lng: 79.07282 } },
  { name: 'Futala Lake', point: { lat: 21.15684, lng: 79.04281 } },
];
const definitions = [
  ['s1', 'Market Lane', 21.14462, 79.08152, 18, 8],
  ['s2', 'Station Approach', 21.14913, 79.08766, 24, 15],
  ['s3', 'Garden Side Lane', 21.14402, 79.07540, 14, 12],
  ['s4', 'Museum Approach', 21.15165, 79.07534, 12, 12],
  ['s5', 'Central Avenue Bay', 21.15087, 79.09232, 20, 8],
] as const;

export function demoCandidates(now: number): Candidate[] {
  return definitions.map(([id, name, lat, lng, capacity, occupied], index) => {
    const zone: Zone = {
      id, name, center: { lat, lng }, capacity, approved: index !== 4, verifiedAt: now - (index + 1) * 15 * 60_000,
      polygon: [{ lat: lat - 0.0003, lng: lng - 0.00025 }, { lat: lat + 0.0003, lng: lng - 0.00025 },
        { lat: lat + 0.0003, lng: lng + 0.00025 }, { lat: lat - 0.0003, lng: lng + 0.00025 }],
      roadWidth: 9 + index, parkedWidth: 2, minPassage: 4.5, incomingLimit: 8 + index, side: 'left', direction: 'two-way',
      access: 'clear', windows: [{ days: [0, 1, 2, 3, 4, 5, 6], start: 0, end: 0 }], segments: ['demo-' + id],
      fee: 0, restrictions: 'Synthetic survey, demonstration only', verifiedNotes: 'Sandbox data',
    };
    return { zone, occupied, history: [{ hour: 10, external: 1, departures: 1, minutes: 30 }],
      evidence: { verifiedAt: zone.verifiedAt, independent: 4, agreement: .95, gpsQuality: .9, reliability: .95, unknownRisk: .16 },
      route: { drive: 4 + index, walk: 3 + index, drivingMeters: 1000, walkingMeters: 200 } };
  });
}
