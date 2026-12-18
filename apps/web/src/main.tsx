import { Component, lazy, Suspense, useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowRight, BookOpen, CircleParking, Compass, FlaskConical, History, Moon, Navigation, ShieldCheck, Sun, UserRound, WifiOff } from 'lucide-react';
import { NavigationScreen } from './navigation';
import { configStatus, firebaseConfigured, hasRemoteBackend, health, type ConfigStatus, type Mode } from './api';
import { googleMapConfigured } from './map';
import { BookingProvider, useBookings } from './booking-state';
import { ParkingAccount } from './booking-ui';
import { countdown, physical, type Booking } from './bookings-api';
import { t } from './i18n';
import './styles.css';
import './mobility.css';

const Landing = lazy(() => import('./landing').then(module => ({ default: module.LandingPage })));
const Lab = lazy(() => import('./lab').then(module => ({ default: module.Laboratory })));
const Admin = lazy(() => import('./admin').then(module => ({ default: module.Admin })));
const Profile = lazy(() => import('./profile').then(module => ({ default: module.Profile })));

function About() {
  return <main className="content-page"><div className="page-hero"><span className="eyebrow"><BookOpen size={17}/> ABOUT LANE</span><h1>Load-Aware Navigation Engine</h1>
    <p>Parking guidance, authorized reservations and street availability for Nagpur.</p></div>
    <div className="about-grid">{[
      ['Occupancy', 'Field surveys anchor estimated occupancy. Parking arrivals and departures update the estimate, while community evidence helps assess freshness and consistency.'],
      ['Prediction', 'LANE estimates expected free spaces at the driver’s arrival time using external demand, departures and incoming platform drivers.'],
      ['Allocation', 'Expiring intent tokens distribute demand. Parking rights and physical availability remain subject to local rules and conditions.'],
      ['Road stress', 'Surveyed access, permitted times and local passage requirements determine eligibility. Remaining road stress contributes to candidate ranking.'],
      ['Evidence', 'Confidence describes evidence quality. Sparse or conflicting observations and untracked vehicles lower the score.'],
      ['Routing & Traffic', 'Google Routes can supply traffic-aware driving times, polyline speed intervals, and walking routes. LANE ranks parking zones by estimated drive, walk, availability, road stress, evidence, temporal conflicts, and cost.'],
    ].map(([name, description]) => <article className="panel" key={name}><h2>{name}</h2><p>{description}</p></article>)}</div>
    <div className="action-row"><a className="primary" href="/demo">Open sandbox <ArrowRight size={17}/></a><a className="secondary" href="/intelligence">Explore intelligence</a>
      <a className="secondary" href="/operations">Operator sign-in</a></div>
  </main>;
}

class AppBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? <main className="content-page"><div className="panel"><h1>LANE couldn’t load</h1>
      <p>Refresh to reconnect to the parking service.</p><button className="primary" onClick={() => location.reload()}>Reload</button></div></main> : this.props.children;
  }
}

function ParkingIndicator({ open }: { open: () => void }) {
  const { data, now } = useBookings();
  const active = data?.active.find(physical);
  return active ? <button className="persistent-parking" onClick={open} aria-label="Open active parking">
    <CircleParking size={18}/><span>{active.end > now ? countdown(active.end - now) : 'Overstay'}</span></button> : null;
}

