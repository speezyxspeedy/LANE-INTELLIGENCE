import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity, ArrowRight, CarFront, Check, ChevronDown, CircleHelp, Crosshair, Flag,
  Footprints, LocateFixed, MapPin, Navigation as NavIcon, ParkingSquare, Radio,
  RefreshCw, Route, Timer, Volume2, VolumeX, X,
} from 'lucide-react';
import { landmarks, nagpur } from '@lane/simulator/scenarios/nagpur';
import { distance, type Point, type Recommendation } from '@lane/core';
import {
  api, configStatus as fetchConfigStatus, dateText, gps, listenZones, type CommunityReportView, type ConfigStatus, type Geometry, type Mode,
  type ParkingState, type RecommendationResponse, type RoutingPreference, type TrafficAnalyzeResponse, type ZoneView,
} from './api';
import { browserQuota } from './quota';
import { CityMap, zoneState } from './map';
import { DestinationSearch } from './search';
import { BookingCard, BookingSheet, errorMessage } from './booking-ui';
import { useBookings } from './booking-state';
import { physical, readProfile, type Booking } from './bookings-api';
import { routeProgress, shouldReroute, useLocation } from './location';
import { t } from './i18n';

const demoOrigin = { lat: 21.1511, lng: 79.0693 };
const demoDestination = landmarks[0];
const blankState: ParkingState = { intent: null, session: null, history: [] };
const minutes = (value: number) => Math.max(1, Math.round(value));
type PinMode = 'origin' | 'destination' | 'community' | undefined;
type ExploreFilter = 'all' | 'reservable' | 'nearby' | 'available';
const message = (error: unknown, fallback = 'We couldn’t load parking nearby. Try again.') => errorMessage(error, fallback);

const trafficSummaryLabel = (condition?: string, delayMinutes?: number) => {
  if (!condition || condition === 'UNKNOWN') return 'Estimated route';
  if (condition === 'CONGESTED') return delayMinutes ? `Heavy traffic (+${Math.round(delayMinutes)} min)` : 'Heavy traffic';
  if (condition === 'SLOW') return delayMinutes ? `Moderate traffic (+${Math.round(delayMinutes)} min)` : 'Moderate traffic';
  return 'Smooth traffic';
};

const zoneTypeLabel = (zone: ZoneView | undefined) => {
  if (!zone?.inventory?.enabled) return 'Street';
  const name = zone.zone.name.toLowerCase();
  if (name.includes('garage') || name.includes('complex') || zone.inventory.kind === 'individual') return 'Garage';
  return 'Lot';
};

const availabilityText = (item: Recommendation, observed: ZoneView | undefined) => {
  if (!item.temporal && observed?.evidenceScore.stale) return 'Unverified';
  const count = item.temporal ? item.temporal.available : Math.max(0, Math.round(item.prediction.expectedFree));
  if (count <= 0) return 'Full';
  if (count <= 3) return 'Almost full';
  return `${count} ${count === 1 ? 'spot' : 'spots'}`;
};

function buildTrafficSummary(routes: Geometry[]): TrafficAnalyzeResponse | undefined {
  const primary = routes[0]?.trafficAnalysis;
  if (!primary) return undefined;
  const alternatives = routes.slice(1).flatMap(r => r.trafficAnalysis ? [r.trafficAnalysis] : []);
  let bestAlternativeIndex: number | null = null;
  let bestAlternative = null;
  if (alternatives.length) {
    bestAlternativeIndex = 0;
    for (let i = 1; i < alternatives.length; i++) {
      if (alternatives[i].durationSeconds < alternatives[bestAlternativeIndex].durationSeconds) bestAlternativeIndex = i;
    }
    bestAlternative = alternatives[bestAlternativeIndex];
  }
  const timeDifferenceSeconds = bestAlternative ? primary.durationSeconds - bestAlternative.durationSeconds : 0;
  return {
    routes,
    primary,
    alternatives,
    comparison: {
      bestAlternativeIndex,
      bestAlternative,
      timeDifferenceSeconds,
      timeDifferenceMinutes: timeDifferenceSeconds / 60,
      delayDifferenceSeconds: bestAlternative ? primary.trafficDelaySeconds - bestAlternative.trafficDelaySeconds : 0,
    },
    reroute: null,
    parkingImpact: null,
    serverNow: primary.fetchedAt,
  };
}

