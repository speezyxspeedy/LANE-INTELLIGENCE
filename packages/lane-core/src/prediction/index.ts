import { capacityOf, cityTime, clamp, MINUTE, nonnegative } from '../mathematics';
import type { RateSample } from '../types';

export function predict(input: { capacity: number; occupied: number; etaMinutes: number; now: number; history: RateSample[]; incoming: number; confidence: number; meanStayMinutes?: number }) {
  const total = capacityOf(input.capacity);
  const occupied = clamp(input.occupied, 0, total);
  const etaMinutes = nonnegative(input.etaMinutes);
  const horizon = Math.min(120, etaMinutes);
  const currentFree = total - occupied;
  const hour = cityTime(input.now + horizon * MINUTE / 2).getUTCHours();
  const history = input.history.filter(sample => sample.minutes > 0 && Number.isFinite(sample.minutes));
  const local = history.filter(sample => sample.hour === hour);
  const ema = (samples: RateSample[], field: 'external' | 'departures') => {
    let rate = 0;
    samples.forEach((sample, index) => {
      const value = nonnegative(sample[field]) / sample.minutes;
      rate = index === 0 ? value : 0.35 * value + 0.65 * rate;
    });
    return rate;
  };
  const rate = (field: 'external' | 'departures') => {
    const weight = local.length / (local.length + 3);
    return weight * ema(local, field) + (1 - weight) * ema(history, field);
  };
  const external = horizon * rate('external');
  const durationDepartures = input.meanStayMinutes && input.meanStayMinutes > 0
    ? occupied * (1 - Math.exp(-horizon / input.meanStayMinutes)) : 0;
  const departures = Math.min(occupied, history.length ? horizon * rate('departures') : durationDepartures);
  const incoming = nonnegative(input.incoming);
  const expectedFree = clamp(currentFree + departures - external - incoming, 0, total);
  const confidence = clamp(input.confidence) * (history.length ? 0.8 + 0.2 * Math.min(history.length / 12, 1) : 0.72);
  const risk = total === 0 ? 1 : clamp(0.7 / (1 + expectedFree) + 0.3 * (1 - confidence));
  return { expectedFree, risk, confidence, timestamp: input.now, arrivalAt: input.now + etaMinutes * MINUTE,
    breakdown: { currentFree, departures, external, incoming, horizonMinutes: horizon, coldStart: history.length < 3 } };
}
