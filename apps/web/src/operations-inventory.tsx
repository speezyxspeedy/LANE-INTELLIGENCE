import { useEffect, useState } from 'react';
import { CircleParking, Layers3, MapPin, RefreshCw, Save, ShieldCheck } from 'lucide-react';
import { vehicleTypes, type InventoryPolicy, type ParkingSlot, type VehicleType } from '@lane/core';
import { api, dateText, type Dashboard, type Mode } from './api';
import { bookingStateLabel, physical, type Booking } from './bookings-api';
import { errorMessage } from './booking-ui';
import { CityMap } from './map';

type InventoryOverview = {
  policies: InventoryPolicy[];
  slots: ParkingSlot[];
  reservations: Booking[];
  serverNow: number;
};

const defaultPolicy = (id: string): InventoryPolicy => ({
  id, kind: 'capacity', enabled: false, authorizedCapacity: 0,
  authorizationRef: '', vehicles: ['car'], minMinutes: 15, maxMinutes: 240, defaultMinutes: 60, holdMinutes: 2, graceMinutes: 10, advanceMinutes: 0,
});

export type InventoryTab = 'Overview' | 'Inventory' | 'Reservations' | 'Occupancy' | 'Overstays' | 'Traffic' | 'Operator settings';

function Vehicles({ selected, onChange }: { selected: VehicleType[]; onChange: (values: VehicleType[]) => void }) {
  return (
    <div className="action-row">
      {vehicleTypes.map(vehicle => (
        <label key={vehicle} className="check">
          <input type="checkbox" checked={selected.includes(vehicle)}
            onChange={event => onChange(event.target.checked ? [...selected, vehicle] : selected.filter(item => item !== vehicle))}/>
          {vehicle}
        </label>
      ))}
    </div>
  );
}