export function NavigationScreen({
  screen, mode, setMode, onNavigation, onExplore, dark, allowLive, configStatus, requested, requestLocation, ready = true,
}: {
  screen: 'explore' | 'navigate';
  mode: Mode;
  setMode: (mode: Mode) => void;
  onNavigation: () => void;
  onExplore: () => void;
  dark: boolean;
  allowLive: boolean;
  configStatus?: ConfigStatus;
  requested?: { booking: Booking; walk: boolean };
  requestLocation?: boolean;
  ready?: boolean;
}) {
  const debugMode = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debug');
  const [zones, setZones] = useState<ZoneView[]>([]);
  const [zonesLoaded, setZonesLoaded] = useState(false);
  const [liveConfig, setLiveConfig] = useState<ConfigStatus | undefined>(configStatus);
  useEffect(() => { if (configStatus) setLiveConfig(configStatus); }, [configStatus]);
  const refreshConfig = useCallback(() => {
    void fetchConfigStatus().then(setLiveConfig).catch(() => {});
  }, []);
  const [communityReports, setCommunityReports] = useState<CommunityReportView[]>([]);
  const [parking, setParking] = useState<ParkingState>(blankState);
  const [origin, setOrigin] = useState<Point | undefined>(mode === 'sandbox' ? demoOrigin : undefined);
  const [originName, setOriginName] = useState(mode === 'sandbox' ? 'Civil Lines' : '');
  const [destination, setDestination] = useState<Point | undefined>(mode === 'sandbox' ? demoDestination.point : undefined);
  const [destinationName, setDestinationName] = useState(mode === 'sandbox' ? demoDestination.name : '');
  const [googleDestination, setGoogleDestination] = useState(false);
  const [recs, setRecs] = useState<Recommendation[]>([]);
  const [selected, setSelected] = useState('');
  const [radius, setRadius] = useState(1800);
  const [desiredMinutes, setDesiredMinutes] = useState(60);
  const [routingPreference, setRoutingPreference] = useState<RoutingPreference>('TRAFFIC_AWARE');
  const [exploreFilter, setExploreFilter] = useState<ExploreFilter>('all');
  const [originMenu, setOriginMenu] = useState(false);
  const [showAllRecs, setShowAllRecs] = useState(false);
  const [explainId, setExplainId] = useState('');
  const [detailOpen, setDetailOpen] = useState(false);
  const [reportKind, setReportKind] = useState<'issue' | 'spot' | null>(null);
  const [pin, setPin] = useState<PinMode>();
  const [communityPoint, setCommunityPoint] = useState<Point>();
  const [showLiveInfo, setShowLiveInfo] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [working, setWorking] = useState(false);
  const [searched, setSearched] = useState(false);
  const [paths, setPaths] = useState<Geometry[]>([]);
  const [trafficData, setTrafficData] = useState<TrafficAnalyzeResponse>();
  const [lastTrafficRefresh, setLastTrafficRefresh] = useState<{ at: number; point: Point }>();
  const [lastRouteSwitchAt, setLastRouteSwitchAt] = useState(0);
  const [target, setTarget] = useState<{ point: Point; name: string; walk: boolean }>();
  const [zoneForBooking, setZoneForBooking] = useState<ZoneView>();
  const [routeBooking, setRouteBooking] = useState<string>();
  const [location, locationService] = useLocation();
  const [following, setFollowing] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [sheetSize, setSheetSize] = useState<'peek' | 'expanded'>('expanded');
  const [arrived, setArrived] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(() => readProfile().voice);
  const arrivalSince = useRef(0);
  const spokenStep = useRef('');
  const swipeStart = useRef(0);
  const lastRequest = useRef<{ at: number; point: Point } | undefined>(undefined);
  const request = useRef<AbortController | undefined>(undefined);
  const lastRecommend = useRef<{ completedKey: string; inflightKey: string; promise?: Promise<void> }>({ completedKey: '', inflightKey: '' });
  const trafficInflight = useRef<AbortController | undefined>(undefined);
  const seenRequest = useRef<typeof requested>(undefined);
  const bookingState = useBookings();
  const booked = bookingState.data?.active.find(item => item.id === routeBooking);
  const activeBooking = bookingState.data?.active.find(physical);
  const [drives, setDrives] = useState<Geometry[]>([]);
  const [changed, setChanged] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [remindAt, setRemindAt] = useState(() => Number(localStorage.getItem('lane-reminder-' + mode) ?? 0));

  const current = recs.find(item => item.zone.id === selected) ?? recs[0];
  const detail = zones.find(zone => zone.id === selected) ?? zones.find(zone => zone.id === current?.zone.id);
  const active = parking.intent && parking.intent.status !== 'EXPIRED' ? parking.intent : null;
  const activeZone = zones.find(zone => zone.id === active?.zoneId);
  const input = origin && destination
    ? { origin, destination, radius, minutes: desiredMinutes, vehicle: readProfile().vehicle, routingPreference }
    : undefined;

  const progress = paths[0] && location.fix ? routeProgress(location.fix, paths[0].path) : null;
  const remaining = progress && Number.isFinite(progress.deviation) && progress.deviation < 200 ? progress.remaining : paths[0]?.meters ?? 0;
  const remainingMinutes = paths[0]?.meters ? paths[0].minutes * Math.min(1, remaining / paths[0].meters) : 0;
  const totalMeters = paths[0]?.meters ?? 0;
  const progressFraction = totalMeters > 0 ? Math.max(0, Math.min(1, 1 - remaining / totalMeters)) : 0;
  let nextInstruction = paths[0]?.instructions[0];
  let cumulative = 0;
  for (const step of paths[0]?.steps ?? []) {
    cumulative += step.meters;
    if ((progress?.travelled ?? 0) <= cumulative + 5) { nextInstruction = step.text; break; }
  }

  const refresh = useCallback(async () => {
    const [newZones, state, community] = await Promise.allSettled([
      api<ZoneView[]>(mode, '/zones'),
      api<ParkingState>(mode, '/state'),
      api<CommunityReportView[]>(mode, '/parking/community'),
    ]);
    if (newZones.status === 'fulfilled') { setZones(newZones.value); setZonesLoaded(true); }
    else if (mode === 'live') { setZonesLoaded(true); setError(message(newZones.reason)); }
    if (state.status === 'fulfilled') setParking(state.value);
    if (community.status === 'fulfilled') setCommunityReports(community.value);
  }, [mode]);

  useEffect(() => {
    if (!ready) return;
    let dispose: (() => void) | undefined;
    let mounted = true;
    void refresh();
    void listenZones(mode, () => void refresh()).then(stop => { if (mounted) dispose = stop; else stop?.(); }).catch(() => {});
    const refreshId = window.setInterval(() => { if (!document.hidden) void refresh(); }, mode === 'sandbox' ? 4000 : 12000);
    const clockId = window.setInterval(() => setNow(Date.now()), 1000);
    return () => { mounted = false; dispose?.(); clearInterval(refreshId); clearInterval(clockId); };
  }, [mode, ready, refresh]);

  useEffect(() => {
    if (!remindAt || remindAt > now) return;
    setNotice('Departure reminder. Your planned parking time has elapsed.');
    if ('Notification' in window && Notification.permission === 'granted') {
      try { new Notification('LANE departure reminder'); } catch { /* The in-app status stays visible. */ }
    }
    localStorage.removeItem('lane-reminder-' + mode);
    setRemindAt(0);
  }, [now, remindAt, mode]);

  useEffect(() => {
    let activeDetect = true;
    void locationService.checkPermission().then(perm => {
      if (!activeDetect || (perm !== 'granted' && (!requestLocation || perm === 'denied'))) return;
      void locationService.locate().then(fix => {
        if (!activeDetect || !fix) return;
        setOrigin(fix);
        setOriginName('Current location');
        setChanged(true);
      });
    });
    return () => { activeDetect = false; };
  }, [locationService, requestLocation]);

  useEffect(() => {
    if (!ready || mode !== 'sandbox') return;
    const controller = new AbortController();
    api<RecommendationResponse>(mode, '/recommend', { origin: demoOrigin, destination: demoDestination.point, radius: 1800, minutes: 60, routeMode: 'baseline' }, controller.signal)
      .then(result => { setRecs(result.recommendations); setSelected(result.recommendations[0]?.zone.id ?? ''); setSearched(true); })
      .catch(err => { if (!controller.signal.aborted) setError(message(err)); });
    return () => controller.abort();
  }, [mode, ready]);

  useEffect(() => () => {
    request.current?.abort();
    trafficInflight.current?.abort();
  }, []);

  const analyzeRouteTraffic = useCallback(async (from: Point, to: Point, zoneId?: string, currentRoute?: Geometry) => {
    trafficInflight.current?.abort();
    const controller = new AbortController();
    trafficInflight.current = controller;
    try {
      const result = await api<TrafficAnalyzeResponse>(mode, '/traffic/analyze', {
        origin: from,
        destination: to,
        routingPreference,
        ...(zoneId ? { zoneId } : {}),
        ...(currentRoute?.trafficAnalysis ? {
          currentRoute: {
            durationSeconds: currentRoute.trafficAnalysis.durationSeconds,
            staticDurationSeconds: currentRoute.trafficAnalysis.staticDurationSeconds,
            distanceMeters: currentRoute.meters,
            trafficAware: currentRoute.trafficAnalysis.trafficAware,
            fetchedAt: currentRoute.trafficAnalysis.fetchedAt,
            lastSwitchAt: lastRouteSwitchAt,
          },
        } : {}),
      }, controller.signal);
      if (!controller.signal.aborted) {
        setTrafficData(result);
        setLastTrafficRefresh({ at: Date.now(), point: from });
      }
      return result;
    } catch {
      return undefined;
    }
  }, [mode, routingPreference, lastRouteSwitchAt]);

  function speak(text: string) {
    if (!voiceEnabled || !('speechSynthesis' in window) || !text) return;
    try {
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
    } catch {
      // Speech synthesis is optional.
    }
  }

  useEffect(() => {
    if (!target || !nextInstruction || spokenStep.current === nextInstruction) return;
    spokenStep.current = nextInstruction;
    if (voiceEnabled && !target.walk) speak(nextInstruction);
  }, [nextInstruction, target, voiceEnabled]);

  function beginRoute(point: Point, name: string, walk = false) {
    setTarget({ point, name, walk });
    setFollowing(true);
    setArrived(false);
    arrivalSince.current = 0;
    spokenStep.current = '';
    onNavigation();
    if (readProfile().trackLocation) locationService.start();
  }

  function stopRoute() {
    request.current?.abort();
    trafficInflight.current?.abort();
    locationService.stop();
    setFollowing(false);
    setArrived(false);
    setRouteBooking(undefined);
    setTarget(undefined);
    setPaths([]);
    setDrives([]);
    setTrafficData(undefined);
  }

  useEffect(() => {
    const fix = location.fix;
    if (!target || !fix || location.status !== 'TRACKING_ACTIVE' || document.hidden) return;
    const near = distance(target.point, fix) + fix.accuracy <= 95 && (fix.speed === null || fix.speed < 2.5);
    if (!near) { arrivalSince.current = 0; setArrived(false); }
    else if (!arrivalSince.current) arrivalSince.current = fix.at;
    else if (!arrived && fix.at - arrivalSince.current >= 9000) {
      setArrived(true);
      if (!target.walk) speak('You are near your parking location.');
    }

    // Adaptive traffic refresh during active navigation (time >= 60s and moved >= 150m, never per GPS tick).
    const nowTs = Date.now();
    if (!target.walk && paths[0]?.provider === 'google' && lastTrafficRefresh
        && nowTs - lastTrafficRefresh.at >= 60_000 && distance(fix, lastTrafficRefresh.point) >= 150) {
      void analyzeRouteTraffic(fix, target.point, selected || undefined, paths[0]);
    }

    if (!paths[0] || paths[0].provider !== 'google' || !lastRequest.current
        || !shouldReroute(fix, paths[0].path, lastRequest.current, nowTs)) return;
    lastRequest.current = { point: fix, at: nowTs };
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    void api<Geometry[]>(mode, '/navigation', { origin: fix, destination: target.point, travel: target.walk ? 'WALK' : 'DRIVE', routingPreference }, controller.signal)
      .then(routes => {
        setDrives(routes);
        setPaths(previous => [routes[0], ...previous.slice(1)]);
        if (!target.walk) void analyzeRouteTraffic(fix, target.point, selected || undefined, routes[0]);
      })
      .catch(err => { if (!controller.signal.aborted) setNotice(message(err)); });
  }, [location.fix, location.status, target, paths, arrived, mode, routingPreference, lastTrafficRefresh, analyzeRouteTraffic, selected]);

  useEffect(() => {
    if (!requested || seenRequest.current === requested) return;
    seenRequest.current = requested;
    void bookingRoute(requested.booking, requested.walk);
  }, [requested]);

  useEffect(() => {
    if (target && !target.walk && booked && physical(booked)) stopRoute();
  }, [booked?.status, target]);

  async function action(task: () => Promise<void>) {
    setError(''); setNotice(''); setWorking(true);
    try { await task(); } catch (err) { setError(message(err)); } finally { setWorking(false); }
  }

  async function fetchRecommendations(query: NonNullable<typeof input>, throwOnError: boolean) {
    const queryKey = JSON.stringify([mode, query.origin, query.destination, query.radius, query.minutes, query.vehicle, query.routingPreference]);
    if (lastRecommend.current.inflightKey === queryKey && lastRecommend.current.promise) {
      await lastRecommend.current.promise;
      return;
    }
    if (!changed && searched && recs.length && lastRecommend.current.completedKey === queryKey) {
      setSheetSize('expanded');
      return;
    }
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setWorking(true);
    setError('');
    const task = api<RecommendationResponse>(mode, '/recommend', query, controller.signal)
      .then(result => {
        lastRecommend.current.completedKey = queryKey;
        setSearched(true);
        setRecs(result.recommendations);
        const topId = result.recommendations[0]?.zone.id ?? '';
        setSelected(topId);
        setChanged(false);
        setSheetSize('expanded');
        refreshConfig();
        if (result.skipped) setNotice(result.skipped + ' nearby routes were unavailable.');
        if (screen === 'navigate' && result.recommendations.length && !liveConfig?.providers.googleRoutes) {
          void analyzeRouteTraffic(query.origin, query.destination, topId || undefined);
        }
      })
      .catch(err => {
        if (!controller.signal.aborted) {
          if (throwOnError) throw err;
          setError(message(err));
        }
      })
      .finally(() => {
        if (lastRecommend.current.promise === task) {
          lastRecommend.current.promise = undefined;
          lastRecommend.current.inflightKey = '';
        }
        if (!controller.signal.aborted) setWorking(false);
      });
    lastRecommend.current.inflightKey = queryKey;
    lastRecommend.current.promise = task;
    await task;
  }

  async function search() {
    if (!input) { setError('Choose an origin and a destination to find parking.'); return; }
    const query = input;
    await action(() => fetchRecommendations(query, true));
  }

  async function routeTo(zoneId: string) {
    const zone = zones.find(item => item.id === zoneId)?.zone ?? recs.find(item => item.zone.id === zoneId)?.zone;
    if (!origin || !zone || !destination) return;
    const [drive, walk] = await Promise.all([
      api<Geometry[]>(mode, '/navigation', { origin, destination: zone.center, travel: 'DRIVE', routingPreference }),
      api<Geometry[]>(mode, '/navigation', { origin: zone.center, destination, travel: 'WALK' }),
    ]);
    setDrives(drive);
    setPaths([drive[0], walk[0]].filter(Boolean));
    const derived = buildTrafficSummary(drive);
    if (derived) setTrafficData(derived);
    if (drive[0]?.fallbackReason) setNotice(drive[0].fallbackReason);
    refreshConfig();
    lastRequest.current = { point: origin, at: Date.now() };
    setLastRouteSwitchAt(Date.now());
    beginRoute(zone.center, zone.name);
  }

  async function bookingRoute(booking: Booking, walk = false) {
    setZoneForBooking(undefined);
    setRouteBooking(booking.id);
    await action(async () => {
      const from = walk && mode === 'sandbox' ? destination ?? demoDestination.point :
        location.fix ?? origin ?? await locationService.locate();
      if (!from) throw new Error('Choose an origin or use your location to load the route.');
      const path = await api<Geometry[]>(mode, '/navigation', {
        origin: from, destination: booking.location, travel: walk ? 'WALK' : 'DRIVE', routingPreference,
      });
      setSelected(booking.zoneId);
      setDrives(path);
      setPaths([path[0]]);
      const derived = !walk ? buildTrafficSummary(path) : undefined;
      if (derived) setTrafficData(derived);
      if (path[0]?.fallbackReason) setNotice(path[0].fallbackReason);
      refreshConfig();
      lastRequest.current = { point: from, at: Date.now() };
      setLastRouteSwitchAt(Date.now());
      beginRoute(booking.location, booking.zoneName, walk);
    });
  }

  async function navigate(zoneId: string, replacing = false) {
    if (!input) { setError('Choose a destination to start navigation.'); return; }
    const query = input;
    await action(async () => {
      const token = await api<NonNullable<ParkingState['intent']>>(mode, '/allocate', {
        ...query, key: crypto.randomUUID(), preferred: zoneId, ...(replacing && active ? { replacing: active.id } : {}),
      });
      await api(mode, '/intents/' + token.id, { action: 'navigate' });
      setSelected(token.zoneId);
      await refresh();
      if (token.zoneId !== zoneId) setNotice('Availability changed. LANE assigned another eligible zone.');
      await routeTo(token.zoneId);
    });
  }

  async function locate() {
    await action(async () => {
      const fix = await locationService.locate();
      if (!fix) return;
      setOrigin(fix);
      setOriginName('Current location');
      setFollowing(true);
      setChanged(true);
    });
  }

  const setPlace = (name: string, point: Point, provider?: 'google') => {
    setDestinationName(name); setDestination(name ? point : undefined); setChanged(true);
    setGoogleDestination(provider === 'google');
    if (!name || !origin) return;
    void fetchRecommendations({ origin, destination: point, radius, minutes: desiredMinutes, vehicle: readProfile().vehicle, routingPreference }, false);
  };

  function mapPick(point: Point) {
    if (pin === 'origin') { setOrigin(point); setOriginName(point.lat.toFixed(4) + ', ' + point.lng.toFixed(4)); setChanged(true); setPin(undefined); }
    else if (pin === 'destination') { setDestination(point); setDestinationName('Pinned destination'); setGoogleDestination(false); setChanged(true); setPin(undefined); }
    else if (pin === 'community') { setCommunityPoint(point); setPin(undefined); }
  }

  function setReminder(delay: number) {
    const at = Date.now() + delay * 60_000;
    setRemindAt(at); localStorage.setItem('lane-reminder-' + mode, String(at));
    if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
    setNotice('Departure reminder set for ' + delay + ' minutes on this device.');
  }

  async function checkIn() {
    await action(async () => {
      await api(mode, '/check-in', { intentId: active!.id, key: crypto.randomUUID(), ...(mode === 'live' ? { location: await gps() } : {}) });
      stopRoute(); await refresh(); setNotice('Parking session started.');
    });
  }

  async function findCar() {
    await action(async () => {
      const from = mode === 'sandbox' ? destination ?? nagpur : await gps();
      const route = await api<Geometry[]>(mode, '/navigation', { origin: from, destination: parking.session!.saved, travel: 'WALK' });
      setPaths(route); setNotice('Walking route to your saved car.');
    });
  }

  function closeSession() {
    void action(async () => {
      await api(mode, '/check-out', { sessionId: parking.session!.id, key: crypto.randomUUID() });
      setPaths([]); setRemindAt(0); localStorage.removeItem('lane-reminder-' + mode); await refresh(); setNotice('Parking session ended. Availability has been updated.');
    });
  }

  const focusPoint = destination ?? origin ?? nagpur;
  const filteredZones = zones.filter(item => {
    if (exploreFilter === 'reservable') return Boolean(item.inventory?.enabled);
    if (exploreFilter === 'nearby') return distance(focusPoint, item.zone.center) <= 1000;
    if (exploreFilter === 'available') return item.zone.approved && item.safety.allowed && item.zone.capacity - item.occupied > 0;
    return true;
  });

  const filteredRecs = recs.filter(item => {
    const observed = zones.find(zone => zone.id === item.zone.id);
    if (exploreFilter === 'reservable') return Boolean(item.temporal || observed?.inventory?.enabled);
    if (exploreFilter === 'nearby') return item.route.walkingMeters <= 750 || distance(focusPoint, item.zone.center) <= 1000;
    if (exploreFilter === 'available') {
      const avail = item.temporal ? item.temporal.available : item.prediction.expectedFree;
      return avail > 0 && (observed ? observed.zone.approved && observed.safety.allowed : true);
    }
    return true;
  });
  const visibleRecs = filteredRecs.slice(0, showAllRecs ? undefined : 3);

  const recommendation = (item: Recommendation, top = false) => {
    const observed = zones.find(zone => zone.id === item.zone.id);
    const isSelected = selected === item.zone.id;
    const isReservable = Boolean(item.temporal && observed?.inventory);
    const badge = isReservable
      ? 'Reservable'
      : (observed?.zone.approved && observed.safety.allowed && observed.zone.capacity - observed.occupied > 0)
        ? 'Open now'
        : '';
    const isExpanded = explainId === item.zone.id;
    const reasonText = item.summary
      || `${item.temporal ? item.temporal.available + ' spots available' : Math.max(0, Math.round(item.prediction.expectedFree)) + ' spots expected'} within ${Math.round(item.route.walkingMeters)} m walk.`;

    return (
      <article
        className={'recommendation' + (top ? ' best' : '') + (isSelected ? ' chosen-card' : '')}
        key={item.zone.id}
        onClick={() => setSelected(item.zone.id)}
      >
        <div className="rec-top">
          <span className="parking-badge"><ParkingSquare size={22}/></span>
          <div className="rec-title">
            <h3>{item.zone.name}</h3>
            <p className="rec-subline">
              <span>{zoneTypeLabel(observed)}</span>
              {badge && <span className="rec-badge">{badge}</span>}
            </p>
          </div>
          <span className={'availability ' + (observed ? zoneState(observed) : 'green')}>
            <i/>{availabilityText(item, observed)}
          </span>
        </div>
        <div className="rec-metrics">
          <span><CarFront size={15}/> {minutes(item.route.drive)} min drive</span>
          <span><Footprints size={15}/> {minutes(item.route.walk)} min walk</span>
        </div>
        <button
          type="button"
          className="primary full"
          disabled={working || !!parking.session || (!!item.temporal && !observed?.inventory)}
          onClick={event => {
            event.stopPropagation();
            if (isReservable && observed) setZoneForBooking(observed);
            else if (active?.zoneId === item.zone.id) void action(() => routeTo(item.zone.id));
            else void navigate(item.zone.id, !!active);
          }}
        >
          <NavIcon size={16}/>
          {isReservable ? t('reserveParking') : active?.zoneId === item.zone.id ? 'Show route' : t('navigateToParking')}
          <ArrowRight size={16}/>
        </button>
        <button
          type="button"
          className="explain-toggle"
          aria-expanded={isExpanded}
          onClick={event => { event.stopPropagation(); setExplainId(isExpanded ? '' : item.zone.id); }}
        >
          <CircleHelp size={14}/> {t('whyThisParking')} <ChevronDown size={14} className={isExpanded ? 'rotated' : ''}/>
        </button>
        {isExpanded && (
          <div className="explanation" onClick={event => event.stopPropagation()}>
            <p>{reasonText}</p>
            <p>{Math.round(item.route.walkingMeters)} m walk · {item.zone.restrictions || 'Follow posted parking signs.'}</p>
          </div>
        )}
      </article>
    );
  };

  const trafficPrimary = trafficData?.primary ?? paths[0]?.trafficAnalysis;
  const trafficComparison = trafficData?.comparison;

  const serverQuota = liveConfig?.quota?.apis;
  const localQuota = browserQuota.status().apis;

  const trafficPanel = trafficPrimary && (
    <section className="traffic-panel" aria-label={t('trafficPanelTitle')}>
      <div className="section-title">
        <h2><Activity size={16}/> {t('trafficPanelTitle')}</h2>
        <span className={'traffic-pill ' + trafficPrimary.condition.toLowerCase()}>
          {trafficSummaryLabel(trafficPrimary.condition, trafficPrimary.trafficAware ? trafficPrimary.trafficDelayMinutes : undefined)}
        </span>
      </div>
      {trafficComparison?.bestAlternative && trafficComparison.timeDifferenceMinutes >= 1 && (
        <p className="quiet-copy">
          Faster alternative saves {Math.round(trafficComparison.timeDifferenceMinutes)} min.
        </p>
      )}
      {trafficData?.reroute?.shouldSwitch && trafficComparison?.bestAlternativeIndex !== null && trafficComparison?.bestAlternativeIndex !== undefined && (
        <div className="inline-note">
          <strong>{trafficData.reroute.reason}</strong>
          <button onClick={() => {
            const alt = trafficData.routes[trafficComparison.bestAlternativeIndex! + 1];
            if (alt) {
              setPaths([alt, ...paths.slice(1)]);
              setLastRouteSwitchAt(Date.now());
              setNotice('Switched to a faster route.');
            }
          }}>Switch route</button>
        </div>
      )}
      {debugMode && (
        <>
          <div className="traffic-metrics">
            <div><span>Delay indicator</span><strong>{trafficPrimary.trafficAware ? trafficPrimary.delayIndex.toFixed(2) : '—'}</strong></div>
            <div><span>Provider</span><strong>{trafficPrimary.provider}</strong></div>
            <div><span>Freshness</span><strong>{trafficPrimary.trafficAware ? (trafficPrimary.fresh ? 'Fresh' : 'Stale') : 'Non-live'}</strong></div>
            <div><span>Coverage</span><strong>{trafficPrimary.coverageStatus}</strong></div>
          </div>
          {serverQuota && (
            <p className="quiet-copy">
              Quota (100/day): Drive {serverQuota.routes_drive?.used ?? 0} · Walk {serverQuota.routes_walk?.used ?? 0} · Places {localQuota.places_autocomplete.used}
            </p>
          )}
        </>
      )}
    </section>
  );

  return (
    <main className="navigation-page">
      <div className={'workspace mobility-workspace' + (collapsed ? ' sidebar-collapsed' : '')}>
        <aside className={'planner sheet-' + sheetSize}>
          <div className="planner-top">
            <div className="planner-intro">
              <h1>{screen === 'explore' ? t('exploreTitle') : t('navigateTitle')}</h1>
              {mode === 'sandbox' && allowLive && !debugMode && (
                <p className="inline-note">Demo parking · <button type="button" className="text-button" onClick={() => setMode('live')}>Use live map</button></p>
              )}
            </div>

            {debugMode && (
              <>
                <div className="mode-switch" aria-label="Parking environment">
                  <button className={mode === 'sandbox' ? 'selected' : ''} aria-pressed={mode === 'sandbox'} onClick={() => { setMode('sandbox'); setShowLiveInfo(false); }}>Sandbox</button>
                  <button
                    className={mode === 'live' ? 'selected' : ''}
                    aria-pressed={mode === 'live'}
                    onClick={() => allowLive ? setMode('live') : setShowLiveInfo(!showLiveInfo)}
                  >
                    <Radio size={14}/> Live city
                  </button>
                </div>
                {showLiveInfo && !allowLive && (
                  <div className="active-card" role="region" aria-label="Developer configuration status">
                    <strong>Live City diagnostics</strong>
                    <p className="quiet-copy">
                      Missing live config: {(liveConfig?.missingLiveConfig ?? ['FIREBASE_PROJECT_ID', 'GOOGLE_ROUTES_API_KEY']).join(', ')}.
                    </p>
                    <button className="text-button" onClick={() => setShowLiveInfo(false)}>Dismiss</button>
                  </div>
                )}
              </>
            )}

            <div className="trip-form">
              <DestinationSearch name={destinationName} onSelect={setPlace} onError={err => setError(message(err))}/>

              <div className="location-chip-row" aria-label={t('yourLocation')}>
                <span className="location-chip">
                  <LocateFixed size={14}/>
                  <span>{originName === 'Current location' ? 'Using current location' : originName ? `Your location: ${originName}` : t('yourLocation')}</span>
                  <button type="button" className="text-button" aria-expanded={originMenu} onClick={() => setOriginMenu(!originMenu)}>Change</button>
                </span>
                <button type="button" className="text-button" onClick={() => { setPin(pin === 'destination' ? undefined : 'destination'); setSheetSize('peek'); }}>
                  <Crosshair size={14}/> {t('pickOnMap')}
                </button>
              </div>

              {originMenu && (
                <div className="origin-popover" role="region" aria-label={t('yourLocation')}>
                  <button type="button" className="secondary" onClick={() => { setOriginMenu(false); void locate(); }}>
                    <LocateFixed size={15}/> Use current location
                  </button>
                  <button type="button" className="secondary" onClick={() => { setOriginMenu(false); setPin('origin'); setSheetSize('peek'); }}>
                    <MapPin size={15}/> Pick start on map
                  </button>
                  {screen === 'navigate' && (
                    <label className="duration-inline">Duration
                      <select aria-label="Parking duration filter" value={desiredMinutes} onChange={event => { setDesiredMinutes(Number(event.target.value)); setChanged(true); }}>
                        {[15, 30, 45, 60, 120, 180, 240].map(val => (
                          <option key={val} value={val}>{val === 60 ? '1 hour' : val > 60 ? val / 60 + ' hours' : val + ' min'}</option>
                        ))}
                      </select>
                    </label>
                  )}
                  {debugMode && screen === 'navigate' && (
                    <label className="duration-inline">Routing mode
                      <select aria-label="Traffic routing preference" value={routingPreference} onChange={event => { setRoutingPreference(event.target.value as RoutingPreference); setChanged(true); }}>
                        <option value="TRAFFIC_AWARE">Traffic-aware</option>
                        <option value="TRAFFIC_AWARE_OPTIMAL">Traffic-aware optimal</option>
                      </select>
                    </label>
                  )}
                </div>
              )}

              {pin && (
                <p role="status" className="inline-note">
                  {pin === 'community' ? 'Tap the map to report a parking spot.' : `Tap the map to set your ${pin === 'origin' ? 'location' : 'destination'}.`}
                  <button onClick={() => setPin(undefined)}>Cancel</button>
                </p>
              )}

              <button className="primary full" onClick={() => void search()} disabled={working}>
                {working ? 'Finding parking…' : t('findParking')}<ArrowRight size={17}/>
              </button>
            </div>

            {location.error && <p className="alert error" role="status">{location.error}</p>}
            {location.status === 'LOW_ACCURACY' && <p className="inline-note">Low location accuracy · ±{Math.round(location.fix?.accuracy ?? 0)} m</p>}
            {error && (
              <p className="alert error" role="alert">
                {error}
                {error.toLowerCase().includes('sign in') && <> <a className="text-button" href="/profile">Sign in</a></>}
              </p>
            )}
            {notice && <p className="alert success" role="status">{notice}</p>}
          </div>

          <div className="planner-sheet">
            <button
              className="mobile-sheet-handle"
              aria-label={sheetSize === 'expanded' ? 'Collapse parking sheet' : 'Expand parking sheet'}
              onTouchStart={event => { swipeStart.current = event.touches[0].clientY; }}
              onTouchEnd={event => { const delta = event.changedTouches[0].clientY - swipeStart.current; if (Math.abs(delta) > 18) setSheetSize(delta > 0 ? 'peek' : 'expanded'); }}
              onClick={() => setSheetSize(sheetSize === 'expanded' ? 'peek' : 'expanded')}
            ><span/></button>

            {screen === 'explore' && (
              <section className="explore-toolbar" aria-label="Filter parking">
                <div className="segmented filter-row">
                  {([
                    ['all', 'All'],
                    ['reservable', 'Reservable'],
                    ['nearby', 'Nearby'],
                    ['available', 'Open now'],
                  ] as const).map(([key, label]) => (
                    <button key={key} className={exploreFilter === key ? 'selected' : ''} onClick={() => setExploreFilter(key)}>{label}</button>
                  ))}
                </div>
              </section>
            )}

            {screen === 'navigate' && target && paths.length > 0 && (
              <section className="guidance-card">
                <div className="guidance-title">
                  <NavIcon size={18}/>
                  <h2>{target.name}</h2>
                  <button
                    type="button"
                    className="icon-button"
                    style={{ marginLeft: 'auto' }}
                    aria-label={voiceEnabled ? 'Mute voice guidance' : 'Enable voice guidance'}
                    onClick={() => setVoiceEnabled(!voiceEnabled)}
                  >
                    {voiceEnabled ? <Volume2 size={16}/> : <VolumeX size={16}/>}
                  </button>
                </div>
                <div className="route-progress-track" aria-label="Route progress">
                  <i style={{ width: Math.round(progressFraction * 100) + '%' }}/>
                </div>
                <p>
                  <strong>{remaining >= 1000 ? (remaining / 1000).toFixed(1) + ' km' : Math.round(remaining) + ' m'}</strong>
                  {' · ' + minutes(remainingMinutes) + ' min · ETA ' + new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }).format(now + remainingMinutes * 60000)}
                </p>
                {nextInstruction && <p className="maneuver-text">{nextInstruction}</p>}
                {arrived && <p role="status">{target.walk ? 'You are near your parked vehicle.' : 'You have arrived near parking. Confirm once parked.'}</p>}
                <div className="action-row">
                  <button className="secondary" onClick={() => {
                    if (location.status === 'TRACKING_ACTIVE') { locationService.stop(); setFollowing(false); }
                    else { locationService.start(); setFollowing(true); }
                  }}><LocateFixed size={15}/> {location.status === 'TRACKING_ACTIVE' ? 'Pause follow' : 'Follow me'}</button>
                  {!target.walk && origin && (
                    <button className="secondary" onClick={() => void analyzeRouteTraffic(location.fix ?? origin, target.point, selected || undefined, paths[0])}>
                      <RefreshCw size={15}/> Refresh
                    </button>
                  )}
                  <button className="secondary" onClick={stopRoute}>End route</button>
                </div>
                {drives.length > 1 && (
                  <label>Route
                    <select onChange={event => {
                      setPaths([drives[Number(event.target.value)], ...paths.slice(1)]);
                      setLastRouteSwitchAt(Date.now());
                    }}>
                      {drives.map((route, index) => <option key={index} value={index}>Route {index + 1} · {minutes(route.minutes)} min</option>)}
                    </select>
                  </label>
                )}
              </section>
            )}

            {screen === 'navigate' && trafficPanel}

            {(booked || activeBooking) && (
              <BookingCard booking={(booked ?? activeBooking)!} mode={mode}
                onNavigate={item => void bookingRoute(item)} onFind={item => void bookingRoute(item, true)}/>
            )}

            {parking.session && !parking.session.reservationId && (
              <section className="active-card">
                <span className="eyebrow"><Check size={15}/> PARKED</span>
                <h2>{parking.session.zoneName}</h2>
                <p><Timer size={15}/> {Math.max(0, Math.floor((now - parking.session.checkedInAt) / 60_000))} min parked</p>
                <div className="action-row">
                  <button className="secondary" onClick={() => void findCar()}><Footprints size={15}/> {t('findMyCar')}</button>
                  <button className="primary" onClick={closeSession} disabled={working}>I am leaving</button>
                </div>
                <label className="reminder">Departure reminder
                  <select value={remindAt ? 'set' : ''} onChange={event => { if (Number(event.target.value)) setReminder(Number(event.target.value)); }}>
                    <option value="">Set reminder</option>{remindAt > 0 && <option value="set">Reminder set</option>}
                    <option value="15">15 min</option><option value="30">30 min</option><option value="60">60 min</option>
                  </select>
                </label>
              </section>
            )}

            {active && (
              <section className="active-card">
                <span className="eyebrow"><NavIcon size={15}/> HEADING TO PARKING</span>
                <h2>{activeZone?.zone.name ?? active.zoneId}</h2>
                <p>Arrive by {dateText(active.expiresAt)}.</p>
                {activeZone && (!activeZone.safety.allowed || activeZone.occupied >= activeZone.zone.capacity) && (
                  <p className="alert error" role="status">This zone is now filling up. <button className="text-button" disabled={working} onClick={() => void search()}>Check alternatives</button></p>
                )}
                <div className="action-row">
                  <button className="primary" disabled={working} onClick={() => void checkIn()}>I have parked my car</button>
                  <button className="secondary" disabled={working} onClick={() => void action(async () => { await api(mode, '/intents/' + active.id, { action: 'cancel' }); stopRoute(); await refresh(); })}>
                    <X size={15}/> Cancel
                  </button>
                </div>
                {!paths.length && <button className="text-button" onClick={() => void action(() => routeTo(active.zoneId))}>Show route</button>}
              </section>
            )}

            {paths.length > 0 && (
              <details className="instructions">
                <summary>Directions</summary>
                {paths.map((route, index) => <ol key={index}>{route.instructions.map((step, i) => <li key={i}>{step}</li>)}</ol>)}
              </details>
            )}

            <section className="results" aria-label={t('bestParkingNearby')}>
              <div className="section-title">
                <h2>{t('bestParkingNearby')}</h2>
                {filteredRecs.length > 3 && (
                  <button type="button" className="text-button" onClick={() => setShowAllRecs(!showAllRecs)}>
                    {showAllRecs ? 'Top 3' : `See all (${filteredRecs.length})`}
                  </button>
                )}
              </div>
              {visibleRecs.map((item, idx) => recommendation(item, idx === 0))}
              {!visibleRecs.length && (
                <div className="empty-state">
                  {zonesLoaded && mode === 'live' && !zones.length && !error ? (
                    <>
                      <p>No verified live parking zones are registered in this area yet.</p>
                      <button type="button" className="secondary" onClick={() => setMode('sandbox')}>Explore demo parking</button>
                    </>
                  ) : (
                    <p>{searched ? 'No matching parking options nearby.' : 'Enter your destination and tap Find Parking.'}</p>
                  )}
                  {exploreFilter !== 'all' && <button type="button" className="text-button" onClick={() => setExploreFilter('all')}>Show all parking</button>}
                </div>
              )}

              {detail && (
                <details
                  className="instructions sheet-details"
                  open={detailOpen}
                  onToggle={event => setDetailOpen(event.currentTarget.open)}
                >
                  <summary>Parking details</summary>
                  <p><strong>{detail.zone.name}</strong> · {zoneTypeLabel(detail)}</p>
                  <p>{Math.max(0, detail.zone.capacity - detail.occupied)} of {detail.zone.capacity} spots estimated free now.</p>
                  <p>{detail.zone.restrictions || 'Follow posted parking signs.'}{detail.zone.fee ? ` · ₹${detail.zone.fee}` : ''}</p>
                  {detail.inventory?.enabled && !parking.session && (
                    <div style={{ marginTop: 8 }}>
                      <button className="primary" onClick={() => setZoneForBooking(detail)}>{t('reserveParking')}</button>
                    </div>
                  )}
                </details>
              )}

              <div className="sheet-actions-footer">
                {detail && (
                  <button className="text-button" onClick={() => setReportKind(reportKind === 'issue' ? null : 'issue')}>
                    <Flag size={14}/> {t('reportParking')} issue
                  </button>
                )}
                <button className="text-button" onClick={() => {
                  if (reportKind === 'spot') { setReportKind(null); setCommunityPoint(undefined); setPin(undefined); }
                  else { setReportKind('spot'); setPin('community'); setSheetSize('peek'); }
                }}>
                  <MapPin size={14}/> {t('reportParking')}
                </button>
              </div>

              {detail && reportKind === 'issue' && (
                <form className="report-form" onSubmit={event => {
                  event.preventDefault();
                  const form = new FormData(event.currentTarget);
                  void action(async () => {
                    const kind = String(form.get('kind'));
                    const loc = mode === 'live' ? await gps().catch(() => undefined) : undefined;
                    await api(mode, '/reports', {
                      zoneId: detail.id, kind, note: form.get('note'),
                      ...(kind === 'occupancy' ? { occupied: Number(form.get('occupied')) } : {}),
                      ...(loc ? { location: loc } : {}),
                    });
                    setReportKind(null); setNotice('Thank you! Your update has been sent.');
                  });
                }}>
                  <select name="kind" aria-label="Report type">
                    <option value="blocked">Blocked or closed</option>
                    <option value="occupancy">Occupancy looks wrong</option>
                  </select>
                  <input type="number" name="occupied" min="0" max={detail.zone.capacity} placeholder="Approximate parked cars" aria-label="Observed occupied spaces"/>
                  <input name="note" maxLength={500} placeholder="Add helpful details" aria-label="Observation details"/>
                  <div className="action-row">
                    <button className="primary" disabled={working}>Send report</button>
                    <button type="button" className="text-button" onClick={() => setReportKind(null)}>Cancel</button>
                  </div>
                </form>
              )}

              {communityPoint && (
                <form className="report-form" onSubmit={event => {
                  event.preventDefault();
                  const form = new FormData(event.currentTarget);
                  void action(async () => {
                    await api(mode, '/reports', {
                      kind: 'potential_parking',
                      point: communityPoint,
                      suggestedName: String(form.get('suggestedName') ?? '').trim(),
                      suggestedCapacity: Number(form.get('suggestedCapacity')) || undefined,
                      note: String(form.get('note') ?? ''),
                      ...(location.fix ? { location: location.fix } : {}),
                    });
                    setCommunityPoint(undefined);
                    setReportKind(null);
                    await refresh();
                    setNotice('Thank you! Your reported parking spot is pending review.');
                  });
                }}>
                  <strong>{t('reportParking')}</strong>
                  <input name="suggestedName" placeholder="Area or street name" required maxLength={100}/>
                  <input name="suggestedCapacity" type="number" min="1" max="500" placeholder="Estimated spaces"/>
                  <input name="note" placeholder="Signage or curb notes" maxLength={500}/>
                  <div className="action-row">
                    <button className="primary" disabled={working}>Submit</button>
                    <button type="button" className="text-button" onClick={() => { setCommunityPoint(undefined); setReportKind(null); }}>Cancel</button>
                  </div>
                </form>
              )}
            </section>
          </div>
        </aside>

        <div className="map-workspace">
          <div className="map-heading">
            <div>
              <span className="map-heading-icon"><MapPin size={19}/></span>
              <div>
                <h2>Nagpur parking map</h2>
              </div>
            </div>
            <div>
              <button className="secondary sidebar-toggle" onClick={() => setCollapsed(!collapsed)} aria-expanded={!collapsed}>
                {collapsed ? 'Show list' : 'Hide list'}
              </button>
            </div>
          </div>

          <CityMap
            zones={screen === 'explore' ? filteredZones : zones}
            communityReports={communityReports}
            origin={origin}
            destination={destination}
            selected={selected}
            parked={parking.session?.saved}
            paths={paths}
            fix={location.fix}
            follow={following && location.status !== 'SIGNAL_LOST'}
            dark={dark}
            googleDestination={googleDestination}
            showTrafficDefault={screen === 'navigate'}
            onExplore={() => setFollowing(false)}
            onFollow={() => setFollowing(true)}
            selecting={!!pin}
            onPick={mapPick}
            onZone={id => { setSelected(id); setExplainId(''); setDetailOpen(true); setSheetSize('expanded'); setCollapsed(false); }}
          />
        </div>
      </div>

      {zoneForBooking && (
        <BookingSheet
          mode={mode}
          zone={zoneForBooking}
          initialMinutes={desiredMinutes}
          onClose={() => setZoneForBooking(undefined)}
          onNavigate={item => void bookingRoute(item)}
        />
      )}
    </main>
  );
}
