import { useEffect, useState, type FormEvent } from 'react';
import { Bell, Clock3, Globe, History, LogOut, MapPin, Shield, Trash2, UserRound } from 'lucide-react';
import { vehicleTypes } from '@lane/core';
import { api, dateText, firebaseConfigured, type Mode } from './api';
import { useBookings } from './booking-state';
import { bookingStateLabel, readProfile, type Profile as Settings } from './bookings-api';
import { errorMessage } from './booking-ui';
import { t, type Language } from './i18n';

export function Profile({ mode, onAccount }: { mode: Mode; onAccount: () => void }) {
  const [user, setUser] = useState<{ uid: string; email: string | null; displayName?: string | null; guest: boolean; provider?: string } | null>(null);
  const [settings, setSettings] = useState(readProfile);
  const [formMode, setFormMode] = useState<'login' | 'register' | 'reset'>('login');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const bookings = useBookings();
  const signed = !!user && !user.guest;
  const canPersistBackend = signed || (mode === 'sandbox' && !firebaseConfigured);

  useEffect(() => {
    if (!firebaseConfigured) return;
    let alive = true;
    let dispose: (() => void) | undefined;
    void import('./firebase-client').then(module => {
      if (alive) dispose = module.observeAccount(setUser);
    }).catch(err => setError(errorMessage(err)));
    return () => { alive = false; dispose?.(); };
  }, []);

  useEffect(() => {
    if (!canPersistBackend) return;
    void api<Settings | null>(mode, '/profile').then(result => {
      if (result) {
        const merged = { ...readProfile(), ...result };
        setSettings(merged);
        localStorage.setItem('lane-profile', JSON.stringify(merged));
      }
    }).catch(() => {});
  }, [mode, canPersistBackend, user?.uid]);

  async function run(action: () => Promise<void>) {
    setNotice(''); setError(''); setBusy(true);
    try { await action(); } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }

  async function saveProfile(next: Settings, msg: string) {
    if (canPersistBackend) {
      await api(mode, '/profile', next, undefined, 'PATCH');
    }
    localStorage.setItem('lane-profile', JSON.stringify(next));
    setNotice(msg);
    onAccount();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(async () => {
      const auth = await import('./firebase-client');
      await auth.authenticate(String(form.get('email')), String(form.get('password') ?? ''), formMode);
      if (formMode === 'reset') setNotice('If this address has an account, check your email for recovery instructions.');
      else { onAccount(); setNotice('You are signed in.'); }
    });
  }

  const activeBookings = bookings.data?.active ?? [];
  const recentHistory = bookings.data?.history.slice(0, 5) ?? [];

  return (
    <main className="content-page profile-page">
      <div className="page-hero">
        <h1>{t('profileTitle')}</h1>
        <p>{t('profileSubtitle')}</p>
      </div>
      {error && <p className="alert error" role="alert">{error}</p>}
      {notice && <p className="alert success" role="status">{notice}</p>}

      <div className="profile-grid">
        <section className="panel experiment-form">
          <h2>Account</h2>
          {signed ? (
            <>
              <p><strong>{user.displayName || user.email || 'Signed-in driver'}</strong></p>
              {user.email && <p className="quiet-copy">{user.email}</p>}
              <button className="secondary" disabled={busy} onClick={() => void run(async () => {
                await (await import('./firebase-client')).logout();
                localStorage.removeItem('lane-profile');
                setSettings(readProfile());
                onAccount();
                setNotice('Signed out.');
              })}><LogOut size={16}/> Sign out</button>
            </>
          ) : firebaseConfigured ? (
            <>
              <div className="segmented">
                {(['login', 'register', 'reset'] as const).map(value => (
                  <button key={value} type="button" className={formMode === value ? 'selected' : ''} onClick={() => setFormMode(value)}>
                    {value === 'login' ? 'Sign in' : value === 'register' ? 'Create account' : 'Reset password'}
                  </button>
                ))}
              </div>
              <form className="experiment-form" key={formMode} onSubmit={submit}>
                <label>Email<input name="email" type="email" autoComplete="email" required/></label>
                {formMode !== 'reset' && <label>Password<input name="password" type="password" autoComplete={formMode === 'register' ? 'new-password' : 'current-password'} minLength={6} required/></label>}
                <button className="primary" disabled={busy}>{formMode === 'login' ? 'Sign in' : formMode === 'register' ? 'Create account' : 'Send reset email'}</button>
              </form>
              <button className="secondary" disabled={busy} onClick={() => void run(async () => {
                await (await import('./firebase-client')).signInWithGoogle();
                onAccount();
              })}>Continue with Google</button>
            </>
          ) : (
            <div className="quiet-copy">
              <p><strong>Guest profile on this device</strong></p>
              <p>Your bookings, saved places, and vehicle preferences are stored locally in this browser.</p>
            </div>
          )}

          <hr style={{ border: 0, borderTop: '1px solid var(--line)', margin: '8px 0' }}/>
          <h3><Clock3 size={15}/> Active parking ({activeBookings.length})</h3>
          {activeBookings.length ? (
            <div className="saved-places">
              {activeBookings.map(item => (
                <div key={item.id} className="saved-row">
                  <span><strong>{item.zoneName}</strong> <small>{bookingStateLabel(item.status)}</small></span>
                  <a className="text-button" href="/parking">Manage</a>
                </div>
              ))}
            </div>
          ) : <p className="quiet-copy">No active bookings or holds.</p>}
        </section>

        <form className="panel experiment-form" onSubmit={event => {
          event.preventDefault();
          void run(() => saveProfile(settings, 'Preferences saved.'));
        }}>
          <h2>Preferences &amp; language</h2>
          <label>Display name
            <input value={settings.name} maxLength={80} onChange={event => setSettings({ ...settings, name: event.target.value })}/>
          </label>
          <div className="form-grid">
            <label>Default vehicle
              <select value={settings.vehicle} onChange={event => setSettings({ ...settings, vehicle: event.target.value as Settings['vehicle'] })}>
                {vehicleTypes.map(vehicle => <option key={vehicle}>{vehicle}</option>)}
              </select>
            </label>
            <label><Globe size={13}/> Language
              <select value={settings.language ?? 'en'} onChange={event => setSettings({ ...settings, language: event.target.value as Language })}>
                <option value="en">English</option>
                <option value="hi">हिन्दी (Hindi)</option>
                <option value="mr">मराठी (Marathi)</option>
              </select>
            </label>
          </div>
          <label className="check">
            <input type="checkbox" checked={settings.reminders} onChange={event => setSettings({ ...settings, reminders: event.target.checked })}/>
            Parking expiration reminders (15m, 5m, 1m, expired)
          </label>
          <label className="check">
            <input type="checkbox" checked={settings.trackLocation} onChange={event => setSettings({ ...settings, trackLocation: event.target.checked })}/>
            Follow my location during foreground navigation
          </label>
          <label className="check">
            <input type="checkbox" checked={settings.voice} onChange={event => setSettings({ ...settings, voice: event.target.checked })}/>
            Spoken turn &amp; arrival guidance
          </label>
          {'Notification' in window && (
            <button type="button" className="secondary" onClick={() => void Notification.requestPermission().then(state => setNotice(state === 'granted' ? 'Parking alerts enabled.' : 'Alerts permission: ' + state))}>
              <Bell size={16}/> {Notification.permission === 'granted' ? 'Parking alerts enabled' : 'Enable parking alerts'}
            </button>
          )}
          <button className="primary" disabled={busy}>Save preferences</button>
        </form>
      </div>

      <div className="profile-grid" style={{ marginTop: 14 }}>
        <section className="panel saved-places">
          <h2>Saved places &amp; Home / Work</h2>
          {!settings.saved.length && <p>Save a destination or add Home and Work below.</p>}
          {settings.saved.map(item => (
            <div className="saved-row" key={item.name}>
              <MapPin size={16}/>
              <strong>{item.name}</strong>
              {item.shortcut && <span className="status-chip">{item.shortcut}</span>}
              <button className="text-button" onClick={() => {
                const next = { ...settings, saved: settings.saved.filter(place => place.name !== item.name) };
                setSettings(next);
                void run(() => saveProfile(next, 'Saved place removed.'));
              }}>Remove</button>
            </div>
          ))}
          <form className="experiment-form" style={{ marginTop: 12 }} onSubmit={event => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const name = String(form.get('name') ?? '').trim();
            const lat = Number(form.get('lat'));
            const lng = Number(form.get('lng'));
            const shortcut: 'home' | 'work' | undefined = form.get('shortcut') === 'home' ? 'home' : form.get('shortcut') === 'work' ? 'work' : undefined;
            if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
            const next: Settings = {
              ...settings,
              saved: [{ name, point: { lat, lng }, ...(shortcut ? { shortcut } : {}) },
                ...settings.saved.filter(item => item.name !== name && (!shortcut || item.shortcut !== shortcut))].slice(0, 20),
            };
            setSettings(next);
            event.currentTarget.reset();
            void run(() => saveProfile(next, 'Saved destination added.'));
          }}>
            <div className="form-grid">
              <label>Label<input name="name" placeholder="Sitabuldi Office" required maxLength={80}/></label>
              <label>Shortcut<select name="shortcut"><option value="">None</option><option value="home">Home</option><option value="work">Work</option></select></label>
              <label>Latitude<input name="lat" type="number" step="any" defaultValue="21.14349" required/></label>
              <label>Longitude<input name="lng" type="number" step="any" defaultValue="79.08047" required/></label>
            </div>
            <button className="secondary" disabled={busy}>Add saved place</button>
          </form>
        </section>

        <section className="panel experiment-form">
          <h2><Shield size={17}/> Privacy &amp; history</h2>
          <label className="check">
            <input
              type="checkbox"
              checked={settings.privacy?.saveSearchHistory ?? true}
              onChange={event => setSettings({
                ...settings,
                privacy: { foregroundOnlyAck: settings.privacy?.foregroundOnlyAck ?? true, saveSearchHistory: event.target.checked },
              })}
            />
            Save recent destinations on this device
          </label>
          <p className="quiet-copy">
            Your location is used only while navigating to parking and stops when your trip ends.
          </p>
          <button type="button" className="secondary" onClick={() => {
            localStorage.removeItem('lane-recent-destinations');
            setNotice('Cleared local destination search history.');
          }}><Trash2 size={15}/> Clear search history</button>

          <hr style={{ border: 0, borderTop: '1px solid var(--line)', margin: '8px 0' }}/>
          <h3><History size={15}/> Recent parking</h3>
          {recentHistory.length ? recentHistory.map(item => (
            <div className="saved-row" key={item.id}>
              <span><strong>{item.zoneName}</strong> <small>{dateText(item.createdAt)}</small></span>
              <span className="status-chip">{bookingStateLabel(item.status)}</span>
            </div>
          )) : <p className="quiet-copy">No completed bookings yet.</p>}
          <a className="text-button" href="/activity">View full activity</a>

          <details className="instructions" style={{ marginTop: 12 }}>
            <summary>Developer &amp; operator tools</summary>
            <p className="quiet-copy">Mode: {mode} · Cloud account sync: {firebaseConfigured ? 'Configured' : 'Local guest only'}</p>
            <div className="action-row" style={{ marginTop: 8 }}>
              <a className="secondary" href="/operations">Operations console</a>
              <a className="secondary" href="/intelligence">LANE Intelligence</a>
              <a className="secondary" href="/?debug=1">Map diagnostics</a>
            </div>
          </details>
        </section>
      </div>
    </main>
  );
}
