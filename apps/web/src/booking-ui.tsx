import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, ArrowRight, CalendarClock, Check, CircleParking, Clock3, Footprints, MapPin, Navigation, X } from 'lucide-react';
import { vehicleTypes, type VehicleType } from '@lane/core';
import { api, dateText, gps, type Mode, type ZoneView } from './api';
import { useBookings } from './booking-state';
import { bookingStateLabel, countdown, getBookings, physical, readProfile, type Booking, type BookingInput, type Quote } from './bookings-api';
import { t } from './i18n';

export function errorMessage(error: unknown, fallback = 'We couldn’t load your parking details. Try again.') {
  const status = (error as { status?: number } | undefined)?.status;
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const lower = raw.toLowerCase();
  if (status === 404 || lower.includes('endpoint') || lower.includes('not found')) {
    return fallback;
  }
  if (status === 401 || status === 403 || lower.includes('sign in') || lower.includes('unauthorized')) {
    return 'Please sign in to access your bookings.';
  }
  if (status === 429 || lower.includes('quota')) {
    return 'Search and routing are busy right now. Please try again in a moment.';
  }
  if ((status !== undefined && status >= 500) || lower.includes('failed to fetch') || lower.includes('network') || lower.includes('timed out') || lower.includes('load failed')) {
    return 'We couldn’t reach the parking service. Check your connection and try again.';
  }
  if (lower.includes('firebase_') || lower.includes('vite_') || lower.includes('/api/')) {
    return fallback;
  }
  return raw || fallback;
}
const durationOptions = [15, 30, 45, 60, 120, 180, 240];

function defaultIstInput(offsetMs = 30 * 60_000) {
  const ist = new Date(Date.now() + offsetMs + 330 * 60_000);
  return ist.toISOString().slice(0, 16);
}

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog ref={dialog} className="lane-sheet" aria-label={title} onCancel={event => { event.preventDefault(); onClose(); }}>
      <div className="sheet-head"><h2>{title}</h2><button className="icon-button" aria-label="Close" onClick={onClose}><X size={20}/></button></div>
      {children}
    </dialog>
  );
}

