import { cityTime, clamp } from '../mathematics';
import type { Zone } from '../types';

export function safety(zone: Zone, timestamp: number) {
  const remaining = zone.roadWidth - zone.parkedWidth;
  if (!zone.approved || !Number.isFinite(zone.verifiedAt) || zone.verifiedAt <= 0 || !zone.segments?.length
    || !zone.polygon || zone.polygon.length < 3 || !zone.windows?.length
    || ![zone.roadWidth, zone.parkedWidth, zone.minPassage, zone.incomingLimit, zone.capacity].every(n => Number.isFinite(n) && n > 0)
    || !['left', 'right', 'both'].includes(zone.side) || !['one-way', 'two-way'].includes(zone.direction)) {
    return { allowed: false, reason: 'Verification incomplete', remaining };
  }
  if (zone.access !== 'clear' || remaining < zone.minPassage) return { allowed: false, reason: 'Access or passage restricted', remaining };
  const local = cityTime(timestamp);
  const day = local.getUTCDay(), minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  const open = zone.windows.some(w => w.start === w.end ? w.days.includes(day)
    : w.start < w.end ? w.days.includes(day) && minute >= w.start && minute < w.end
    : (w.days.includes(day) && minute >= w.start) || (w.days.includes((day + 6) % 7) && minute < w.end));
  return { allowed: open, reason: open ? 'Verified access' : 'Outside permitted hours', remaining };
}

export function roadStress(zone: Zone, occupied: number, incoming: number, traffic?: number) {
  const factors = [
    clamp(occupied / zone.capacity), clamp(zone.minPassage / (zone.roadWidth - zone.parkedWidth)), clamp(incoming / zone.incomingLimit),
  ];
  if (traffic !== undefined && Number.isFinite(traffic)) factors.push(clamp(traffic));
  return factors.reduce((sum, factor) => sum + factor, 0) / factors.length;
}
