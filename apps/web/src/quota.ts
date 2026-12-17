export type BrowserQuotaApi = 'maps_js' | 'places_autocomplete' | 'places_details';

type StoredQuota = {
  date: string;
  counts: Record<BrowserQuotaApi, number>;
};

const STORAGE_KEY = 'lane-browser-quota';

function istDateKey(now = Date.now()) {
  return new Date(now + 330 * 60_000).toISOString().slice(0, 10);
}

function emptyCounts(): Record<BrowserQuotaApi, number> {
  return { maps_js: 0, places_autocomplete: 0, places_details: 0 };
}

function configuredLimit() {
  const raw = Number(import.meta.env.VITE_DAILY_API_QUOTA ?? 100);
  return Number.isFinite(raw) && raw >= 1 ? Math.min(10_000, Math.floor(raw)) : 100;
}

class BrowserQuotaLimiter {
  readonly limit = configuredLimit();
  private memory: StoredQuota = { date: istDateKey(), counts: emptyCounts() };

  private read(): StoredQuota {
    const today = istDateKey();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<StoredQuota>;
        if (parsed.date === today && parsed.counts) {
          this.memory = {
            date: today,
            counts: {
              maps_js: Math.max(0, Math.floor(parsed.counts.maps_js ?? 0)),
              places_autocomplete: Math.max(0, Math.floor(parsed.counts.places_autocomplete ?? 0)),
              places_details: Math.max(0, Math.floor(parsed.counts.places_details ?? 0)),
            },
          };
          return this.memory;
        }
      }
    } catch {
      // Fallback to in-memory counter when storage is unavailable.
    }
    if (this.memory.date !== today) {
      this.memory = { date: today, counts: emptyCounts() };
    }
    return this.memory;
  }

  private write(state: StoredQuota) {
    this.memory = state;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota errors.
    }
  }

  tryConsume(api: BrowserQuotaApi): boolean {
    const state = this.read();
    if (state.counts[api] >= this.limit) return false;
    state.counts[api]++;
    this.write(state);
    return true;
  }

  status() {
    const state = this.read();
    const item = (api: BrowserQuotaApi) => ({
      used: state.counts[api],
      remaining: Math.max(0, this.limit - state.counts[api]),
      limit: this.limit,
    });
    return {
      date: state.date,
      limit: this.limit,
      apis: {
        maps_js: item('maps_js'),
        places_autocomplete: item('places_autocomplete'),
        places_details: item('places_details'),
      },
    };
  }
}

export const browserQuota = new BrowserQuotaLimiter();
export { BrowserQuotaLimiter };