export function BookingSheet({ mode, zone, initialMinutes, onClose, onNavigate }: {
  mode: Mode;
  zone: ZoneView;
  initialMinutes?: number;
  onClose: () => void;
  onNavigate: (booking: Booking) => void;
}) {
  const inventory = zone.inventory!;
  const { hold, change, now, pending } = useBookings();
  const vehiclePref = readProfile().vehicle;
  const startMinutes = initialMinutes && initialMinutes >= inventory.minMinutes && initialMinutes <= inventory.maxMinutes
    ? initialMinutes : inventory.defaultMinutes;
  const [vehicle, setVehicle] = useState(inventory.vehicles.includes(vehiclePref) ? vehiclePref : inventory.vehicles[0]);
  const [duration, setDuration] = useState(durationOptions.includes(startMinutes) ? String(startMinutes) : 'custom');
  const [custom, setCustom] = useState(startMinutes);
  const [scheduled, setScheduled] = useState(false);
  const [starts, setStarts] = useState(() => defaultIstInput(30 * 60_000));
  const [quote, setQuote] = useState<Quote>();
  const [loading, setLoading] = useState(false);
  const [slotId, setSlotId] = useState('');
  const [booking, setBooking] = useState<Booking>();
  const [error, setError] = useState('');
  const [revision, retry] = useState(0);

  const minutes = duration === 'custom' ? Math.max(inventory.minMinutes, Math.min(inventory.maxMinutes, custom || inventory.minMinutes)) : Number(duration);
  const parsedStart = scheduled && starts ? Date.parse((starts.length === 16 ? starts + ':00' : starts) + '+05:30') : undefined;
  const requestedStart = parsedStart && Number.isFinite(parsedStart) ? parsedStart : undefined;

  useEffect(() => {
    if (booking || (scheduled && !requestedStart)) return;
    const signal = new AbortController();
    setLoading(true); setError(''); setQuote(undefined); setSlotId('');
    const timer = setTimeout(() => {
      const input: BookingInput = { zoneId: zone.id, vehicle, minutes, ...(requestedStart ? { startsAt: requestedStart } : {}) };
      api<Quote>(mode, '/booking-quote', input, signal.signal).then(setQuote).catch(err => {
        if (!signal.signal.aborted) setError(errorMessage(err));
      }).finally(() => { if (!signal.signal.aborted) setLoading(false); });
    }, 180);
    return () => { clearTimeout(timer); signal.abort(); };
  }, [mode, zone.id, vehicle, minutes, scheduled, requestedStart, booking, revision]);

  const operate = async (action: () => Promise<Booking>) => {
    setError('');
    try {
      const result = await action();
      setBooking(result.status === 'CANCELLED' ? undefined : result);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const held = booking?.status === 'HOLD';

  return (
    <Sheet title={booking?.status === 'CONFIRMED' ? 'Booking confirmed' : held ? 'Review your booking' : 'Reserve parking'} onClose={onClose}>
      <div className="sheet-body">
        <div className="booking-place">
          <span className="booking-glyph">{booking?.status === 'CONFIRMED' ? <Check/> : <CircleParking/>}</span>
          <div>
            <h3>{zone.zone.name}</h3>
            <p>{inventory.kind === 'individual' ? 'Assigned space' : 'Reserved parking'}</p>
          </div>
        </div>
        {booking ? <>
          <dl className="booking-facts">
            <div><dt>Confirmation</dt><dd>{held ? 'Pending confirmation' : booking.confirmation}</dd></div>
            <div><dt>Parking window</dt><dd>{dateText(booking.start)} – {dateText(booking.end)}</dd></div>
            <div><dt>Check in by</dt><dd>{dateText(booking.graceUntil)}</dd></div>
            <div><dt>Duration</dt><dd>{Math.round((booking.end - booking.start) / 60000)} min</dd></div>
            <div><dt>Vehicle</dt><dd>{booking.vehicle}{booking.slotNumber ? ' · Space ' + booking.slotNumber : ''}</dd></div>
          </dl>
          <p className="quiet-copy">{zone.zone.restrictions || 'Follow posted facility rules. The authorized window ends at the time shown.'}</p>
          {held ? <div className="action-row">
            <button className="primary" disabled={pending || now >= booking.holdUntil} onClick={() => void operate(() => change(booking.id, 'confirm'))}>
              Confirm reservation <ArrowRight size={16}/>
            </button>
            <span className="time-chip"><Clock3 size={14}/> {countdown(booking.holdUntil - now)}</span>
            {now >= booking.holdUntil && <button className="secondary" onClick={() => { setBooking(undefined); retry(revision + 1); }}>Check availability again</button>}
          </div> : <div className="action-row">
            <button className="primary" onClick={() => onNavigate(booking)}><Navigation size={16}/> Start navigation</button>
            <button className="secondary" disabled={pending} onClick={() => void operate(() => change(booking.id, 'cancel'))}>Cancel booking</button>
          </div>}
        </> : <>
          <div className="booking-selectors">
            <label>Vehicle
              <select value={vehicle} onChange={event => setVehicle(event.target.value as VehicleType)}>
                {vehicleTypes.filter(item => inventory.vehicles.includes(item)).map(item => <option key={item}>{item}</option>)}
              </select>
            </label>
            <label>Parking duration
              <select value={duration} onChange={event => setDuration(event.target.value)}>
                {durationOptions.filter(item => item >= inventory.minMinutes && item <= inventory.maxMinutes)
                  .map(item => <option key={item} value={item}>{item === 60 ? '1 hour' : item > 60 ? item / 60 + ' hours' : item + ' minutes'}</option>)}
                <option value="custom">Custom</option>
              </select>
            </label>
            {duration === 'custom' && <label>Minutes ({inventory.minMinutes}–{inventory.maxMinutes})
              <input type="number" min={inventory.minMinutes} max={inventory.maxMinutes} value={custom} onChange={event => setCustom(Number(event.target.value))}/>
            </label>}
            {!!inventory.advanceMinutes && <label>Arrival
              <select value={scheduled ? 'later' : 'now'} onChange={event => {
                const isLater = event.target.value === 'later';
                setScheduled(isLater);
                if (isLater && !starts) setStarts(defaultIstInput(30 * 60_000));
              }}>
                <option value="now">Book now</option>
                <option value="later">Schedule arrival</option>
              </select>
            </label>}
            {scheduled && <label>Arrival date and time (IST)
              <input type="datetime-local" value={starts} onChange={event => setStarts(event.target.value)}/>
            </label>}
          </div>
          {loading && <div className="skeleton-line" role="status">Checking availability…</div>}
          {quote && <>
            <p className="inventory-count">{quote.available} {quote.available === 1 ? 'space' : 'spaces'} available for this window</p>
            {quote.layout.length > 0 && <div className="slot-layout" aria-label="Mapped parking spaces">
              {quote.layout.map(slot => {
                const available = quote.slots.some(item => item.id === slot.id) && quote.available > 0;
                return (
                  <button key={slot.id} type="button" aria-pressed={slotId === slot.id} disabled={!available} onClick={() => setSlotId(slot.id)}>
                    <CircleParking size={17}/>
                    <strong>Space {slot.number}</strong>
                    <small>{available ? (slot.accessible ? 'Accessible' : 'Available') : 'Unavailable for this time'}</small>
                  </button>
                );
              })}
            </div>}
          </>}
          <p className="quiet-copy">{zone.zone.restrictions || 'Follow posted facility rules.'} {zone.zone.fee > 0 ? 'Listed facility price ₹' + zone.zone.fee + '.' : ''}</p>
          <button className="primary full" disabled={!quote?.available || pending} onClick={() => void operate(() => hold({
            zoneId: zone.id, vehicle, minutes, ...(requestedStart ? { startsAt: requestedStart } : {}), ...(slotId ? { slotId } : {}),
          }))}>Review booking <ArrowRight size={16}/></button>
        </>}
        {error && (
          <div className="alert error" role="alert">
            <span>{error}</span>{' '}
            {error.toLowerCase().includes('sign in')
              ? <a className="text-button" href="/profile">Sign in</a>
              : <button className="text-button" onClick={() => retry(revision + 1)}>Try again</button>}
          </div>
        )}
      </div>
    </Sheet>
  );
}

export function BookingCard({ booking, mode, onNavigate, onFind }: {
  booking: Booking; mode: Mode; onNavigate: (booking: Booking) => void; onFind: (booking: Booking) => void;
}) {
  const { now, change, pending } = useBookings();
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<'arrive' | 'depart' | 'extend' | 'cancel'>();
  const [notes, setNotes] = useState('');
  const [extension, setExtension] = useState(30);
  const parked = physical(booking);
  const remaining = booking.end - now;
  const isOverstay = parked && remaining <= 0;
  const totalWindow = Math.max(1, booking.end - booking.start);
  const progress = Math.max(0, Math.min(1, remaining / totalWindow));
  const status = isOverstay ? 'Overstay' : bookingStateLabel(booking.status);

  async function execute() {
    if (!dialog) return;
    setError('');
    try {
      const location = dialog === 'arrive' && mode === 'live' ? await gps() : undefined;
      await change(booking.id, dialog, {
        ...(location ? { location } : {}),
        ...(dialog === 'arrive' ? { notes } : {}),
        ...(dialog === 'extend' ? { minutes: extension } : {}),
      });
      setDialog(undefined);
    } catch (err) {
      setError(errorMessage(err, 'We couldn’t update your parking. Try again.'));
    }
  }

  return (
    <article className={'reservation-card' + (isOverstay ? ' overstay-card' : '')}>
      <div className="reservation-header">
        <span className="booking-glyph"><CircleParking size={23}/></span>
        <div>
          <h3>{booking.zoneName}</h3>
          <p>{booking.slotNumber ? 'Slot ' + booking.slotNumber : booking.zoneName} · {booking.vehicle}</p>
        </div>
        <span className={'status-chip' + (isOverstay ? ' warning' : '')}>{status}</span>
      </div>

      {parked ? <div className="timer-wrap timer-hero">
        <div
          className={'parking-timer parking-timer-lg' + (isOverstay ? ' overstay' : remaining <= 5 * 60_000 ? ' expiring' : '')}
          aria-label="Remaining parking time"
          role="timer"
          style={{ '--progress': progress } as React.CSSProperties}
        >
          <span>
            {isOverstay ? '+' + countdown(Math.abs(remaining)) : countdown(remaining)}
            <small>{isOverstay ? 'Overstay' : 'Time left'}</small>
          </span>
        </div>
        <dl className="booking-facts">
          <div><dt>Parking</dt><dd>{booking.zoneName}</dd></div>
          <div><dt>{booking.slotNumber ? 'Slot' : 'Zone'}</dt><dd>{booking.slotNumber ? 'Space ' + booking.slotNumber : booking.zoneName}</dd></div>
          <div><dt>Booked until</dt><dd>{dateText(booking.end)}</dd></div>
        </dl>
      </div> : <p className="booking-date"><CalendarClock size={16}/> {dateText(booking.start)} – {dateText(booking.end)}</p>}

      {isOverstay && (
        <p className="alert error" role="status">
          <AlertTriangle size={15}/> Time has expired. Extend your parking or tap End parking once you leave.
        </p>
      )}

      {parked && <div className="action-row active-parking-actions">
        <button className="secondary" disabled={pending} onClick={() => { setError(''); setDialog('extend'); }}>{t('extendParking')}</button>
        <button className="secondary" onClick={() => onFind(booking)}><Footprints size={16}/> {t('findMyCar')}</button>
        <button className="primary" disabled={pending} onClick={() => { setError(''); setDialog('depart'); }}>{t('endParking')}</button>
      </div>}

      {booking.status === 'CONFIRMED' && <div className="action-row">
        <button className="primary" onClick={() => onNavigate(booking)}><Navigation size={16}/> Start navigation</button>
        <button className="secondary" disabled={pending} onClick={() => { setError(''); setDialog('arrive'); }}>Confirm arrival</button>
        <button className="text-button" onClick={() => { setError(''); setDialog('cancel'); }}>Cancel booking</button>
      </div>}

      {booking.status === 'HOLD' && <div className="action-row">
        <button className="primary" disabled={pending || now >= booking.holdUntil} onClick={() => {
          void change(booking.id, 'confirm').catch(err => setError(errorMessage(err)));
        }}>Confirm reservation</button>
        <span>{countdown(booking.holdUntil - now)}</span>
        <button className="text-button" onClick={() => setDialog('cancel')}>Cancel hold</button>
      </div>}

      <details className="instructions">
        <summary>Booking details</summary>
        <p>Booking ID: <strong>{booking.confirmation}</strong></p>
        <p>Vehicle: {booking.vehicle}{booking.slotNumber ? ' · Space ' + booking.slotNumber : ''}</p>
        <p>Booked until: {dateText(booking.end)}</p>
        {booking.notes && <p>Notes: {booking.notes}</p>}
      </details>

      {error && !dialog && <p className="alert error" role="alert">{error}</p>}

      {dialog && (
        <Sheet title={dialog === 'arrive' ? 'Confirm parking' : dialog === 'depart' ? 'Confirm departure' : dialog === 'cancel' ? 'Cancel booking' : 'Extend parking'} onClose={() => setDialog(undefined)}>
          <div className="sheet-body">
            {dialog === 'arrive' && <>
              <p>Confirm while stationary after parking in your booked space.</p>
              <label className="sheet-field">Parking notes (optional)
                <textarea value={notes} maxLength={280} onChange={event => setNotes(event.target.value)} placeholder="For example, level 2 near the lift"/>
              </label>
            </>}
            {dialog === 'depart' && <p>Confirm after your vehicle has left the space so it opens for other drivers.</p>}
            {dialog === 'cancel' && <p>Your booked parking window will be released immediately.</p>}
            {dialog === 'extend' && <label className="sheet-field">Additional time
              <select value={extension} onChange={event => setExtension(Number(event.target.value))}>
                {[15, 30, 45, 60, 120].map(value => <option key={value} value={value}>{value} minutes</option>)}
              </select>
            </label>}
            {error && <p className="alert error" role="alert">{error}</p>}
            <button className="primary" disabled={pending} onClick={() => void execute()}>
              {dialog === 'arrive' ? 'Start parking session'
                : dialog === 'depart' ? 'Vehicle has departed'
                : dialog === 'cancel' ? 'Confirm cancellation'
                : 'Confirm extension'}
            </button>
          </div>
        </Sheet>
      )}
    </article>
  );
}

export function ParkingAccount({ mode, activity, onNavigate, onFind }: {
  mode: Mode; activity: boolean; onNavigate: (booking: Booking) => void; onFind: (booking: Booking) => void;
}) {
  const { data, error, refresh } = useBookings();
  const [extra, setExtra] = useState<Booking[]>([]);
  const [cursor, setCursor] = useState<number | null>();
  const [loadError, setLoadError] = useState('');
  const [street, setStreet] = useState<{ id: string; zoneName: string; checkedInAt: number; checkedOutAt: number | null }[]>([]);
  const [streetActive, setStreetActive] = useState<{ id: string; zoneName: string; checkedInAt: number } | null>(null);

  useEffect(() => {
    api<{ session: { id: string; zoneName: string; checkedInAt: number; reservationId?: string } | null; history: { id: string; zoneName: string; reservationId?: string; checkedInAt: number; checkedOutAt: number | null }[] }>(mode, '/state')
      .then(state => {
        setStreetActive(state.session && !state.session.reservationId ? state.session : null);
        setStreet(state.history.filter(item => !item.reservationId));
      }).catch(() => {});
  }, [mode, activity]);

  const items = activity
    ? [...(data?.history ?? []), ...extra].filter((booking, index, list) => list.findIndex(item => item.id === booking.id) === index)
    : data?.active ?? [];

  return (
    <main className="content-page account-page">
      <div className="page-hero">
        <h1>{activity ? t('activityTitle') : t('myParkingTitle')}</h1>
        <p>{activity ? t('activitySubtitle') : t('myParkingSubtitle')}</p>
      </div>
      {error && (
        <div className="panel parking-empty" role="alert">
          <h2>We couldn’t load your parking details</h2>
          <p className="quiet-copy">{error}</p>
          <div className="action-row">
            <button className="primary" onClick={() => void refresh()}>Retry</button>
            {error.toLowerCase().includes('sign in') && <a className="secondary" href="/profile">Sign in</a>}
          </div>
        </div>
      )}
      {!data && !error && <div className="skeleton-line" role="status">Loading your parking…</div>}
      {!!data && !items.length && !street.length && !streetActive && (
        <div className="panel parking-empty">
          <MapPin size={23}/>
          <h2>{activity ? 'No parking history yet' : 'No active parking'}</h2>
          <p className="quiet-copy">{activity ? 'Your completed bookings and sessions will appear here.' : 'Find and reserve a spot or start parking to see your live timer here.'}</p>
          <a className="primary" href={mode === 'live' ? '/live' : '/demo'}>Explore parking <ArrowRight size={16}/></a>
        </div>
      )}
      {!activity && streetActive && (
        <article className="reservation-card">
          <div className="reservation-header">
            <span className="booking-glyph"><CircleParking size={23}/></span>
            <div><h3>{streetActive.zoneName}</h3><p>Advised street parking session</p></div>
            <span className="status-chip">Parked</span>
          </div>
          <p className="booking-date"><Clock3 size={16}/> Checked in at {dateText(streetActive.checkedInAt)}</p>
          <div className="action-row">
            <a className="primary" href="/navigate">Manage on navigation screen <ArrowRight size={16}/></a>
          </div>
        </article>
      )}
      <div className="parking-list">
        {items.map(booking => <BookingCard key={booking.id} booking={booking} mode={mode} onNavigate={onNavigate} onFind={onFind}/>)}
        {activity && street.map(item => (
          <div className="panel" key={item.id + item.checkedInAt}>
            <h3>{item.zoneName}</h3>
            <p>{dateText(item.checkedInAt)}{item.checkedOutAt ? ' – ' + dateText(item.checkedOutAt) : ''}</p>
          </div>
        ))}
      </div>
      {activity && (cursor === undefined ? data?.next : cursor) && (
        <button className="secondary" onClick={() => {
          const before = (cursor === undefined ? data?.next : cursor) ?? undefined;
          void getBookings(mode, before).then(page => { setExtra([...extra, ...page.history]); setCursor(page.next); }).catch(err => setLoadError(errorMessage(err)));
        }}>Load earlier bookings</button>
      )}
      {loadError && <p className="alert error" role="alert">{loadError}</p>}
    </main>
  );
}