function App() {
  const [path, setPath] = useState(location.pathname);
  const [mode, setMode] = useState<Mode>(location.pathname === '/live' ? 'live' : 'sandbox');
  const [live, setLive] = useState(false);
  const [cfg, setCfg] = useState<ConfigStatus>();
  const [ready, setReady] = useState(false);
  const [waking, setWaking] = useState(false);
  const [failure, setFailure] = useState(false);
  const [trip, setTrip] = useState<{ booking: Booking; walk: boolean }>();
  const [askLocation, setAskLocation] = useState(false);
  const [dark, setDark] = useState(() => localStorage.getItem('lane-theme') === 'dark');
  const [epoch, setEpoch] = useState(0);
  const [online, setOnline] = useState(navigator.onLine);

  useEffect(() => {
    function syncPath() { setPath(location.pathname); }
    function connectivity() { setOnline(navigator.onLine); }
    window.addEventListener('popstate', syncPath);
    window.addEventListener('online', connectivity);
    window.addEventListener('offline', connectivity);
    return () => { window.removeEventListener('popstate', syncPath); window.removeEventListener('online', connectivity); window.removeEventListener('offline', connectivity); };
  }, []);

  const checkHealth = () => {
    setFailure(false);
    const wakeHint = hasRemoteBackend ? window.setTimeout(() => setWaking(true), 2500) : undefined;
    void (async () => {
      const status = await health();
      const config = await configStatus().catch(() => undefined);
      if (config) setCfg(config);
      const available = status.live && firebaseConfigured && googleMapConfigured;
      setLive(available);
      if (location.pathname === '/live') setMode(available ? 'live' : 'sandbox');
      else if (location.pathname === '/demo') setMode('sandbox');
      else if (available && localStorage.getItem('lane-mode') !== 'sandbox') setMode('live');
    })().catch(() => { setFailure(true); }).finally(() => {
      if (wakeHint) clearTimeout(wakeHint);
      setWaking(false);
      setReady(true);
    });
  };
  useEffect(checkHealth, []);

  useEffect(() => { document.documentElement.dataset.theme = dark ? 'dark' : 'light'; localStorage.setItem('lane-theme', dark ? 'dark' : 'light'); }, [dark]);

  const open = (url: string) => {
    if (location.pathname !== url) window.history.pushState({}, '', url);
    setPath(url);
  };
  function link(event: MouseEvent<HTMLAnchorElement>, url: string) {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault(); open(url);
  }
  const switchMode = (next: Mode) => {
    if (next === 'live' && !live) return;
    localStorage.setItem('lane-mode', next); setMode(next); setTrip(undefined);
    if (['/explore', '/demo', '/live'].includes(path)) open(next === 'live' ? '/live' : '/demo');
  };

  const landing = path === '/';
  const explore = ['/explore', '/demo', '/live'].includes(path);
  const operations = path === '/operations' || path === '/admin';
  const lab = path === '/intelligence' || path === '/lab';
  const debugMode = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debug');
  const nav = [
    { label: t('navExplore'), href: mode === 'live' ? '/live' : '/explore', active: explore, Icon: Compass },
    { label: t('navNavigate'), href: '/navigate', active: path === '/navigate', Icon: Navigation },
    { label: t('navParking'), href: '/parking', active: path === '/parking', Icon: CircleParking },
    { label: t('navActivity'), href: '/activity', active: path === '/activity' || path === '/history', Icon: History },
    { label: t('navProfile'), href: '/profile', active: path === '/profile', Icon: UserRound },
  ];
  const navigateToBooking = (booking: Booking, walk: boolean) => { setTrip({ booking, walk }); open('/navigate'); };
  const appReady = !hasRemoteBackend || (ready && !failure);

  return (
    <BookingProvider key={mode + ':' + epoch} mode={mode} ready={appReady} backendError={failure}>
      <header className="topbar mobility-header">
        <a href="/" onClick={event => link(event, '/')} className="brand" aria-label="LANE home">
          <span className="brand-mark"><Navigation size={20} fill="currentColor"/></span>
          <span><strong>LANE<span>.</span></strong></span>
        </a>
        <nav className="consumer-nav" aria-label="Primary navigation">
          {nav.map(({ label, href, active, Icon }) => (
            <a key={label} className={active ? 'active' : ''} aria-current={active ? 'page' : undefined} href={href} onClick={event => link(event, href)}>
              <Icon size={18}/><span>{label}</span>
            </a>
          ))}
        </nav>
        <div className="top-actions">
          <ParkingIndicator open={() => open('/parking')}/>
          {(debugMode || lab || operations) && <>
            <a href="/intelligence" className="portal-link" onClick={event => link(event, '/intelligence')} aria-label="Intelligence"><FlaskConical size={17}/><span>Intelligence</span></a>
            <a href="/operations" className="portal-link" onClick={event => link(event, '/operations')} aria-label="Operations"><ShieldCheck size={17}/></a>
          </>}
          <button onClick={() => setDark(!dark)} aria-label={dark ? 'Use light theme' : 'Use dark theme'}>{dark ? <Sun size={18}/> : <Moon size={18}/>}</button>
        </div>
      </header>
      {!online && <div className="connection-banner" role="status"><WifiOff size={15}/> You’re offline. Reconnect to update availability and bookings.</div>}
      {waking && !landing && !failure && <div className="connection-banner" role="status">Starting parking server… First connection on free hosting can take up to 30 seconds.</div>}
      {failure && !landing && <div className="connection-banner" role="alert">We couldn’t reach the parking service. <button onClick={checkHealth}>Retry</button></div>}
      {debugMode && path === '/live' && ready && !live && <div className="connection-banner" role="status">Live providers are unavailable on this deployment. Showing the sandbox.
        <button onClick={() => open('/demo')}>Open sandbox</button></div>}
      <AppBoundary key={explore || path === '/navigate' ? 'map' : path}>
        <Suspense fallback={<main className="content-page"><div className="skeleton-line" role="status">Loading…</div></main>}>
          {landing ? <Landing onExplore={() => { setAskLocation(true); open(mode === 'live' ? '/live' : '/explore'); }}/>
            : lab ? <Lab/>
            : operations ? <Admin mode={mode} setMode={switchMode}/>
            : path === '/about' ? <About/>
            : path === '/profile' ? <Profile mode={mode} onAccount={() => setEpoch(epoch + 1)}/>
            : path === '/parking' || path === '/activity' || path === '/history'
              ? <ParkingAccount key={path} mode={mode} activity={path !== '/parking'}
                  onNavigate={item => navigateToBooking(item, false)} onFind={item => navigateToBooking(item, true)}/>
            : <NavigationScreen
                key={mode}
                screen={path === '/navigate' ? 'navigate' : 'explore'}
                mode={mode}
                setMode={switchMode}
                allowLive={live}
                configStatus={cfg}
                dark={dark}
                requested={trip}
                requestLocation={askLocation}
                ready={appReady}
                onNavigation={() => open('/navigate')}
                onExplore={() => open(mode === 'live' ? '/live' : '/explore')}
              />}
        </Suspense>
      </AppBoundary>
    </BookingProvider>
  );
}

createRoot(document.getElementById('root')!).render(<App/>);
if (import.meta.env.PROD && 'serviceWorker' in navigator) window.addEventListener('load', () => {
  void navigator.serviceWorker.register('/sw.js').catch(() => {});
});
