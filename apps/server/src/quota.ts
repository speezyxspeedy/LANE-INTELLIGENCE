import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { cityTime } from '@lane/core';
import { HttpError } from './routes';

export type ServerQuotaApi = 'routes_drive' | 'routes_walk' | 'places_server';

type PersistedQuota = {
  date: string;
  counts: Record<ServerQuotaApi, number>;
};

const emptyCounts = (): Record<ServerQuotaApi, number> => ({
  routes_drive: 0,
  routes_walk: 0,
  places_server: 0,
});

export function istDayKey(timestamp: number): string {
  return cityTime(timestamp).toISOString().slice(0, 10);
}

/**
 * Enforces a strict daily per-API request ceiling (default 100/day) with optional file persistence.
 */
export class DailyQuotaLimiter {
  private date: string;
  private counts: Record<ServerQuotaApi, number>;

  constructor(
    readonly limit = 100,
    private stateFile?: string,
    private clock = Date.now,
  ) {
    this.date = istDayKey(this.clock());
    this.counts = emptyCounts();
    this.load();
  }

  private rollDayIfNeeded() {
    const today = istDayKey(this.clock());
    if (today !== this.date) {
      this.date = today;
      this.counts = emptyCounts();
      this.save();
    }
  }

  private load() {
    if (!this.stateFile || !existsSync(this.stateFile)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.stateFile, 'utf8')) as Partial<PersistedQuota>;
      if (parsed.date === this.date && parsed.counts) {
        this.counts = {
          routes_drive: Math.max(0, Math.floor(parsed.counts.routes_drive ?? 0)),
          routes_walk: Math.max(0, Math.floor(parsed.counts.routes_walk ?? 0)),
          places_server: Math.max(0, Math.floor(parsed.counts.places_server ?? 0)),
        };
      }
    } catch {
      // Corrupt quota file resets cleanly for the active day.
    }
  }

  private save() {
    if (!this.stateFile) return;
    try {
      writeFileSync(this.stateFile, JSON.stringify({ date: this.date, counts: this.counts }, null, 2), 'utf8');
    } catch {
      // Non-fatal in read-only containers; in-memory enforcement remains active.
    }
  }

  tryConsume(api: ServerQuotaApi): boolean {
    this.rollDayIfNeeded();
    if (this.counts[api] >= this.limit) return false;
    this.counts[api]++;
    this.save();
    return true;
  }

  consumeOrThrow(api: ServerQuotaApi) {
    if (!this.tryConsume(api)) {
      throw new HttpError(429, `Daily ${api} quota (${this.limit}/day) reached. Resets at midnight IST.`);
    }
  }

  status() {
    this.rollDayIfNeeded();
    const entry = (api: ServerQuotaApi) => ({
      used: this.counts[api],
      remaining: Math.max(0, this.limit - this.counts[api]),
      limit: this.limit,
    });
    return {
      date: this.date,
      limit: this.limit,
      apis: {
        routes_drive: entry('routes_drive'),
        routes_walk: entry('routes_walk'),
        places_server: entry('places_server'),
      },
    };
  }
}
