import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, type Mode } from './api';
import { bookingActive, getBookings, listenBookings, physical, readProfile, type Booking, type BookingAction, type BookingInput, type BookingPage } from './bookings-api';

type ChangeInput = { location?: { lat: number; lng: number; accuracy: number }; notes?: string; minutes?: number };
type BookingState = {
  data?: BookingPage;
  error: string;
  now: number;
  pending: boolean;
  refresh: () => Promise<void>;
  hold: (input: BookingInput) => Promise<Booking>;
  change: (id: string, action: BookingAction, body?: ChangeInput) => Promise<Booking>;
};

const Context = createContext<BookingState | null>(null);
const clock = () => performance.now();

export function BookingProvider({ mode, ready = true, backendError = false, children }: { mode: Mode; ready?: boolean; backendError?: boolean; children: ReactNode }) {
  const [data, setData] = useState<BookingPage>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [now, setNow] = useState(Date.now());
  const anchor = useRef<{ server: number; monotonic: number } | undefined>(undefined);
  const requestKeys = useRef(new Map<string, string>());
  const fired = useRef(new Set<string>());
  const channelRef = useRef<BroadcastChannel | undefined>(undefined);
  const [notification, setNotification] = useState('');
  const active = data?.active.find(physical);

  const refresh = useCallback(async () => {
    const start = clock();
    try {
      const result = await getBookings(mode);
      if (anchor.current && result.serverNow < anchor.current.server - 1000) return;
      const finish = clock();
      anchor.current = { server: result.serverNow + (finish - start) / 2, monotonic: finish };
      setNow(anchor.current.server);
      setData(previous => !previous || result.serverNow >= previous.serverNow ? result : previous);
      setError('');
    } catch (err) {
      const status = (err as { status?: number }).status;
      const raw = err instanceof Error ? err.message.toLowerCase() : '';
      if (status === 404 || raw.includes('endpoint') || raw.includes('not found') || raw.includes('failed to fetch') || (status !== undefined && status >= 500)) {
        setError('We couldn’t load your parking details. Try again.');
      } else if (status === 401 || status === 403) {
        setError('Please sign in to view your active parking.');
      } else {
        setError('We couldn’t refresh your parking details. Try again.');
      }
    }
  }, [mode]);

  useEffect(() => {
    if (backendError) {
      setError('We couldn’t load your parking details. Try again.');
      return;
    }
    if (!ready) return;
    let unsubscribe: (() => void) | undefined;
    let listening = true;
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel('lane-bookings-' + mode);
      channelRef.current = ch;
      ch.onmessage = () => { if (listening) void refresh(); };
    }
    void refresh();
    void listenBookings(mode, () => { if (listening) void refresh(); })
      .then(cleanup => { if (listening) unsubscribe = cleanup; else cleanup?.(); }).catch(() => {});
    const sync = () => { if (!document.hidden) void refresh(); };
    window.addEventListener('online', sync);
    document.addEventListener('visibilitychange', sync);
    const poll = window.setInterval(sync, mode === 'sandbox' ? 4000 : 12000);
    return () => {
      listening = false;
      unsubscribe?.();
      channelRef.current?.close();
      channelRef.current = undefined;
      clearInterval(poll);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('online', sync);
    };
  }, [mode, ready, backendError, refresh]);

  useEffect(() => {
    const timer = setInterval(() => {
      const basis = anchor.current;
      if (basis) setNow(basis.server + clock() - basis.monotonic);
    }, 500);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!active || !readProfile().reminders) return;
    const minute = Math.ceil((active.end - now) / 60000);
    const threshold = [0, 1, 5, 15].find(value => minute <= value);
    if (threshold === undefined) return;
    const key = active.id + ':' + active.end + ':' + threshold;
    if (fired.current.has(key)) return;
    fired.current.add(key);
    const body = threshold === 0
      ? 'Your authorized parking window has expired. Depart or extend your session.'
      : 'Parking ends in ' + threshold + ' min.';
    setNotification(body);
    if ('Notification' in window && Notification.permission === 'granted') {
      try { new Notification('LANE Parking', { body }); } catch { /* In-app reminder remains visible. */ }
    }
  }, [active?.id, active?.end, now]);

  async function command(scope: string, path: string, payload: object) {
    if (!navigator.onLine) throw new Error('Reconnect before changing your booking.');
    let key = requestKeys.current.get(scope);
    if (!key) { key = crypto.randomUUID(); requestKeys.current.set(scope, key); }
    setPending(true);
    try {
      const result = await api<Booking>(mode, path, { ...payload, key });
      requestKeys.current.delete(scope);
      setData(previous => previous ? {
        ...previous,
        active: [...previous.active.filter(item => item.id !== result.id), ...(bookingActive(result) ? [result] : [])],
        history: [result, ...previous.history.filter(item => item.id !== result.id)],
      } : previous);
      channelRef.current?.postMessage({ type: 'updated', id: result.id });
      await refresh();
      return result;
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status !== undefined && status < 500) requestKeys.current.delete(scope);
      throw err;
    } finally {
      setPending(false);
    }
  }

  const value: BookingState = {
    data,
    error,
    now,
    pending,
    refresh,
    hold: input => command('hold:' + JSON.stringify(input), '/bookings', input),
    change: (id, action, body = {}) => command(id + ':' + action + ':' + JSON.stringify(body), '/bookings/' + id, { action, ...body }),
  };

  return (
    <Context.Provider value={value}>
      {children}
      {notification && (
        <div className="app-toast" role="status">
          <span>{notification}</span>
          <button onClick={() => setNotification('')} aria-label="Dismiss reminder">×</button>
        </div>
      )}
    </Context.Provider>
  );
}

export function useBookings() {
  const value = useContext(Context);
  if (!value) throw new Error('Booking state is unavailable.');
  return value;
}