export function OperationsInventory({ mode, dashboard, activeTab }: { mode: Mode; dashboard: Dashboard; activeTab?: InventoryTab }) {
  const [tab, setTab] = useState<InventoryTab>(activeTab ?? 'Overview');
  const [data, setData] = useState<InventoryOverview>();
  const [zoneId, setZone] = useState(dashboard.zones[0]?.id ?? '');
  const [policy, setPolicy] = useState<InventoryPolicy>(defaultPolicy(zoneId));
  const [slot, setSlot] = useState<ParkingSlot>();
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (activeTab) setTab(activeTab);
  }, [activeTab]);

  const record = dashboard.zones.find(zone => zone.id === zoneId);
  const rows = data?.reservations ?? [];
  const completed = rows.filter(item => item.checkedInAt !== null && item.checkedOutAt !== null);
  const volume = rows.filter(item => item.status !== 'HOLD' && item.status !== 'EXPIRED').length;
  const cancelled = rows.filter(item => item.status === 'CANCELLED').length;
  const pastArrival = dashboard.events.filter(item => item.kind === 'arrival').reduce<Record<string, number>>((total, item) => {
    const hour = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }).format(item.at);
    total[hour] = (total[hour] ?? 0) + 1; return total;
  }, {});

  async function refresh() {
    const output = await api<InventoryOverview>(mode, '/admin/inventory');
    setData(output);
    return output;
  }

  useEffect(() => { void refresh().catch(err => setError(errorMessage(err))); }, [mode]);
  useEffect(() => { setPolicy(data?.policies.find(item => item.id === zoneId) ?? defaultPolicy(zoneId)); setSlot(undefined); }, [data, zoneId]);

  async function write(task: () => Promise<unknown>, label: string) {
    setError(''); setNotice(''); setBusy(true);
    try { await task(); await refresh(); setNotice(label); } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }

  function createSlot() {
    if (!record) return;
    setSlot({
      id: crypto.randomUUID(), zoneId, number: '', point: record.zone.center, vehicles: policy.vehicles,
      windows: record.zone.windows, accessible: false, reservable: true, evidence: 'UNKNOWN', observedAt: 0,
    });
    setPicking(true);
  }

  const stateTable = (items: Booking[]) => items.length ? (
    <div className="table-wrap"><table><thead>
      <tr><th>Confirmation</th><th>Facility</th><th>Window starts</th><th>Window ends</th><th>State</th><th>Operator actions</th></tr>
    </thead><tbody>{items.map(item => (
      <tr key={item.id}>
        <th>{item.confirmation}</th>
        <td>{item.zoneName}{item.slotNumber ? ' / ' + item.slotNumber : ''}</td>
        <td>{dateText(item.start)}</td>
        <td>{dateText(item.end)}</td>
        <td>{bookingStateLabel(item.status)}</td>
        <td><div className="action-row">
          {item.status === 'CONFIRMED' && <button className="secondary" disabled={busy} onClick={() => void write(
            () => api(mode, '/admin/bookings/' + item.id, { key: crypto.randomUUID(), action: 'verify-arrival' }), 'Operator verified arrival.',
          )}>Verify arrival</button>}
          {physical(item) && <button className="secondary" disabled={busy} onClick={() => {
            if (window.confirm('Confirm that the vehicle has physically departed.')) void write(
              () => api(mode, '/admin/bookings/' + item.id, { key: crypto.randomUUID(), action: 'verify-departure' }), 'Operator verified departure.',
            );
          }}>Verify departure</button>}
          {(item.status === 'HOLD' || item.status === 'CONFIRMED') && <button className="text-button" disabled={busy} onClick={() => {
            if (window.confirm('Cancel this customer reservation?')) void write(
              () => api(mode, '/admin/bookings/' + item.id, { key: crypto.randomUUID(), action: 'cancel' }), 'Reservation cancelled.',
            );
          }}>Cancel</button>}
        </div></td>
      </tr>
    ))}</tbody></table></div>
  ) : <p className="empty-state">No matching reservations.</p>;

  const totalAuthorized = data?.policies.filter(item => item.enabled).reduce((sum, item) => sum + item.authorizedCapacity, 0) ?? 0;
  const totalOccupied = dashboard.zones.reduce((sum, item) => sum + item.occupied, 0);
  const totalCapacity = dashboard.zones.reduce((sum, item) => sum + item.zone.capacity, 0);

  return (
    <section className="panel operations-inventory">
      <div className="section-title">
        <h2><Layers3 size={17}/> {tab}</h2>
        <button className="secondary" onClick={() => void write(async () => {}, 'Inventory refreshed.')} disabled={busy}>
          <RefreshCw size={15}/> Refresh
        </button>
      </div>
      {error && <p className="alert error" role="alert">{error}</p>}
      {notice && <p className="alert success" role="status">{notice}</p>}
      {!data && !error && <div className="skeleton-line" role="status">Loading managed inventory…</div>}

      {data && tab === 'Overview' && <>
        <div className="stats-grid">
          <div className="panel"><strong>{totalAuthorized}</strong><span>Authorized capacity</span></div>
          <div className="panel"><strong>{rows.filter(item => item.status === 'CONFIRMED').length}</strong><span>Confirmed bookings</span></div>
          <div className="panel"><strong>{totalOccupied}/{totalCapacity}</strong><span>Physical occupancy</span></div>
          <div className="panel"><strong>{rows.filter(item => item.status === 'OVERSTAY').length}</strong><span>Overstays</span></div>
        </div>
        <p className="quiet-copy">
          {completed.length ? Math.round(completed.reduce((sum, item) => sum + (item.checkedOutAt! - item.checkedInAt!) / 60000, 0) / completed.length) + ' min average completed stay' : 'No completed stays recorded.'}
          {' · '}{volume ? Math.round(cancelled * 100 / volume) + '% booking cancellation rate' : 'No booking cancellation rate yet.'}
          {' · '}{dashboard.zones.filter(item => !item.confidence.stale).length}/{dashboard.zones.length} zones with fresh evidence.
          {' · '}Utilization: {totalCapacity ? Math.round(100 * totalOccupied / totalCapacity) + '%' : '—'}.
        </p>
        <h3>Active &amp; upcoming bookings</h3>
        {stateTable(rows.filter(item => ['HOLD', 'CONFIRMED', 'CHECKED_IN', 'OVERSTAY'].includes(item.status)).slice(0, 12))}
        <h3>Arrival demand by hour (IST)</h3>
        {Object.entries(pastArrival).sort().map(([hour, quantity]) => <p key={hour}>{hour}:00 · {quantity} arrivals</p>)}
        {!Object.keys(pastArrival).length && <p className="empty-state">No recorded arrivals yet.</p>}
      </>}

      {data && tab === 'Reservations' && <><p>Most recent 200 stored bookings.</p>{stateTable(rows)}</>}

      {data && tab === 'Overstays' && <>
        <p className="quiet-copy">Overstayed vehicles keep their physical space marked occupied until the driver or operator confirms physical departure.</p>
        {stateTable(rows.filter(item => item.status === 'OVERSTAY'))}
      </>}

      {data && tab === 'Traffic' && <>
        <h3>Observed road stress &amp; approach load</h3>
        <p className="quiet-copy">Live Google Routes traffic runs per trip request when configured. Below are live local road stress ratios and incoming vehicle demand per zone.</p>
        <div className="table-wrap"><table><thead><tr><th>Zone</th><th>Road stress</th><th>Incoming intents</th><th>Physical occupied</th><th>Remaining passage</th></tr></thead><tbody>
          {dashboard.zones.map(zone => (
            <tr key={zone.id}>
              <th>{zone.zone.name}</th>
              <td>{Math.round(zone.stress * 100)}/100</td>
              <td>{dashboard.intents.filter(i => i.zoneId === zone.id).length}/{zone.zone.incomingLimit}</td>
              <td>{zone.occupied}/{zone.zone.capacity}</td>
              <td>{(zone.zone.roadWidth - zone.zone.parkedWidth).toFixed(1)} m</td>
            </tr>
          ))}
        </tbody></table></div>
      </>}

      {data && tab === 'Operator settings' && (
        <div className="quiet-copy"><ShieldCheck size={17}/> Operator access uses Firebase custom claims provisioned by an authorized project administrator.</div>
      )}

      {data && tab === 'Inventory' && (
        <div className="ops-grid">
          <form className="experiment-form" onSubmit={event => {
            event.preventDefault();
            void write(() => api(mode, '/admin/inventory', policy, undefined, 'PUT'), 'Booking permissions saved.');
          }}>
            <h3>Operator authorization</h3>
            <label>Parking zone
              <select value={zoneId} onChange={event => setZone(event.target.value)}>
                {dashboard.zones.map(zone => <option value={zone.id} key={zone.id}>{zone.zone.name}</option>)}
              </select>
            </label>
            <label className="check"><input type="checkbox" checked={policy.enabled} onChange={event => setPolicy({ ...policy, enabled: event.target.checked })}/> Allow reservations</label>
            <label>Inventory type
              <select value={policy.kind} onChange={event => setPolicy({ ...policy, kind: event.target.value as InventoryPolicy['kind'] })}>
                <option value="capacity">Authorized zone capacity</option>
                <option value="individual">Individually mapped spaces</option>
              </select>
            </label>
            <label>Authorization reference<input maxLength={300} value={policy.authorizationRef} onChange={event => setPolicy({ ...policy, authorizationRef: event.target.value })}/></label>
            <Vehicles selected={policy.vehicles} onChange={vehicles => setPolicy({ ...policy, vehicles })}/>
            <div className="form-grid">
              {([
                ['authorizedCapacity', 'Authorized capacity'], ['minMinutes', 'Minimum duration (min)'], ['defaultMinutes', 'Default duration (min)'],
                ['maxMinutes', 'Maximum duration (min)'], ['holdMinutes', 'Hold (min)'], ['graceMinutes', 'Arrival grace (min)'], ['advanceMinutes', 'Advance booking (min)'],
              ] as const).map(([key, label]) => (
                <label key={key}>{label}
                  <input type="number" min="0" step="1" required value={policy[key]}
                    onChange={event => setPolicy({ ...policy, [key]: Number(event.target.value) })}/>
                </label>
              ))}
            </div>
            <button className="primary" disabled={busy || !zoneId}><Save size={16}/> Save booking policy</button>
          </form>

          <section className="experiment-form">
            <div className="section-title">
              <h3>Mapped spaces</h3>
              <button className="secondary" disabled={data.policies.find(item => item.id === zoneId)?.kind !== 'individual'} onClick={createSlot}>
                <CircleParking size={16}/> Add mapped space
              </button>
            </div>
            {data.slots.filter(item => item.zoneId === zoneId).map(item => (
              <button className="secondary" key={item.id} onClick={() => { setSlot(item); setPicking(false); }}>
                Space {item.number} · {item.evidence.toLowerCase().replaceAll('_', ' ')}
              </button>
            ))}
            {slot && record && (
              <form className="experiment-form" onSubmit={event => {
                event.preventDefault();
                void write(() => api(mode, '/admin/slots', slot, undefined, 'PUT'), 'Mapped space saved.');
              }}>
                <button type="button" className="text-button" onClick={() => setPicking(!picking)}>
                  <MapPin size={16}/>{picking ? 'Click the map to set the slot point' : 'Place on map'}
                </button>
                <CityMap zones={[]} origin={slot.point} compact selecting={picking} onPick={point => { if (picking) { setSlot({ ...slot, point }); setPicking(false); } }}/>
                <div className="form-grid">
                  <label>Space number<input value={slot.number} required onChange={event => setSlot({ ...slot, number: event.target.value })}/></label>
                  <label>Occupancy evidence
                    <select value={slot.evidence} onChange={event => setSlot({ ...slot, evidence: event.target.value as ParkingSlot['evidence'] })}>
                      {['UNKNOWN', 'AVAILABLE', 'OCCUPIED', 'UNAVAILABLE', 'OUT_OF_SERVICE'].map(status => <option key={status}>{status}</option>)}
                    </select>
                  </label>
                  <label>Latitude<input type="number" step="any" value={slot.point.lat} onChange={event => setSlot({ ...slot, point: { ...slot.point, lat: Number(event.target.value) } })}/></label>
                  <label>Longitude<input type="number" step="any" value={slot.point.lng} onChange={event => setSlot({ ...slot, point: { ...slot.point, lng: Number(event.target.value) } })}/></label>
                </div>
                <Vehicles selected={slot.vehicles} onChange={vehicles => setSlot({ ...slot, vehicles })}/>
                <label className="check"><input type="checkbox" checked={slot.accessible} onChange={event => setSlot({ ...slot, accessible: event.target.checked })}/> Accessible</label>
                <label className="check"><input type="checkbox" checked={slot.reservable} onChange={event => setSlot({ ...slot, reservable: event.target.checked })}/> Reservable</label>
                <label>Slot operating hours
                  <select value={JSON.stringify(slot.windows) === JSON.stringify(record.zone.windows) ? 'facility' : 'slot'} onChange={event => {
                    if (event.target.value === 'facility') setSlot({ ...slot, windows: record.zone.windows });
                    else setSlot({ ...slot, windows: [{ days: [1, 2, 3, 4, 5], start: 540, end: 1020 }] });
                  }}>
                    <option value="facility">Use facility hours</option>
                    <option value="slot">Custom weekly hours</option>
                  </select>
                </label>
                {JSON.stringify(slot.windows) !== JSON.stringify(record.zone.windows) && (
                  <label>Weekly windows (days and minutes)
                    <textarea defaultValue={JSON.stringify(slot.windows)} onBlur={event => {
                      try { setSlot({ ...slot, windows: JSON.parse(event.target.value) }); } catch { setError('Enter valid weekly windows JSON.'); }
                    }}/>
                  </label>
                )}
                <button className="primary" disabled={busy}>Save parking space</button>
              </form>
            )}
          </section>
        </div>
      )}
    </section>
  );
}
