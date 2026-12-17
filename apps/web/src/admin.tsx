import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Activity, AlertTriangle, Check, ClipboardCheck, FileText, Layers3, MapPin, Plus, RotateCcw, Settings2, ShieldCheck, Sliders, Users } from 'lucide-react';
import { defaultWeights, type Zone } from '@lane/core';
import { nagpur } from '@lane/simulator/scenarios/nagpur';
import { api, dateText, firebaseConfigured, signInAdmin, type Dashboard, type Mode, type ZoneView } from './api';
import { CityMap } from './map';
import { OperationsInventory } from './operations-inventory';

const blank = (): Zone => ({
  id: crypto.randomUUID(),
  name: '',
  center: nagpur,
  polygon: [],
  capacity: 0,
  approved: false,
  verifiedAt: 0,
  roadWidth: 0,
  parkedWidth: 0,
  minPassage: 0,
  incomingLimit: 0,
  side: 'left',
  direction: 'two-way',
  access: 'clear',
  windows: [{ days: [0, 1, 2, 3, 4, 5, 6], start: 0, end: 0 }],
  segments: [],
  fee: 0,
  restrictions: '',
  verifiedNotes: '',
});

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

type AdminSection =
  | 'overview'
  | 'map'
  | 'inventory'
  | 'reservations'
  | 'sessions'
  | 'overstays'
  | 'traffic'
  | 'surveys'
  | 'reports'
  | 'weights'
  | 'operators'
  | 'audit';

const sectionTabs: { id: AdminSection; label: string }[] = [
  { id: 'overview', label: 'Operations overview' },
  { id: 'map', label: 'Live parking map' },
  { id: 'inventory', label: 'Parking inventory' },
  { id: 'reservations', label: 'Reservations' },
  { id: 'sessions', label: 'Active sessions' },
  { id: 'overstays', label: 'Overstay management' },
  { id: 'traffic', label: 'Traffic intelligence' },
  { id: 'surveys', label: 'Field surveys' },
  { id: 'reports', label: 'Community reports' },
  { id: 'weights', label: 'Algorithm configuration' },
  { id: 'operators', label: 'Operators & permissions' },
  { id: 'audit', label: 'Audit logs' },
];

export function Admin({ mode, setMode }: { mode: Mode; setMode: (mode: Mode) => void }) {
  const [data, setData] = useState<Dashboard>();
  const [draft, setDraft] = useState<Zone>(blank);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [drawing, setDrawing] = useState(false);
  const [weights, setWeights] = useState(defaultWeights);
  const [section, setSection] = useState<AdminSection>('overview');
  const [authUser, setAuthUser] = useState<{ uid: string; email: string | null; guest: boolean } | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const result = await api<Dashboard>(mode, '/admin');
      setData(result);
      setWeights({ ...defaultWeights, ...result.weights });
      setError('');
    } catch (err) {
      setError(errorText(err));
      setData(undefined);
    }
  }, [mode]);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    if (!firebaseConfigured) return;
    let alive = true;
    let dispose: (() => void) | undefined;
    void import('./firebase-client').then(module => {
      if (alive) dispose = module.observeAccount(setAuthUser);
    }).catch(() => {});
    return () => { alive = false; dispose?.(); };
  }, []);

  async function write(task: () => Promise<unknown>, label: string) {
    setError(''); setNotice('');
    try { await task(); await refresh(); setNotice(label); } catch (err) { setError(errorText(err)); }
  }

  async function operatorEmailLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setAuthBusy(true); setError('');
    try {
      const auth = await import('./firebase-client');
      await auth.authenticate(String(form.get('email')), String(form.get('password')), 'login');
      await refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setAuthBusy(false);
    }
  }

  const patch = (properties: Partial<Zone>) => setDraft(previous => ({ ...previous, ...properties }));
  const occupancy = data?.zones.reduce((sum, zone) => sum + zone.occupied, 0) ?? 0;
  const capacity = data?.zones.reduce((sum, zone) => sum + zone.zone.capacity, 0) ?? 0;
  const hourly = Object.entries((data?.events ?? []).reduce<Record<string, number>>((counts, event) => {
    if (event.kind === 'arrival') { const key = dateText(event.at).split(':')[0]; counts[key] = (counts[key] ?? 0) + 1; }
    return counts;
  }, {})).sort((a, b) => b[1] - a[1]);
  const audited = (data?.observations ?? []).filter(row => row.groundTruth);

  const mapZoneViews: ZoneView[] = (data?.zones ?? []).map(row => ({
    id: row.id,
    zone: row.zone,
    occupied: row.occupied,
    evidence: row.evidence,
    evidenceScore: row.confidence,
    stress: row.stress,
    safety: { allowed: row.zone.approved && row.zone.access === 'clear', reason: row.zone.access, remaining: row.zone.roadWidth - row.zone.parkedWidth },
    inventory: null,
  }));

  return (
    <main className="content-page">
      <div className="page-hero">
        <span className="eyebrow"><ShieldCheck size={17}/> ADMINISTRATION</span>
        <h1>Parking operations</h1>
        <p>Manage field verification, authorized inventory, active sessions, traffic stress, and audit evidence.</p>
      </div>

      <div className="action-row admin-toolbar">
        <button className={'secondary ' + (mode === 'sandbox' ? 'chosen' : '')} onClick={() => setMode('sandbox')}>Sandbox</button>
        <button className={'secondary ' + (mode === 'live' ? 'chosen' : '')} onClick={() => setMode('live')}>Live city</button>
        {firebaseConfigured && (
          <button className="secondary" onClick={() => void signInAdmin().then(refresh).catch(err => setError(errorText(err)))}>
            Sign in with Google
          </button>
        )}
      </div>

      {error && <p className="alert error" role="alert">{error}</p>}
      {notice && <p className="alert success" role="status">{notice}</p>}

      {!data ? (
        <div className="profile-grid">
          <section className="panel experiment-form">
            <h2>Operator authentication required</h2>
            <p className="quiet-copy">
              {authUser && !authUser.guest
                ? `Signed in as ${authUser.email ?? authUser.uid}, which does not currently hold the Firebase custom claim admin=true.`
                : 'Sign in with an authorized operator account to access parking operations.'}
            </p>
            {firebaseConfigured ? (
              <>
                <form className="experiment-form" onSubmit={event => void operatorEmailLogin(event)}>
                  <label>Operator email<input name="email" type="email" required autoComplete="email"/></label>
                  <label>Password<input name="password" type="password" required autoComplete="current-password"/></label>
                  <button className="primary" disabled={authBusy}>Sign in to operations</button>
                </form>
                <button className="secondary" disabled={authBusy} onClick={() => void signInAdmin().then(refresh).catch(err => setError(errorText(err)))}>
                  Continue with Google
                </button>
              </>
            ) : (
              <div className="quiet-copy">
                <p><strong>Local Sandbox Mode:</strong> Firebase Auth is not configured in this workspace. For local development testing, start Vite with <code>$env:LANE_LOCAL_ADMIN='1'; npm run dev</code>.</p>
                <p><strong>Production / Emulator Auth:</strong> Configure Firebase credentials and run <code>npx tsx --env-file=.env scripts/grant-admin.ts AUTH_UID</code> to assign the <code>admin</code> custom claim.</p>
              </div>
            )}
          </section>
          <section className="panel">
            <h2>Operations platform capabilities</h2>
            <p className="quiet-copy">Once authenticated as an operator, this portal provides 12 modules: Operations Overview, Live Map Editor, Managed Inventory, Reservations, Active Sessions, Overstay Management, Traffic Intelligence, Field Surveys, Citizen Reports, Algorithm Weights, Operator Claims, and Audit Logs.</p>
            <a className="secondary" href="/profile">Open account profile</a>
          </section>
        </div>
      ) : (
        <>
          <nav className="ops-nav segmented" aria-label="Operations portal">
            {sectionTabs.map(item => (
              <button key={item.id} className={section === item.id ? 'selected' : ''} onClick={() => setSection(item.id)}>
                {item.label}
              </button>
            ))}
          </nav>

          {(section === 'overview' || section === 'inventory' || section === 'reservations' || section === 'overstays' || section === 'traffic') && (
            <OperationsInventory
              mode={mode}
              dashboard={data}
              activeTab={
                section === 'overview' ? 'Overview'
                  : section === 'inventory' ? 'Inventory'
                  : section === 'reservations' ? 'Reservations'
                  : section === 'overstays' ? 'Overstays'
                  : 'Traffic'
              }
            />
          )}

          {section === 'map' && (
            <section className="panel">
              <div className="section-title">
                <h2><MapPin size={18}/> Live parking operations map</h2>
                <button className="secondary" onClick={() => { setSection('surveys'); setDraft(blank()); }}>
                  <Plus size={15}/> New parking zone
                </button>
              </div>
              <p className="quiet-copy">Select any parking marker to inspect its occupancy or open it in the Field Survey editor.</p>
              <CityMap
                zones={mapZoneViews}
                selected={draft.id}
                onZone={id => {
                  const found = data.zones.find(z => z.id === id);
                  if (found) { setDraft(found.zone); setSection('surveys'); setNotice('Loaded ' + found.zone.name + ' into zone editor.'); }
                }}
              />
            </section>
          )}

          {section === 'sessions' && (
            <section className="panel benchmark">
              <div className="section-title">
                <h2><Activity size={18}/> Active parking sessions &amp; intents</h2>
                <button className="secondary" onClick={() => void write(() => api(mode, '/admin/reconcile', {}), 'Reconciliation complete.')}>
                  <RotateCcw size={15}/> Reconcile state
                </button>
              </div>
              <div className="stats-grid">
                <div className="panel"><strong>{data.sessions.length}</strong><span>Active street sessions</span></div>
                <div className="panel"><strong>{data.intents.length}</strong><span>Incoming intents</span></div>
                <div className="panel"><strong>{capacity ? Math.round(100 * occupancy / capacity) + '%' : '—'}</strong><span>Estimated utilization</span></div>
                <div className="panel"><strong>{data.failed}</strong><span>No recommendation</span></div>
              </div>
              <h3>Checked-in street sessions</h3>
              {!data.sessions.length ? <p className="empty-state">No active street parking sessions.</p> : (
                <div className="table-wrap"><table><thead><tr><th>Zone</th><th>Checked in</th></tr></thead><tbody>
                  {data.sessions.map(row => <tr key={row.id}><th>{row.zoneName}</th><td>{dateText(row.checkedInAt)}</td></tr>)}
                </tbody></table></div>
              )}
              <h3>Active incoming platform intents</h3>
              {!data.intents.length ? <p className="empty-state">No active incoming navigation intents.</p> : (
                <div className="table-wrap"><table><thead><tr><th>Zone</th><th>Status</th><th>Estimated arrival</th><th>Expires</th></tr></thead><tbody>
                  {data.intents.map(row => (
                    <tr key={row.id}>
                      <th>{data.zones.find(zone => zone.id === row.zoneId)?.zone.name ?? row.zoneId}</th>
                      <td>{row.status}</td>
                      <td>{dateText(row.eta)}</td>
                      <td>{dateText(row.expiresAt)}</td>
                    </tr>
                  ))}
                </tbody></table></div>
              )}
            </section>
          )}

          {section === 'surveys' && (
            <>
              <div className="admin-grid">
                <form className="panel experiment-form" onSubmit={event => {
                  event.preventDefault();
                  void write(() => api(mode, '/admin/zones', draft, undefined, 'PUT'), 'Zone saved.');
                }}>
                  <div className="section-title">
                    <h2>{draft.name || 'New parking zone'}</h2>
                    <button type="button" className="secondary" onClick={() => { setDraft(blank()); setDrawing(false); }}><Plus size={16}/> New</button>
                  </div>
                  <label>Existing zones
                    <select value={data.zones.some(zone => zone.id === draft.id) ? draft.id : ''} onChange={event => {
                      const zone = data.zones.find(item => item.id === event.target.value);
                      if (zone) setDraft(zone.zone);
                    }}>
                      <option value="">Select a zone</option>
                      {data.zones.map(zone => <option value={zone.id} key={zone.id}>{zone.zone.name}</option>)}
                    </select>
                  </label>
                  <label>Zone name<input value={draft.name} required onChange={event => patch({ name: event.target.value })}/></label>
                  <div className="form-grid">
                    {([
                      ['capacity', 'Legal capacity'], ['roadWidth', 'Road width (m)'], ['parkedWidth', 'Parked envelope (m)'],
                      ['minPassage', 'Local minimum passage (m)'], ['incomingLimit', 'Incoming intent limit'], ['fee', 'Parking fee (₹)'],
                    ] as const).map(([key, label]) => (
                      <label key={key}>{label}
                        <input type="number" min="0" step={['capacity', 'incomingLimit'].includes(key) ? 1 : '.01'} required value={draft[key]}
                          onChange={event => patch({ [key]: Number(event.target.value) })}/>
                      </label>
                    ))}
                  </div>
                  <div className="form-grid">
                    <label>Parking side<select value={draft.side} onChange={event => patch({ side: event.target.value as Zone['side'] })}>
                      <option value="left">Left</option><option value="right">Right</option><option value="both">Both</option>
                    </select></label>
                    <label>Road direction<select value={draft.direction} onChange={event => patch({ direction: event.target.value as Zone['direction'] })}>
                      <option value="two-way">Two-way</option><option value="one-way">One-way</option>
                    </select></label>
                  </div>
                  <label>Access status<select value={draft.access} onChange={event => patch({ access: event.target.value as Zone['access'] })}>
                    {['clear', 'blocked', 'emergency', 'unsafe', 'prohibited'].map(value => <option key={value}>{value}</option>)}
                  </select></label>
                  <label>Segment IDs (comma separated)
                    <input value={draft.segments.join(',')} onChange={event => patch({ segments: event.target.value.split(',').map(x => x.trim()).filter(Boolean) })}/>
                  </label>
                  <label>Parking windows (day numbers, minute of day)
                    <textarea key={draft.id} defaultValue={JSON.stringify(draft.windows)} onBlur={event => {
                      try { const windows = JSON.parse(event.target.value) as Zone['windows']; if (!Array.isArray(windows)) throw new Error(); patch({ windows }); setError(''); }
                      catch { setError('Enter parking windows as a JSON array.'); }
                    }}/>
                  </label>
                  <label>Restrictions<input value={draft.restrictions} onChange={event => patch({ restrictions: event.target.value })}/></label>
                  <label>Verification notes<textarea value={draft.verifiedNotes} onChange={event => patch({ verifiedNotes: event.target.value })}/></label>
                  <div className="action-row">
                    <button type="button" className="secondary" onClick={() => patch({ verifiedAt: Date.now() })}>Record field verification time</button>
                    <span>{draft.verifiedAt ? dateText(draft.verifiedAt) : 'Unverified'}</span>
                  </div>
                  <label className="check">
                    <input type="checkbox" checked={draft.approved} onChange={event => patch({ approved: event.target.checked })}/>
                    Approved for recommendations
                  </label>
                  <button className="primary"><Check size={16}/> Save zone</button>
                </form>

                <div className="admin-side">
                  <section className="panel">
                    <div className="section-title">
                      <h2>Zone geometry</h2>
                      <button type="button" className="secondary" onClick={() => setDrawing(!drawing)}>
                        <MapPin size={16}/>{drawing ? 'Finish outline' : 'Draw outline'}
                      </button>
                    </div>
                    <CityMap
                      compact
                      zones={[{
                        id: draft.id, zone: draft, occupied: 0,
                        evidence: { verifiedAt: draft.verifiedAt, independent: 0, agreement: 0.5, gpsQuality: 0, reliability: 0.5, unknownRisk: 0.5 },
                        evidenceScore: { score: 0, stale: true }, stress: 0, safety: { allowed: false, reason: '', remaining: 0 },
                      }]}
                      selecting={drawing}
                      onPick={point => {
                        if (drawing) setDraft(previous => {
                          const polygon = [...previous.polygon, point];
                          return {
                            ...previous,
                            polygon,
                            center: {
                              lat: polygon.reduce((sum, vertex) => sum + vertex.lat, 0) / polygon.length,
                              lng: polygon.reduce((sum, vertex) => sum + vertex.lng, 0) / polygon.length,
                            },
                          };
                        });
                      }}
                    />
                    <div className="action-row">
                      <span>{draft.polygon.length} vertices</span>
                      <button type="button" className="text-button" onClick={() => patch({ polygon: draft.polygon.slice(0, -1) })}>Undo point</button>
                      <button type="button" className="text-button" onClick={() => patch({ polygon: [] })}>Clear outline</button>
                    </div>
                  </section>

                  <form className="panel experiment-form" onSubmit={event => {
                    event.preventDefault(); const form = new FormData(event.currentTarget);
                    void write(async () => {
                      const occupied = Number(form.get('occupied'));
                      const history = String(form.get('rates') ?? '').trim();
                      await api(mode, '/admin/survey', {
                        zoneId: draft.id, occupied, at: Date.now(), groundTruth: form.get('groundTruth') === 'on',
                        ...(history ? { history: JSON.parse(history) } : {}),
                      });
                    }, 'Survey recorded.');
                  }}>
                    <h2><ClipboardCheck size={17}/> Physical occupancy survey</h2>
                    <label>Occupied spaces<input name="occupied" type="number" min="0" max={draft.capacity} required/></label>
                    <label>Historical flow samples (optional JSON)<textarea name="rates" placeholder={'[{"hour":10,"external":2,"departures":1,"minutes":30}]'}/></label>
                    <label className="check"><input type="checkbox" name="groundTruth"/> Count is an audit reference</label>
                    <button className="primary" disabled={!data.zones.some(row => row.id === draft.id)}>Record survey for selected zone</button>
                  </form>
                </div>
              </div>

              <section className="panel benchmark">
                <div className="section-title">
                  <h2>Operational evidence &amp; forecast MAE</h2>
                  <button className="secondary" onClick={() => void write(() => api(mode, '/admin/reconcile', {}), 'Reconciliation complete.')}>
                    <RotateCcw size={15}/> Reconcile
                  </button>
                </div>
                <p>
                  {data.events.filter(event => event.kind === 'arrival').length} arrivals · {data.events.filter(event => event.kind === 'departure').length} departures ·{' '}
                  {hourly[0] ? hourly[0][1] + ' arrivals in peak hour' : 'No observed peak'}
                </p>
                <p>
                  {audited.length ? 'Pre-survey estimate MAE ' + (audited.reduce((sum, row) => sum + Math.abs(row.occupied - row.priorEstimate), 0) / audited.length).toFixed(2) + ' spaces' : 'No audited estimate errors yet.'}
                  {' · '}
                  {data.forecastAccuracy.mae === null ? 'No matched arrival forecasts yet.' : `Arrival forecast MAE ${data.forecastAccuracy.mae.toFixed(2)} across ${data.forecastAccuracy.count} forecasts.`}
                </p>
                <div className="table-wrap"><table><thead><tr><th>Zone</th><th>Occupied</th><th>Incoming</th><th>Evidence</th><th>Stress</th><th>Latest survey</th></tr></thead><tbody>
                  {data.zones.map(row => (
                    <tr key={row.id}>
                      <th>{row.zone.name}</th>
                      <td>{row.occupied}/{row.zone.capacity}</td>
                      <td>{data.intents.filter(intent => intent.zoneId === row.id).length}</td>
                      <td>{Math.round(row.confidence.score * 100)}% {row.confidence.stale ? 'stale' : ''}</td>
                      <td>{Math.round(row.stress * 100)}/100</td>
                      <td>{row.evidence.verifiedAt ? dateText(row.evidence.verifiedAt) : 'No survey'}</td>
                    </tr>
                  ))}
                </tbody></table></div>
              </section>
            </>
          )}

          {section === 'reports' && (
            <section className="panel benchmark">
              <h2><AlertTriangle size={18}/> Community reports &amp; potential parking suggestions</h2>
              {!data.reports.length && <p className="empty-state">No community reports submitted yet.</p>}
              {data.reports.map(rep => (
                <article className="recommendation" key={rep.id}>
                  <h3>
                    {rep.kind === 'potential_parking' ? `Suggested zone: ${rep.suggestedName || 'Unnamed'}` : rep.zoneId} · {rep.kind}
                    {rep.occupied !== undefined ? ' · ' + rep.occupied + ' occupied' : ''}
                    {rep.suggestedCapacity !== undefined ? ' · Est. ' + rep.suggestedCapacity + ' spaces' : ''}
                  </h3>
                  <p>{rep.note || 'No notes'} · {rep.nearby ? 'Proximity check passed' : 'Location unavailable'} · <strong>{rep.status}</strong></p>
                  <div className="action-row">
                    {rep.kind === 'potential_parking' && rep.point && (
                      <button className="secondary" onClick={() => {
                        const p = rep.point!;
                        setDraft({
                          ...blank(),
                          name: rep.suggestedName || 'Field Candidate',
                          capacity: rep.suggestedCapacity ?? 8,
                          center: p,
                          polygon: [
                            { lat: p.lat - 0.00025, lng: p.lng - 0.00025 },
                            { lat: p.lat + 0.00025, lng: p.lng - 0.00025 },
                            { lat: p.lat + 0.00025, lng: p.lng + 0.00025 },
                            { lat: p.lat - 0.00025, lng: p.lng + 0.00025 },
                          ],
                          restrictions: rep.note,
                        });
                        setSection('surveys');
                        setNotice('Loaded citizen candidate into Field Survey draft. Complete safety measurements before approving.');
                      }}>Inspect in Field Survey</button>
                    )}
                    {rep.status === 'pending' && (['reviewed', 'dismissed'] as const).map(status => (
                      <button className="secondary" key={status} onClick={() => void write(() => api(mode, '/admin/reports/' + rep.id, { status }), 'Report updated.')}>
                        {status === 'reviewed' ? 'Mark reviewed' : 'Dismiss'}
                      </button>
                    ))}
                  </div>
                </article>
              ))}
            </section>
          )}

          {section === 'weights' && (
            <form className="panel experiment-form" onSubmit={event => {
              event.preventDefault();
              void write(() => api(mode, '/admin/weights', weights, undefined, 'PUT'), 'Weights updated.');
            }}>
              <h2><Sliders size={18}/> LANE 3.0 algorithm configuration</h2>
              <p className="quiet-copy">Equivalent-minute penalty weights applied in the unified objective J(i).</p>
              <div className="form-grid">
                {(Object.keys(weights) as (keyof typeof weights)[]).map(key => (
                  <label key={key}>{key}
                    <input type="number" min="0" max={key === 'walk' ? 20 : 60} step=".05" value={weights[key] ?? 0}
                      onChange={event => setWeights({ ...weights, [key]: Number(event.target.value) })}/>
                  </label>
                ))}
              </div>
              <button className="primary">Update ranking weights</button>
            </form>
          )}

          {section === 'operators' && (
            <section className="panel">
              <h2><Users size={18}/> Operators &amp; permissions</h2>
              <p className="quiet-copy">
                Production operator access requires Firebase Auth custom claims (`admin: true`). No hardcoded administrator credentials exist in this codebase.
              </p>
              <p className="quiet-copy">
                To promote an authorized operator UID, run: <code>npx tsx --env-file=.env scripts/grant-admin.ts AUTH_UID</code> and refresh the user token.
              </p>
              {authUser && <p className="quiet-copy">Current session: {authUser.email ?? authUser.uid} ({authUser.guest ? 'Guest' : 'Authenticated'})</p>}
            </section>
          )}

          {section === 'audit' && (
            <section className="panel benchmark">
              <h2><FileText size={18}/> Audit logs</h2>
              {!(data.audits?.length) ? <p className="empty-state">No audit log records available.</p> : (
                <div className="table-wrap"><table><thead><tr><th>Time (IST)</th><th>Action</th><th>Actor</th><th>Zone</th></tr></thead><tbody>
                  {data.audits.map(log => (
                    <tr key={log.id}>
                      <td>{dateText(log.at)}</td>
                      <th>{log.action}</th>
                      <td>{log.userId}</td>
                      <td>{log.zoneId ?? '—'}</td>
                    </tr>
                  ))}
                </tbody></table></div>
              )}
            </section>
          )}
        </>
      )}
    </main>
  );
}
